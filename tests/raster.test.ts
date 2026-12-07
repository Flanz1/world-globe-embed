import { describe, expect, it } from "vitest";
import { traceGeometry } from "../src/shared/raster.ts";
import type { Position } from "../src/shared/geo.ts";

/** A 2D context that only records the path's subpaths (each a list of points). */
function recorder() {
  const subpaths: Position[][] = [];
  const ctx = {
    moveTo: (x: number, y: number) => subpaths.push([[x, y]]),
    lineTo: (x: number, y: number) => subpaths[subpaths.length - 1].push([x, y]),
    closePath: () => {},
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, subpaths };
}

describe("traceGeometry across the antimeridian", () => {
  it("draws a hole in the same copy of the world as its outer ring", () => {
    // Outer ring 175 → 185 (written as 175 … -175), a hole at 182 … 184 written as -178 … -176.
    const outer: Position[] = [[175, -10], [-175, -10], [-175, 10], [175, 10], [175, -10]];
    const hole: Position[] = [[-178, -2], [-176, -2], [-176, 2], [-178, 2], [-178, -2]];
    const { ctx, subpaths } = recorder();
    traceGeometry(ctx, { type: "Polygon", coordinates: [outer, hole] }, (lon) => lon, (lat) => lat);
    expect(subpaths).toHaveLength(2);
    const lons = (ring: Position[]) => ring.map((p) => p[0]);
    expect(Math.min(...lons(subpaths[0]))).toBe(175);
    expect(Math.max(...lons(subpaths[0]))).toBe(185);
    // Inside the outer ring, not 360° away from it.
    expect(Math.min(...lons(subpaths[1]))).toBe(182);
    expect(Math.max(...lons(subpaths[1]))).toBe(184);
  });

  it("does the same for each polygon of a MultiPolygon, in each offset", () => {
    const outer: Position[] = [[175, -10], [-175, -10], [-175, 10], [175, 10], [175, -10]];
    const hole: Position[] = [[-178, -2], [-176, -2], [-176, 2], [-178, 2], [-178, -2]];
    const { ctx, subpaths } = recorder();
    traceGeometry(ctx, { type: "MultiPolygon", coordinates: [[outer, hole]] }, (lon) => lon, (lat) => lat, [-360, 0]);
    expect(subpaths).toHaveLength(4);
    const minLon = (ring: Position[]) => Math.min(...ring.map((p) => p[0]));
    expect(subpaths.map(minLon)).toEqual([175 - 360, 175, 182 - 360, 182]);
  });
});
