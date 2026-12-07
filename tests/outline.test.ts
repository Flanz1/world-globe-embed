import { describe, expect, it } from "vitest";
import { OUTLINE_H, OUTLINE_W, displayName, outlinePath, pinDots, tileTitle } from "../src/shared/outline.ts";
import type { RegionFeature } from "../src/shared/region.ts";

const region = (id: string, extra: Record<string, unknown> = {}, geometry: unknown = { type: "Polygon", coordinates: [[[0, 0], [10, 0], [10, 5], [0, 5], [0, 0]]] }): RegionFeature =>
  ({ type: "Feature", id, properties: { slot: "inara", map: "m", color: "#7952e5", fillOpacity: 0.35, label: true, ...extra }, geometry }) as unknown as RegionFeature;

describe("outline", () => {
  it("names a map like the admin card: name, first part label, id", () => {
    expect(displayName(region("a"))).toBe("a");
    expect(displayName(region("b", { partLabels: ["", "Bee <b>"] }))).toBe("Bee <b>");
    expect(displayName(region("c", { name: "  Cee  ", partLabels: ["x"] }))).toBe("Cee");
  });
  it("titles a tile with the name, else the first part label, else the id made readable", () => {
    expect(tileTitle(region("b", { partLabels: ["", "Bee <b>"] }))).toBe("Bee <b>");
    expect(tileTitle(region("niridya-religions"))).toBe("Niridya Religions");
    expect(tileTitle(region("a"))).toBe("A");
  });
  it("draws a small closed outline inside the box", () => {
    const d = outlinePath(region("a"));
    expect(d).toMatch(/^M[\d. L-]+Z$/);
    const n = d.match(/-?\d+(\.\d+)?/g)!.map(Number);
    for (let i = 0; i < n.length; i += 2) {
      expect(n[i]).toBeGreaterThanOrEqual(0);
      expect(n[i]).toBeLessThanOrEqual(OUTLINE_W);
      expect(n[i + 1]).toBeGreaterThanOrEqual(0);
      expect(n[i + 1]).toBeLessThanOrEqual(OUTLINE_H);
    }
  });
  it("preserves a narrow triangular ring instead of collapsing and dropping it", () => {
    const d = outlinePath(region("tri", {}, { type: "Polygon", coordinates: [[[0, 0], [10, 0], [5, 0.02], [0, 0]]] }));
    expect(d).toMatch(/^M[\d. -]+L[\d. -]+L[\d. -]+Z$/);
  });
  it("draws every part and hole of a multi-part map", () => {
    const sq = (x: number): [number, number][] => [[x, 0], [x + 4, 0], [x + 4, 4], [x, 4], [x, 0]];
    const d = outlinePath(region("m", {}, { type: "MultiPolygon", coordinates: [[sq(0)], [sq(10)]] }));
    expect(d.match(/M/g)).toHaveLength(2);
  });
  it("has no outline when the map has no parts", () => {
    expect(outlinePath(region("pins-only", {}, { type: "MultiPolygon", coordinates: [] }))).toBe("");
  });
});

describe("pin dots", () => {
  it("is empty without pins and skips positions that aren't numbers", () => {
    expect(pinDots([])).toEqual([]);
    expect(pinDots([[NaN, 1]])).toEqual([]);
  });
  it("puts a single pin in the middle of the box", () => {
    expect(pinDots([[40, -12]])).toEqual([[OUTLINE_W / 2, OUTLINE_H / 2]]);
  });
  it("keeps the pins' arrangement: east is right, north is up, all inside the box", () => {
    const [west, east, north] = pinDots([[10, 0], [30, 0], [20, 10]]);
    expect(east[0]).toBeGreaterThan(west[0]);
    expect(north[1]).toBeLessThan(west[1]);
    for (const [x, y] of [west, east, north]) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(OUTLINE_W);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(OUTLINE_H);
    }
  });
  it("doesn't blow two close neighbours up to fill the box", () => {
    const [a, b] = pinDots([[10, 10], [10.01, 10.01]]);
    expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(2);
  });
});

describe("outlines and pin dots across the antimeridian", () => {
  const poly = (ring: [number, number][]) => ({ type: "Polygon", coordinates: [ring] });
  it("draws a ring across the antimeridian as it draws the same shape anywhere else", () => {
    const across = outlinePath(region("x", {}, poly([[175, 0], [-175, 0], [-175, 5], [175, 5], [175, 0]])));
    expect(across).toBe(outlinePath(region("x", {}, poly([[0, 0], [10, 0], [10, 5], [0, 5], [0, 0]]))));
  });
  it("keeps parts either side of the antimeridian together", () => {
    const sq = (x: number): [number, number][] => [[x, 0], [x + 5, 0], [x + 5, 5], [x, 5], [x, 0]];
    const across = outlinePath(region("m", {}, { type: "MultiPolygon", coordinates: [[sq(175)], [sq(-180)]] }));
    expect(across).toBe(outlinePath(region("m", {}, { type: "MultiPolygon", coordinates: [[sq(0)], [sq(5)]] })));
  });
  it("keeps a hole across the antimeridian inside its ring", () => {
    const outer: [number, number][] = [[170, 0], [-170, 0], [-170, 10], [170, 10], [170, 0]];
    const hole: [number, number][] = [[-178, 4], [-176, 4], [-176, 6], [-178, 6], [-178, 4]];
    const shifted = (r: [number, number][]) => r.map(([x, y]) => [((x + 360) % 360) - 170, y] as [number, number]);
    const across = outlinePath(region("h", {}, { type: "Polygon", coordinates: [outer, hole] }));
    expect(across).toBe(outlinePath(region("h", {}, { type: "Polygon", coordinates: [shifted(outer), shifted(hole)] })));
  });
  it("puts pins either side of the antimeridian next to each other", () => {
    expect(pinDots([[170, 0], [-170, 0], [180, 5]])).toEqual(pinDots([[-10, 0], [10, 0], [0, 5]]));
  });
});
