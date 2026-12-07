import { describe, expect, it } from "vitest";
import { findSpots } from "../src/shared/gaps.ts";
import type { Position, Ring } from "../src/shared/geo.ts";
import { snapTolerance, snapToNeighbours, spotView } from "../src/admin/editor/spot.ts";

const frame = { north: 0, south: 0, shift: 0 };
const box = (x0: number, y0: number, x1: number, y1: number): Position[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const open = (r: Position[]): Position[] => r.slice(0, -1);
const poly = (r: Position[]) => ({ type: "Polygon" as const, coordinates: [r] });
const walls = [
  { id: "above", geometry: poly(box(-5, 10, 25, 30)) },
  { id: "below", geometry: poly(box(-5, -20, 25, 0)) },
];
const spotOf = (a: Ring, b: Ring) => {
  const spots = findSpots([{ id: "a", geometry: poly(a) }, { id: "b", geometry: poly(b) }, ...walls], frame);
  expect(spots).toHaveLength(1);
  return spots[0];
};

describe("Snap to neighbour", () => {
  it("closes a gap by moving the outline onto the neighbour's border", () => {
    const a = box(0, 0, 10, 10);
    const b = box(10.05, 0, 20, 10);
    const spot = spotOf(a, b);
    const res = snapToNeighbours([[open(a)]], [[b]], spot)!;
    expect(res.moved).toBe(2);
    expect(res.parts[0][0]).toEqual([[0, 0], [10.05, 0], [10.05, 10], [0, 10]]);
    expect(findSpots([{ id: "a", geometry: poly([...res.parts[0][0], res.parts[0][0][0]]) }, { id: "b", geometry: poly(b) }, ...walls], frame)).toEqual([]);
  });

  it("closes a thin overlap the same way", () => {
    const a = box(0, 1, 10, 9);
    const b = box(9.95, 0, 20, 10);
    const res = snapToNeighbours([[open(a)]], [[b]], spotOf(a, b))!;
    expect(res.parts[0][0]).toEqual([[0, 1], [9.95, 1], [9.95, 9], [0, 9]]);
  });

  it("follows a wiggling border by adding its vertices, and leaves the rest of the outline alone", () => {
    const a = box(0, 0, 10, 10);
    const b: Ring = [[10.05, 0], [20, 0], [20, 10], [10.05, 10], [10.05, 6], [10.08, 5], [10.05, 4], [10.05, 0]];
    const res = snapToNeighbours([[open(a)]], [[b]], spotOf(a, b))!;
    expect(res.added).toBe(3);
    const ring = res.parts[0][0];
    expect(ring).toHaveLength(7);
    for (const p of [[10.05, 6], [10.08, 5], [10.05, 4]]) expect(ring).toContainEqual(p);
    expect(ring).toContainEqual([0, 0]);
    expect(ring).toContainEqual([0, 10]);
  });

  it("moves vertices that other parts share together with it", () => {
    const a1 = box(0, 0, 10, 5);
    const a2 = box(0, 5, 10, 10);
    const b = box(10.05, 0, 20, 10);
    const spot = spotOf([...a1.slice(0, 3), [10, 10], [0, 10], [0, 0]] as Ring, b);
    const res = snapToNeighbours([[open(a1)], [open(a2)]], [[b]], spot)!;
    // (10, 5) is a corner of both parts: both moved.
    expect(res.parts[0][0]).toContainEqual([10.05, 5]);
    expect(res.parts[1][0]).toContainEqual([10.05, 5]);
  });

  it("works across the antimeridian", () => {
    const a = box(170, 0, 180, 10);
    const b = box(-179.95, 0, -170, 10);
    const above = { id: "above", geometry: poly([[165, 10], [-165, 10], [-165, 30], [165, 30], [165, 10]]) };
    const below = { id: "below", geometry: poly([[165, -20], [-165, -20], [-165, 0], [165, 0], [165, -20]]) };
    const spot = findSpots([{ id: "a", geometry: poly(a) }, { id: "b", geometry: poly(b) }, above, below], frame)[0];
    const res = snapToNeighbours([[open(a)]], [[b]], spot)!;
    expect(res.parts[0][0].filter(([x]) => x > 179.9).map(([x]) => x).sort()).toEqual([180.05, 180.05]);
  });

  it("does nothing when no vertex is within reach, and ignores vertices far from the spot", () => {
    const a = box(0, 0, 10, 10);
    const b = box(10.05, 0, 20, 10);
    const spot = spotOf(a, b);
    expect(snapToNeighbours([[open(box(0, 0, 9, 10))]], [[b]], spot)).toBeNull();
    // The spot is only the strip's middle in latitude here: a far corner at the end of the border isn't touched.
    const far = { ...spot, bounds: [10, 4, 10.1, 6] as [number, number, number, number] };
    const res = snapToNeighbours([[open(a)]], [[b]], far);
    expect(res).toBeNull();
  });

  it("has a tolerance that grows with the spot's width, within limits", () => {
    expect(snapTolerance({ width: 0.001 })).toBe(0.02);
    expect(snapTolerance({ width: 0.04 })).toBeCloseTo(0.06);
    expect(snapTolerance({ width: 5 })).toBe(0.3);
  });

  it("opens the view on the spot, zoomed in", () => {
    const v = spotView({ at: [10, 5], bounds: [9.9, 4.9, 10.1, 5.1] }, 1, 800, 600);
    expect(v.cx).toBe(10);
    expect(v.cy).toBe(5);
    expect(v.k).toBeGreaterThan(300);
    expect(v.k).toBeLessThanOrEqual(400);
    expect(spotView({ at: [0, 0], bounds: [0, 0, 10, 10] }, 1, 800, 600).k).toBeLessThan(40);
  });
});

describe("Snap to neighbour across copies of the world and along thin neighbours", () => {
  it("moves a vertex that two parts share in different copies of the world into each part's own copy", () => {
    // Part 1 is written east of the antimeridian (170…180), part 2 the same place in the copy west of it (-190…-180).
    // They share the corner at 180 / -180, 5.
    const a1 = open(box(170, 0, 180, 5));
    const a2 = open(box(-190, 5, -180, 10));
    const b = box(-179.95, 0, -170, 10);
    const spot = { at: [179.975, 5] as Position, bounds: [179.95, 0, 180, 10] as [number, number, number, number], width: 0.05 };
    const res = snapToNeighbours([[a1], [a2]], [[b]], spot)!;
    expect(res.parts[0][0]).toContainEqual([180.05, 5]);
    expect(res.parts[1][0]).toContainEqual([-179.95, 5]);
    // No vertex of part 2 jumps to the other copy (a spike most of the way round the world).
    for (const [x] of res.parts[1][0]) expect(x).toBeLessThan(-179);
  });

  it("doesn't take the far side of a thin neighbour when the moved vertices are next to each other on its border", () => {
    const a = open(box(0, 0, 10, 10));
    // A sliver 0.05° wide: its far side is within reach of the new edge, but the edge between the two moved vertices is its near side.
    const b: Ring = [[10.05, 0], [10.05, 10], [10.1, 10], [10.1, 0], [10.05, 0]];
    const spot = { at: [10.025, 5] as Position, bounds: [10, 0, 10.05, 10] as [number, number, number, number], width: 0.05 };
    const res = snapToNeighbours([[a]], [[b]], spot)!;
    expect(res.added).toBe(0);
    expect(res.parts[0][0]).toEqual([[0, 0], [10.05, 0], [10.05, 10], [0, 10]]);
  });
});
