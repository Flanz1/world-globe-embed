/**
 * Compose-mode state for the unified Geometry | Compose map editor:
 * active mode, Compose tool, active paint swatch, selected annotation / part label / frame,
 * active canvas drag gesture, guide visibility, and cached screen hit boxes for 1:1 direct manipulation.
 */
import type { Position } from "../../shared/geo.ts";
import type { PinFeature } from "../../shared/pins.ts";
import { OWN_COLOUR, type MapAnnotation, type PartLabelOverride } from "../../shared/region.ts";

export type EditorMode = "geometry" | "compose";
export type ComposeTool = "select" | "frame" | "paint" | "label" | "callout";

export type ComposeSelection =
  | null
  | { kind: "part-label"; part: number }
  | { kind: "annotation"; id: string }
  | { kind: "pin-label"; pinId: string }
  | { kind: "frame" };

export type FrameHandle = "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w" | "move" | "new";

export type ComposeDrag =
  | { kind: "part-label"; part: number; x0: number; y0: number; at0: Position; autoAt: Position; base: (PartLabelOverride | null)[]; moved: boolean }
  | { kind: "part-anchor"; part: number; x0: number; y0: number; base: (PartLabelOverride | null)[]; moved: boolean }
  | { kind: "ann-text"; id: string; x0: number; y0: number; at0: Position; base: MapAnnotation[]; moved: boolean }
  | { kind: "ann-anchor"; id: string; x0: number; y0: number; base: MapAnnotation[]; moved: boolean }
  | { kind: "pin-icon"; pin: PinFeature; draft: PinFeature; x0: number; y0: number; moved: boolean }
  | { kind: "pin-caption"; pin: PinFeature; draft: PinFeature; x0: number; y0: number; ox: number; oy: number; moved: boolean }
  | { kind: "frame"; handle: FrameHandle; x0: number; y0: number; w0: Position; frame0: [number, number, number, number] | null; moved: boolean };

export interface ComposeLabelHit {
  kind: "part-label" | "annotation";
  part?: number;
  id?: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  anchor?: { x: number; y: number };
}

export interface ComposeFrameHandleHit {
  handle: FrameHandle;
  x: number;
  y: number;
}

export interface ComposeState {
  mode: EditorMode;
  tool: ComposeTool;
  /** Legend swatch index (or OWN_COLOUR) used by the Compose Paint tool. */
  paintSwatch: number;
  sel: ComposeSelection;
  drag: ComposeDrag | null;
  showGuides: boolean;
  /** Rebuilt every Compose render pass so pointer hit-testing matches drawn pixels 1:1. */
  labelHits: ComposeLabelHit[];
  frameHandles: ComposeFrameHandleHit[];
}

export function createComposeState(): ComposeState {
  return {
    mode: "geometry",
    tool: "select",
    paintSwatch: OWN_COLOUR,
    sel: null,
    drag: null,
    showGuides: true,
    labelHits: [],
    frameHandles: [],
  };
}
