/**
 * Small dialogs for regions: embed code, rename, delete, preview, and a generic confirm.
 * Built with h()/textContent only; region names and descriptions are untrusted text.
 */
import { defaultEmbedOptions, regionEmbedCode, type EmbedOptions } from "../shared/embed.ts";
import type { EmbedTheme } from "../shared/embed-theme.ts";
import type { RegionData } from "../shared/region.ts";
import { polygonsOf } from "../shared/geo.ts";
import { DEFAULT_VIEW, type Slot } from "../shared/types.ts";
import type { RegionMessage } from "../viewer/contract.ts";
import { SITE, copyText, h, switchRow } from "./dom.ts";
import type { LegendsByMap } from "../shared/pins.ts";
import { keepPinsSent } from "./preview-pins.ts";

/** A modal <dialog> that removes itself when closed. */
export function modal(title: string, cls = ""): { dlg: HTMLDialogElement; body: HTMLDivElement; foot: HTMLDivElement; close: () => void } {
  const body = h("div", { className: "dlg-body" });
  const foot = h("div", { className: "dlg-foot" });
  const close = () => dlg.close();
  const dlg = h(
    "dialog",
    { className: `small-dlg ${cls}` },
    h("div", { className: "pv-head" }, h("h2", { textContent: title }), h("button", { type: "button", className: "ghost", textContent: "Close", onclick: close })),
    body,
    foot,
  );
  dlg.addEventListener("close", () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return { dlg, body, foot, close };
}

/** Asks for a display name: Save is only offered for a changed, non-empty-or-allowed value. `then` gets the trimmed name. */
export function nameDialog(o: { title: string; label: string; initial: string; placeholder?: string; max: number; note: string; ok?: string; allowEmpty?: boolean; then: (name: string) => void }): void {
  const m = modal(o.title, "name-dlg");
  const input = h("input", { type: "text", value: o.initial, maxLength: o.max, autocomplete: "off", placeholder: o.placeholder ?? "", name: "display-name", dataset: { role: "display-name" } });
  const go = h("button", { type: "submit", textContent: o.ok ?? "Save name", disabled: true, dataset: { action: "name-save" } });
  const check = (): void => {
    const v = input.value.trim();
    go.disabled = v === o.initial.trim() || (!v && !o.allowEmpty);
  };
  const form = h("form", { className: "dlg-body" }, h("label", {}, o.label, input), h("p", { className: "muted small", textContent: o.note }));
  input.addEventListener("input", check);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    check();
    if (go.disabled) return;
    m.close();
    o.then(input.value.trim());
  });
  go.addEventListener("click", (e) => {
    e.preventDefault();
    form.requestSubmit();
  });
  m.body.append(form);
  m.foot.append(h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: m.close }), go);
  input.focus();
  input.select();
}

export function alertBox(title: string, text: string): void {
  const m = modal(title);
  m.body.append(h("p", { textContent: text }));
  m.foot.append(h("button", { type: "button", textContent: "OK", onclick: m.close }));
}

export function confirmBox(title: string, text: string, ok: string, cancel = "Cancel", danger = false, extra?: Node | null): Promise<boolean> {
  return new Promise((resolve) => {
    const m = modal(title, danger ? "danger" : "");
    let answer = false;
    m.body.append(h("p", { textContent: text }), ...(extra ? [extra] : []));
    m.foot.append(
      h("button", { type: "button", className: "ghost", textContent: cancel, onclick: m.close }),
      h("button", { type: "button", className: danger ? "danger" : "", textContent: ok, onclick: () => ((answer = true), m.close()) }),
    );
    m.dlg.addEventListener("close", () => resolve(answer));
  });
}

/** Asks for a line of text (a note, a reason). Resolves to the text, or null when cancelled. */
export function askText(title: string, text: string, ok: string, o: { placeholder?: string; max?: number; required?: boolean } = {}): Promise<string | null> {
  return new Promise((resolve) => {
    const m = modal(title);
    let answer: string | null = null;
    const box = h("textarea", { rows: 3, maxLength: o.max ?? 160, placeholder: o.placeholder ?? "", ariaLabel: title, name: "dialog-text" });
    const go = h("button", { type: "button", textContent: ok, disabled: !!o.required, onclick: () => ((answer = box.value.trim()), m.close()) });
    box.addEventListener("input", () => void (go.disabled = !!o.required && !box.value.trim()));
    m.body.append(h("p", { textContent: text }), box);
    m.foot.append(h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: m.close }), go);
    m.dlg.addEventListener("close", () => resolve(answer));
    box.focus();
  });
}

/* ── Embed code ── */

export interface EmbedTarget {
  /** `hasParts` false: a map that only holds pins (no outline to label or dim around). */
  region: { id: string; name: string; label?: boolean; hasLegend?: boolean; hasParts?: boolean };
  slot: string;
  slotTitle: string;
}

/** The "Copy embed code" popover: options on the left, live snippet, Copy button with confirmation. */
export function openEmbedDialog(t: EmbedTarget): void {
  const o: EmbedOptions = defaultEmbedOptions(t.region);
  const m = modal(`Embed "${t.region.id}"`, "embed-dlg");
  const code = h("textarea", { className: "code", readOnly: true, rows: 5, spellcheck: false, ariaLabel: "Embed code" });
  const copied = h("span", { className: "ok small", role: "status" });
  const update = () => {
    code.value = regionEmbedCode(SITE, t.slot, t.slotTitle, t.region, o);
    copied.textContent = "";
  };
  const radio = (v: "globe" | "flat", text: string) =>
    h("label", { className: "check" }, h("input", { type: "radio", name: "embed-view", value: v, checked: o.view === v, onchange: () => ((o.view = v), update()) }), text);
  const check = (key: "label" | "dim" | "lock" | "key" | "pins", text: string) =>
    switchRow(text, h("input", { type: "checkbox", checked: !!o[key], dataset: { opt: key }, onchange: (e: Event) => ((o[key] = (e.target as HTMLInputElement).checked), update()) }));
  const height = h("input", { type: "number", min: "100", max: "2000", step: "10", value: String(o.height), ariaLabel: "Height in pixels" });
  height.addEventListener("input", () => {
    const v = Number(height.value);
    if (Number.isFinite(v) && v > 0) o.height = v;
    update();
  });
  const theme = h(
    "select",
    { ariaLabel: "Colours", onchange: () => ((o.theme = theme.value as EmbedTheme), update()) },
    h("option", { value: "auto", textContent: "Follow the page" }),
    h("option", { value: "dark", textContent: "Always dark" }),
    h("option", { value: "light", textContent: "Always light" }),
  );
  theme.value = o.theme ?? "auto";
  const accent = h("input", { type: "color", value: "#c9a94e", disabled: true, ariaLabel: "Accent colour", oninput: () => ((o.accent = accent.value), update()) });
  const ownAccent = h("input", {
    type: "checkbox",
    dataset: { opt: "accent" },
    onchange: () => {
      accent.disabled = !ownAccent.checked;
      o.accent = ownAccent.checked ? accent.value : undefined;
      update();
    },
  });
  m.body.append(
    h(
      "div",
      { className: "embed-opts" },
      h("fieldset", {}, h("legend", { textContent: "View" }), radio("globe", "Globe"), radio("flat", "Flat map")),
      h("label", {}, "Height (px)", height),
      h("label", {}, "Colours", theme),
      h("label", {}, "Accent", accent),
    ),
    h(
      "div",
      { className: "sw-list" },
      ...(t.region.hasParts === false ? [] : [check("label", "Show label"), check("dim", "Dim outside the region")]),
      check("lock", "Start locked"),
      ...(t.region.hasLegend ? [check("key", "Show legend")] : []),
      // The region's own pins (and its layers') show by themselves; this adds every other pin of the slot.
      check("pins", "Show all of the slot's pins"),
      switchRow("Own accent colour", ownAccent),
    ),
    code,
    h("p", { className: "muted small", textContent: "“Follow the page” matches the reader's light or dark setting, and the Obsidian theme's own colours once the site's publish.js sends them." }),
    h("p", { className: "muted small", textContent: "Paste this into an Obsidian note. Changing the region's id (More… → Change id…) or deleting the region breaks this embed." }),
  );
  m.foot.append(
    copied,
    h("button", {
      type: "button",
      textContent: "Copy embed code",
      className: "copy-embed",
      onclick: () => copyText(code.value, copied, code),
    }),
  );
  update();
}

/* ── Delete ── */

/** `pins`, `routes`: how many pins and routes belong to the region; they are deleted with it, in the same commit. */
export function openDelete(id: string, onDelete: () => void, extra?: Node | null, pins = 0, routes = 0): void {
  const held = [pins ? (pins === 1 ? "pin" : `${pins} pins`) : "", routes ? (routes === 1 ? "route" : `${routes} routes`) : ""].filter(Boolean).join(" and ");
  const one = pins + routes === 1;
  const m = modal("Delete region", "danger");
  const input = h("input", { type: "text", autocomplete: "off", spellcheck: false, ariaLabel: "Type the region id to confirm" });
  const btn = h("button", { type: "button", className: "danger", textContent: "Delete region", disabled: true });
  m.body.append(
    held
      ? h("p", { dataset: { role: "delete-pins" } }, "This deletes ", h("code", { textContent: id }), ` and the ${held} on it in one commit. Restoring the region from Recently deleted brings ${one ? `the ${held}` : "them"} back too.`)
      : h("p", {}, "This deletes ", h("code", { textContent: id }), " in one commit."),
    h("p", { className: "error", textContent: "Embeds that show this region will stop showing it: they fall back to the plain globe with a small “Region not found” note." }),
    ...(extra ? [extra] : []),
    h("label", {}, "Type the region's id to confirm", input),
  );
  input.addEventListener("input", () => (btn.disabled = input.value !== id));
  btn.addEventListener("click", () => {
    m.close();
    onDelete();
  });
  m.foot.append(h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: m.close }), btn);
  input.focus();
}

/* ── Preview: the region embed in the preview page, fed the region by postMessage ── */

export function previewUrl(slot: Slot, q: Record<string, string>): string {
  const p = new URLSearchParams({
    map: slot.map,
    north: String(slot.north ?? DEFAULT_VIEW.north),
    south: String(slot.south ?? DEFAULT_VIEW.south),
    pole: slot.pole ?? DEFAULT_VIEW.pole,
    shift: String(slot.shift ?? DEFAULT_VIEW.shift),
    radius: String(slot.radius ?? DEFAULT_VIEW.radius),
    ...(slot.travel?.length ? { travel: JSON.stringify(slot.travel) } : {}),
    rotate: "0",
    ...q,
  });
  return new URL(`preview/?${p}`, SITE).href;
}

/** Sends a region to a same-origin preview iframe, always with an explicit target origin. */
export function sendRegion(frame: HTMLIFrameElement, region: RegionData, centre = false, focus?: number, under?: RegionMessage["under"]): void {
  const msg: RegionMessage = { type: "wge-region", region, ...(under ? { under } : {}), ...(centre ? { centre } : {}), ...(centre && focus !== undefined && focus >= 0 ? { focus } : {}) };
  frame.contentWindow?.postMessage(msg, SITE.origin);
}

/** `pinShow` is what the embed shows by default (?pins=, see preview-pins.ts regionPinShow): the region's own pins and those of its layers that start shown. */
export function openRegionPreview(region: RegionData, slot: Slot, slotTitle: string, pinShow = "", legends?: LegendsByMap): void {
  const m = modal(`Preview: ${region.id}`, "rpreview");
  const frame = h("iframe", { title: "Region embed preview", className: "rp-frame" });
  const hasParts = polygonsOf(region.geometry).length > 0;
  const state = { view: "globe" as "globe" | "flat", label: region.label, dim: false };
  const load = () => {
    frame.src = previewUrl(slot, {
      region: region.id,
      view: state.view,
      label: state.label ? "1" : "0",
      dim: state.dim ? "1" : "0",
      lock: "1",
    });
  };
  frame.addEventListener("load", () => {
    sendRegion(frame, region);
  });
  // The pins the region's embed shows: its own and its layers'.
  const stopPins = pinShow ? keepPinsSent(frame, region.slot, () => pinShow, () => legends) : null;
  if (stopPins) m.dlg.addEventListener("close", stopPins, { once: true });
  const seg = (v: "globe" | "flat", text: string) =>
    h("button", {
      type: "button",
      className: state.view === v ? "" : "ghost",
      textContent: text,
      ariaPressed: String(state.view === v),
      dataset: { view: v },
      onclick: (e: Event) => {
        state.view = v;
        for (const b of (e.currentTarget as HTMLElement).parentElement!.querySelectorAll("button")) {
          const on = b.dataset.view === v;
          b.className = on ? "" : "ghost";
          b.setAttribute("aria-pressed", String(on));
        }
        load();
      },
    });
  const check = (key: "label" | "dim", text: string) =>
    switchRow(text, h("input", { type: "checkbox", checked: state[key], onchange: (e: Event) => ((state[key] = (e.target as HTMLInputElement).checked), load()) }));
  m.body.append(
    h("div", { className: "row" }, h("div", { className: "seg" }, seg("globe", "Globe"), seg("flat", "Flat map"))),
    ...(hasParts ? [h("div", { className: "sw-list" }, check("label", "Show label"), check("dim", "Dim outside"))] : []),
    frame,
    h("p", { className: "muted small", textContent: `Exactly what the embed shows on ${slotTitle}: it starts locked; press the padlock to move it.` }),
  );
  m.foot.append(h("button", { type: "button", textContent: "Embed code…", onclick: () => openEmbedDialog({ region: { ...region, name: region.id, hasLegend: region.legend.length > 0, hasParts }, slot: region.slot, slotTitle }) }));
  load();
}
