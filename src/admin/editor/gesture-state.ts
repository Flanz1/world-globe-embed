/** The editor's gesture in progress: the outline being drawn and where it snapped, a drag (vertices, a border point, a shape, the view, a box, a freehand stroke), a pinch, and the keys held for it. */
import type { Position } from "../../shared/geo.ts";
import type { Parts, VRef } from "./model.ts";
import type { LineCarry, Snap, SnapRing } from "./snap.ts";
import type { View } from "./view-state.ts";

export type Drag =
  | {
      kind: "vertex";
      base: Parts;
      refs: VRef[];
      grab: VRef;
      x0: number;
      y0: number;
      w0: Position;
      moved: boolean;
      label: string;
      toggle: boolean;
      /** Snap targets for this drag, leaving out the rings being reshaped. */
      rings: SnapRing[];
      skip: (ring: number) => boolean;
      /** Province borders as they were, and which points sit on outlines (they follow the vertices). */
      baseLines: Position[][];
      carry: LineCarry;
    }
  | { kind: "lvertex"; l: number; k: number; base: Position[][]; x0: number; y0: number; moved: boolean; rings: SnapRing[]; skip: (ring: number) => boolean }
  | { kind: "shape"; base: Parts; part: number[] | null; w0: Position; moved: boolean; baseLines: Position[][]; carry: LineCarry }
  | { kind: "pan"; x0: number; y0: number; v0: View }
  | { kind: "box"; x0: number; y0: number; x1: number; y1: number; add: boolean; refused?: string }
  | { kind: "free"; pts: Position[] }
  | null;

export interface GestureState {
  /** The outline (or line) being drawn, or null. */
  drawing: Position[] | null;
  /** Where the pointer is on the map while drawing, or null. */
  cursor: Position | null;
  /** Per point of `drawing`: where it snapped (null for a free point), for tracing along a border. */
  drawSnaps: (Snap | null)[];
  /** Where the pointer would snap right now (drawn as a ring), with the rings it refers to. */
  snapHint: { snap: Snap; rings: readonly SnapRing[] } | null;
  /** Tab while drawing: trace the other way round the border. */
  traceFlip: boolean;
  /** Where each freehand stroke of the open line starts in `drawing` (Backspace takes back one stroke). */
  strokeAt: number[];
  /** The part an Extend shape is added to (-1: the part the shape starts in). */
  extendTarget: number;
  /** Space is held: dragging pans the map. */
  spaceHeld: boolean;
  drag: Drag;
  /** The ring whose line is under a press; a click (no drag) on it selects all that ring's vertices. */
  edgePick: { p: number; r: number } | null;
  /** Two fingers on the map: their distance and midpoint when last seen. */
  pinch: { d: number; mx: number; my: number } | null;
}

export function createGestureState(): GestureState {
  return { drawing: null, cursor: null, drawSnaps: [], snapHint: null, traceFlip: false, strokeAt: [], extendTarget: -1, spaceHeld: false, drag: null, edgePick: null, pinch: null };
}
