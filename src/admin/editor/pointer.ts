/**
 * The editor's pointer input (G1 step 9): press, move and release on the map (draw, drag vertices, border points and
 * shapes, box-select, pan, pinch), double-click, the wheel zoom, and the right-click menu. Press, move, release and the
 * menu are the `pointer-*.ts` parts, attached where their code was so the listeners register in the same order; this
 * file keeps the options, `local`, the double-click and the wheel.
 */
import type { Position } from "../../shared/geo.ts";
import type { CombineTool } from "./combine-tool.ts";
import type { GestureState } from "./gesture-state.ts";
import type { History, Parts, VRef } from "./model.ts";
import type { PinsLayer } from "./pins-layer.ts";
import { attachPointerDown } from "./pointer-down.ts";
import { attachPointerMenu } from "./pointer-menu.ts";
import { attachPointerMove } from "./pointer-move.ts";
import { attachPointerUp } from "./pointer-up.ts";
import type { SnapPrefs } from "./snap-prefs.ts";
import type { LineCarry, Snap, SnapRing, vertexIndex } from "./snap.ts";
import type { ToolState } from "./tool-state.ts";
import type { ViewState } from "./view-state.ts";

export { SNAP_PX } from "./pointer-move.ts";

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
  attachPointerDown({
    canvas,
    hideMenu: (...a) => hideMenu(...a),
    local,
    pointers,
    gest,
    hist,
    tsel,
    endClashDrag,
    draw,
    cam,
    wx,
    wy,
    simplifyPreview,
    combineTool,
    toggleCombinePart,
    parts,
    hitBadge,
    snapAt,
    closesAt,
    traceTo,
    finishRing,
    closedAt,
    sx,
    sy,
    lineTarget,
    closeOpenLine,
    fillAt,
    hitLinePoint,
    lineDragSnap,
    changed,
    deleteLinePoint,
    hitVertex,
    deleteRefs,
    glued,
    beginClashDrag,
    nearest,
    dragSnap,
    lineBase,
    hitMidpoint,
    glue,
    vertexCap,
    setMsg,
    hitEdge,
    hitBorder,
    selectPart,
    togglePick,
    pickedNow,
    moveSet,
  });

  attachPointerMove({
    canvas,
    pinsLayer,
    offsets,
    local,
    gest,
    wx,
    wy,
    pointers,
    cam,
    ky,
    zoomAt,
    draw,
    tsel,
    simplifyPreview,
    snapAt,
    snapRings,
    hitVertex,
    hitMidpoint,
    hitEdge,
    parts,
    hist,
    setHoverPart,
    setMsg,
    sx,
    sy,
    prefs,
    scale,
    nearest,
    changed,
    snapIn,
  });

  attachPointerUp({
    pointers,
    gest,
    canvas,
    tsel,
    selectPart,
    hitBorder,
    pickRing,
    wx,
    parts,
    sx,
    nearest,
    sy,
    changed,
    cam,
    ky,
    prefs,
    snapRings,
    coastRings,
    snapIn,
    extendSkip,
    lineTarget,
    draw,
    finishLine,
    setMsg,
    closeOpenLine,
    finishRing,
    hist,
    endClashDrag,
    setHoverPart,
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

  const { hideMenu, undoDrawPoint } = attachPointerMenu({
    ctxMenu,
    gest,
    tsel,
    draw,
    canvas,
    local,
    hitVertex,
    parts,
    wx,
    wy,
    hist,
    hitBadge,
    selectPart,
    askDeletePart,
    deleteRefs,
  });

  return { hideMenu, local, undoDrawPoint };
}
