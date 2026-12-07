import { describe, expect, it } from "vitest";
import { findSpots, MAX_WIDTH, type SpotRegion } from "../src/shared/gaps.ts";
import { checkHealth, healthMarkdown, type HealthInput } from "../src/shared/health.ts";
import type { Position } from "../src/shared/geo.ts";
import type { RegionFeature } from "../src/shared/region.ts";

const frame = { north: 0, south: 0, shift: 0 };
const box = (x0: number, y0: number, x1: number, y1: number): Position[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const reg = (id: string, ...rects: Position[][]): SpotRegion => ({
  id,
  geometry: rects.length === 1 ? { type: "Polygon", coordinates: [rects[0]] } : { type: "MultiPolygon", coordinates: rects.map((r) => [r]) },
});
/** Regions that wall in the strip y 0..10: one above, one below, A and B at its sides. */
const walls = (xa: number, xb: number, w = 20) => [reg("above", box(xa - 5, 10, xb + 5, 10 + w)), reg("below", box(xa - 5, -w, xb + 5, 0))];

describe("gaps and slivers", () => {
  it("finds a thin strip of unclaimed land between two regions", () => {
    const spots = findSpots([reg("a", box(0, 0, 10, 10)), reg("b", box(10.05, 0, 20, 10)), ...walls(0, 20)], frame);
    expect(spots).toHaveLength(1);
    expect(spots[0].kind).toBe("gap");
    expect(spots[0].regions.slice().sort()).toEqual(expect.arrayContaining(["a", "b"]));
    // About 0.05° × 10°, in the middle of the strip.
    expect(spots[0].area * 4 * Math.PI * 8100 * 8100).toBeGreaterThan(0.4 * 0.05 * 10 * 141.4 ** 2 * 0.9);
    expect(spots[0].at[0]).toBeCloseTo(10.025, 1);
    expect(spots[0].at[1]).toBeCloseTo(5, 0);
  });

  it("finds a small enclosed pocket of any shape, but not a big one", () => {
    const around = (hole: number) => [reg("a", box(0, 0, 10, 20)), reg("b", box(10 + hole, 0, 20, 20)), reg("c", box(10, 0, 10 + hole, 5)), reg("d", box(10, 5 + hole, 10 + hole, 20))];
    expect(findSpots(around(0.2), frame).map((s) => s.kind)).toEqual(["gap"]);
    expect(findSpots(around(0.9), frame)).toEqual([]);
  });

  it("finds a thin overlap of two regions", () => {
    const spots = findSpots([reg("a", box(0, 0, 10, 10)), reg("b", box(9.95, 0, 20, 10)), ...walls(0, 20)], frame);
    expect(spots).toHaveLength(1);
    expect(spots[0].kind).toBe("sliver");
    expect(spots[0].regions.slice().sort()).toEqual(["a", "b"]);
  });

  it("leaves a big deliberate overlap alone", () => {
    expect(findSpots([reg("a", box(0, 0, 10, 10)), reg("b", box(5, 0, 15, 10)), ...walls(0, 15)], frame)).toEqual([]);
  });

  it("leaves a region that lies inside another alone", () => {
    expect(findSpots([reg("a", box(0, 0, 10, 10)), reg("inside", box(4.9, 4.9, 5.1, 5.1))], frame)).toEqual([]);
  });

  it("leaves borders that match exactly alone, and so the sea and big unclaimed land", () => {
    expect(findSpots([reg("a", box(0, 0, 10, 10)), reg("b", box(10, 0, 20, 10))], frame)).toEqual([]);
    expect(findSpots([reg("a", box(0, 0, 10, 10)), reg("b", box(10 + MAX_WIDTH * 4, 0, 20, 10))], frame)).toEqual([]);
  });

  it("doesn't compare the parts of one region with each other", () => {
    expect(findSpots([reg("a", box(0, 0, 10, 10), box(9.95, 0, 20, 10)), reg("far", box(50, 0, 60, 10))], frame)).toEqual([]);
  });

  it("finds a spot across the antimeridian", () => {
    const ring = (y0: number, y1: number, ...xs: number[]): Position[] => [[xs[0], y0], [xs[1], y0], [xs[1], y1], [xs[0], y1], [xs[0], y0]];
    const spots = findSpots(
      [
        reg("west", ring(0, 10, 170, 180)),
        reg("east", ring(0, 10, -179.95, -170)),
        // The walls cross the antimeridian: an edge takes the shorter way round.
        reg("above", [[165, 10], [-165, 10], [-165, 30], [165, 30], [165, 10]]),
        reg("below", [[165, -20], [-165, -20], [-165, 0], [165, 0], [165, -20]]),
      ],
      frame,
    );
    expect(spots.map((s) => s.kind)).toEqual(["gap"]);
    expect(Math.abs(spots[0].at[0])).toBeGreaterThan(179);
  });

  it("finds the same spot wherever the regions are drawn on the globe's copies", () => {
    const at = (dx: number) => findSpots([reg("a", box(dx, 0, dx + 10, 10)), reg("b", box(dx + 10.05, 0, dx + 20, 10)), ...walls(dx, dx + 20)], frame);
    expect(at(0).map((s) => s.kind)).toEqual(at(100).map((s) => s.kind));
    expect(at(0).map((s) => s.kind)).toEqual(at(-200).map((s) => s.kind));
  });

  it("works out areas with the slot's pole padding", () => {
    const regions = [reg("a", box(0, 0, 10, 10)), reg("b", box(10.05, 0, 20, 10)), ...walls(0, 20)];
    const plain = findSpots(regions, frame)[0].area;
    const padded = findSpots(regions, { north: 20, south: 20, shift: 0 })[0].area;
    expect(padded).toBeLessThan(plain);
  });
});

const feature = (id: string, ring: Position[], extra: Partial<RegionFeature["properties"]> = {}): { id: string; feature: RegionFeature } => ({
  id,
  feature: { type: "Feature", id, properties: { slot: "s", map: "m", color: "#fff", ...extra }, geometry: { type: "Polygon", coordinates: [ring] } } as RegionFeature,
});
const input = (categories: HealthInput["categories"], slot: Record<string, unknown> = {}): HealthInput => ({
  regions: [
    feature("a", box(0, 0, 10, 10)),
    feature("b", box(10.05, 0, 20, 10)),
    feature("above", box(-5, 10, 25, 30)),
    feature("below", box(-5, -20, 25, 0)),
  ],
  pins: [],
  categories,
  slots: { slots: { s: { map: "m", ...slot } } },
});
const folder = (id: string, regions: string[], parent?: string) => ({ id, name: id, regions, ...(parent ? { parent } : {}) });

describe("gaps and slivers in the health check", () => {
  it("are left out unless asked for", () => {
    expect(checkHealth(input({ categories: [folder("k", ["a", "b", "above", "below"])] }))).toEqual([]);
  });

  it("report a gap as a notice with its place, in km² when the slot has a radius", () => {
    const issues = checkHealth(input({ categories: [folder("k", ["a", "b", "above", "below"])] }, { radius: 8100 }), { spots: true });
    const gap = issues.find((i) => i.code === "gap")!;
    expect(gap.severity).toBe("notice");
    expect(gap.spot!.regions).toEqual(expect.arrayContaining(["a", "b"]));
    expect(gap.spot!.areaKm2).toBeGreaterThan(0);
    expect(gap.message).toMatch(/Unclaimed strip between .* about [\d.,]+ km²/);
    expect(healthMarkdown(issues)).toContain("At longitude 10.0");
  });

  it("say how much of the map it is when the slot has no radius", () => {
    const gap = checkHealth(input({ categories: [folder("k", ["a", "b", "above", "below"])] }), { spots: true }).find((i) => i.code === "gap")!;
    expect(gap.spot!.areaKm2).toBeUndefined();
    expect(gap.message).toMatch(/% of the map/);
  });

  it("only compare regions of one top-level folder, however deep they sit", () => {
    const same = { categories: [folder("country", []), folder("north", ["a", "above"], "country"), folder("south", ["b", "below"], "country")] };
    expect(checkHealth(input(same), { spots: true }).some((i) => i.code === "gap")).toBe(true);
    const apart = { categories: [folder("country", ["a", "above"]), folder("religion", ["b", "below"])] };
    expect(checkHealth(input(apart), { spots: true }).filter((i) => i.spot)).toEqual([]);
  });

  it("skip a linked region, which repeats its members' borders", () => {
    const i = input({ categories: [folder("k", ["a", "b", "above", "below"])] });
    i.regions[1] = feature("b", box(10.05, 0, 20, 10), { linked: ["x"] });
    expect(checkHealth(i, { spots: true }).filter((x) => x.spot)).toEqual([]);
  });

  it("only compare regions drawn on the same slot", () => {
    const i = input({ categories: [folder("k", ["a", "b", "above", "below"])] });
    i.regions[1] = feature("b", box(10.05, 0, 20, 10), { slot: "other" });
    i.slots.slots.other = { map: "m" };
    expect(checkHealth(i, { spots: true }).filter((x) => x.spot)).toEqual([]);
  });
});

describe("gaps that run across several blocks", () => {
  const DEG = Math.PI / 180;
  /** A gap 0.05° wide and `len` long between A (south) and B (north), walled at both ends; from `x` (east), at latitude ~1. */
  const strip = (x: number, len: number) => [
    reg("a", box(x, 0, x + len, 1)),
    reg("b", box(x, 1.05, x + len, 2)),
    reg("w", box(x - 1, 0, x, 2)),
    reg("e", box(x + len, 0, x + len + 1, 2)),
  ];
  const share = (len: number) => (len * 0.05 * DEG * DEG * Math.cos(1.025 * DEG)) / (4 * Math.PI);

  it("counts each cell once, so a long gap's area and width don't grow with its length", () => {
    // 0.3° fits in one block; 10° crosses about 14, whose windows overlap.
    const short = findSpots(strip(0, 0.3), frame);
    const long = findSpots(strip(0, 10), frame);
    expect(short).toHaveLength(1);
    expect(long).toHaveLength(1);
    expect(long[0].area / share(10)).toBeCloseTo(short[0].area / share(0.3), 1);
    expect(long[0].area / share(10)).toBeLessThan(1.2);
    expect(long[0].width).toBeLessThan(0.06);
  });

  it("does the same across the antimeridian", () => {
    const long = findSpots(strip(175, 10), frame);
    expect(long).toHaveLength(1);
    expect(long[0].area / share(10)).toBeLessThan(1.2);
    expect(long[0].width).toBeLessThan(0.06);
    expect(long[0].bounds[0]).toBeCloseTo(175, 1);
    expect(long[0].bounds[2]).toBeCloseTo(185, 1);
  });
});
