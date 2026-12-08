import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { paintLayerStack, traceGeometry, type PaintLayer } from "../src/shared/raster.ts";
import { regionPaintSpec } from "../src/shared/region-paint.ts";
import type { Position } from "../src/shared/geo.ts";
import { samplingCanvas } from "./sampling-canvas.ts";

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

const box = (x0: number, y0: number, x1: number, y1: number): Position[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const wrapLon = (r: Position[]): Position[] => r.map(([x, y]) => [x > 180 ? x - 360 : x, y]);

/**
 * Two colours overlapping (one part with a hole), a third part occupying some of them, a pair across the
 * antimeridian, shared and province borders, and a part far from the rest.
 */
const spec = regionPaintSpec({
  color: "#a00",
  legend: [{ label: "b", color: "#0b0" }, { label: "c", color: "#00c" }],
  parts: [-1, 0, 1, -1, 0, 1, -1],
  occupied: [false, false, true, false, false, false, false],
  nationalBorders: true,
  provinceBorders: [[[-20, -5], [30, 25]]],
  geometry: {
    type: "MultiPolygon",
    coordinates: [
      [box(-30, -20, 20, 20), box(-20, -10, -5, 5)],
      [box(0, -10, 50, 30)],
      [box(10, 0, 30, 40)],
      [wrapLon(box(165, -30, 195, 10)), wrapLon(box(182, -20, 188, -10))],
      [wrapLon(box(178, -10, 210, 25))],
      [box(50, -10, 70, 30)],
      [box(90, 50, 110, 70)],
    ],
  },
});
const layers: PaintLayer[] = [
  { spec: regionPaintSpec({ color: "#555", legend: [], parts: [-1], geometry: { type: "Polygon", coordinates: [box(-60, -40, 60, 40)] } }), opacity: 0.2 },
  { spec, opacity: 0.4, clip: [[box(-40, -35, 40, 45)], [wrapLon(box(160, -40, 220, 40))]] },
  { spec, opacity: 0.35 },
];

/** Paints the stack in a view centred on [cx, cy] at `k` pixels a degree; `shift` moves the whole picture (and canvas) so that nothing is off it. */
function paint(cx: number, cy: number, k: number, shift = 0, dim = true) {
  const w = 200;
  const h = 100;
  const samples: Position[] = [];
  for (let x = 1.37; x < w; x += 3.1) for (let y = 1.73; y < h; y += 3.1) samples.push([x + shift, y + shift]);
  const c = samplingCanvas(samples);
  const x = (lon: number) => (lon - cx) * k + w / 2 + shift;
  const y = (lat: number) => (cy - lat) * k + h / 2 + shift;
  paintLayerStack(c.ctx, layers, x, y, [-360, 0, 360], { lineWidth: 2, dim }, shift ? { w: 2 * shift, h: 2 * shift } : { w, h });
  return c;
}

describe("paintLayerStack culling", () => {
  beforeEach(() => vi.stubGlobal("OffscreenCanvas", samplingCanvas([]).Tile));
  afterEach(() => void vi.unstubAllGlobals());

  const views: [string, number, number, number][] = [
    ["the whole map", 0, 0, 200 / 360],
    ["an overlap up close", 15, 10, 8],
    ["across the antimeridian", 182, 0, 4],
    ["one copy further east", 540, -15, 3],
    ["the edge of a part", -30, 0, 10],
    ["a corner of the contested land", 52, 31, 12],
    ["nothing but sea", -120, 60, 6],
  ];

  for (const [name, cx, cy, k] of views)
    it(`paints ${name} as it would with nothing culled`, () => {
      for (const dim of [true, false]) {
        const culled = paint(cx, cy, k, 0, dim);
        const whole = paint(cx, cy, k, 20_000, dim);
        expect(culled.log).toEqual(whole.log);
      }
    });

  it("leaves out what is off the canvas, and fills contested land only where its parts meet", () => {
    const culled = paint(15, 10, 8);
    const whole = paint(15, 10, 8, 20_000);
    expect(culled.stats.points).toBeLessThan(whole.stats.points / 2);
    expect(culled.stats.clips).toBeLessThan(whole.stats.clips);
    expect(culled.stats.patternFills.length).toBeGreaterThan(0);
    // Never more than the canvas and its margin (lineWidth 2: 8 each side).
    expect(culled.stats.patternFills.filter(([, , fw, fh]) => fw > 216.001 || fh > 116.001)).toEqual([]);
    const sea = paint(-120, 60, 6, 0, false);
    // Only the national border lines (not culled) are still traced.
    expect(sea.stats.points).toBeLessThan(paint(-120, 60, 6, 20_000, false).stats.points / 10);
    expect(sea.stats.patternFills).toEqual([]);
  });

  it("covers the overlaps it paints", () => {
    const seen = paint(15, 10, 8).log.flat();
    expect(seen.some((op) => op.startsWith("fill pattern:"))).toBe(true);
    expect(seen.some((op) => op.startsWith("stroke #0b0") && !op.includes(" [] "))).toBe(true);
  });
});
