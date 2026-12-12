/** Releasing the pointer on the editor's map (pointer.ts): ends the gesture the press began (box select, freehand stroke, border point, shape or vertex drag: committed, or refused and undone), and the pointer leaving the map. */
import { douglasPeucker, simplifyRing, type Position } from "../../shared/geo.ts";
import type { GestureState } from "./gesture-state.ts";
import { trimStrokeOvershoot, vkey, type History, type Parts } from "./model.ts";
import { CLOSE_R } from "./render.ts";
import type { SnapPrefs } from "./snap-prefs.ts";
import { followBorders, type Snap, type SnapRing } from "./snap.ts";
import type { ToolState } from "./tool-state.ts";
import type { ViewState } from "./view-state.ts";

/** A freehand stroke smaller than this on screen (px) is a slip, not an outline. */
const MIN_STROKE = 12;

export interface PointerUpOptions {
  pointers: Map<number, { x: number; y: number; }>;
  gest: GestureState;
  canvas: HTMLCanvasElement;
  tsel: ToolState;
  selectPart: (p: number, hint?: string) => void;
  hitBorder: (x: number, y: number) => number;
  pickRing: (ring: { p: number; r: number; }, add: boolean) => void;
  wx: (x: number) => number;
  parts: () => Parts;
  sx: (lon: number) => number;
  nearest: (lon: number, near: number) => number;
  sy: (lat: number) => number;
  changed: (only?: "panel") => void;
  cam: ViewState;
  ky: number;
  prefs: SnapPrefs;
  snapRings: () => SnapRing[];
  coastRings: (tol?: number) => SnapRing[];
  snapIn: (rings: readonly SnapRing[], pos: Position, skip?: (ring: number) => boolean) => Snap | null;
  extendSkip: (ri: number) => boolean;
  lineTarget: () => boolean;
  draw: () => void;
  finishLine: (line: Position[]) => boolean;
  setMsg: (text: string, kind?: "muted" | "error" | "ok") => void;
  closeOpenLine: (lon?: number) => void;
  finishRing: (ring: Position[]) => boolean;
  hist: History;
  endClashDrag: () => void;
  setHoverPart: (p: number) => void;
}

export function attachPointerUp(host: PointerUpOptions): void {
  const { pointers, gest, canvas, tsel, selectPart, hitBorder, pickRing, wx, parts, sx, nearest, sy } = host;
  const { changed, cam, ky, prefs, snapRings, coastRings, snapIn, extendSkip, lineTarget, draw, finishLine, setMsg } = host;
  const { closeOpenLine, finishRing, hist, endClashDrag, setHoverPart } = host;
  const endPointer = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    if (gest.pinch) {
      if (pointers.size < 2) gest.pinch = null;
      return;
    }
    const d = gest.drag;
    gest.drag = null;
    if (d?.kind === "vertex" || d?.kind === "lvertex") gest.snapHint = null;
    if (!d) return;
    if (d.kind === "pan") canvas.style.cursor = gest.spaceHeld ? "grab" : "default";
    if (d.kind === "box") {
      const [x0, x1] = [Math.min(d.x0, d.x1), Math.max(d.x0, d.x1)];
      const [y0, y1] = [Math.min(d.y0, d.y1), Math.max(d.y0, d.y1)];
      if (!d.add) tsel.selection.clear();
      // A plain click on empty map clears the selected part too.
      // (Not a click on a locked part: that click selected it.)
      const click = x1 - x0 <= 2 && y1 - y0 <= 2;
      if (click && !d.add && d.refused === undefined && !gest.edgePick) selectPart(-1);
      if (click) {
        const bl = hitBorder(d.x0, d.y0);
        if (bl >= 0 && !gest.edgePick) tsel.selLine = bl;
        else if (!gest.edgePick && !d.add) tsel.selLine = -1;
      }
      if (click && gest.edgePick) pickRing(gest.edgePick, d.add);
      gest.edgePick = null;
      if (x1 - x0 > 2 || y1 - y0 > 2) {
        const cl = wx((x0 + x1) / 2);
        parts().forEach((rings, p) =>
          rings.forEach((ring, r) =>
            ring.forEach((q, i) => {
              const X = sx(nearest(q[0], cl));
              const Y = sy(q[1]);
              if (X >= x0 && X <= x1 && Y >= y0 && Y <= y1) tsel.selection.set(vkey({ p, r, i }), { p, r, i });
            }),
          ),
        );
      }
      return changed();
    }
    if (d.kind === "free") {
      // Simplify the sketch: Douglas–Peucker at about 2 screen pixels.
      const tol = 2 / cam.view.k;
      const simple = (pts: Position[]) => simplifyRing(pts.map(([px, py]) => [px, py * ky]), tol).map(([px, py]) => [px, py / ky] as Position);
      // Stretches drawn along a border follow that border's own vertices (unless snapping is off or Ctrl is held).
      const follow = prefs.snapOn && !(e.ctrlKey || e.metaKey);
      // (The coast at about the sketch's own precision, so following it adds no more points than drawing would.)
      const rings = [...snapRings().filter((r) => r.src.kind !== "coast"), ...coastRings(tol / 2)];
      const traced = (closedRing: boolean) => followBorders(d.pts, (q) => snapIn(rings, q, extendSkip), rings, ky, tol, closedRing).pts;
      if (lineTarget()) {
        if (d.pts.length < 2) return draw();
        const line = follow ? traced(false) : douglasPeucker(d.pts.map(([px, py]) => [px, py * ky]), tol).map(([px, py]) => [px, py / ky] as Position);
        if (!finishLine(line)) draw();
        return;
      }
      if (!lineTarget() && (prefs.keepOpen || gest.drawing)) {
        // Keep open: the stroke joins the open line, and closes it when it ends at the first point.
        if (d.pts.length < 2) return draw();
        const part = follow ? traced(false) : simple(d.pts);
        if (part.length < 2) return draw();
        const sxs = part.map((q) => sx(q[0]));
        const sys = part.map((q) => sy(q[1]));
        if (!gest.drawing && Math.max(Math.max(...sxs) - Math.min(...sxs), Math.max(...sys) - Math.min(...sys)) < MIN_STROKE) {
          setMsg("That stroke was too short to be an outline, so nothing was drawn.", "error");
          return draw();
        }
        if (!gest.drawing) {
          gest.drawing = [];
          gest.strokeAt = [];
        }
        gest.strokeAt.push(gest.drawing.length);
        gest.drawing.push(...part);
        gest.drawSnaps = gest.drawing.map(() => null);
        const end = gest.drawing[gest.drawing.length - 1];
        if (gest.drawing.length >= 4 && Math.hypot(sx(nearest(gest.drawing[0][0], end[0])) - sx(end[0]), sy(gest.drawing[0][1]) - sy(end[1])) <= CLOSE_R) return void closeOpenLine(end[0]);
        setMsg("");
        return changed();
      }
      if (d.pts.length < 3) return draw();
      const xs = d.pts.map((q) => sx(q[0]));
      const ys = d.pts.map((q) => sy(q[1]));
      if (Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < MIN_STROKE) {
        setMsg("That stroke was too short to be an outline, so nothing was drawn.", "error");
        return draw();
      }
      // A stroke that overshoots its start and crosses itself there is trimmed back to the loop; it closes only here, on release.
      if (!finishRing(trimStrokeOvershoot(follow ? traced(true) : simple(d.pts), ky))) draw();
      return;
    }
    if (d.kind === "lvertex") {
      if (d.moved) hist.commit("Move border point");
      else hist.cancel();
      return changed();
    }
    if (d.kind === "shape") {
      canvas.style.cursor = "default";
      if (d.moved) hist.commit(d.part === null ? "Move map" : d.part.length > 1 ? "Move part and its zones" : "Move part");
      else {
        hist.cancel();
        if (gest.edgePick) pickRing(gest.edgePick, e.shiftKey);
      }
      gest.edgePick = null;
      endClashDrag();
      return changed();
    }
    if (d.kind === "vertex") {
      if (tsel.problem) {
        // Refuse the drop: snap back.
        hist.cancel();
        setMsg(tsel.problem.message + " The vertex went back.", "error");
        tsel.problem = null;
      } else if (d.moved) {
        hist.commit(d.label);
        setMsg("");
      } else {
        hist.cancel();
        if (d.toggle) tsel.selection.delete(vkey(d.grab));
      }
      endClashDrag();
      changed();
    }
  };
  canvas.addEventListener("pointerup", endPointer);
  canvas.addEventListener("pointercancel", endPointer);
  canvas.addEventListener("pointerleave", () => {
    gest.cursor = null;
    if (!gest.drag) gest.snapHint = null;
    setHoverPart(-1);
    draw();
  });

}
