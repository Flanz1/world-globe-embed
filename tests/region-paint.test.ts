/**
 * src/shared/region-paint.ts, directly: part colours, a region's own overlaps and the paint spec built from them.
 * (Borders are in borders.test.ts, contested cells in shared-review-fixes.test.ts, stacked layers and legend rows in
 * multi-region.test.ts.)
 */
import { describe, expect, it } from "vitest";
import type { Ring } from "../src/shared/geo.ts";
import { hasContestedLayers, hasContestedMarks, partColours, paintSpecOf, regionClashes, regionPaintLayers, regionPaintSpec, type PaintInput } from "../src/shared/region-paint.ts";

/** A closed counter-clockwise box, as stored. */
const box = (w: number, s: number, e: number, n: number): Ring => [
  [w, s],
  [e, s],
  [e, n],
  [w, n],
  [w, s],
];

const legend = [
  { label: "Breza", color: "#c0392b" },
  { label: "Selbia", color: "#2e86c1" },
];

describe("partColours", () => {
  it("is each part's legend colour, else the region's own (no entry, own colour or out of range)", () => {
    expect(partColours({ color: "#111111", legend, parts: [1, -1, 0, 7] }, 5)).toEqual(["#2e86c1", "#111111", "#c0392b", "#111111", "#111111"]);
    expect(partColours({ color: "#111111", legend: [], parts: [] }, 0)).toEqual([]);
  });
});

describe("regionClashes", () => {
  it("lists the pairs of the region's own parts that overlap, lower index first", () => {
    const polys = [[box(0, 0, 10, 10)], [box(20, 0, 30, 10)], [box(5, 5, 15, 15)]];
    expect(regionClashes(polys).internal).toEqual([[0, 2]]);
    expect(regionClashes([[box(0, 0, 1, 1)], [box(2, 2, 3, 3)]]).internal).toEqual([]);
  });
});

describe("paintSpecOf", () => {
  const geometry = { type: "MultiPolygon" as const, coordinates: [[box(0, 0, 10, 10)], [box(5, 5, 15, 15)], [box(40, 0, 50, 10)]] };
  const r: PaintInput = { color: "#111111", legend, parts: [0, 1, 0], geometry };

  it("is plain without overlaps, borders or occupied parts: one fill layer per colour", () => {
    const spec = paintSpecOf(r, { internal: [] });
    expect(spec.plain).toBe(true);
    expect(spec.layers.map((l) => l.color).sort()).toEqual(["#2e86c1", "#c0392b"]);
    expect(spec.cells).toEqual([]);
    expect(spec.borders).toBeUndefined();
    expect(hasContestedMarks(spec)).toBe(false);
  });

  it("records each overlap both ways (front: only on the lower part) and marks contested land between colours", () => {
    const spec = paintSpecOf(r, { internal: [[1, 0], [2, 2], [0, 9]] });
    expect(spec.plain).toBe(false);
    expect(spec.layers).toEqual([]);
    // [2, 2] (a part with itself) and [0, 9] (no such part) are ignored.
    expect(spec.front).toEqual([[1], [], []]);
    expect(spec.overlaps).toEqual([[1], [0], []]);
    expect(spec.cells).toEqual([{ parts: [0, 1], outside: [], colors: ["#c0392b", "#2e86c1"] }]);
    expect(hasContestedMarks(spec)).toBe(true);
  });

  it("marks occupied parts, which count as contested on their own", () => {
    const spec = paintSpecOf({ ...r, occupied: [false, false, true] }, { internal: [] });
    expect(spec.plain).toBe(false);
    expect(spec.parts.map((p) => p.occupied === true)).toEqual([false, false, true]);
    expect(hasContestedMarks(spec)).toBe(true);
  });

  it("is what regionPaintSpec gives with the overlaps it works out itself", () => {
    expect(regionPaintSpec(r)).toEqual(paintSpecOf(r, regionClashes(geometry.coordinates)));
  });
});

describe("a lone region's layers", () => {
  it("is one layer at the region's fill opacity (0.35 when it has none)", () => {
    const r: PaintInput = { color: "#111111", legend, parts: [0], geometry: { type: "Polygon", coordinates: [box(0, 0, 1, 1)] } };
    expect(regionPaintLayers({ ...r, fillOpacity: 0.6 }).map((l) => l.opacity)).toEqual([0.6]);
    const [layer] = regionPaintLayers(r);
    expect(layer.opacity).toBe(0.35);
    expect(hasContestedLayers([layer])).toBe(false);
  });
});
