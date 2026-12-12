/** The editor's tool and selection: which tool is on and what it draws, the selected part, picks, vertices and border, and the part under the pointer. */
import { OWN_COLOUR } from "../../shared/region.ts";
import type { RingProblem, VRef } from "./model.ts";

export type Tool = "select" | "polygon" | "freehand" | "fill";
/** What the polygon and freehand tools draw: a part, a shape to cut away, a split line, land to add to a part or a province border. */
export type DrawTarget = "part" | "cut" | "split" | "extend" | "border";

export interface ToolState {
  tool: Tool;
  target: DrawTarget;
  /** The drawing tool Add part, Cut and Split use: freehand until the polygon tool is picked. */
  drawTool: "polygon" | "freehand";
  /** The colour (legend index, or OWN_COLOUR) a part drawn with Add part goes into: set by a folder's "+ Part". */
  newPartStyle: number;
  /** Whether the part being drawn becomes a contested (occupied) area ("Add contested area"). */
  newPartOccupied: boolean;
  /** The selected part (-1 for none): click inside it, its badge or its row. Separate from the vertex selection. */
  selPart: number;
  /** Parts picked together with Shift+click (in the order picked; the first keeps its place when combined), and the history version they were picked at. */
  picked: number[];
  pickedVersion: number;
  /** The selected province border (-1 for none): click its line. */
  selLine: number;
  /** Alt+click cycling through the parts under one spot. */
  cycle: { x: number; y: number; list: number[]; i: number } | null;
  pickHint: string;
  /** The selected vertices, by vertex key. */
  selection: Map<string, VRef>;
  /** What is wrong with the outline being drawn or edited (shown on the map), or null. */
  problem: RingProblem | null;
  /** Part under the pointer, on the map or in the side panel's Parts list, or -1. */
  hoverPart: number;
}

export function createToolState(): ToolState {
  return {
    tool: "select",
    target: "part",
    drawTool: "freehand",
    newPartStyle: OWN_COLOUR,
    newPartOccupied: false,
    selPart: -1,
    picked: [],
    pickedVersion: -1,
    selLine: -1,
    cycle: null,
    pickHint: "",
    selection: new Map<string, VRef>(),
    problem: null,
    hoverPart: -1,
  };
}
