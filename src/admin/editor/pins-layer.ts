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

function m3PinTokens() {
  const cs = typeof getComputedStyle === "function" && typeof document !== "undefined" ? getComputedStyle(document.documentElement) : null;
  const get = (k: string, fb: string) => cs?.getPropertyValue(k).trim() || fb;
  return {
    surf: get("--md-sys-color-surface-container-high", "#2a2738"),
    onSurf: get("--md-sys-color-on-surface", "#e9e0e5"),
    outline: get("--md-sys-color-outline-variant", "rgba(255,255,255,0.2)"),
    invSurf: get("--md-sys-color-inverse-surface", "#ece2e8"),
    invOnSurf: get("--md-sys-color-inverse-on-surface", "#221e28"),
    primary: get("--md-sys-color-primary", "#ffb3ae"),
  };
}

const paths = new Map<string, Path2D[]>();
const iconPaths = (kind: PinFeature["properties"]["kind"]): Path2D[] => {
  let p = paths.get(kind);
  if (!p) paths.set(kind, (p = PIN_ICON_PATHS[kind].map((d) => new Path2D(d))));
  return p;
};

export interface CaptionHit {
  pin: PinFeature;
  cx: number;
  cy: number;
}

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
  drawCaptions: (g: CanvasRenderingContext2D, offs: number[], style?: PinStyleDefaults, selectedPinId?: string | null) => void;
  /** Shows the tooltip for the pin under the pointer (canvas CSS pixels), or hides it. */
  hover: (x: number, y: number, offs: number[]) => void;
  /** Re-reads the pins (and redraws). */
  refresh: () => void;
  /** Shows `draft` (a pin being placed or edited) instead of its saved copy, with a ring on it; null clears it. */
  setDraft: (draft: PinFeature | null) => void;
  /** The pin whose marker is under (x, y) in canvas CSS pixels, if any. */
  pinAt: (x: number, y: number, offs: number[]) => PinFeature | null;
  /** The pin whose always-visible caption pill is under (x, y) in canvas CSS pixels, if any. */
  captionAt: (x: number, y: number) => PinFeature | null;
  /** The pin and pill centre of the always-visible caption under (x, y) in canvas CSS pixels, if any. */
  captionHitAt: (x: number, y: number) => CaptionHit | null;
  /** Finds a pin on this slot by id (preferring the live draft when active). */
  findById: (id: string) => PinFeature | null;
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
  let captionHits: { pin: PinFeature; x0: number; y0: number; x1: number; y1: number }[] = [];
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
    const t = m3PinTokens();
    g.save();
    for (const p of pins) {
      const showCap = p.properties.labelAlways === true || style?.showLabels === true;
      if (!showCap || !p.properties.labelAt) continue;
      const [lon, lat] = p.geometry.coordinates;
      const [llon, llat] = p.properties.labelAt;
      const py = o.sy(lat);
      const ly = o.sy(llat);
      g.globalAlpha = (p === draftPin || o.own(p) ? 1 : OTHER_ALPHA) * 0.65;
      g.strokeStyle = t.onSurf;
      g.lineWidth = 1.25;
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
    const t = m3PinTokens();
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
        g.save();
        g.shadowColor = "rgba(0, 0, 0, 0.36)";
        g.shadowBlur = 6;
        g.shadowOffsetY = 1.5;
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.fillStyle = contrast ? t.surf : bg;
        g.fill();
        g.restore();
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.lineWidth = contrast ? Math.max(1.5, Math.min(2.2, r * 0.18)) : Math.max(1.2, Math.min(1.8, r * 0.15));
        g.strokeStyle = contrast ? bg : "rgba(255,255,255,.85)";
        g.stroke();
        if (p === draftPin) {
          g.beginPath();
          g.arc(x, y, r + 4, 0, Math.PI * 2);
          g.lineWidth = 2;
          g.strokeStyle = t.primary;
          g.stroke();
        }
        g.save();
        g.translate(x - 12 * iconScale, y - 12 * iconScale);
        g.scale(iconScale, iconScale);
        g.strokeStyle = contrast ? t.onSurf : inkFor(bg);
        g.lineWidth = 1.75;
        g.lineCap = "round";
        g.lineJoin = "round";
        for (const d of iconPaths(p.properties.kind)) g.stroke(d);
        g.restore();
      }
    }
    g.restore();
  }

  function drawCaptions(g: CanvasRenderingContext2D, offs: number[], style?: PinStyleDefaults, selectedPinId?: string | null): void {
    captionHits = [];
    const pins = list();
    if (!pins.length) return;
    const t = m3PinTokens();
    g.save();
    g.font = "500 11.5px system-ui, -apple-system, sans-serif";
    g.textBaseline = "middle";
    for (const p of pins) {
      const showCap = p.properties.labelAlways === true || style?.showLabels === true;
      if (!showCap || !p.properties.name.trim()) continue;
      const text = p.properties.dateLabel ? `${p.properties.name} · ${p.properties.dateLabel}` : p.properties.name;
      const st = p.properties.labelStyle ?? "dark";
      const tw = g.measureText(text).width;
      const bw = tw + (st === "plain" ? 8 : 18);
      const bh = 21;
      const r = bh / 2;
      const [lon, lat] = p.geometry.coordinates;
      const la = p.properties.labelAt;
      const selected = !!selectedPinId && p.id === selectedPinId;
      g.globalAlpha = p === draftPin || o.own(p) ? 1 : OTHER_ALPHA;
      for (const off of offs) {
        const cx = la ? o.sx(la[0] + off) : o.sx(lon + off) + R + 6 + bw / 2;
        const cy = la ? o.sy(la[1]) : o.sy(lat);
        const x0 = cx - bw / 2;
        const y0 = cy - bh / 2;
        captionHits.push({ pin: p, x0, y0, x1: x0 + bw, y1: y0 + bh });
        g.textAlign = "center";
        if (st === "dark") {
          g.save();
          g.shadowColor = "rgba(0, 0, 0, 0.25)";
          g.shadowBlur = 5;
          g.shadowOffsetY = 1;
          g.fillStyle = t.surf;
          g.globalAlpha *= 0.92;
          g.beginPath();
          g.roundRect(x0, y0, bw, bh, r);
          g.fill();
          g.restore();
          g.strokeStyle = t.outline;
          g.lineWidth = 1;
          g.beginPath();
          g.roundRect(x0, y0, bw, bh, r);
          g.stroke();
          g.fillStyle = t.onSurf;
          g.fillText(text, cx, cy);
        } else if (st === "light") {
          g.save();
          g.shadowColor = "rgba(0, 0, 0, 0.24)";
          g.shadowBlur = 5;
          g.shadowOffsetY = 1;
          g.fillStyle = t.invSurf;
          g.globalAlpha *= 0.94;
          g.beginPath();
          g.roundRect(x0, y0, bw, bh, r);
          g.fill();
          g.restore();
          g.fillStyle = t.invOnSurf;
          g.fillText(text, cx, cy);
        } else {
          g.save();
          g.lineWidth = 3;
          g.lineJoin = "round";
          g.strokeStyle = t.surf;
          g.globalAlpha *= 0.88;
          g.strokeText(text, cx, cy);
          g.restore();
          g.fillStyle = t.onSurf;
          g.fillText(text, cx, cy);
        }
        if (selected) {
          g.strokeStyle = t.primary;
          g.lineWidth = 2;
          g.beginPath();
          g.roundRect(x0 - 2.5, y0 - 2.5, bw + 5, bh + 5, r + 2.5);
          g.stroke();
        }
      }
    }
    g.restore();
  }

  function pinAt(x: number, y: number, offs: number[]): PinFeature | null {
    let hit: PinFeature | null = null;
    for (const p of list())
        for (const off of offs) if (Math.hypot(o.sx(p.geometry.coordinates[0] + off) - x, o.sy(p.geometry.coordinates[1]) - y) <= R + 3) hit = p;
    return hit;
  }

  function captionHitAt(x: number, y: number): CaptionHit | null {
    for (let i = captionHits.length - 1; i >= 0; i--) {
      const h = captionHits[i];
      if (x >= h.x0 - 3 && x <= h.x1 + 3 && y >= h.y0 - 3 && y <= h.y1 + 3) {
        return { pin: h.pin, cx: (h.x0 + h.x1) / 2, cy: (h.y0 + h.y1) / 2 };
      }
    }
    return null;
  }

  function captionAt(x: number, y: number): PinFeature | null {
    return captionHitAt(x, y)?.pin ?? null;
  }

  function findById(id: string): PinFeature | null {
    if (draftPin && draftPin.id === id) return draftPin;
    return shown.find((p) => p.id === id) ?? null;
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
    captionAt,
    captionHitAt,
    findById,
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
