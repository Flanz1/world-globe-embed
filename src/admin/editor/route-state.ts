/**
 * The Route tool's state (route-tool.ts): the open route and its sections, what the last draw put on screen, and the
 * gesture under way. One object per Route tool, shared by its parts (route-layer, route-pointer, route-form,
 * route-save). `prefs` outlives the tool: the kind of the last route and the Snap to pins switch, kept while the page is
 * open.
 */
import type { Position } from "../../shared/geo.ts";
import type { RouteFeature, RouteKind } from "../../shared/routes.ts";

export type Pt = { x: number; y: number };

export type Gesture = { kind: "vertex"; li: number; i: number } | { kind: "map"; x: number; y: number; t: number; moved: boolean } | { kind: "pinch"; d: number; mx: number; my: number } | null;

export const prefs: {
  /** The kind of the last route, so drawing several in a row doesn't mean choosing it each time. */
  lastKind: RouteKind;
  snapPins: boolean;
} = { lastKind: "road", snapPins: true };

export interface RouteState {
  on: boolean;
  /** The open route: a saved one (its id), "new", or null. */
  selected: string | null;
  draft: RouteFeature | null;
  /** The draft's sections while it is edited (its geometry is rebuilt from them on save). */
  lines: Position[][];
  /** The section being drawn (an index into `lines`), or null when not drawing. */
  drawing: number | null;
  hoverAt: Position | null;
  snapshot: string;
  busy: boolean;
  /** What the last draw put on screen: each route's runs (by id, "new" for a new one), and the open route's handles. */
  drawn: Map<string, Pt[][]>;
  vertexHandles: { li: number; i: number; x: number; y: number }[];
  midHandles: { li: number; i: number; x: number; y: number; at: Position }[];
  gesture: Gesture;
  /** The pointers down on the map (two: a pinch). */
  pts: Map<number, Pt>;
}

export function createRouteState(): RouteState {
  return {
    on: false,
    selected: null,
    draft: null,
    lines: [],
    drawing: null,
    hoverAt: null,
    snapshot: "",
    busy: false,
    drawn: new Map<string, Pt[][]>(),
    vertexHandles: [],
    midHandles: [],
    gesture: null,
    pts: new Map<number, Pt>(),
  };
}
