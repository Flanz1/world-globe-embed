/** Moving the pointer on the editor's map (pointer.ts): the snap hint and hover, then the gesture under way (pinch, pan, box select, freehand stroke, border point, shape or vertex drag, with snapping). */
import type { Position } from "../../shared/geo.ts";
import type { GestureState } from "./gesture-state.ts";
import { partAt, ringProblem, translate, type History, type Parts, type VRef } from "./model.ts";
import type { PinsLayer } from "./pins-layer.ts";
import type { SnapPrefs } from "./snap-prefs.ts";
import { carryLines, findSnap, type Snap, type SnapRing } from "./snap.ts";
import type { ToolState } from "./tool-state.ts";
import type { ViewState } from "./view-state.ts";

export const SNAP_PX = 10;

export interface PointerMoveOptions {
  canvas: HTMLCanvasElement;
  pinsLayer: PinsLayer;
  offsets: () => number[];
  /** Canvas pixels of a pointer event. */
  local: (e: { clientX: number; clientY: number }) => { x: number; y: number };
  gest: GestureState;
  wx: (x: number) => number;
  wy: (y: number) => number;
  pointers: Map<number, { x: number; y: number; }>;
  cam: ViewState;
  ky: number;
  zoomAt: (f: number, x: number, y: number) => void;
  draw: () => void;
  tsel: ToolState;
  simplifyPreview: () => Parts | null;
  snapAt: (pos: Position, rings?: readonly SnapRing[], skip?: (ring: number) => boolean) => Snap | null;
  snapRings: () => SnapRing[];
  hitVertex: (x: number, y: number) => VRef | null;
  hitMidpoint: (x: number, y: number) => { p: number; r: number; i: number; pos: Position; } | null;
  hitEdge: (x: number, y: number) => { p: number; r: number; } | null;
  parts: () => Parts;
  hist: History;
  setHoverPart: (p: number) => void;
  setMsg: (text: string, kind?: "muted" | "error" | "ok") => void;
  sx: (lon: number) => number;
  sy: (lat: number) => number;
  prefs: SnapPrefs;
  scale: () => { k: number; ky: number; };
  nearest: (lon: number, near: number) => number;
  changed: (only?: "panel") => void;
  snapIn: (rings: readonly SnapRing[], pos: Position, skip?: (ring: number) => boolean) => Snap | null;
}

export function attachPointerMove(host: PointerMoveOptions): void {
  const { canvas, pinsLayer, offsets, local, gest, wx, wy, pointers, cam, ky, zoomAt, draw } = host;
  const { tsel, simplifyPreview, snapAt, snapRings, hitVertex, hitMidpoint, hitEdge, parts, hist, setHoverPart, setMsg, sx } = host;
  const { sy, prefs, scale, nearest, changed, snapIn } = host;
  canvas.addEventListener("pointermove", (e) => {
    const cr = canvas.getBoundingClientRect();
    pinsLayer.hover(e.clientX - cr.left, e.clientY - cr.top, offsets());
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
      return draw();
    }
    const free = e.ctrlKey || e.metaKey;
    if (tsel.tool === "polygon" || tsel.tool === "freehand") {
      const sn = free || simplifyPreview() ? null : snapAt(gest.cursor);
      gest.snapHint = sn ? { snap: sn, rings: snapRings() } : null;
    }
    if (!gest.drag) {
      if (tsel.tool === "select") {
        const over = hitVertex(x, y) || hitMidpoint(x, y) || hitEdge(x, y);
        const under = gest.cursor ? partAt(parts(), gest.cursor, hist.state.contested) : -1;
        canvas.style.cursor = gest.spaceHeld ? "grab" : over ? "pointer" : under >= 0 && hist.state.locked[under] === false ? "move" : "default";
        setHoverPart(under);
      }
      return draw();
    }
    if (gest.drag.kind === "pan") {
      cam.view.cx = gest.drag.v0.cx - (x - gest.drag.x0) / cam.view.k;
      cam.view.cy = Math.max(-90, Math.min(90, gest.drag.v0.cy + (y - gest.drag.y0) / (cam.view.k * ky)));
      cam.touched = true;
      return draw();
    }
    if (gest.drag.kind === "box") {
      gest.drag.x1 = x;
      gest.drag.y1 = y;
      if (gest.drag.refused && Math.hypot(x - gest.drag.x0, y - gest.drag.y0) >= 3) {
        setMsg(gest.drag.refused, "error");
        gest.drag.refused = "";
      }
      return draw();
    }
    if (gest.drag.kind === "free") {
      const last = gest.drag.pts[gest.drag.pts.length - 1];
      if (Math.hypot(sx(last[0]) - x, sy(last[1]) - y) >= 2) gest.drag.pts.push([wx(x), wy(y)]);
      return draw();
    }
    if (gest.drag.kind === "lvertex") {
      if (!gest.drag.moved && Math.hypot(x - gest.drag.x0, y - gest.drag.y0) < 3) return;
      gest.drag.moved = true;
      let at: Position = [gest.cursor[0], gest.cursor[1]];
      gest.snapHint = null;
      if (prefs.snapOn && !free) {
        const t = findSnap(gest.drag.rings, at, scale(), SNAP_PX, gest.drag.skip);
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
      const t = snapIn(gest.drag.rings, want, gest.drag.skip);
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
