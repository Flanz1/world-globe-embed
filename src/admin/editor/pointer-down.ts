/** Pressing the pointer on the editor's map (pointer.ts): starts a pinch or pan, adds a point to the outline being drawn, a freehand stroke, a fill, or (Select) a border point, vertex, midpoint, part or box drag. */
import { MAX_VERTICES, type Position } from "../../shared/geo.ts";
import type { CombineTool } from "./combine-tool.ts";
import type { GestureState } from "./gesture-state.ts";
import { countVertices, insertVertex, partsAt, vkey, type History, type Parts, type VRef } from "./model.ts";
import { insertOnEdges, lineCarry, sharedEdges, type LineCarry, type Snap, type SnapRing, type vertexIndex } from "./snap.ts";
import type { ToolState } from "./tool-state.ts";
import type { ViewState } from "./view-state.ts";

export interface PointerDownOptions {
  canvas: HTMLCanvasElement;
  /** Closes the right-click menu. */
  hideMenu: () => void;
  /** Canvas pixels of a pointer event. */
  local: (e: { clientX: number; clientY: number }) => { x: number; y: number };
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
}

export function attachPointerDown(host: PointerDownOptions): void {
  const { canvas, hideMenu, local, pointers, gest, hist, tsel, endClashDrag, draw, cam, wx, wy } = host;
  const { simplifyPreview, combineTool, toggleCombinePart, parts, hitBadge, snapAt, closesAt, traceTo, finishRing, closedAt, sx, sy } = host;
  const { lineTarget, closeOpenLine, fillAt, hitLinePoint, lineDragSnap, changed, deleteLinePoint, hitVertex, deleteRefs, glued, beginClashDrag, nearest } = host;
  const { dragSnap, lineBase, hitMidpoint, glue, vertexCap, setMsg, hitEdge, hitBorder, selectPart, togglePick, pickedNow, moveSet } = host;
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

}
