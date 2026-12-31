/** Moving the pointer on the editor's map (pointer.ts): the snap hint and hover, then the gesture under way (pinch, pan, box select, freehand stroke, border point, shape or vertex drag, with snapping). */
import type { Position } from "../../shared/geo.ts";
import { partAt, ringProblem, translate } from "./model.ts";
import { carryLines, findSnap } from "./snap.ts";
import type { EditorCtx } from "./ctx.ts";
import type { GestureState } from "./gesture-state.ts";

export const SNAP_PX = 10;

/** Whether two snap hints draw the same ring and read the same in the hint bar. */
const sameHint = (a: GestureState["snapHint"], b: GestureState["snapHint"]): boolean =>
  a === b || (!!a && !!b && a.rings === b.rings && a.snap.ring === b.snap.ring && a.snap.kind === b.snap.kind && a.snap.pos[0] === b.snap.pos[0] && a.snap.pos[1] === b.snap.pos[1]);

export function attachPointerMove(c: EditorCtx): void {
  const { canvas, pinsLayer, local, gest, wx, wy, pointers, cam, ky, zoomAt, tsel, parts, hist, setHoverPart, setMsg, sx, sy, prefs, nearest, changed } = c;
  canvas.addEventListener("pointermove", (e) => {
    const cr = canvas.getBoundingClientRect();
    pinsLayer.hover(e.clientX - cr.left, e.clientY - cr.top, c.offsets());
    const { x, y } = local(e);
    gest.cursor = [wx(x), wy(y)];
    const pt = pointers.get(e.pointerId);
    if (pt) {
      pt.x = x;
      pt.y = y;
    }
    if (gest.pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      cam.view.cx -= (mx - gest.pinch.mx) / cam.view.k;
      cam.view.cy += (my - gest.pinch.my) / (cam.view.k * ky);
      if (gest.pinch.d > 0 && d > 0) zoomAt(d / gest.pinch.d, mx, my);
      gest.pinch = { d, mx, my };
      return c.draw();
    }
    if (gest.drag?.kind === "pan") {
      cam.view.cx = gest.drag.v0.cx - (x - gest.drag.x0) / cam.view.k;
      cam.view.cy = Math.max(-90, Math.min(90, gest.drag.v0.cy + (y - gest.drag.y0) / (cam.view.k * ky)));
      cam.touched = true;
      return c.draw();
    }
    if (c.composeTools?.onMove(e)) return;
    const free = e.ctrlKey || e.metaKey;
    const hinted = gest.snapHint;
    if (tsel.tool === "polygon" || tsel.tool === "freehand") {
      const sn = free || c.simp.preview ? null : c.snapAt(gest.cursor);
      gest.snapHint = sn ? { snap: sn, rings: c.snapRings() } : null;
    }
    if (!gest.drag) {
      if (tsel.tool === "select") {
        const over = c.hitVertex(x, y) || c.hitMidpoint(x, y) || c.hitEdge(x, y);
        const under = gest.cursor ? partAt(parts(), gest.cursor, hist.state.contested) : -1;
        canvas.style.cursor = gest.spaceHeld ? "grab" : over ? "pointer" : under >= 0 && hist.state.locked[under] === false ? "move" : "default";
        setHoverPart(under);
      }
      // Only the outline being drawn and the snap ring follow the pointer on the map; otherwise its place is all that changed.
      return gest.drawing || !sameHint(hinted, gest.snapHint) ? c.draw() : c.updateReadout();
    }
    if (gest.drag.kind === "box") {
      gest.drag.x1 = x;
      gest.drag.y1 = y;
      if (gest.drag.refused && Math.hypot(x - gest.drag.x0, y - gest.drag.y0) >= 3) {
        setMsg(gest.drag.refused, "error");
        gest.drag.refused = "";
      }
      return c.draw();
    }
    if (gest.drag.kind === "free") {
      const last = gest.drag.pts[gest.drag.pts.length - 1];
      if (Math.hypot(sx(last[0]) - x, sy(last[1]) - y) >= 2) gest.drag.pts.push([wx(x), wy(y)]);
      return c.draw();
    }
    if (gest.drag.kind === "lvertex") {
      if (!gest.drag.moved && Math.hypot(x - gest.drag.x0, y - gest.drag.y0) < 3) return;
      gest.drag.moved = true;
      let at: Position = [gest.cursor[0], gest.cursor[1]];
      gest.snapHint = null;
      if (prefs.snapOn && !free) {
        const t = findSnap(gest.drag.rings, at, c.scale(), SNAP_PX, gest.drag.skip);
        if (t) {
          at = t.pos;
          gest.snapHint = { snap: t, rings: gest.drag.rings };
        }
      }
      const old = gest.drag.base[gest.drag.l][gest.drag.k];
      at = [nearest(at[0], old[0]), Math.max(-90, Math.min(90, at[1]))];
      const { l: dl, k: dk, base: dbase } = gest.drag;
      const moved = at;
      hist.preview({ ...hist.state, lines: dbase.map((q, i) => (i === dl ? q.map((pt, j) => (j === dk ? moved : pt)) : q)) });
      return changed();
    }
    if (gest.drag.kind === "shape") {
      gest.drag.moved = true;
      const next = translate(gest.drag.base, gest.drag.part, gest.cursor[0] - gest.drag.w0[0], gest.cursor[1] - gest.drag.w0[1]);
      hist.preview({ ...hist.state, parts: next, lines: carryLines(gest.drag.baseLines, gest.drag.carry, gest.drag.base, next, gest.drag.part) });
      return changed();
    }
    // Vertex drag.
    if (!gest.drag.moved && Math.hypot(x - gest.drag.x0, y - gest.drag.y0) < 3) return;
    gest.drag.moved = true;
    let dLon = gest.cursor[0] - gest.drag.w0[0];
    let dLat = gest.cursor[1] - gest.drag.w0[1];
    gest.snapHint = null;
    if (prefs.snapOn && !free) {
      const g0 = gest.drag.base[gest.drag.grab.p][gest.drag.grab.r][gest.drag.grab.i];
      const want: Position = [g0[0] + dLon, g0[1] + dLat];
      const t = c.snapIn(gest.drag.rings, want, gest.drag.skip);
      if (t) {
        dLon = t.pos[0] - g0[0];
        dLat = t.pos[1] - g0[1];
        gest.snapHint = { snap: t, rings: gest.drag.rings };
      }
    }
    const refs = gest.drag.refs;
    // Only the rings holding a dragged vertex are rebuilt (indices per ring, no string keys: a 70,000-vertex ring would allocate 70,000 of them per move).
    const moved = new Map<string, Set<number>>();
    for (const v of refs) {
      const k = `${v.p}:${v.r}`;
      (moved.get(k) ?? moved.set(k, new Set()).get(k)!).add(v.i);
    }
    const next = gest.drag.base.map((rings, p) =>
      rings.map((ring, r) => {
        const at = moved.get(`${p}:${r}`);
        return at ? ring.map((q, i) => (at.has(i) ? ([q[0] + dLon, Math.max(-90, Math.min(90, q[1] + dLat))] as Position) : q)) : ring;
      }),
    );
    tsel.problem = ringProblem(next, refs);
    hist.preview({ ...hist.state, parts: next, lines: carryLines(gest.drag.baseLines, gest.drag.carry, gest.drag.base, next, []) });
    changed();
  });

}
