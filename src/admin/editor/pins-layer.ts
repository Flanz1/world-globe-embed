/**
 * The editor's pins layer: the slot's pins painted on the editor canvas, under the region's handles and badges, so a
 * region can be drawn with its places in view. The open map's own pins (those whose `region` is this region) are always
 * drawn at full strength; the slot's other pins are a dimmed backdrop behind a "Show other pins" switch in the "Other
 * regions" panel, remembered in this browser. Hovering a pin shows its name and kind; pins can be placed, edited, or
 * dragged here with the Pin tool (or changed in the Pins tab).
 */
import { h, switchRow } from "../dom.ts";
import { PIN_ICON_PATHS, inkFor } from "../../shared/pin-icons.ts";
import { kindInfo, pinColor, type PinFeature } from "../../shared/pins.ts";

export const PINS_PREF = "wge.editor.pins";
const R = 11;
/** How strongly other maps' pins are drawn: a backdrop, still readable and clickable. */
const OTHER_ALPHA = 0.45;

const load = (): boolean => {
  try {
    return localStorage.getItem(PINS_PREF) === "1";
  } catch {
    return false;
  }
};
const save = (on: boolean): void => {
  try {
    localStorage.setItem(PINS_PREF, on ? "1" : "0");
  } catch {
    /* not remembered: fine */
  }
};

const paths = new Map<string, Path2D[]>();
const iconPaths = (kind: PinFeature["properties"]["kind"]): Path2D[] => {
  let p = paths.get(kind);
  if (!p) paths.set(kind, (p = PIN_ICON_PATHS[kind].map((d) => new Path2D(d))));
  return p;
};

export interface PinsLayer {
  /** The "Show pins" row, for the Other regions panel. */
  row: HTMLElement;
  /** The hover tooltip, for the map area. */
  tip: HTMLElement;
  on: () => boolean;
  /** Paints the markers (call before the region's handles); `offs` are the world-copy offsets in degrees. */
  draw: (g: CanvasRenderingContext2D, offs: number[]) => void;
  /** Shows the tooltip for the pin under the pointer (canvas CSS pixels), or hides it. */
  hover: (x: number, y: number, offs: number[]) => void;
  /** Re-reads the pins (and redraws). */
  refresh: () => void;
  /** Shows `draft` (a pin being placed or edited) instead of its saved copy, with a ring on it; null clears it. */
  setDraft: (draft: PinFeature | null) => void;
  /** The pin whose marker is under (x, y) in canvas CSS pixels, if any. */
  pinAt: (x: number, y: number, offs: number[]) => PinFeature | null;
  /** Shows the pins whether or not the switch is on (the Pin tool needs them), or goes back to the switch. */
  force: (on: boolean) => void;
  /** Whether the pin belongs to the open map (drawn at full strength, always shown). */
  isOwn: (p: PinFeature) => boolean;
}

export function createPinsLayer(o: { pins: () => PinFeature[]; sx: (lon: number) => number; sy: (lat: number) => number; changed: () => void; own: (p: PinFeature) => boolean }): PinsLayer {
  let on = load();
  let forced = false;
  let draftPin: PinFeature | null = null;
  let shown: PinFeature[] = [];
  const othersVisible = () => on || forced;
  /** Whether a pin is drawn now: the open map's own always (and the pin being edited), the others with the switch or the Pin tool. */
  const drawn = (p: PinFeature) => p === draftPin || o.own(p) || othersVisible();
  /** The pins to paint, others first (under), then the map's own, then the draft: the saved ones, with the draft in place of its saved copy (or added when it is new). */
  const list = (): PinFeature[] => {
    const rest = draftPin ? shown.filter((p) => p.id !== draftPin!.id || !draftPin!.id) : shown;
    return [...rest.filter((p) => !o.own(p)), ...rest.filter((p) => o.own(p)), ...(draftPin ? [draftPin] : [])].filter(drawn);
  };
  const tip = h("div", { className: "ed-pin-tip", hidden: true });
  const box = h("input", { type: "checkbox", checked: on, name: "ed-pins-show" });
  const info = h("span", { className: "muted small" });
  const row = switchRow(h("span", {}, "Show other pins", info), box, { className: "ed-ov-pins" });
  row.title = "Show the pins of this slot's other maps, dimmed, on the editor map (this map's own pins always show; use the Pin tool or the Pins tab to edit them)";

  let ready = false;
  function refresh(): void {
    shown = o.pins();
    const others = shown.filter((p) => !o.own(p)).length;
    box.disabled = !others;
    info.textContent = others ? ` (${others})` : " (none on this slot)";
    if (ready) o.changed();
  }

  function draw(g: CanvasRenderingContext2D, offs: number[]): void {
    const pins = list();
    if (!pins.length) return;
    g.save();
    for (const p of pins) {
      g.globalAlpha = p === draftPin || o.own(p) ? 1 : OTHER_ALPHA;
      const bg = pinColor(p.properties);
      const [lon, lat] = p.geometry.coordinates;
      const y = o.sy(lat);
      for (const off of offs) {
        const x = o.sx(lon + off);
        g.beginPath();
        g.arc(x, y, R, 0, Math.PI * 2);
        g.fillStyle = bg;
        g.fill();
        g.lineWidth = 2;
        g.strokeStyle = "rgba(255,255,255,.92)";
        g.stroke();
        if (p === draftPin) {
          g.beginPath();
          g.arc(x, y, R + 4, 0, Math.PI * 2);
          g.lineWidth = 2;
          g.strokeStyle = "#ffd400";
          g.stroke();
        }
        g.save();
        g.translate(x - 7, y - 7);
        g.scale(14 / 24, 14 / 24);
        g.strokeStyle = inkFor(bg);
        g.lineWidth = 2;
        g.lineCap = "round";
        g.lineJoin = "round";
        for (const d of iconPaths(p.properties.kind)) g.stroke(d);
        g.restore();
      }
    }
    g.restore();
  }

  function pinAt(x: number, y: number, offs: number[]): PinFeature | null {
    let hit: PinFeature | null = null;
    for (const p of list())
        for (const off of offs) if (Math.hypot(o.sx(p.geometry.coordinates[0] + off) - x, o.sy(p.geometry.coordinates[1]) - y) <= R + 2) hit = p;
    return hit;
  }

  function hover(x: number, y: number, offs: number[]): void {
    const hit = pinAt(x, y, offs);
    if (!hit) {
      tip.hidden = true;
      return;
    }
    tip.textContent = `${hit.properties.name || "(unnamed)"} · ${kindInfo(hit.properties.kind).label}${hit === draftPin || o.own(hit) ? "" : " · not on this map"}`;
    tip.hidden = false;
    tip.style.left = `${Math.round(x + 14)}px`;
    tip.style.top = `${Math.round(y + 14)}px`;
  }

  box.addEventListener("change", () => {
    on = box.checked;
    save(on);
    if (!on) tip.hidden = true;
    o.changed();
  });
  refresh();
  ready = true;
  return {
    row,
    tip,
    on: othersVisible,
    draw,
    hover,
    refresh,
    pinAt,
    setDraft: (d) => {
      draftPin = d;
      o.changed();
    },
    force: (v) => {
      forced = v;
      o.changed();
    },
    isOwn: (p) => o.own(p),
  };
}
