/**
 * The editor's top bar, about the map being edited: Back, the map's name (click to rename) over a quiet subtitle (slot ·
 * base map), a Saved / Unsaved changes chip, who else has it open, Undo, Redo, Preview, Save and ⋮ (Embed code…,
 * History, Help, Discard changes). No light/dark button: that is an account setting in the admin header.
 *
 * It keeps the old title bar's class (`.pv-head`) and Back is its first `.ghost` button (the old Close), so the browser
 * tests that close the editor that way keep working. On phones (600 px and below) Undo and Redo move onto the map
 * (`undoHome`), Preview goes into ⋮, and the chip says "Unsaved" / "Saved".
 */
import { h } from "../dom.ts";
import { moreMenu, type MoreItem } from "../more-menu.ts";
import { icon, iconify } from "./icons.ts";

export const PHONE_QUERY = "(max-width: 600px)";

/** A ⋮ item whose disabled reason is worked out each time the menu opens ("" when it can be used). */
export type TopMenuItem = Omit<MoreItem, "why"> & { action: string; why?: () => string };

export interface TopBarOptions {
  back: () => void;
  /** "slot · base map". */
  subtitle: string;
  /** Renames in place; null where the name can't be changed here (several maps edited together). */
  rename: { get: () => string; set: (name: string) => void; max: number } | null;
  undo: HTMLButtonElement;
  redo: HTMLButtonElement;
  preview: () => void;
  save: HTMLButtonElement;
  /** Reviewing a suggestion: Decline, beside Save. */
  decline: HTMLButtonElement | null;
  /** Optional Geometry | Compose segmented mode switch. */
  modeSwitch?: HTMLElement;
  menu: TopMenuItem[];
  /** Where Undo and Redo go on phones: a group on the map. */
  undoHome: HTMLElement;
}

export interface TopBar {
  el: HTMLElement;
  back: HTMLButtonElement;
  /** The heading: `verb` ("Edit map: ") is kept for screen readers only when `plain`; `name` is what shows. */
  setTitle: (verb: string, name: string, plain: boolean) => void;
  setDirty: (dirty: boolean) => void;
  /** Who else has the map open (their logins) and the sentence that explains it. */
  setOthers: (names: string[], note: string) => void;
  dispose: () => void;
}

export function topBar(o: TopBarOptions): TopBar {
  const back = iconify(h("button", { type: "button", className: "ghost ed-close ed-back", textContent: "Back to Maps", title: "Back to Maps (Esc). Asks before losing changes", dataset: { act: "close" }, onclick: () => o.back() }), "back", false);

  /* The name, and renaming it in place. */
  const title = h("h2", { className: "ed-name-h" });
  let renaming = false;
  const startRename = (): void => {
    if (!o.rename || renaming) return;
    renaming = true;
    const r = o.rename;
    const input = h("input", { type: "text", className: "ed-name-in", value: r.get(), maxLength: r.max, autocomplete: "off", ariaLabel: "Map name", name: "top-name" });
    const btn = title.querySelector<HTMLButtonElement>(".ed-name");
    const done = (keep: boolean, refocus = true): void => {
      if (!renaming) return;
      renaming = false;
      if (keep && input.value !== r.get()) r.set(input.value);
      // r.set re-renders the title (setTitle), so the old button may be gone: focus the name as it is now.
      if (input.isConnected) input.replaceWith(btn ?? "");
      if (refocus) title.querySelector<HTMLButtonElement>(".ed-name")?.focus();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        done(true);
      } else if (e.key === "Escape") {
        // Not the dialog's Escape (that would close the editor).
        e.preventDefault();
        e.stopPropagation();
        done(false);
      }
    });
    // Clicking or tabbing away keeps the name but leaves the focus where the person put it.
    input.addEventListener("blur", () => done(true, false));
    btn?.replaceWith(input);
    input.focus();
    input.select();
  };
  const setTitle = (verb: string, name: string, plain: boolean): void => {
    if (renaming) return;
    title.dataset.plain = String(plain);
    const nameEl =
      plain && o.rename
        ? h("button", { type: "button", className: "ed-name", textContent: name, title: "Rename this map", onclick: startRename })
        : h("span", { className: "ed-name", textContent: name });
    title.replaceChildren(...(verb ? [h("span", { className: "ed-title-verb", textContent: verb })] : []), nameEl);
  };
  const subtitle = h("span", { className: "ed-subtitle", textContent: o.subtitle });

  /* Saved / Unsaved changes: words and an icon, never colour alone. */
  const chipIcon = h("span", { className: "ed-chip-ic", ariaHidden: "true" });
  const chipLong = h("span", { className: "ed-chip-long" });
  const chipShort = h("span", { className: "ed-chip-short", ariaHidden: "true" });
  const chip = h("span", { className: "ed-chip", role: "status" }, chipIcon, chipLong, chipShort);
  let dirtyNow: boolean | null = null;
  const setDirty = (dirty: boolean): void => {
    if (dirty === dirtyNow) return;
    dirtyNow = dirty;
    chip.dataset.state = dirty ? "dirty" : "saved";
    chipIcon.replaceChildren(dirty ? h("span", { className: "ed-chip-dot" }) : icon("check"));
    chipLong.textContent = dirty ? "Unsaved changes" : "Saved";
    chipShort.textContent = dirty ? "Unsaved" : "Saved";
    chip.title = dirty ? "Unsaved. A copy stays in this browser until you save or discard." : "Everything here is saved.";
  };

  /* Who else has it open: one round initial each. */
  // An image of initials, named by the note (a plain span can't carry a name).
  const who = h("span", { className: "ed-who", role: "img", hidden: true });
  const setOthers = (names: string[], note: string): void => {
    who.hidden = !names.length;
    who.title = note;
    who.setAttribute("aria-label", note);
    who.replaceChildren(...names.slice(0, 3).map((n) => h("span", { className: "ed-av", ariaHidden: "true", textContent: n.charAt(0).toUpperCase() })), names.length > 3 ? h("span", { className: "ed-av more", ariaHidden: "true", textContent: `+${names.length - 3}` }) : "");
  };

  /* ⋮: the less used actions. Preview is in it too, shown only on phones (the bar has its own button). */
  const whys = new Map(o.menu.map((m) => [m.action, m.why]));
  const hints = new Map<string, string>([["preview", "Preview the embed, including unsaved changes"], ...o.menu.map((m): [string, string] => [m.action, m.hint ?? ""])]);
  const items: MoreItem[] = [{ text: "Preview", action: "preview", onclick: () => o.preview(), hint: "Preview the embed, including unsaved changes" }, ...o.menu.map((m): MoreItem => ({ text: m.text, action: m.action, onclick: m.onclick, hint: m.hint, danger: m.danger }))];
  const more = moreMenu("More editor actions", items, { data: { menu: "editor" }, wrap: "rmore ed-more" });
  const moreBtn = more.querySelector<HTMLButtonElement>('button[data-action="more"]')!;
  moreBtn.textContent = "";
  moreBtn.append(icon("more"));
  moreBtn.classList.remove("text");
  moreBtn.classList.add("ed-hb", "plain", "icon-only");
  moreBtn.title = "More: Embed code, History, Help, Discard changes";
  const menu = more.querySelector<HTMLElement>(".rmenu")!;
  menu.addEventListener("beforetoggle", (ev) => {
    if ((ev as ToggleEvent).newState !== "open") return;
    for (const b of menu.querySelectorAll<HTMLButtonElement>("button[data-action]")) {
      const why = whys.get(b.dataset.action!)?.() ?? "";
      b.disabled = !!why;
      b.title = why || hints.get(b.dataset.action!) || "";
    }
  });

  const preview = h("button", { type: "button", className: "ed-hb ed-preview", textContent: "Preview", title: "Preview the embed, including unsaved changes", dataset: { act: "preview" }, onclick: () => o.preview() });
  for (const b of [o.undo, o.redo]) {
    b.classList.remove("ghost");
    b.classList.add("ed-hb", "plain");
  }
  const undoGroup = h("div", { className: "ed-undo", role: "group", ariaLabel: "Undo and redo" }, o.undo, o.redo);
  const acts = h("div", { className: "row ed-head-row" }, undoGroup, preview, o.save, o.decline, more);
  const el = h(
    "header",
    { className: "pv-head ed-top" },
    back,
    h("div", { className: "ed-title" }, title, subtitle),
    chip,
    who,
    h("span", { className: "ed-top-gap" }),
    o.modeSwitch ?? null,
    h("span", { className: "ed-top-gap" }),
    acts,
  );

  // Phones: Undo and Redo sit on the map (bottom right), so the bar has room for the name.
  const phone = matchMedia(PHONE_QUERY);
  const place = (): void => {
    if (phone.matches) o.undoHome.prepend(undoGroup);
    else acts.prepend(undoGroup);
  };
  place();
  phone.addEventListener("change", place);
  setDirty(false);
  return { el, back, setTitle, setDirty, setOthers, dispose: () => phone.removeEventListener("change", place) };
}
