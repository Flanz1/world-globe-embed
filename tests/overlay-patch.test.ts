import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { overlayGeometry } from "../src/viewer/globe-overlay.ts";
import { paintedBox, paintOverlay, patchArea, patchAround, pictureWidth, type MeshGrid, type Patch } from "../src/viewer/overlay-patch.ts";
import { regionPaintSpec } from "../src/shared/region-paint.ts";
import type { PaintLayer } from "../src/shared/raster.ts";
import type { Position } from "../src/shared/geo.ts";
import { samplingCanvas } from "./sampling-canvas.ts";

const box = (x0: number, y0: number, x1: number, y1: number): Position[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const wrapLon = (r: Position[]): Position[] => r.map(([x, y]) => [x > 180 ? x - 360 : x, y]);
const region = (...polys: Position[][][]): PaintLayer => ({
  spec: regionPaintSpec({ color: "#a00", legend: [], parts: polys.map(() => -1), geometry: { type: "MultiPolygon", coordinates: polys } }),
  opacity: 0.35,
});
/** Contested and occupied parts, shared and province borders, moved `dx`, `dy` degrees. */
const contested = (dx: number, dy: number): PaintLayer => {
  const b = (x0: number, y0: number, x1: number, y1: number) => wrapLon(box(x0 + dx, y0 + dy, x1 + dx, y1 + dy));
  return {
    opacity: 0.35,
    spec: regionPaintSpec({
      color: "#a00",
      legend: [{ label: "b", color: "#0b0" }, { label: "c", color: "#00c" }],
      parts: [-1, 0, 1, 1],
      occupied: [false, false, true, false],
      nationalBorders: true,
      provinceBorders: [[[dx - 9, dy - 2], [dx + 9, dy + 3]]],
      geometry: { type: "MultiPolygon", coordinates: [[b(-10, -8, 6, 8), b(-7, -5, -3, 0)], [b(-1, -4, 12, 10)], [b(2, 0, 8, 14)], [b(12, -4, 20, 10)]] },
    }),
  };
};

const W = 2048;
const grid = (shift = 0, rows = 96): MeshGrid => ({ cols: 128, rows, shift });
const LINE = 1.5;
const MARGIN = ((4 * LINE + 8) * 360) / W;

describe("paintedBox", () => {
  it("is the bounds of every part and layer", () => {
    expect(paintedBox([region([box(10, 5, 20, 8)], [box(-4, 0, 2, 6)]), region([box(30, -2, 31, 1)])])).toEqual([-4, -2, 31, 8]);
  });
  it("takes the short way round parts on both sides of the antimeridian", () => {
    expect(paintedBox([region([box(170, 0, 178, 5)], [box(-179, 1, -165, 9)])])).toEqual([170, 0, 195, 9]);
    // One ring across it, one wholly past it, one before it.
    expect(paintedBox([region([wrapLon(box(175, 0, 190, 5))], [box(-172, 1, -160, 4)], [box(150, 1, 160, 4)])])).toEqual([150, 0, 200, 5]);
  });
  it("counts a clipped layer only where it shows", () => {
    expect(paintedBox([{ ...region([box(-100, -50, 100, 50)]), clip: [[box(3, 4, 5, 6)]] }])).toEqual([3, 4, 5, 6]);
  });
  it("is a point with nothing to paint, and null right round the world", () => {
    expect(paintedBox([])).toEqual([0, 0, 0, 0]);
    expect(paintedBox([region([box(-170, 0, -60, 5)], [box(-65, 0, 60, 5)], [box(55, 0, 175, 5)], [wrapLon(box(170, 0, 195, 5))])])).toBeNull();
    const ring = Array.from({ length: 37 }, (_, i): Position => [((i * 10 + 180) % 360) - 180, 70]);
    expect(paintedBox([region([[...ring, [180, 90], [-180, 90], ring[0]]])])).toBeNull();
  });
});

describe("patchAround", () => {
  it("covers the box and its margin with whole cells of the globe's mesh", () => {
    for (const shift of [0, 29.05, -170, 180]) {
      const p = patchAround([10, 5, 20, 8], grid(shift), 1)!;
      expect(p.west).toBeLessThanOrEqual(9);
      expect(p.west).toBeGreaterThan(9 - 360 / 128);
      expect(p.east).toBeGreaterThanOrEqual(21);
      expect(p.east).toBeLessThan(21 + 360 / 128);
      expect([p.north, p.south]).toEqual([90 - 43 * 1.875, 90 - 46 * 1.875]);
    }
  });
  it("leaves the whole band to boxes that reach a pole, go round the world or can't be told", () => {
    expect(patchAround([10, 5, 20, 88], grid(), 1)).toBeNull();
    expect(patchAround([10, -90, 20, 8], grid(), 1)).toBeNull();
    expect(patchAround([-179, 5, 178, 8], grid(), 1)).toBeNull();
    expect(patchAround(null, grid(), 1)).toBeNull();
    expect(patchAround([NaN, NaN, NaN, NaN], grid(), 1)).toBeNull();
  });
});

describe("the patch's mesh", () => {
  /** Each vertex, with the map position its texture coordinate shows. */
  const vertices = (g: ReturnType<typeof overlayGeometry>, at: (u: number, v: number) => Position) => {
    const { position, uv } = g.attributes;
    return Array.from({ length: position.count }, (_, i) => {
      const [lon, lat] = at(uv.getX(i), uv.getY(i));
      return { xyz: [position.getX(i), position.getY(i), position.getZ(i)], lon, lat };
    });
  };
  for (const [name, shift, t0, t1] of [["plain", 0, 0, Math.PI], ["shifted and padded", 29.05, 0.12 * Math.PI, 0.94 * Math.PI], ["across the mesh's seam", 175, 0, 0.9 * Math.PI]] as const)
    it(`is the globe's own vertices, showing the same map (${name})`, () => {
      const rows = Math.round((96 * (t1 - t0)) / Math.PI);
      const patch = patchAround([-20, 10, 25, 40], grid(shift, rows), 1)!;
      const globe = vertices(overlayGeometry(null, { t0, t1 }, shift, 128, rows), (u, v) => [(u - shift / 360) * 360 - 180, v * 180 - 90]);
      const own = vertices(overlayGeometry(patch, { t0, t1 }, shift, 128, rows), (u, v) => [patch.west + u * (patch.east - patch.west), patch.south + v * (patch.north - patch.south)]);
      expect(own).toHaveLength((patch.cols + 1) * (patch.rows + 1));
      for (const p of own) {
        const twin = globe.find((q) => Math.abs(q.lat - p.lat) < 1e-3 && Math.abs(((q.lon - p.lon + 900) % 360) - 180) < 1e-3);
        expect(twin).toBeDefined();
        p.xyz.forEach((c, i) => expect(c).toBeCloseTo(twin!.xyz[i], 6));
      }
    });
});

describe("a patch's picture", () => {
  beforeEach(() => vi.stubGlobal("OffscreenCanvas", samplingCanvas([]).Tile));
  afterEach(() => void vi.unstubAllGlobals());

  function paint(layers: PaintLayer[], patch: Patch | null, samples: Position[]) {
    const c = samplingCanvas(samples);
    const translate = vi.fn();
    Object.assign(c.ctx, { translate });
    const area = patchArea(patch, W);
    paintOverlay(c.ctx, layers, W, area, { lineWidth: LINE, dim: false });
    // The samples are in the whole picture's pixels: only the canvas moves.
    expect(translate.mock.calls).toEqual([[-area.x, -area.y]]);
    return c.log;
  }

  const cases: [string, PaintLayer[], number][] = [
    ["a small region", [region([box(4, 5, 5.2, 6.1), box(4.4, 5.3, 4.8, 5.7)])], 0],
    ["contested parts and borders", [contested(30, 20)], 29.05],
    ["the same across the antimeridian", [contested(176, -35)], 0],
    ["the same on a map shifted onto the mesh's seam", [contested(-20, 10)], 165],
    ["parts on both sides of the antimeridian", [region([box(171, 10, 178, 15)], [box(-178, 8, -170, 12)])], -40],
    ["stacked regions, one cut to the other", [{ ...region([box(-20, -20, 20, 20)]), noFill: true }, { ...contested(12, 12), clip: [[box(-20, -20, 20, 20)]] }], 10],
  ];
  for (const [name, layers, shift] of cases)
    it(`is the whole world's, cut out: ${name}`, () => {
      const patch = patchAround(paintedBox(layers), grid(shift), MARGIN)!;
      const { x, y, w, h } = patchArea(patch, W);
      expect(w * h).toBeLessThan((W * W) / 2 / 10);
      const step = Math.max(1.13, Math.sqrt((w * h) / 2500));
      const samples: Position[] = [];
      for (let px = x + 0.31; px < x + w; px += step) for (let py = y + 0.37; py < y + h; py += step) samples.push([px, py]);
      const cut = paint(layers, patch, samples);
      expect(cut).toEqual(paint(layers, null, samples.map(([px, py]) => [((px % W) + W) % W, py])));
      expect(cut.flat().length).toBeGreaterThan(20);
      // Nothing reaches the edge, where the patch would cut it off…
      samples.forEach(([px, py], i) => {
        if (Math.min(px - x, x + w - px, py - y, y + h - py) < 2 * LINE + 4) expect(cut[i]).toEqual([]);
      });
      // …and nothing lies past it.
      const rest: Position[] = [];
      for (let px = 3.7; px < W; px += 19) for (let py = 2.9; py < W / 2; py += 17) if (((((px - x) % W) + W) % W) > w || py < y || py > y + h) rest.push([px, py]);
      expect(paint(layers, null, rest).flat()).toEqual([]);
    });

  it("keeps the hatching where it was when the patch grows", () => {
    const small = patchArea(patchAround([5, 4, 35, 26], grid(), 1), W);
    const large = patchArea(patchAround([5, -20, 60, 26], grid(), 1), W);
    expect(small.y + small.h).not.toBe(large.y + large.h);
    // Both are painted in the whole picture's coordinates, which hatching is anchored to: only the origin moves.
    const at = (a: typeof small) => {
      const c = samplingCanvas([]);
      const translate = vi.fn();
      Object.assign(c.ctx, { translate });
      paintOverlay(c.ctx, [contested(15, 12)], W, a, { lineWidth: LINE, dim: false });
      return c.stats.patternFills;
    };
    expect(at(small).length).toBeGreaterThan(0);
    expect(at(large)).toEqual(at(small));
  });
});

describe("a patch's size", () => {
  const limits = { side: 4096, area: 4096 * 2048 };
  const g = grid(29.05);
  const cut = (b: [number, number, number, number], want: number, least: number) => {
    const patch = patchAround(b, g, 1)!;
    const width = pictureWidth(patch, g, want, least, limits);
    return { width, ...patchArea(patch, width) };
  };
  it("matches the screen, on whole pixels, for a few megabytes at most", () => {
    const a = cut([11, 46, 12, 47], 25_880, 8192);
    expect(a.width).toBe(25_984);
    expect(a.w).toBe((25_984 / 128) * 2);
    expect(a.w * a.h * 4).toBeLessThan(2 ** 20);
    const { h, fill } = a;
    expect(h * fill).toBeCloseTo((25_984 / 2 / 96) * 2, 6);
  });
  it("is never coarser than the whole-world picture, nor larger than the limits past that", () => {
    const mid = cut([20, 0, 80, 56], 25_880, 8192);
    expect(mid.width).toBeGreaterThan(8192);
    expect(mid.width).toBeLessThan(25_880);
    expect(Math.max(mid.w, mid.h)).toBeLessThanOrEqual(4096);
    expect(mid.w * mid.h).toBeLessThanOrEqual(limits.area + 4096);
    expect(cut([-150, -60, 150, 60], 25_880, 8192).width).toBe(8192);
    expect(cut([11, 46, 12, 47], 3000, 4096).width).toBe(4096);
  });
});
