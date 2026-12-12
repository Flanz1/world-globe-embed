/**
 * The region editor's data model: pure functions on an immutable-ish state, plus an undo/redo
 * command stack. No DOM here, so it is unit-tested directly.
 *
 * Shape coordinates are [lon, lat] in the map image's frame. In the editor every ring is *open*
 * (no repeated closing position) and *unwrapped* (longitudes continuous along the ring, so a ring
 * across the antimeridian may run from 170 to 190). toStoredGeometry() wraps and closes them on save.
 *
 * The model lives in model-*.ts, one concern each (state, validity, edits, cutting, locks, contested zones,
 * labels, colours and the legend, shape tidying, undo/redo). This module re-exports them, so importers use it
 * as before; the parts import one another, never this module.
 */
export { type Parts, type EditorLegendEntry, type RegionProps, type EditorState, OCCUPIED, isOccupied, setOccupied, type VRef, vkey, cloneParts, cloneState, stateOf, countVertices, partsFromGeometry, toGeometry } from "./model-state.ts";
export { type RingProblem, ringProblem } from "./model-validity.ts";
export { moveVertices, insertVertex, deleteParts, deleteVertices, ringRefs, fullyChosenRings, translate, addPart, addHole } from "./model-edits.ts";
export { SPLIT_GAP, type CutResult, cutParts, lineStrips, splitParts, partAt, partsAt } from "./model-cut.ts";
export { setLocked, planMove } from "./model-locks.ts";
export { remapContested, contestedProblem, setContested, zonesOf } from "./model-contested.ts";
export { simplifyParts, smoothParts, trimStrokeOvershoot } from "./model-shape.ts";
export { setLabelHidden, setLabelsHidden } from "./model-labels.ts";
export { toStyledGeometry, removeLegendEntry, moveLegendEntry, reorderPart, layerTarget, LEGEND_PALETTE, nextLegendColour } from "./model-legend.ts";
export { HISTORY_LIMIT, History } from "./model-history.ts";
export { partAnchor, pointSegmentDistance } from "../../shared/geo.ts";
