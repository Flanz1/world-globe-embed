/**
 * The editor's "Other regions" tool: a button in the title bar's view group that opens a panel (top right of the map) to choose
 * which other regions are drawn as outlines (and used as snap targets). All are hidden until the user
 * turns them on. The panel searches, filters by category and creator, and sorts like the Regions tab
 * (the logic lives in ../region-filter.ts). Which regions are on is remembered in this browser.
 */
import { h } from "../dom.ts";
import { icon } from "./icons.ts";
import { compareBy, creatorChoices, creatorId, matchesQuery, type Filterable } from "../region-filter.ts";
import { tryStorage } from "../../shared/storage.ts";

export interface OverlayItem extends Filterable {
  /** Position in the editor's neighbour list. */
  index: number;
  categoryId: string | null;
}

/** A region's filter data plus its category, keyed by region id in `EditorOptions.neighbourMeta`. */
export type OverlayMeta = Filterable & { categoryId: string | null };

export interface OverlayCategory {
  id: string;
  /** The folder's name with the folders it sits in ("Kingdoms › Free Cities"). */
  name: string;
  /** The folder and everything inside it: choosing it lists regions in any of these. */
  within?: string[];
}

export const OVERLAY_PREF = "wge.editor.overlays";
const UNCATEGORIZED = "__none";

export function loadEnabled(): Set<string> {
  const v: unknown = tryStorage(() => JSON.parse(localStorage.getItem(OVERLAY_PREF) ?? "[]"), []);
  return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
}

function saveEnabled(ids: Set<string>): void {
  tryStorage(() => localStorage.setItem(OVERLAY_PREF, JSON.stringify([...ids])), undefined);
}

export interface OverlayFilter {
  /** The toggle button, for the toolbar. */
  button: HTMLButtonElement;
  /** The panel, for the top right of the map (shown while open). */
  panel: HTMLElement;
  /** Is the neighbour at this index drawn? */
  visible: (index: number) => boolean;
  /** Closes the panel. */
  close: () => void;
}

export function createOverlayFilter(o: { items: OverlayItem[]; categories: OverlayCategory[]; meId: number | undefined; onChange: () => void; pinned?: ReadonlySet<number>; extra?: HTMLElement }): OverlayFilter {
  // Pinned regions (a suggestion's current version) are always drawn and aren't in the list.
  const pinned = o.pinned ?? new Set<number>();
  const all = o.items;
  o = { ...o, items: all.filter((i) => !pinned.has(i.index)) };
  const enabled = loadEnabled();
  const byIndex = new Map(o.items.map((i) => [i.index, i]));
  const on = (i: OverlayItem) => enabled.has(i.id);
  const count = () => o.items.filter(on).length;

  const buttonLbl = h("span", { className: "ed-lbl" });
  const button = h("button", { type: "button", className: "ghost ed-ov-btn", title: "Choose which other maps are shown on the map (all hidden until you turn them on)", ariaExpanded: "false" }, icon("layers"), buttonLbl);
  button.dataset.act = "overlays";
  button.dataset.icon = "layers";
  const search = h("input", { type: "search", placeholder: "Search id, label or creator", ariaLabel: "Search other maps", name: "ov-search" });
  const cat = h("select", { ariaLabel: "Folder", name: "ov-category" });
  const who = h("select", { ariaLabel: "Creator", name: "ov-creator" });
  const sort = h(
    "select",
    { ariaLabel: "Sort by", name: "ov-sort" },
    h("option", { value: "id", textContent: "Sort: ID / name" }),
    h("option", { value: "updated", textContent: "Sort: recently updated" }),
    h("option", { value: "created", textContent: "Sort: recently created" }),
    h("option", { value: "creator", textContent: "Sort: creator" }),
  );
  const list = h("div", { className: "ed-ov-list" });
  const info = h("p", { className: "muted small ed-ov-info", ariaLive: "polite" });

  cat.append(h("option", { value: "", textContent: "All folders" }));
  for (const k of o.categories) cat.append(h("option", { value: k.id, textContent: k.name }));
  if (o.categories.length) cat.append(h("option", { value: UNCATEGORIZED, textContent: "Uncategorized" }));
  cat.hidden = !o.categories.length;
  who.append(h("option", { value: "", textContent: "Anyone" }), h("option", { value: "me", textContent: "Me" }));
  for (const [id, name] of creatorChoices(o.items, o.meId)) who.append(h("option", { value: String(id), textContent: name }));

  /** The regions the search and filters currently list, in sort order. */
  function listed(): OverlayItem[] {
    const q = search.value.trim().toLowerCase();
    const wid = creatorId(who.value, o.meId);
    return o.items
      .filter((i) => matchesQuery(q, i))
      .filter((i) => wid == null || i.creatorId === wid)
      .filter((i) => !cat.value || (cat.value === UNCATEGORIZED ? i.categoryId === null : (o.categories.find((k) => k.id === cat.value)?.within ?? [cat.value]).includes(i.categoryId ?? "")))
      .sort((a, b) => compareBy(sort.value, a, b));
  }

  const changed = () => {
    saveEnabled(enabled);
    o.onChange();
    renderButton();
    render();
  };
  function set(items: OverlayItem[], v: boolean): void {
    for (const i of items) {
      if (v) enabled.add(i.id);
      else enabled.delete(i.id);
    }
    changed();
  }

  function renderButton(): void {
    const n = count();
    buttonLbl.textContent = n ? `Other maps (${n})` : "Other maps";
    button.classList.toggle("active", n > 0);
  }

  function render(): void {
    // A ticked box is rebuilt with the list: the keyboard stays on it.
    const f = document.activeElement;
    const refocus = f instanceof HTMLInputElement && list.contains(f) ? f.name : "";
    const shown = listed();
    info.textContent = !o.items.length
      ? "There are no other maps on this slot."
      : `${count()} of ${o.items.length} shown on the map${shown.length !== o.items.length ? ` · ${shown.length} listed` : ""}`;
    list.replaceChildren(
      ...shown.map((i) => {
        const box = h("input", { type: "checkbox", checked: on(i), name: `ov-${i.id}`, onchange: () => set([i], box.checked) });
        const catName = o.categories.find((k) => k.id === i.categoryId)?.name;
        return h(
          "label",
          { className: "ed-ov-row", dataset: { region: i.id } },
          box,
          h("span", { className: "ed-ov-name", textContent: i.id }),
          h("span", { className: "muted small", textContent: [i.labels && i.labels !== i.id ? i.labels : "", catName ?? "", i.creator].filter(Boolean).join(" · ") }),
        );
      }),
    );
    if (o.items.length && !shown.length) list.append(h("p", { className: "muted small", textContent: "No maps match." }));
    if (refocus) list.querySelector<HTMLInputElement>(`input[name="${CSS.escape(refocus)}"]`)?.focus();
  }

  const panel = h(
    "div",
    { className: "ed-ov-panel", hidden: true, role: "dialog", ariaLabel: "Other maps shown on the map" },
    h("strong", { textContent: "Other maps" }),
    search,
    h("div", { className: "row" }, cat, who, sort),
    h(
      "div",
      { className: "row" },
      h("button", { type: "button", className: "ghost", textContent: "Show listed", title: "Turn on every map the search and filters list", dataset: { act: "overlays-show" }, onclick: () => set(listed(), true) }),
      h("button", { type: "button", className: "ghost", textContent: "Hide listed", title: "Turn off every map the search and filters list", dataset: { act: "overlays-hide" }, onclick: () => set(listed(), false) }),
      h("button", { type: "button", className: "ghost", textContent: "Hide all", dataset: { act: "overlays-hide-all" }, onclick: () => set(o.items, false) }),
    ),
    info,
    list,
    ...(o.extra ? [h("div", { className: "ed-ov-layers" }, h("strong", { className: "small", textContent: "Layers" }), o.extra)] : []),
  );
  for (const el of [search, cat, who, sort]) el.addEventListener(el === search ? "input" : "change", render);

  const toggle = (open = panel.hidden) => {
    panel.hidden = !open;
    button.ariaExpanded = String(open);
    if (open) render();
    // The layer-order bar hides while the panel is open.
    o.onChange();
  };
  button.addEventListener("click", () => toggle());
  panel.addEventListener("keydown", (e) => {
    // Typing in the panel must not trigger the editor's one-key shortcuts.
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      toggle(false);
    }
  });
  renderButton();
  return { button, panel, visible: (i) => pinned.has(i) || (!!byIndex.get(i) && on(byIndex.get(i)!)), close: () => toggle(false) };
}
