/** The editor's pointer input (G1 step 9): press, move and release on the map (draw, drag vertices, border points and shapes, box-select, pan, pinch), double-click, the wheel zoom, and the right-click menu. */
import { MAX_VERTICES, douglasPeucker, simplifyRing, type Position } from "../../shared/geo.ts";
import { h } from "../dom.ts";
import type { CombineTool } from "./combine-tool.ts";
import type { GestureState } from "./gesture-state.ts";
import { countVertices, insertVertex, partAt, partsAt, ringProblem, translate, trimStrokeOvershoot, vkey, type History, type Parts, type VRef } from "./model.ts";
import type { PinsLayer } from "./pins-layer.ts";
import { CLOSE_R } from "./render.ts";
import type { SnapPrefs } from "./snap-prefs.ts";
import { carryLines, findSnap, followBorders, insertOnEdges, lineCarry, sharedEdges, type LineCarry, type Snap, type SnapRing, type vertexIndex } from "./snap.ts";
import type { ToolState } from "./tool-state.ts";
import type { ViewState } from "./view-state.ts";

/** A freehand stroke smaller than this on screen (px) is a slip, not an outline. */
const MIN_STROKE = 12;
export const SNAP_PX = 10;

export interface PointerOptions {
  canvas: HTMLCanvasElement;
  pointers: Map<number, { x: number; y: number; }>;
  gest: GestureState;
  hist: History;
  tsel: ToolState;
  endClashDrag: () => void;
  draw: () => void;
  cam: ViewState;
  wx: (x: number) => number;
  wy: (y: number) => number;
  simplifyPreview: () => Parts | null;
  combineTool: CombineTool;
  toggleCombinePart: (here: number[], badge: number) => void;
  parts: () => Parts;
  hitBadge: (x: number, y: number) => number;
  snapAt: (pos: Position, rings?: readonly SnapRing[], skip?: (ring: number) => boolean) => Snap | null;
  closesAt: (x: number, y: number) => boolean;
  traceTo: (next: Snap | null, from?: Snap | null) => Snap[];
  finishRing: (ring: Position[]) => boolean;
  closedAt: (ring: Position[], lon: number) => Position[];
  sx: (lon: number) => number;
  sy: (lat: number) => number;
  lineTarget: () => boolean;
  closeOpenLine: (lon?: number) => void;
  fillAt: (w0: Position) => void;
  hitLinePoint: (x: number, y: number) => { k: number; pos: Position; mid: boolean; } | null;
  lineDragSnap: (l: number) => { rings: SnapRing[]; skip: (ring: number) => boolean; };
  changed: (only?: "panel") => void;
  deleteLinePoint: (l: number, k: number) => void;
  hitVertex: (x: number, y: number) => VRef | null;
  deleteRefs: (refs: VRef[], label?: string) => void;
  glued: (refs: VRef[]) => VRef[];
  beginClashDrag: (moving: Iterable<number>) => void;
  nearest: (lon: number, near: number) => number;
  dragSnap: (base: Parts, refs: VRef[]) => { rings: SnapRing[]; skip: (ring: number) => boolean; };
  lineBase: (base: Parts) => { baseLines: Position[][]; carry: LineCarry; };
  hitMidpoint: (x: number, y: number) => { p: number; r: number; i: number; pos: Position; } | null;
  glue: () => { version: number; index: ReturnType<typeof vertexIndex>; glued: Set<string>; };
  vertexCap: number;
  setMsg: (text: string, kind?: "muted" | "error" | "ok") => void;
  hitEdge: (x: number, y: number) => { p: number; r: number; } | null;
  hitBorder: (x: number, y: number) => number;
  selectPart: (p: number, hint?: string) => void;
  togglePick: (p: number) => void;
  pickedNow: () => number[];
  moveSet: (p: number | null) => { parts: number[] | null; } | { refused: string; };
  pinsLayer: PinsLayer;
  offsets: () => number[];
  ky: number;
  zoomAt: (f: number, x: number, y: number) => void;
  snapRings: () => SnapRing[];
  setHoverPart: (p: number) => void;
  prefs: SnapPrefs;
  scale: () => { k: number; ky: number; };
  snapIn: (rings: readonly SnapRing[], pos: Position, skip?: (ring: number) => boolean) => Snap | null;
  pickRing: (ring: { p: number; r: number; }, add: boolean) => void;
  coastRings: (tol?: number) => SnapRing[];
  extendSkip: (ri: number) => boolean;
  finishLine: (line: Position[]) => boolean;
  ctxMenu: HTMLDivElement;
  askDeletePart: (p: number) => Promise<void>;
}

export interface Pointer {
  hideMenu: () => void;
  local: (e: { clientX: number; clientY: number; }) => { x: number; y: number; };
  undoDrawPoint: () => void;
}

export function attachPointer(host: PointerOptions): Pointer {
  const { canvas, pointers, gest, hist, tsel, endClashDrag, draw, cam, wx, wy, simplifyPreview, combineTool } = host;
  const { toggleCombinePart, parts, hitBadge, snapAt, closesAt, traceTo, finishRing, closedAt, sx, sy, lineTarget, closeOpenLine } = host;
  const { fillAt, hitLinePoint, lineDragSnap, changed, deleteLinePoint, hitVertex, deleteRefs, glued, beginClashDrag, nearest, dragSnap, lineBase } = host;
  const { hitMidpoint, glue, vertexCap, setMsg, hitEdge, hitBorder, selectPart, togglePick, pickedNow, moveSet, pinsLayer, offsets } = host;
  const { ky, zoomAt, snapRings, setHoverPart, prefs, scale, snapIn, pickRing, coastRings, extendSkip, finishLine, ctxMenu } = host;
  const { askDeletePart } = host;
  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  canvas.addEventListener("pointerdown", (e) => {
    canvas.focus();
    hideMenu();
    const { x, y } = local(e);
    pointers.set(e.pointerId, { x, y });
    canvas.setPointerCapture(e.pointerId);
    if (pointers.size === 2) {
      // Pinch: abandon whatever the first finger started.
      if (gest.drag && gest.drag.kind !== "pan" && hist.dragging) hist.cancel();
      gest.drag = null;
      tsel.problem = null;
      endClashDrag();
      gest.snapHint = null;
      const [a, b] = [...pointers.values()];
      gest.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
      draw();
      return;
    }
    if (e.button === 2) return;
    if (e.button === 1 || gest.spaceHeld) {
      e.preventDefault();
      gest.drag = { kind: "pan", x0: x, y0: y, v0: { ...cam.view } };
      canvas.style.cursor = "grabbing";
      return;
    }
    const w0: Position = [wx(x), wy(y)];
    if (simplifyPreview()) return;
    if (combineTool.state) return void toggleCombinePart(partsAt(parts(), w0, hist.state.contested), hitBadge(x, y));
    const free = e.ctrlKey || e.metaKey;
    if (tsel.tool === "polygon") {
      const sn = free ? null : snapAt(w0);
      const at = sn ? sn.pos : w0;
      if (!gest.drawing) {
        gest.drawing = [at];
        gest.drawSnaps = [sn];
        gest.strokeAt = [];
      } else if (closesAt(x, y)) {
        // Closing on the first point: follow the border back to it when both ends are on one.
        const tr = free ? [] : traceTo(gest.drawSnaps[0]);
        gest.traceFlip = false;
        return void finishRing(closedAt([...gest.drawing, ...tr.map((t) => t.pos)], w0[0]));
      } else {
        const last = gest.drawing[gest.drawing.length - 1];
        if (Math.hypot(sx(last[0]) - sx(at[0]), sy(last[1]) - sy(at[1])) > 2) {
          for (const t of traceTo(sn)) {
            gest.drawing.push(t.pos);
            gest.drawSnaps.push(t);
          }
          gest.drawing.push(at);
          gest.drawSnaps.push(sn);
        }
      }
      gest.traceFlip = false;
      return draw();
    }
    if (tsel.tool === "freehand") {
      // An open line (Keep open): tapping its first point closes it.
      if (gest.drawing && !lineTarget() && closesAt(x, y)) return void closeOpenLine(w0[0]);
      gest.drag = { kind: "free", pts: [w0] };
      return draw();
    }
    if (tsel.tool === "fill") return void fillAt(w0);
    // Select tool.
    gest.edgePick = null;
    if (tsel.selLine >= 0 && !simplifyPreview()) {
      const lh = hitLinePoint(x, y);
      if (lh) {
        const lines = hist.state.lines ?? [];
        if (lh.mid) {
          // A midpoint of the selected border: insert a point there and drag it.
          const next = lines.map((l) => l.map(([qx, qy]) => [qx, qy] as Position));
          next[tsel.selLine].splice(lh.k + 1, 0, [lh.pos[0], lh.pos[1]]);
          hist.begin();
          hist.preview({ ...hist.state, lines: next });
          gest.drag = { kind: "lvertex", l: tsel.selLine, k: lh.k + 1, base: next, x0: x, y0: y, moved: true, ...lineDragSnap(tsel.selLine) };
          return changed();
        }
        if (e.altKey) return deleteLinePoint(tsel.selLine, lh.k);
        hist.begin();
        gest.drag = { kind: "lvertex", l: tsel.selLine, k: lh.k, base: lines, x0: x, y0: y, moved: false, ...lineDragSnap(tsel.selLine) };
        return draw();
      }
    }
    const v = hitVertex(x, y);
    if (v) {
      if (e.altKey) return deleteRefs([v]);
      const k = vkey(v);
      const was = tsel.selection.has(k);
      if (!was) {
        if (!e.shiftKey) tsel.selection.clear();
        tsel.selection.set(k, v);
      }
      const chosen = [...tsel.selection.values()];
      // Attached vertices (other parts' vertices on the same spot) come along, unless Ctrl pulls this one free.
      const refs = free ? chosen : glued(chosen);
      const vp = parts()[v.p][v.r][v.i];
      beginClashDrag(refs.map((r) => r.p));
      hist.begin();
      gest.drag = {
        kind: "vertex",
        base: parts(),
        refs,
        grab: v,
        x0: x,
        y0: y,
        w0: [nearest(vp[0], w0[0]), vp[1]],
        moved: false,
        label: chosen.length > 1 ? `Move ${chosen.length} vertices` : "Move vertex",
        toggle: was && e.shiftKey,
        ...dragSnap(parts(), refs),
        ...lineBase(parts()),
      };
      return draw();
    }
    const m = hitMidpoint(x, y);
    if (m) {
      // On a shared border the vertex goes into both sides, attached.
      const edges = [{ p: m.p, r: m.r, i: m.i }, ...(free ? [] : sharedEdges(parts(), m.p, m.r, m.i, glue().index))];
      if (countVertices(parts()) + edges.length > vertexCap) return setMsg(`That would go over the ${MAX_VERTICES.toLocaleString()}-vertex limit.`, "error");
      beginClashDrag(edges.map((q) => q.p));
      hist.begin();
      const ins = edges.length > 1 ? insertOnEdges(parts(), edges, m.pos) : (({ parts: ps, v: nv }) => ({ parts: ps, refs: [nv] }))(insertVertex(parts(), m.p, m.r, m.i, m.pos));
      const grab = ins.refs.find((q) => q.p === m.p && q.r === m.r) ?? ins.refs[0];
      hist.preview({ ...hist.state, parts: ins.parts });
      tsel.selection = new Map([[vkey(grab), grab]]);
      gest.drag = {
        kind: "vertex",
        base: ins.parts,
        refs: ins.refs,
        grab,
        x0: x,
        y0: y,
        w0: [nearest(m.pos[0], w0[0]), m.pos[1]],
        moved: true,
        label: "Insert vertex",
        toggle: false,
        ...dragSnap(ins.parts, ins.refs),
        ...lineBase(ins.parts),
      };
      changed();
      return;
    }
    // On a province border (and not on an outline): a click selects it, a drag draws a selection box.
    if (!e.altKey && !hitEdge(x, y) && hitBorder(x, y) >= 0) {
      gest.drag = { kind: "box", x0: x, y0: y, x1: x, y1: y, add: e.shiftKey };
      return;
    }
    // On a line: a click selects its ring, a drag falls through to the usual part move / box select.
    if (!e.altKey) gest.edgePick = hitEdge(x, y);
    const here = partsAt(parts(), w0, hist.state.contested);
    const badge = hitBadge(x, y);
    if (e.altKey && here.length) {
      // Alt+click: the next part under the pointer (topmost first, wrapping round).
      const same = tsel.cycle && Math.hypot(tsel.cycle.x - x, tsel.cycle.y - y) < 4 && tsel.cycle.list.join() === here.join();
      const i = same ? (tsel.cycle!.i + 1) % here.length : (here.indexOf(tsel.selPart) + 1) % here.length;
      tsel.cycle = { x, y, list: here, i };
      selectPart(here[i], `Part ${here[i] + 1} (${i + 1} of ${here.length} here, Alt+click for the next)`);
      return;
    }
    // A click keeps the selected part when it's under the pointer (picked with Alt+click), else takes the topmost.
    const p = badge >= 0 ? badge : here.includes(tsel.selPart) ? tsel.selPart : (here[0] ?? -1);
    if (p >= 0) {
      tsel.cycle = null;
      if (e.shiftKey && !e.ctrlKey && !e.metaKey) return togglePick(p);
      const i = here.indexOf(p);
      if (tsel.picked.length && !pickedNow().includes(p)) tsel.picked = [];
      selectPart(p, here.length > 1 && i >= 0 ? `Part ${p + 1} (${i + 1} of ${here.length} here, Alt+click for the next)` : "");
      const whole = e.ctrlKey || e.metaKey;
      const plan = moveSet(whole ? null : p);
      // Locked: the drag draws a selection box instead (to pick the part's vertices), and says why.
      if ("refused" in plan) {
        gest.drag = { kind: "box", x0: x, y0: y, x1: x, y1: y, add: e.shiftKey, refused: plan.refused };
        return;
      }
      const moving = plan.parts;
      beginClashDrag(moving ?? parts().map((_, k) => k));
      hist.begin();
      const baseLines = hist.state.lines ?? [];
      gest.drag = { kind: "shape", base: parts(), part: moving, w0, moved: false, baseLines, carry: lineCarry(parts(), baseLines, hist.state.contested) };
      canvas.style.cursor = "move";
      return;
    }
    gest.drag = { kind: "box", x0: x, y0: y, x1: x, y1: y, add: e.shiftKey };
  });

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
  canvas.addEventListener("dblclick", (e) => {
    if (tsel.tool !== "polygon" || !gest.drawing) return;
    e.preventDefault();
    // The double-click's second click added a point on top of the previous one; drop only that trailing duplicate so traced border vertices stay intact.
    const pts = gest.drawing.slice();
    while (pts.length >= 2) {
      const a = pts[pts.length - 2];
      const b = pts[pts.length - 1];
      if (Math.hypot(sx(b[0]) - sx(a[0]), sy(b[1]) - sy(a[1])) > 3) break;
      pts.pop();
    }
    if (lineTarget()) {
      if (pts.length >= 2) finishLine(pts);
    } else if (pts.length >= 3) finishRing(pts);
  });
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const { x, y } = local(e);
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      zoomAt(Math.exp(-dy * 0.002), x, y);
    },
    { passive: false },
  );

  /* ── Context menu: right-click → Delete ── */
  function hideMenu(): void {
    ctxMenu.hidden = true;
  }
  /** Backspace or right-click while drawing: take back the last point (repeatable, back to nothing). */
  function undoDrawPoint(): void {
    if (!gest.drawing) return;
    if (tsel.tool === "freehand" && gest.strokeAt.length) gest.drawing.length = Math.min(gest.drawing.length, gest.strokeAt.pop()!);
    else gest.drawing.pop();
    gest.drawSnaps.length = gest.drawing.length;
    if (!gest.drawing.length) gest.drawing = null;
    draw();
  }
  canvas.addEventListener("contextmenu", (e) => {
    e.preventDefault(); // the browser menu never opens on the map
    if (gest.drawing) {
      hideMenu();
      return undoDrawPoint();
    }
    if (tsel.tool !== "select") return;
    const { x, y } = local(e);
    const v = hitVertex(x, y);
    if (!v) {
      // Inside a part: offer to delete the whole part.
      const here = partsAt(parts(), [wx(x), wy(y)], hist.state.contested);
      const badge = hitBadge(x, y);
      const p = badge >= 0 ? badge : here.includes(tsel.selPart) ? tsel.selPart : (here[0] ?? -1);
      if (p < 0) return hideMenu();
      selectPart(p);
      ctxMenu.replaceChildren(
        h("button", { type: "button", role: "menuitem", className: "danger-item", textContent: `Delete part ${p + 1}…`, onclick: () => (hideMenu(), void askDeletePart(p)) }),
      );
      ctxMenu.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      ctxMenu.hidden = false;
      (ctxMenu.firstElementChild as HTMLElement).focus();
      return;
    }
    const refs = tsel.selection.has(vkey(v)) && tsel.selection.size > 1 ? [...tsel.selection.values()] : [v];
    ctxMenu.replaceChildren(
      h("button", { type: "button", role: "menuitem", textContent: refs.length > 1 ? `Delete ${refs.length} vertices` : "Delete", onclick: () => (hideMenu(), deleteRefs(refs)) }),
    );
    ctxMenu.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    ctxMenu.hidden = false;
    (ctxMenu.firstElementChild as HTMLElement).focus();
  });

  return { hideMenu, local, undoDrawPoint };
}
