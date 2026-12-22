/**
 * The flat viewer's input: direct manipulation only, while unlocked. One pointer drags the map, two pinch-zoom about
 * their midpoint and the wheel zooms about the pointer, with no inertia. flat.ts reads the pointers down (to drop a
 * drag) and whether a pan is under way (to move the painted region along); the pinch state stays private here.
 */
import type { FlatView } from "../shared/region.ts";

export interface FlatInputOptions {
  canvas: HTMLCanvasElement;
  /** The flat view, changed in place. */
  view: FlatView;
  /** Vertical scale of the map image (2 / aspect). */
  ky: number;
  /** The stage's CSS size. */
  size: () => { w: number; h: number };
  /** Keeps the view in bounds after a change. */
  limit: () => void;
  /** The view is locked on its region: gestures go to the page around the embed. */
  locked: () => boolean;
  /** The reader took over the view: drop any ease, and remember they moved it. */
  takeOver: () => void;
  /** A wheel or pinch zoom step happened. */
  zoomed: () => void;
  /** Asks for a frame. */
  schedule: () => void;
}

export interface FlatInput {
  /** Pointers down on the canvas (cleared when the view is locked again or restored from the bfcache). */
  pointers: Map<number, { x: number; y: number }>;
  /** A one-finger or mouse drag has moved the view and not ended yet. */
  panning: () => boolean;
}

export function createFlatInput(o: FlatInputOptions): FlatInput {
  const { canvas, view, ky, size, limit, locked, takeOver, zoomed, schedule } = o;

  let panning = false;
  const pointers = new Map<number, { x: number; y: number }>();
  let pinchDist = 0;
  const pinchDistance = () => {
    const [a, b] = [...pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  const zoomAt = (factor: number, x: number, y: number) => {
    const { w, h } = size();
    const lon = view.cx + (x - w / 2) / view.k;
    const lat = view.cy - (y - h / 2) / (view.k * ky);
    view.k *= factor;
    limit();
    view.cx = lon - (x - w / 2) / view.k;
    view.cy = lat + (y - h / 2) / (view.k * ky);
    limit();
  };
  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  canvas.addEventListener("pointerdown", (e) => {
    // Primary button only: a right-click's context menu eats its pointerup, which would leave the drag stuck.
    if (e.button !== 0) return;
    if (locked()) return;
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) pinchDist = pinchDistance();
    canvas.style.cursor = "grabbing";
    takeOver();
  });
  canvas.addEventListener("pointermove", (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    if (pointers.size === 1) {
      panning = true;
      view.cx -= (e.clientX - p.x) / view.k;
      view.cy += (e.clientY - p.y) / (view.k * ky);
      limit();
    }
    p.x = e.clientX;
    p.y = e.clientY;
    if (pointers.size === 2) {
      const d = pinchDistance();
      if (pinchDist > 0 && d > 0) {
        const [a, b] = [...pointers.values()];
        const m = local({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 });
        zoomAt(d / pinchDist, m.x, m.y);
        zoomed();
      }
      pinchDist = d;
    }
    schedule();
  });
  const up = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    pinchDist = pointers.size === 2 ? pinchDistance() : 0;
    if (!pointers.size) {
      canvas.style.cursor = "";
      if (panning) {
        panning = false;
        schedule();
      }
    }
  };
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  // Capture lost without a pointerup (e.g. a system gesture or the window losing focus): end that pointer's drag too.
  canvas.addEventListener("lostpointercapture", up);
  canvas.addEventListener(
    "wheel",
    (e) => {
      // Locked: no preventDefault, so the page around the embed scrolls.
      if (locked()) return;
      e.preventDefault();
      takeOver();
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      const m = local(e);
      zoomAt(Math.exp(-dy * 0.0015), m.x, m.y);
      zoomed();
      schedule();
    },
    { passive: false },
  );

  return { pointers, panning: () => panning };
}
