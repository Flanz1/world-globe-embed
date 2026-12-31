/**
 * The picture of an alignment, used by the upload dialog (align-upload.ts) and the card's Review… (align-card.ts): the
 * new image whole, the old image laid over it at a placement (onion skin with an opacity slider, or a swipe), and the
 * outlines of the content on top. With `moveShapes` the outlines are first moved by the placement (the upload
 * dialog: "this is where they'll be"); without, they are drawn as they are (the review: they were moved already).
 *
 * One canvas, redrawn on demand (draw() waits for the next frame, so a held arrow key makes one paint per frame).
 * Dragging the picture asks `onDrag` for a move of the old image, in preview px of the canvas.
 */
import { h } from "./dom.ts";
import { mapGeometry, type Position, type RegionGeometry } from "../shared/geo.ts";
import { mapPosition } from "../shared/align.ts";
import { traceGeometry } from "../shared/raster.ts";
import { unwrapLine } from "../shared/routes.ts";
import type { Placement } from "../shared/types.ts";
import type { Drawable } from "./align-client.ts";

export interface AlignShape {
  kind: "region" | "route" | "pin";
  color: string;
  geometry?: RegionGeometry;
  lines?: Position[][];
  at?: Position;
}

export interface AlignViewOptions {
  /** Names for the two images, in the controls ("Old map", "Previous image"). */
  oldName: string;
  newName: string;
  neu: Drawable;
  old: Drawable;
  placement: Placement;
  shapes: AlignShape[];
  moveShapes: boolean;
  /** Dragging the picture: moves the old image by this many preview px (the upload dialog only). */
  onDrag?: (dx: number, dy: number) => void;
  /** A description of the picture for screen readers. */
  label: string;
}

export interface AlignView {
  el: HTMLElement;
  /** The picture itself (focusable when the dialog wants keys on it). */
  stage: HTMLElement;
  /** Preview size the placement is measured in (px of the new image as drawn). */
  size: () => { w: number; h: number };
  setPlacement: (p: Placement) => void;
  setLabel: (text: string) => void;
  draw: () => void;
  destroy: () => void;
}

const dims = (d: Drawable): [number, number] => (d instanceof HTMLImageElement ? [d.naturalWidth, d.naturalHeight] : [d.width, d.height]);

/** The size the preview works in: the new image's aspect at a fixed 1000 px width, so a placement's px mean the same on every screen. */
export const PREVIEW_W = 1000;

export function createAlignView(o: AlignViewOptions): AlignView {
  const [nw, nh] = dims(o.neu);
  const PH = Math.round((PREVIEW_W * nh) / nw);
  let p = o.placement;
  let mode: "blend" | "swipe" = "blend";
  let opacity = 0.5;
  let swipe = 0.5;
  let raf = 0;

  const canvas = h("canvas", { className: "al-canvas" });
  const stage = h("div", { className: "al-stage", ariaLabel: o.label }, canvas);
  stage.setAttribute("role", "img");
  const g = canvas.getContext("2d")!;

  // Outlines, moved by the placement when asked (recomputed when the placement changes).
  let moved: AlignShape[] | null = null;
  const shapesNow = (): AlignShape[] => {
    if (!o.moveShapes) return o.shapes;
    if (moved) return moved;
    const f = (q: Position) => mapPosition(p, q);
    moved = o.shapes.map((s) => ({ ...s, geometry: s.geometry && mapGeometry(s.geometry, f), lines: s.lines?.map((l) => l.map(f)), at: s.at && f(s.at) }));
    return moved;
  };

  function paint(): void {
    raf = 0;
    const w = canvas.width;
    const hh = canvas.height;
    if (!w || !hh) return;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, hh);
    g.drawImage(o.neu, 0, 0, w, hh);
    const k = w / PREVIEW_W;
    const rx = p.u0 * w;
    const ry = p.v0 * hh;
    const rw = p.su * w;
    const rh = p.sv * hh;
    const copies = [-w, 0, w].map((d) => rx + d).filter((x) => x < w && x + rw > 0);
    g.save();
    if (mode === "swipe") {
      g.beginPath();
      g.rect(0, 0, w * swipe, hh);
      g.clip();
    } else g.globalAlpha = opacity;
    for (const x of copies) g.drawImage(o.old, x, ry, rw, rh);
    g.restore();
    // Where the old image ends: a dashed frame in both a light and a dark stroke, readable on any picture.
    for (const [c, off] of [["#000", 0], ["#fff", 1.5 * k]] as const) {
      g.save();
      g.strokeStyle = c;
      g.lineWidth = 1.5 * k;
      g.setLineDash([6 * k, 5 * k]);
      g.lineDashOffset = off * 4;
      for (const x of copies) g.strokeRect(x, ry, rw, rh);
      g.restore();
    }
    const X = (lon: number) => ((lon + 180) / 360) * w;
    const Y = (lat: number) => ((90 - lat) / 180) * hh;
    const offsets = [-360, 0, 360];
    for (const halo of [true, false])
      for (const s of shapesNow()) {
        g.lineWidth = (halo ? 4 : 2) * k;
        g.strokeStyle = halo ? "rgba(0,0,0,.75)" : s.color;
        g.fillStyle = halo ? "rgba(0,0,0,.75)" : s.color;
        if (s.kind === "region" && s.geometry) {
          g.beginPath();
          traceGeometry(g, s.geometry, X, Y, offsets);
          g.stroke();
        } else if (s.kind === "route" && s.lines) {
          for (const off of offsets)
            for (const l of s.lines) {
              g.beginPath();
              unwrapLine(l).forEach(([lon, lat], i) => (i ? g.lineTo(X(lon + off), Y(lat)) : g.moveTo(X(lon + off), Y(lat))));
              g.stroke();
            }
        } else if (s.kind === "pin" && s.at) {
          for (const off of offsets) {
            g.beginPath();
            g.arc(X(s.at[0] + off), Y(s.at[1]), (halo ? 4.5 : 3) * k, 0, Math.PI * 2);
            g.fill();
          }
        }
      }
    if (mode === "swipe") {
      g.fillStyle = "#fff";
      g.fillRect(w * swipe - k, 0, 2 * k, hh);
      g.strokeStyle = "#000";
      g.lineWidth = k;
      g.strokeRect(w * swipe - k, 0, 2 * k, hh);
    }
  }
  const draw = () => {
    if (!raf) raf = requestAnimationFrame(paint);
  };

  // Canvas size follows the stage (the aspect is the new image's), at the screen's pixel density.
  const ro = new ResizeObserver(() => {
    const cw = stage.clientWidth;
    if (!cw) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(cw * dpr);
    const hh = Math.round((w * nh) / nw);
    if (canvas.width !== w || canvas.height !== hh) {
      canvas.width = w;
      canvas.height = hh;
      draw();
    }
  });
  ro.observe(stage);

  // Controls: the mode and its slider.
  const slider = h("input", { type: "range", min: "0", max: "100", step: "1", value: "50", name: "blend" });
  const sliderLabel = h("span", { className: "small", textContent: `${o.oldName} opacity` });
  const sliderVal = h("output", { className: "small", textContent: "50%" });
  const sync = () => {
    sliderLabel.textContent = mode === "blend" ? `${o.oldName} opacity` : `Swipe: ${o.oldName} left, ${o.newName} right`;
    slider.value = String(Math.round((mode === "blend" ? opacity : swipe) * 100));
    sliderVal.textContent = `${slider.value}%`;
    slider.setAttribute("aria-label", mode === "blend" ? `${o.oldName} opacity` : "Swipe position");
  };
  slider.addEventListener("input", () => {
    const v = Number(slider.value) / 100;
    if (mode === "blend") opacity = v;
    else swipe = v;
    sliderVal.textContent = `${slider.value}%`;
    draw();
  });
  const seg = h("div", { className: "seg al-mode", role: "group", ariaLabel: "Compare mode" });
  for (const [m, text] of [["blend", "Blend"], ["swipe", "Swipe"]] as const) {
    const b = h("button", { type: "button", className: "ghost", textContent: text, dataset: { mode: m } });
    b.setAttribute("aria-pressed", String(m === mode));
    b.addEventListener("click", () => {
      mode = m;
      for (const x of seg.querySelectorAll("button")) x.setAttribute("aria-pressed", String(x === b));
      sync();
      draw();
    });
    seg.append(b);
  }
  const controls = h("div", { className: "al-controls" }, seg, h("label", { className: "al-slider" }, sliderLabel, slider, sliderVal));
  sync();

  // Dragging the picture moves the old image.
  if (o.onDrag) {
    let last: { x: number; y: number } | null = null;
    canvas.classList.add("movable");
    canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      canvas.setPointerCapture(e.pointerId);
      last = { x: e.clientX, y: e.clientY };
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!last) return;
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return;
      o.onDrag!(((e.clientX - last.x) / r.width) * PREVIEW_W, ((e.clientY - last.y) / r.height) * PH);
      last = { x: e.clientX, y: e.clientY };
    });
    const end = () => void (last = null);
    canvas.addEventListener("pointerup", end);
    canvas.addEventListener("pointercancel", end);
    canvas.addEventListener("lostpointercapture", end);
  }

  return {
    el: h("div", { className: "al-view" }, controls, stage),
    stage,
    size: () => ({ w: PREVIEW_W, h: PH }),
    setPlacement: (next) => {
      p = next;
      moved = null;
      draw();
    },
    setLabel: (t) => stage.setAttribute("aria-label", t),
    draw,
    destroy: () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    },
  };
}
