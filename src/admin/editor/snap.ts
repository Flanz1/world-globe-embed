/**
 * Snapping, border tracing and attached (glued) vertices for the region editor. Pure functions, no
 * DOM, so they're unit-tested directly.
 *
 * Distances are in screen pixels: a longitude difference times `k` (pixels per degree), a latitude
 * difference times `k * ky` (ky = 2 / aspect, as on the flat map). Rings are open and unwrapped, as in
 * model.ts; a point is compared with the copy of a ring nearest to it, so snapping works across the
 * antimeridian and in every copy of the wrapped map.
 *
 * The code lives in snap-*.ts, one concern each (snap rings, the spatial index, finding a snap, tracing along a
 * border, glued vertices, province borders that follow their part). This module re-exports them, so importers use
 * it as before; the parts import one another, never this module.
 */
export { type SnapRing, type Snap, type Scale, snapRing, borderLoop, partRings } from "./snap-rings.ts";
export { findSnap } from "./snap-find.ts";
export { type TracePoint, tracePath, traceBetween, followBorders } from "./snap-trace.ts";
export { vertexIndex, withGlued, sharedEdges, insertOnEdges } from "./snap-glue.ts";
export { lineOwners, type LinePin, linePins, type LineCarry, lineCarry, carryLines } from "./snap-lines.ts";
export { posKey } from "../../shared/geo.ts";
