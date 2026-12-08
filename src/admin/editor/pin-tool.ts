/**
 * The region editor's Pin tool: a toggle in the toolbar. While it is on, click the map to drop a pin, click a pin to
 * edit it, drag a pin to move it, drag empty map to pan. A small popover (a bottom sheet on phones) holds the pin's
 * form: name, kind, colour, description, link and the years it exists (From / Until, for a slot with a timeline). A pin always belongs to the open map (moving one to another map is
 * the Pins list's "Move to another map…"). Pins save on their own, one commit each (../pins.ts); they are not part of
 * the region's Save or its undo history. A map that has never been saved has no id yet, so pins can't be placed on it.
 */
import { h, switchRow } from "../dom.ts";
import { applyDates, datesFields } from "../dates.ts";
import type { Calendar } from "../../shared/timeline.ts";
import { hex6 } from "../../shared/combine.ts";
import { round, wrapLonHalfOpen } from "../../shared/geo.ts";
import { pinIcon } from "../../shared/pin-icons.ts";
import { PIN_DESCRIPTION_MAX, PIN_KINDS, PIN_NAME_MAX, isPinKind, kindInfo, type PinFeature, type PinKind } from "../../shared/pins.ts";
import { confirmBox } from "../region-dialogs.ts";
import { canDelete, canEdit, can } from "../session.ts";
import { deletePinById, savePinFrom } from "../pins.ts";
import type { PinsLayer } from "./pins-layer.ts";

export interface PinToolOptions {
  canvas: HTMLCanvasElement;
  pins: PinsLayer;
  slot: string;
  /** The slot's timeline, when it has one: its calendar writes the dates typed in the form. */
  calendar?: Calendar | null;
  /** The slot's map id (saved in each pin). */
  mapId: string;
  /** The open map (region) new pins belong to, or why pins can't be placed on it yet (it was never saved). */
  home: () => { id: string; name: string } | { why: string };
  /** Shows why a pin can't be placed (the editor's message line). */
  refuse: (why: string) => void;
  /** A pin was saved or deleted from here. */
  onSaved?: () => void;
  /** Canvas CSS pixels of a pointer event. */
  local: (e: PointerEvent) => { x: number; y: number };
  /** Longitude and latitude at canvas CSS pixels. */
  lonLat: (x: number, y: number) => [number, number];
  /** Canvas CSS pixels of a longitude and latitude. */
  toScreen: (lon: number, lat: number) => [number, number];
  /** The canvas's CSS size. */
  /** vw: the width left visible beside the floating inspector; popovers keep inside it when they fit. */
  size: () => { w: number; h: number; vw?: number };
  offsets: () => number[];
  view: { get: () => { cx: number; cy: number; k: number }; pan: (dxPx: number, dyPx: number) => void; zoom: (factor: number, x: number, y: number) => void };
  /** Optional async gate before turning the pin tool on (e.g. closing an active comment draft). */
  beforeOn?: () => Promise<boolean>;
  /** The pin tool turned on or off (the editor drops other tools' half-finished work). */
  onToggle: (on: boolean) => void;
}

export interface PinTool {
  button: HTMLButtonElement;
  popover: HTMLElement;
  active: () => boolean;
  toggle: (on?: boolean) => Promise<boolean>;
  /** Resolves true when it is fine to carry on (no pin form with unsaved changes, or the person discarded it). */
  okToLeave: () => Promise<boolean>;
  /** Closes the popover, or leaves the tool when none is open. Returns true if the tool was on. */
  escape: () => boolean;
  /** Puts the popover beside its pin (call after the view changed). */
  reposition: () => void;
  /** Turns the tool on and opens a saved pin's form (the Pins list in the side panel). */
  edit: (f: PinFeature) => Promise<void>;
}

/** The kind of the last pin, so placing several in a row doesn't mean choosing it each time. */
let lastKind: PinKind = "city";

export function createPinTool(o: PinToolOptions): PinTool {
  let on = false;
  let draft: PinFeature | null = null;
  let isNew = false;
  let snapshot = "";
  let busy = false;
  let coordEl: HTMLElement | null = null;
  let saveBtn: HTMLButtonElement | null = null;
  /** Whether the open form's years don't make sense yet (Save stays off until they do). */
  let datesBad = (): boolean => false;

  const coordText = (f: PinFeature, ok: boolean): string =>
    `${f.geometry.coordinates[1].toFixed(2)}° lat, ${f.geometry.coordinates[0].toFixed(2)}° lon${ok ? " · drag the pin to move it" : ""}`;

  const button = h("button", { type: "button", className: "ghost", textContent: "Pin", title: "Pin (I): click the map to place a pin, click a pin to edit it, drag a pin to move it, drag the map to pan", ariaPressed: "false", dataset: { act: "pin-tool" } });
  const popover = h("div", { className: "ed-pin-pop", hidden: true, role: "dialog", ariaLabel: "Pin" });
  for (const t of ["pointerdown", "pointerup", "mousedown", "wheel", "dblclick", "contextmenu"] as const) popover.addEventListener(t, (e) => e.stopPropagation());

  const state = (f: PinFeature) => JSON.stringify([f.properties, f.geometry.coordinates]);
  const dirty = (): boolean => !!draft && state(draft) !== snapshot;

  async function okToLeave(): Promise<boolean> {
    if (!dirty()) return true;
    const keep = !(await confirmBox("Unsaved pin", "The pin you are editing has changes that aren't saved. Discard them?", "Discard pin", "Keep editing", true));
    if (keep) return false;
    closePopover();
    return true;
  }

  function closePopover(): void {
    if (popover.contains(document.activeElement)) o.canvas.focus();
    draft = null;
    coordEl = null;
    saveBtn = null;
    datesBad = () => false;
    popover.hidden = true;
    popover.replaceChildren();
    o.pins.setDraft(null);
  }

  /** Opens the form for a saved pin, or for a new one at `at`. */
  async function open(f: PinFeature | null, at?: [number, number]): Promise<void> {
    if (draft && draft.id === f?.id && !isNew && f) return;
    if (!(await okToLeave())) return;
    const home = o.home();
    if (!f && "why" in home) return o.refuse(home.why);
    isNew = !f;
    draft = f
      ? structuredClone(f)
      : { $schema: "../../schema/pin.schema.json", type: "Feature", id: "", properties: { slot: o.slot, map: o.mapId, name: "", kind: lastKind, region: "id" in home ? home.id : "" }, geometry: { type: "Point", coordinates: at! } };
    snapshot = state(draft);
    o.pins.setDraft(draft);
    render();
    popover.hidden = false;
    reposition();
    (popover.querySelector("input[type=text]") as HTMLInputElement | null)?.focus();
  }

  /** Beside the pin (right of it, or left when that doesn't fit), never over it; on phones CSS makes it a bottom sheet. */
  function reposition(): void {
    if (!draft || popover.hidden) return;
    if (window.matchMedia("(max-width: 600px)").matches) {
      popover.style.left = popover.style.top = "";
      return;
    }
    const { h: hh } = o.size();
    const [lon, lat] = draft.geometry.coordinates;
    const [px, py] = o.toScreen(lon, lat);
    const pw = popover.offsetWidth;
    const ph = popover.offsetHeight;
    const w = popoverWidth(o.size(), pw);
    const gap = 22;
    let x = px + gap;
    if (x + pw > w - 8) x = px - gap - pw;
    x = Math.max(8, Math.min(w - pw - 8, x));
    const y = Math.max(8, Math.min(hh - ph - 8, py - ph / 2));
    popover.style.left = `${Math.round(x)}px`;
    popover.style.top = `${Math.round(y)}px`;
  }

  function render(): void {
    const f = draft;
    if (!f) return;
    const p = f.properties;
    const ok = isNew ? can("regions") : canEdit(f);
    const name = h("input", { type: "text", maxLength: PIN_NAME_MAX, value: p.name, disabled: !ok, autocomplete: "off", ariaLabel: "Name", name: "pin-name" });
    const kindLabel = h("span", { className: "small", textContent: `Kind: ${kindInfo(p.kind).label}` });
    const kinds = h(
      "div",
      { className: "ed-pin-kinds", role: "radiogroup", ariaLabel: "Kind (decides the icon)" },
      ...PIN_KINDS.map((k) => {
        const b = h("button", { type: "button", className: "ghost tiny ed-kind", role: "radio", ariaChecked: String(k.id === p.kind), tabIndex: k.id === p.kind ? 0 : -1, disabled: !ok, dataset: { kind: k.id }, title: k.label, ariaLabel: k.label }, pinIcon(k.id, 20));
        b.style.setProperty("--kind", k.color);
        b.addEventListener("click", () => {
          p.kind = k.id;
          kindLabel.textContent = `Kind: ${k.label}`;
          for (const c of kinds.querySelectorAll<HTMLElement>("[data-kind]")) {
            c.setAttribute("aria-checked", String(c.dataset.kind === k.id));
            c.tabIndex = c.dataset.kind === k.id ? 0 : -1;
          }
          sync();
        });
        b.addEventListener("keydown", (e) => {
          const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
          if (!step) return;
          e.preventDefault();
          const all = [...kinds.querySelectorAll<HTMLButtonElement>("[data-kind]")];
          const next = all[(all.indexOf(b) + step + all.length) % all.length];
          next.click();
          next.focus();
        });
        return b;
      }),
    );
    const useColor = h("input", { type: "checkbox", checked: !!p.color, disabled: !ok, name: "pin-use-color", ariaLabel: "Use a custom colour" });
    // The colour input only takes #rrggbb: a saved #rgb is shown as its long form (the same colour).
    const color = h("input", { type: "color", value: p.color && /^#([0-9a-f]{3}){1,2}$/i.test(p.color) ? hex6(p.color) : kindInfo(p.kind).color, disabled: !ok || !p.color, name: "pin-color", ariaLabel: "Colour" });
    const desc = h("textarea", { rows: 2, maxLength: PIN_DESCRIPTION_MAX, value: p.description ?? "", disabled: !ok, ariaLabel: "Description", name: "pin-description" });
    const link = h("input", { type: "url", value: p.link ?? "", disabled: !ok, placeholder: "https://… (the place's note)", autocomplete: "off", ariaLabel: "Link", name: "pin-link" });
    const err = h("p", { className: "error small", role: "alert" });
    // The years the pin exists (src/admin/dates.ts); only applied while they make sense.
    const dates = datesFields(p, { disabled: !ok, onInput: () => sync(), what: "the place", calendar: o.calendar });
    const save = h("button", { type: "submit", textContent: "Save pin", dataset: { act: "pin-save" } });
    const del = h("button", { type: "button", className: "ghost danger", textContent: "Delete pin", dataset: { act: "pin-delete" } });
    const sync = () => {
      p.name = name.value;
      color.disabled = !ok || !useColor.checked;
      // Unchanged, a saved colour keeps its own spelling (#rgb stays #rgb).
      if (useColor.checked) {
        if (!p.color || hex6(p.color) !== hex6(color.value)) p.color = color.value;
      } else delete p.color;
      const d = desc.value.trim();
      if (d) p.description = d;
      else delete p.description;
      const l = link.value.trim();
      if (l) p.link = l;
      else delete p.link;
      if (!dates.problem()) applyDates(p, dates.read());
      err.textContent = "";
      save.disabled = !dirty() || !!dates.problem();
      o.pins.setDraft(f);
    };
    for (const c of [name, desc, link, useColor, color]) c.addEventListener("input", sync);
    const cancel = h("button", { type: "button", className: "ghost", textContent: "Cancel", dataset: { act: "pin-close" } });
    const coords = h("p", { className: "muted small", textContent: coordText(f, ok) });
    coordEl = coords;
    saveBtn = save;
    datesBad = () => !!dates.problem();
    const form = h(
      "form",
      { className: "ed-pin-form" },
      h("div", { className: "ed-pin-head" }, h("strong", { textContent: isNew ? "New pin" : "Pin" })),
      h(
        "div",
        { className: "ed-pin-body" },
        h("label", {}, "Name", name),
        h("div", { className: "ed-pin-kindfield" }, kindLabel, kinds),
        h("div", { className: "ed-pin-color" }, switchRow("Custom colour", useColor), color),
        h("label", {}, `Description (optional)`, desc),
        h("label", {}, "Link to the note (optional)", link),
        dates.el,
        coords,
        err,
        ok ? null : h("p", { className: "muted small", textContent: "You can look at this pin, but only the person who placed it (or someone allowed to edit others' maps) can change it." }),
      ),
      h("div", { className: "ed-pin-foot" }, !isNew && canDelete(f) ? del : null, h("span", { className: "grow" }), cancel, ok ? save : null),
    );
    save.disabled = !dirty();
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (dates.problem()) return void (err.textContent = dates.problem());
      void commit(err);
    });
    cancel.addEventListener("click", () => void okToLeave().then((go) => go && closePopover()));
    del.addEventListener("click", () => void remove(err));
    form.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        void okToLeave().then((go) => go && closePopover());
      }
    });
    popover.replaceChildren(form);
    reposition();
  }

  // A commit takes seconds: by the time it lands the person may have closed this pin, opened another or placed a new one.
  // Only the pin that was saved (or deleted) closes, and only if it is still the one open.
  async function commit(err: HTMLElement): Promise<void> {
    if (!draft || busy) return;
    busy = true;
    const f = draft;
    // No edits while it saves: the popover closes on success and would drop them.
    popover.inert = true;
    let why: string | null;
    try {
      why = await savePinFrom(f, isNew);
    } finally {
      busy = false;
      popover.inert = false;
    }
    if (why) {
      if (draft === f) err.textContent = why;
      return;
    }
    lastKind = isPinKind(f.properties.kind) ? f.properties.kind : lastKind;
    if (draft === f) closePopover();
    o.pins.refresh();
    o.onSaved?.();
  }

  async function remove(err: HTMLElement): Promise<void> {
    if (!draft || isNew || busy) return;
    const f = draft;
    if (!(await confirmBox("Delete pin", `Delete “${f.properties.name}”? Embeds that show pins stop showing it once the site has rebuilt.`, "Delete pin", "Cancel", true))) return;
    // Closed, switched or already saving while the question was open.
    if (draft !== f || busy) return;
    busy = true;
    let why: string | null;
    try {
      why = await deletePinById(f.id);
    } finally {
      busy = false;
    }
    if (why) {
      if (draft === f) err.textContent = why;
      return;
    }
    if (draft === f) closePopover();
    o.pins.refresh();
    o.onSaved?.();
  }

  /* ── The map ── */
  type Gesture = { kind: "pin"; id: string; x: number; y: number; moved: boolean; editable: boolean } | { kind: "map"; x: number; y: number; moved: boolean } | { kind: "pinch"; d: number; mx: number; my: number } | null;
  let gesture: Gesture = null;
  /** Fingers (and the mouse) currently down, so two fingers can pinch-zoom while the tool is on. */
  const pts = new Map<number, { x: number; y: number }>();
  const mine = (e: Event) => {
    if (!on) return false;
    e.stopImmediatePropagation();
    return true;
  };
  o.canvas.addEventListener(
    "pointerdown",
    (e) => {
      if (!mine(e) || e.button !== 0) return;
      o.canvas.focus();
      try {
        o.canvas.setPointerCapture(e.pointerId);
      } catch {
        /* not an active pointer: carry on */
      }
      const { x, y } = o.local(e);
      pts.set(e.pointerId, { x, y });
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        gesture = { kind: "pinch", d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
        return;
      }
      if (pts.size > 2) return;
      const hit = o.pins.pinAt(x, y, o.offsets());
      if (hit) {
        if (hit !== draft && dirty()) {
          gesture = null;
          void open(hit);
          return;
        }
        const editable = !(busy && hit === draft) && (hit === draft ? (isNew ? can("regions") : canEdit(hit)) : canEdit(hit));
        gesture = { kind: "pin", id: hit.id, x, y, moved: false, editable };
        if (hit !== draft) void open(hit);
      } else gesture = { kind: "map", x, y, moved: false };
    },
    true,
  );
  o.canvas.addEventListener(
    "pointermove",
    (e) => {
      if (!on) return;
      if (!gesture) return; // hover tooltips etc. carry on as usual
      e.stopImmediatePropagation();
      const { x, y } = o.local(e);
      const pt = pts.get(e.pointerId);
      if (pt) {
        pt.x = x;
        pt.y = y;
      }
      if (gesture.kind === "pinch") {
        if (pts.size !== 2) return;
        const [a, b] = [...pts.values()];
        const d = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        o.view.pan(mx - gesture.mx, my - gesture.my);
        o.view.zoom(d / gesture.d, mx, my);
        gesture = { kind: "pinch", d, mx, my };
        return;
      }
      if (!gesture.moved && Math.hypot(x - gesture.x, y - gesture.y) < 4) return;
      gesture.moved = true;
      if (gesture.kind === "pin") {
        if (!gesture.editable || !draft || draft.id !== gesture.id) return;
        let [lon, lat] = o.lonLat(x, y);
        lon = wrapLonHalfOpen(lon);
        lat = Math.max(-90, Math.min(90, lat));
        draft.geometry.coordinates = [round(lon), round(lat)];
        o.pins.setDraft(draft);
        if (coordEl) coordEl.textContent = coordText(draft, true);
        if (saveBtn) saveBtn.disabled = !dirty() || datesBad();
      } else {
        o.view.pan(x - gesture.x, y - gesture.y);
        gesture.x = x;
        gesture.y = y;
      }
    },
    true,
  );
  const up = (e: PointerEvent) => {
    // Forgotten even when the tool went off while it was down: a stale entry would make the next single tap a pinch.
    pts.delete(e.pointerId);
    if (!mine(e)) return;
    const g = gesture;
    if (g?.kind === "pinch") {
      if (pts.size < 2) {
        const rest = [...pts.values()][0];
        gesture = rest ? { kind: "map", x: rest.x, y: rest.y, moved: true } : null;
      }
      return;
    }
    gesture = null;
    if (g?.kind === "pin" && g.moved && draft && draft.id === g.id) reposition();
    if (g?.kind === "map" && !g.moved && e.type === "pointerup" && can("regions")) {
      const home = o.home();
      if ("why" in home) return o.refuse(home.why);
      let [lon, lat] = o.lonLat(g.x, g.y);
      lon = wrapLonHalfOpen(lon);
      lat = Math.max(-90, Math.min(90, lat));
      void open(null, [round(lon), round(lat)]);
    }
  };
  o.canvas.addEventListener("pointerup", up, true);
  o.canvas.addEventListener("pointercancel", up, true);
  o.canvas.addEventListener("dblclick", (e) => void mine(e), true);

  async function toggle(v = !on): Promise<boolean> {
    if (v === on) return true;
    if (v && o.beforeOn && !(await o.beforeOn())) return false;
    if (!v && dirty() && !(await okToLeave())) return false;
    if (v === on) return true;
    on = v;
    pts.clear();
    gesture = null;
    button.setAttribute("aria-pressed", String(on));
    o.pins.force(on);
    o.canvas.style.cursor = on ? "crosshair" : "";
    if (!on) closePopover();
    o.onToggle(on);
    return true;
  }
  button.addEventListener("click", () => void toggle());

  return {
    button,
    popover,
    active: () => on,
    toggle,
    okToLeave,
    reposition,
    edit: async (f) => {
      if (!(await toggle(true))) return;
      await open(f);
    },
    escape: () => {
      if (!on) return false;
      if (draft) void okToLeave().then((go) => go && closePopover());
      else void toggle(false);
      return true;
    },
  };
}

/** The width a popover keeps inside: beside the floating inspector when it fits there, else the whole canvas. */
function popoverWidth(s: { w: number; vw?: number }, pw: number): number {
  return s.vw && s.vw >= pw + 16 ? s.vw : s.w;
}
