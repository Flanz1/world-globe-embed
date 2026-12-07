import { describe, expect, it } from "vitest";
import { largestPart, partPlacement, partPlacements, placePart } from "../src/shared/label-place.ts";
import { regionLabelPoints } from "../src/shared/region.ts";
import type { RegionGeometry, Ring } from "../src/shared/geo.ts";

const rect = (x0: number, y0: number, x1: number, y1: number): Ring => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]].slice(0, 4) as Ring;
/** A band of the given half-width along the line from a to b. */
const band = (a: [number, number], b: [number, number], hw: number): Ring => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l = Math.hypot(dx, dy);
  const nx = (-dy / l) * hw;
  const ny = (dx / l) * hw;
  return [[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]];
};

describe("label placement", () => {
  it("a square part: label in the middle, level, sized by the part", () => {
    const p = placePart([rect(0, 0, 10, 10)])!;
    expect(p.at[0]).toBeCloseTo(5, 1);
    expect(p.at[1]).toBeCloseTo(5, 1);
    expect(p.tilted).toBe(false);
    expect(p.angle).toBe(0);
    expect(p.length).toBeCloseTo(10, 0);
    expect(p.width).toBeCloseTo(10, 0);
  });

  it("a long level strip stays level but gets its true length and width", () => {
    const p = placePart([rect(0, 0, 40, 4)])!;
    expect(p.tilted).toBe(false);
    expect(p.length).toBeCloseTo(40, 0);
    expect(p.width).toBeCloseTo(4, 0);
    expect(p.at[0]).toBeCloseTo(20, 0);
  });

  it("a narrow diagonal strip tilts along its axis and sits in the middle", () => {
    const p = placePart([band([0, 0], [40, 40], 2)])!;
    expect(p.tilted).toBe(true);
    expect(p.angle).toBeCloseTo(Math.PI / 4, 2);
    expect(p.at[0]).toBeCloseTo(20, 0);
    expect(p.at[1]).toBeCloseTo(20, 0);
    expect(p.length / p.width).toBeGreaterThan(5);
  });

  it("text is never upside down: a descending strip tilts by a negative angle", () => {
    const p = placePart([band([0, 40], [40, 0], 2)])!;
    expect(p.angle).toBeCloseTo(-Math.PI / 4, 2);
  });

  it("an L shape's label lands inside it, not in the empty corner", () => {
    const l: Ring = [[0, 0], [20, 0], [20, 4], [4, 4], [4, 20], [0, 20]];
    const p = placePart([l])!;
    const inL = (x: number, y: number) => (x >= 0 && x <= 20 && y >= 0 && y <= 4) || (x >= 0 && x <= 4 && y >= 0 && y <= 20);
    expect(inL(p.at[0], p.at[1])).toBe(true);
  });

  it("a part with a hole keeps its label out of the hole", () => {
    const p = placePart([rect(0, 0, 30, 30), rect(10, 10, 20, 20)])!;
    const inHole = p.at[0] > 10 && p.at[0] < 20 && p.at[1] > 10 && p.at[1] < 20;
    expect(inHole).toBe(false);
  });

  it("no area gives no placement", () => {
    expect(placePart([[[0, 0], [5, 5], [10, 10]]])).toBeNull();
  });

  it("works across the date line and picks the largest part", () => {
    const g: RegionGeometry = {
      type: "MultiPolygon",
      coordinates: [
        [[[170, 0], [175, 0], [175, 3], [170, 3], [170, 0]]],
        [[[170, 10], [-170, 10], [-170, 30], [170, 30], [170, 10]]],
      ],
    };
    expect(largestPart(g)).toBe(1);
    const at = partPlacements(g)[1]!.at;
    expect(Math.abs(Math.abs(at[0]) - 180)).toBeLessThan(1);
    expect(at[1]).toBeCloseTo(20, 0);
  });
});

/** Distance from a point to a ring's outline. */
const depth = (ring: Ring, x: number, y: number): number => {
  let inside = false;
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[j];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
  }
  return inside ? best : -best;
};

describe("pole of inaccessibility", () => {
  it("finds the deepest point of lumpy shapes, as a brute-force search does", () => {
    let seed = 7;
    const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let n = 0; n < 12; n++) {
      // Round enough to stay under NARROW_RATIO, so the label sits on the pole itself.
      const ring: Ring = Array.from({ length: 40 }, (_, i) => {
        const a = (i / 40) * 2 * Math.PI;
        const r = 6 + 4 * rand();
        return [r * Math.cos(a), r * Math.sin(a)];
      });
      const p = placePart([ring])!;
      let deepest = 0;
      for (let x = -10; x <= 10; x += 0.1) for (let y = -10; y <= 10; y += 0.1) deepest = Math.max(deepest, depth(ring, x, y));
      expect(depth(ring, p.at[0], p.at[1])).toBeGreaterThan(deepest - 0.1);
    }
  });
});

describe("lazy placement", () => {
  const square = (x: number, size = 10): Ring[] => [[[x, 0], [x + size, 0], [x + size, size], [x, size], [x, 0]]];

  /** A MultiPolygon that counts how often each of its polygons is read. */
  function counted(polys: Ring[][]) {
    const reads = polys.map(() => 0);
    const coordinates: Ring[][] = [];
    polys.forEach((poly, i) => Object.defineProperty(coordinates, i, { enumerable: true, get: () => (reads[i]++, poly) }));
    return { g: { type: "MultiPolygon", coordinates } as RegionGeometry, reads };
  }

  const polys = [square(0), square(20, 4), square(40, 20), square(170, 15)];

  it("places one part the same as placing them all, and remembers it", () => {
    const all = partPlacements({ type: "MultiPolygon", coordinates: polys });
    const { g, reads } = counted(polys);
    expect(partPlacement(g, 2)).toEqual(all[2]);
    expect(reads).toEqual([0, 0, 1, 0]);
    expect(partPlacement(g, 2)).toBe(partPlacement(g, 2));
    const full = partPlacements(g);
    expect(full).toEqual(all);
    expect(full[2]).toBe(partPlacement(g, 2));
    expect(partPlacements(g)).toBe(full);
    expect(partPlacement(g, -1)).toBeNull();
    expect(partPlacement(g, 4)).toBeNull();
  });

  it("works out only the parts that show a label", () => {
    const all = partPlacements({ type: "MultiPolygon", coordinates: polys });
    const { g, reads } = counted(polys);
    const points = regionLabelPoints({ name: "Realm", labels: ["", "B", "hidden", "D"], labelHidden: [false, false, true, false], geometry: g });
    expect(points).toEqual([{ text: "B", ...all[1]! }, { text: "D", ...all[3]! }]);
    expect(reads).toEqual([0, 1, 0, 1]);
  });

  it("for a name alone measures every part's area but places only the largest", () => {
    const all = partPlacements({ type: "MultiPolygon", coordinates: polys });
    const { g, reads } = counted(polys);
    expect(regionLabelPoints({ name: "Realm", labels: ["", "", "", ""], geometry: g })).toEqual([{ text: "Realm", ...all[2]! }]);
    // One read each for the areas, one more for the part that gets the name.
    expect(reads).toEqual([1, 1, 2, 1]);
  });
});
