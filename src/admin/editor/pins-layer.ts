/**
 * The editor's pins layer: the slot's pins painted on the editor canvas, under the region's handles and badges, so a
 * region can be drawn with its places in view. The open map's own pins (those whose `region` is this region) are always
 * drawn at full strength; the slot's other pins are a dimmed backdrop behind a "Show other pins" switch in the "Other
 * regions" panel, remembered in this browser. Hovering a pin shows its name and kind; pins can be placed, edited, or
 * dragged here with the Pin tool.
 */
import { h, switchRow } from "../dom.ts";
import { PIN_ICON_PATHS, inkFor } from "../../shared/pin-icons.ts";
import { kindInfo, pinColor, type PinFeature } from "../../shared/pins.ts";
import type { PinStyleDefaults } from "../../shared/region.ts";
import { tryStorage } from "../../shared/storage.ts";

export const PINS_PREF = "wge.editor.pins";
const R = 11;
/** How strongly other maps' pins are drawn: a backdrop, still readable and clickable. */
const OTHER_ALPHA = 0.45;

const load = (): boolean => tryStorage(() => localStorage.getItem(PINS_PREF) === "1", false);
const save = (on: boolean): void => tryStorage(() => localStorage.setItem(PINS_PREF, on ? "1" : "0"), undefined);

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
  /** Draws pin-caption leader lines (strictly below pin icons, no white anchor dot). */
  drawLeaders: (g: CanvasRenderingContext2D, offs: number[], style?: PinStyleDefaults) => void;
  /** Paints the markers (call before the region's handles); `offs` are the world-copy offsets in degrees. */
  draw: (g: CanvasRenderingContext2D, offs: number[], style?: PinStyleDefaults) => void;
  /** Draws always-visible pin captions (strictly above pin icons). */
  drawCaptions: (g: CanvasRenderingContext2D, offs: number[], style?: PinStyleDefaults) => void;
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
  row.title = "Show other maps' pins on this slot, dimmed. To edit one, open its map.";

  let ready = false;
  function refresh(): void {
    shown = o.pins();
    const others = shown.filter((p) => !o.own(p)).length;
    box.disabled = !others;
    info.textContent = others ? ` (${others})` : " (none on this slot)";
    if (ready) o.changed();
  }

  function radiusFor(p: PinFeature, allPts: { p: PinFeature; x: number; y: number }[], x: number, y: number, style?: PinStyleDefaults): number {
    const sc = p.properties.scale ?? style?.scale ?? 1;
    const dyn = p.properties.dynamic ?? style?.dynamic ?? false;
    let r = R * sc;
    if (dyn && allPts.length > 1) {
      let nearest = Infinity;
      for (const other of allPts) {
        if (other.p === p) continue;
        const d = Math.hypot(other.x - x, other.y - y);
        if (d < nearest) nearest = d;
      }
      if (nearest < r * 2.5) r = Math.max(5.5, Math.min(r, nearest * 0.41));
    }
    return Math.max(5.5, Math.min(18, r));
  }

  function drawLeaders(g: CanvasRenderingContext2D, offs: number[], style?: PinStyleDefaults): void {
    const pins = list();
    if (!pins.length) return;
    g.save();
    for (const p of pins) {
      const showCap = p.properties.labelAlways === true || style?.showLabels === true;
      if (!showCap || !p.properties.labelAt) continue;
      const [lon, lat] = p.geometry.coordinates;
      const [llon, llat] = p.properties.labelAt;
      const py = o.sy(lat);
      const ly = o.sy(llat);
      g.globalAlpha = p === draftPin || o.own(p) ? 1 : OTHER_ALPHA;
      g.strokeStyle = "rgba(25, 20, 16, 0.85)";
      g.lineWidth = 1.4;
      g.lineCap = "round";
      for (const off of offs) {
        const px = o.sx(lon + off);
        const lx = o.sx(llon + off);
        if (Math.hypot(lx - px, ly - py) <= R + 4) continue;
        g.beginPath();
        g.moveTo(px, py);
        g.lineTo(lx, ly);
        g.stroke();
      }
    }
    g.restore();
  }

  function draw(g: CanvasRenderingContext2D, offs: number[], style?: PinStyleDefaults): void {
    const pins = list();
    if (!pins.length) return;
    const basePts = pins.map((p) => ({ p, x: o.sx(p.geometry.coordinates[0]), y: o.sy(p.geometry.coordinates[1]) }));
    g.save();
    for (const p of pins) {
      g.globalAlpha = p === draftPin || o.own(p) ? 1 : OTHER_ALPHA;
      const bg = pinColor(p.properties);
      const contrast = (p.properties.badge ?? style?.badge ?? "classic") === "contrast";
      const [lon, lat] = p.geometry.coordinates;
      const y = o.sy(lat);
      const r = radiusFor(p, basePts, o.sx(lon), y, style);
      const iconScale = (r * 1.28) / 24;
      for (const off of offs) {
        const x = o.sx(lon + off);
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.fillStyle = contrast ? "#f9f6ef" : bg;
        g.fill();
        g.lineWidth = Math.max(1.2, Math.min(2.2, r * 0.17));
        g.strokeStyle = contrast ? "#1b1713" : "rgba(255,255,255,.92)";
        g.stroke();
        if (p === draftPin) {
          g.beginPath();
          g.arc(x, y, r + 4, 0, Math.PI * 2);
          g.lineWidth = 2;
          g.strokeStyle = "#ffd400";
          g.stroke();
        }
        g.save();
        g.translate(x - 12 * iconScale, y - 12 * iconScale);
        g.scale(iconScale, iconScale);
        g.strokeStyle = contrast ? "#1b1713" : inkFor(bg);
        g.lineWidth = 2;
        g.lineCap = "round";
        g.lineJoin = "round";
        for (const d of iconPaths(p.properties.kind)) g.stroke(d);
        g.restore();
      }
    }
    g.restore();
  }

  function drawCaptions(g: CanvasRenderingContext2D, offs: number[], style?: PinStyleDefaults): void {
    const pins = list();
    if (!pins.length) return;
    g.save();
    g.font = "600 11px system-ui, sans-serif";
    g.textBaseline = "middle";
    for (const p of pins) {
      const showCap = p.properties.labelAlways === true || style?.showLabels === true;
      if (!showCap || !p.properties.name.trim()) continue;
      const text = p.properties.dateLabel ? `${p.properties.name} · ${p.properties.dateLabel}` : p.properties.name;
      const st = p.properties.labelStyle ?? "dark";
      const tw = g.measureText(text).width;
      const bw = tw + (st === "plain" ? 6 : 12);
      const bh = 18;
      const [lon, lat] = p.geometry.coordinates;
      const la = p.properties.labelAt;
      g.globalAlpha = p === draftPin || o.own(p) ? 1 : OTHER_ALPHA;
      for (const off of offs) {
        const cx = la ? o.sx(la[0] + off) : o.sx(lon + off) + R + 5 + bw / 2;
        const cy = la ? o.sy(la[1]) : o.sy(lat);
        const x0 = cx - bw / 2;
        const y0 = cy - bh / 2;
        g.textAlign = "center";
        if (st === "dark") {
          g.fillStyle = "rgba(25, 23, 36, 0.88)";
          g.beginPath();
          g.roundRect(x0, y0, bw, bh, 4);
          g.fill();
          g.fillStyle = "#ece2d0";
          g.fillText(text, cx, cy);
        } else if (st === "light") {
          g.fillStyle = "rgba(246, 241, 231, 0.94)";
          g.beginPath();
          g.roundRect(x0, y0, bw, bh, 4);
          g.fill();
          g.strokeStyle = "rgba(31, 26, 21, 0.24)";
          g.lineWidth = 1;
          g.stroke();
          g.fillStyle = "#1f1a15";
          g.fillText(text, cx, cy);
        } else {
          g.lineWidth = 2.8;
          g.strokeStyle = "rgba(20, 18, 14, 0.85)";
          g.strokeText(text, cx, cy);
          g.fillStyle = "#faf5eb";
          g.fillText(text, cx, cy);
        }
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
    drawLeaders,
    draw,
    drawCaptions,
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
