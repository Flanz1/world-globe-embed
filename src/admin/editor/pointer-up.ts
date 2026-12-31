/** Releasing the pointer on the editor's map (pointer.ts): ends the gesture the press began (box select, freehand stroke, border point, shape or vertex drag: committed, or refused and undone), and the pointer leaving the map. */
import { douglasPeucker, simplifyRing, type Position } from "../../shared/geo.ts";
import { trimStrokeOvershoot, vkey } from "./model.ts";
import { CLOSE_R } from "./render.ts";
import { followBorders } from "./snap.ts";
import type { EditorCtx } from "./ctx.ts";

/** A freehand stroke smaller than this on screen (px) is a slip, not an outline. */
const MIN_STROKE = 12;

export function attachPointerUp(c: EditorCtx): void {
  const { pointers, gest, canvas, tsel, selectPart, wx, parts, sx, nearest, sy, changed, cam, ky, prefs, setMsg, hist, setHoverPart } = c;
  const endPointer = (e: PointerEvent) => {
    const ok = e.type === "pointerup";
    pointers.delete(e.pointerId);
    if (gest.pinch) {
      if (pointers.size < 2) gest.pinch = null;
      return;
    }
    if (c.composeTools?.onUp(e.type === "pointercancel")) return;
    const d = gest.drag;
    gest.drag = null;
    if (d?.kind === "vertex" || d?.kind === "lvertex") gest.snapHint = null;
    if (!d) return;
    if (d.kind === "pan") canvas.style.cursor = gest.spaceHeld ? "grab" : "default";
    if (d.kind === "box") {
      if (!ok) {
        gest.edgePick = null;
        return c.draw();
      }
      const [x0, x1] = [Math.min(d.x0, d.x1), Math.max(d.x0, d.x1)];
      const [y0, y1] = [Math.min(d.y0, d.y1), Math.max(d.y0, d.y1)];
      if (!d.add) tsel.selection.clear();
      // A plain click on empty map clears the selected part too.
      // (Not a click on a locked part: that click selected it.)
      const click = x1 - x0 <= 2 && y1 - y0 <= 2;
      if (click && !d.add && d.refused === undefined && !gest.edgePick) selectPart(-1);
      if (click) {
        const bl = c.hitBorder(d.x0, d.y0);
        if (bl >= 0 && !gest.edgePick) tsel.selLine = bl;
        else if (!gest.edgePick && !d.add) tsel.selLine = -1;
      }
      if (click && gest.edgePick) c.pickRing(gest.edgePick, d.add);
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
      if (!ok) return c.draw();
      // Simplify the sketch: Douglas–Peucker at about 2 screen pixels.
      const tol = 2 / cam.view.k;
      const simple = (pts: Position[]) => simplifyRing(pts.map(([px, py]) => [px, py * ky]), tol).map(([px, py]) => [px, py / ky] as Position);
      // Stretches drawn along a border follow that border's own vertices (unless snapping is off or Ctrl is held).
      const follow = prefs.snapOn && !(e.ctrlKey || e.metaKey);
      // (The coast at about the sketch's own precision, so following it adds no more points than drawing would.)
      const rings = [...c.snapRings().filter((r) => r.src.kind !== "coast"), ...c.coastRings(tol / 2)];
      const traced = (closedRing: boolean) => followBorders(d.pts, (q) => c.snapIn(rings, q, c.extendSkip), rings, ky, tol, closedRing).pts;
      if (c.lineTarget()) {
        if (d.pts.length < 2) return c.draw();
        const line = follow ? traced(false) : douglasPeucker(d.pts.map(([px, py]) => [px, py * ky]), tol).map(([px, py]) => [px, py / ky] as Position);
        if (!c.finishLine(line)) c.draw();
        return;
      }
      if (!c.lineTarget() && (prefs.keepOpen || gest.drawing)) {
        // Keep open: the stroke joins the open line, and closes it when it ends at the first point.
        if (d.pts.length < 2) return c.draw();
        const part = follow ? traced(false) : simple(d.pts);
        if (part.length < 2) return c.draw();
        const sxs = part.map((q) => sx(q[0]));
        const sys = part.map((q) => sy(q[1]));
        if (!gest.drawing && Math.max(Math.max(...sxs) - Math.min(...sxs), Math.max(...sys) - Math.min(...sys)) < MIN_STROKE) {
          setMsg("Too short to be an outline. Nothing drawn.", "error");
          return c.draw();
        }
        if (!gest.drawing) {
          gest.drawing = [];
          gest.strokeAt = [];
        }
        gest.strokeAt.push(gest.drawing.length);
        gest.drawing.push(...part);
        gest.drawSnaps = gest.drawing.map(() => null);
        const end = gest.drawing[gest.drawing.length - 1];
        if (gest.drawing.length >= 4 && Math.hypot(sx(nearest(gest.drawing[0][0], end[0])) - sx(end[0]), sy(gest.drawing[0][1]) - sy(end[1])) <= CLOSE_R) return void c.closeOpenLine(end[0]);
        setMsg("");
        return changed();
      }
      if (d.pts.length < 3) return c.draw();
      const xs = d.pts.map((q) => sx(q[0]));
      const ys = d.pts.map((q) => sy(q[1]));
      if (Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < MIN_STROKE) {
        setMsg("Too short to be an outline. Nothing drawn.", "error");
        return c.draw();
      }
      // A stroke that overshoots its start and crosses itself there is trimmed back to the loop; it closes only here, on release.
      if (!c.finishRing(trimStrokeOvershoot(follow ? traced(true) : simple(d.pts), ky))) c.draw();
      return;
    }
    if (d.kind === "lvertex") {
      if (ok && d.moved) hist.commit("Move border point");
      else hist.cancel();
      return changed();
    }
    if (d.kind === "shape") {
      canvas.style.cursor = "default";
      if (ok && d.moved) hist.commit(d.part === null ? "Move map" : d.part.length > 1 ? "Move part and its areas" : "Move part");
      else {
        hist.cancel();
        if (ok && gest.edgePick) c.pickRing(gest.edgePick, e.shiftKey);
      }
      gest.edgePick = null;
      return changed();
    }
    if (d.kind === "vertex") {
      if (!ok) {
        hist.cancel();
        tsel.problem = null;
      } else if (tsel.problem) {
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
      changed();
    }
  };
  canvas.addEventListener("pointerup", endPointer);
  canvas.addEventListener("pointercancel", endPointer);
  canvas.addEventListener("lostpointercapture", endPointer);
  canvas.addEventListener("pointerleave", () => {
    const followed = !!gest.drawing || !!gest.snapHint;
    gest.cursor = null;
    if (!gest.drag) gest.snapHint = null;
    setHoverPart(-1);
    if (followed) c.draw();
    else c.updateReadout();
  });

}
