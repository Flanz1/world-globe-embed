import { describe, expect, it } from "vitest";
import {
  DRIFT_SCORE,
  IDENTITY,
  SURE_MARGIN,
  SURE_SCORE,
  capFlags,
  composePlacements,
  downscale,
  invertPlacement,
  isIdentity,
  mapPosition,
  mergeFlags,
  placementFromPairs,
  placementPairs,
  placementScore,
  realignContent,
  realignPin,
  realignRegion,
  realignRoute,
  realignSlot,
  registerMaps,
  resize,
  samplePoints,
  toGray,
  unmapPosition,
  verifyContent,
  verifyItem,
  type Gray,
} from "../src/shared/align.ts";
import { checkGeometry, closeOverPole, toStoredGeometry, unwrapRing, type Position, type RegionGeometry } from "../src/shared/geo.ts";
import { fitWarp } from "../src/shared/warp.ts";
import type { PinFeature } from "../src/shared/pins.ts";
import type { RegionFeature } from "../src/shared/region.ts";
import type { RouteFeature } from "../src/shared/routes.ts";
import type { Placement, Slot } from "../src/shared/types.ts";
import { render, world } from "./align-world.ts";

const EAST: Placement = { u0: 0, su: 0.866, v0: 0, sv: 1 };

/* ── registration ── */

/** The new image: the whole synthetic world 768 × 384. The old one: the window `p` of it, with square pixels. */
const NEW_W = 768;
const NEW_H = 384;
/** Width of the old image for su = 0.866 (square pixels, same height). */
const OLD_W = Math.round(0.866 * NEW_W);
const neu = render(NEW_W, NEW_H);
const oldFor = (p: Placement, seed = 1) => render(Math.round(p.su * NEW_W), Math.round(p.sv * NEW_H), p, seed);

const expectPlacement = (got: Placement, want: Placement, tol = 0.003) => {
  expect(got.u0 - want.u0).toBeCloseTo(0, 2);
  expect(Math.abs((((got.u0 - want.u0 + 1.5) % 1) - 0.5))).toBeLessThan(tol);
  expect(Math.abs(got.su - want.su)).toBeLessThan(tol);
  expect(Math.abs(got.v0 - want.v0)).toBeLessThan(tol);
  expect(Math.abs(got.sv - want.sv)).toBeLessThan(tol);
};

describe("images", () => {
  it("toGray handles gray, gray+alpha, RGB and RGBA; transparent is black", () => {
    expect(Array.from(toGray(Uint8Array.of(0, 255), 2, 1, 1).data)).toEqual([0, 1]);
    expect(toGray(Uint8Array.of(255, 255, 255), 1, 1, 3).data[0]).toBeCloseTo(1, 5);
    expect(toGray(Uint8Array.of(255, 0, 0), 1, 1, 3).data[0]).toBeCloseTo(0.299, 5);
    expect(toGray(Uint8Array.of(255, 255, 255, 0), 1, 1, 4).data[0]).toBe(0);
    expect(toGray(Uint8Array.of(255, 255, 255, 128), 1, 1, 4).data[0]).toBeCloseTo(128 / 255, 5);
    expect(toGray(Uint8Array.of(200, 51), 1, 1, 2).data[0]).toBeCloseTo((200 / 255) * (51 / 255), 5);
  });

  it("downscale averages areas, keeps proportions and never upscales", () => {
    const g: Gray = { width: 4, height: 2, data: Float32Array.of(0, 1, 2, 3, 4, 5, 6, 7) };
    const d = downscale(g, 2);
    expect([d.width, d.height]).toEqual([2, 1]);
    expect(Array.from(d.data)).toEqual([2.5, 4.5]);
    expect(downscale(g, 10)).toBe(g);
    // Three samples into two: each output covers 1.5 inputs ((3 + 0.5 * 6) / 1.5 = 4).
    const odd = resize({ width: 3, height: 1, data: Float32Array.of(3, 6, 9) }, 2, 1);
    expect(odd.data[0]).toBeCloseTo(4, 5);
    expect(odd.data[1]).toBeCloseTo(8, 5);
  });
});

describe("registerMaps", { timeout: 60000 }, () => {
  it("finds the identity for the same image, re-encoded and at another resolution, exactly", () => {
    const same = registerMaps(neu, neu);
    expect(same.placement).toEqual(IDENTITY);
    expect(same.sure).toBe(true);
    const lowRes = registerMaps(render(500, 250), neu);
    expect(lowRes.placement).toEqual(IDENTITY);
    expect(lowRes.sure).toBe(true);
    const bigger = registerMaps(neu, render(1400, 700));
    expect(bigger.placement).toEqual(IDENTITY);
  });

  it("finds an east extension (old at the west edge of the new image)", () => {
    const p = EAST;
    const r = registerMaps(oldFor(p), neu);
    expectPlacement(r.placement, { u0: 0, su: OLD_W / NEW_W, v0: 0, sv: 1 });
    expect(r.sure).toBe(true);
  });

  it("finds a west extension, an extension on both sides and one placed across the new image's seam", () => {
    for (const u0 of [0.134, 0.067, 0.3, 0.85]) {
      const p = { u0, su: 0.866, v0: 0, sv: 1 };
      const r = registerMaps(oldFor(p), neu);
      expectPlacement(r.placement, { ...p, su: OLD_W / NEW_W });
      expect(r.sure).toBe(true);
    }
    // Across the seam: the old image's east end continues at the new image's west edge.
    const r = registerMaps(oldFor({ u0: 0.3, su: 0.866, v0: 0, sv: 1 }), neu);
    expect(r.placement.u0 + r.placement.su).toBeGreaterThan(1);
  });

  it("finds an extension at the top and bottom (a wider-aspect old image inside a squarer new one)", () => {
    const tall = render(768, 480);
    const p = { u0: 0, su: 1, v0: 0.1, sv: 0.8 };
    const old = render(768, 384, p);
    const r = registerMaps(old, tall);
    expectPlacement(r.placement, p);
    expect(r.sure).toBe(true);
  });

  it("finds a uniformly rescaled old image with margins on all sides", () => {
    const p = { u0: 0.2, su: 0.6, v0: 0.15, sv: 0.6 };
    const r = registerMaps(render(Math.round(0.6 * NEW_W), Math.round(0.6 * NEW_H), p), neu);
    expectPlacement(r.placement, { u0: 0.2, su: Math.round(0.6 * NEW_W) / NEW_W, v0: 0.15, sv: Math.round(0.6 * NEW_H) / NEW_H });
    expect(r.sure).toBe(true);
  });

  it("is not fooled by flat ocean: a new image whose added strip is plain sea", () => {
    const p = { u0: 0, su: 0.8, v0: 0, sv: 1 };
    const withSea: Gray = { ...neu, data: neu.data.slice() };
    for (let y = 0; y < NEW_H; y++) for (let x = Math.round(0.8 * NEW_W); x < NEW_W; x++) withSea.data[y * NEW_W + x] = 0.12;
    const r = registerMaps(oldFor(p), withSea);
    expectPlacement(r.placement, { u0: 0, su: Math.round(0.8 * NEW_W) / NEW_W, v0: 0, sv: 1 });
    expect(r.sure).toBe(true);
  });

  it("still matches through noise, a changed tone curve and redrawn detail, and with a differently sized old image", () => {
    const old = oldFor({ u0: 0.1, su: 0.866, v0: 0, sv: 1 });
    const want = { u0: 0.1, su: OLD_W / NEW_W, v0: 0, sv: 1 };
    let seed = 7;
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    const noisy: Gray = { ...neu, data: neu.data.map((v) => v + 0.04 * (rnd() + rnd() + rnd() - 1.5)) };
    expect(registerMaps(old, noisy).sure).toBe(true);
    const curve: Gray = { ...neu, data: neu.data.map((v) => Math.pow(v, 0.6) * 0.8 + 0.1) };
    const c = registerMaps(old, curve);
    expectPlacement(c.placement, want);
    expect(c.sure).toBe(true);
    const redrawn = registerMaps(old, render(NEW_W, NEW_H, undefined, 1, 0.4));
    expectPlacement(redrawn.placement, want);
    expect(redrawn.sure).toBe(true);
    expect(registerMaps(resize(old, 240, 139), neu).sure).toBe(true);
  });

  it("refines separate horizontal and vertical scales on request", () => {
    // The old image drawn 2 % too tall for its width.
    const p = { u0: 0, su: 0.866, v0: 0.01, sv: 0.98 };
    const old = render(OLD_W, NEW_H, p);
    const r = registerMaps(old, neu, { independentScales: true });
    expect(r.sure).toBe(true);
    expect(Math.abs(r.placement.sv - 0.98)).toBeLessThan(0.006);
    expect(Math.abs(r.placement.su - OLD_W / NEW_W)).toBeLessThan(0.006);
  });

  it("reports an unrelated image as unsure with a low score", () => {
    for (let seed = 2; seed < 6; seed++) {
      const r = registerMaps(oldFor(seed % 2 ? EAST : IDENTITY, seed), neu);
      expect(r.score).toBeLessThan(0.15);
      expect(r.sure).toBe(false);
    }
    // Plain sea against a world.
    const sea: Gray = { width: 400, height: 230, data: new Float32Array(400 * 230).fill(0.12) };
    expect(registerMaps(sea, neu).sure).toBe(false);
  });

  it("is unsure when a second placement is as good as the first (a tiled texture)", () => {
    const tile = (w: number, h: number, u0 = 0, su = 1) => {
      const data = new Float32Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = world(((u0 + (su * (x + 0.5)) / w) * 4) % 1, (y + 0.5) / h, 3);
      return { width: w, height: h, data } satisfies Gray;
    };
    const periodic = tile(768, 384);
    const r = registerMaps(tile(384, 192, 0, 0.5), periodic);
    expect(r.margin).toBeLessThan(SURE_MARGIN);
    expect(r.sure).toBe(false);
  });

  it("scores with placementScore the same way: high at the truth, low off it", () => {
    const old = oldFor({ u0: 0.1, su: 0.866, v0: 0, sv: 1 });
    const right = { u0: 0.1, su: OLD_W / NEW_W, v0: 0, sv: 1 };
    expect(placementScore(old, neu, right)).toBeGreaterThan(0.9);
    expect(placementScore(old, neu, { ...right, u0: 0.13 })).toBeLessThan(0.3);
    expect(placementScore(old, neu, { ...right, su: 0.8 })).toBeLessThan(0.5);
    expect(SURE_SCORE).toBeLessThan(0.9);
  });

  it("keeps to its time budget", () => {
    const big = render(2400, 1200);
    const old = render(2078, 1200, { u0: 0.1, su: 0.866, v0: 0, sv: 1 });
    const t0 = performance.now();
    const r = registerMaps(old, big);
    const dt = performance.now() - t0;
    expect(r.sure).toBe(true);
    expect(dt).toBeLessThan(6000); // ~0.8 s alone; slack for a loaded CI box
    const t1 = performance.now();
    registerMaps(oldFor({ u0: 0.1, su: 0.866, v0: 0, sv: 1 }), neu);
    expect(performance.now() - t1).toBeLessThan(3000); // ~0.5 s alone
  }, 30000);
});

/* ── placement maths ── */

const near = (a: Position, b: Position, d = 1e-4) => {
  expect(Math.abs(a[0] - b[0])).toBeLessThanOrEqual(d);
  expect(Math.abs(a[1] - b[1])).toBeLessThanOrEqual(d);
};

describe("placement maths", () => {
  it("maps an east extension as lon' = (lon + 180) * su - 180, lat unchanged", () => {
    expect(mapPosition(EAST, [0, 10])).toEqual([-24.12, 10]);
    expect(mapPosition(EAST, [-180, 0])).toEqual([-180, 0]);
    expect(mapPosition(EAST, [180, 0])).toEqual([131.76, 0]);
    expect(mapPosition(IDENTITY, [12.3456, -45.6789])).toEqual([12.3456, -45.6789]);
  });

  it("wraps longitudes into [-180, 180) and moves latitudes with v0 and sv", () => {
    const p = { u0: 0.7, su: 0.5, v0: 0.25, sv: 0.5 };
    // lon 100 → u = 0.7778 → 0.7 + 0.3889 = 1.0889 → 0.0889 → -148
    near(mapPosition(p, [100, 0]), [-148, 90 - (0.25 + 0.25) * 180]);
    expect(mapPosition(p, [180, 90])[0]).toBe(-180 + 0.2 * 360); // 0.7 + 0.5 = 1.2 → 0.2
    expect(mapPosition(p, [-180, -90])[1]).toBe(90 - (0.25 + 0.5) * 180);
  });

  it("round-trips through unmapPosition, also for a footprint across the seam", () => {
    for (const p of [EAST, { u0: 0.3, su: 0.866, v0: 0.1, sv: 0.7 }, { u0: 0.9, su: 0.5, v0: 0, sv: 1 }, IDENTITY]) {
      for (const pos of [[-170, -80], [-0.5, 0.5], [3, 60], [90, -20], [175, 79]] as Position[]) near(unmapPosition(p, mapPosition(p, pos)), pos, 2e-4 / p.su);
    }
  });

  it("inverts and composes affine placements", () => {
    const a = { u0: 0.05, su: 0.8, v0: 0.1, sv: 0.7 };
    const inv = invertPlacement(a);
    for (const pos of [[-100, 30], [20, -10], [150, 50]] as Position[]) near(mapPosition(inv, mapPosition(a, pos)), pos, 2e-3);
    const b = { u0: 0.1, su: 0.9, v0: 0, sv: 0.5 };
    const ab = composePlacements(a, b);
    for (const pos of [[-100, 30], [20, -10], [150, 50]] as Position[]) near(mapPosition(ab, pos), mapPosition(b, mapPosition(a, pos)), 2e-3);
    expect(composePlacements(a, invertPlacement(a))).toEqual({ u0: expect.closeTo(0, 12), su: expect.closeTo(1, 12), v0: expect.closeTo(0, 12), sv: expect.closeTo(1, 12) });
  });

  it("isIdentity allows about half a pixel", () => {
    expect(isIdentity(IDENTITY)).toBe(true);
    expect(isIdentity({ u0: 0.1 / 2048, su: 1, v0: 0, sv: 1 })).toBe(true);
    expect(isIdentity({ u0: 1.2 / 2048, su: 1, v0: 0, sv: 1 })).toBe(false);
    expect(isIdentity({ u0: 1 - 0.2 / 2048, su: 1, v0: 0, sv: 1 })).toBe(true);
    expect(isIdentity({ u0: 0, su: 1 - 0.9 / 1000, sv: 1, v0: 0 }, 1, 1000, 500)).toBe(true);
    expect(isIdentity(EAST)).toBe(false);
  });

  it("converts to warp pairs and back", () => {
    for (const p of [EAST, { u0: 0.3, su: 0.866, v0: 0.05, sv: 0.9 }, { u0: 0.134, su: 0.866, v0: 0, sv: 1 }]) {
      const pairs = placementPairs(p);
      expect(pairs.length).toBeGreaterThanOrEqual(3);
      const back = placementFromPairs(pairs)!;
      expect(back.su).toBeCloseTo(p.su, 3);
      expect(back.sv).toBeCloseTo(p.sv, 3);
      expect(back.u0).toBeCloseTo(p.u0, 3);
      expect(back.v0).toBeCloseTo(p.v0, 3);
      const fit = fitWarp(pairs, { straight: true });
      expect(fit.ok).toBe(true);
      if (fit.ok) for (const pos of [[-100, 30], [20, -10], [150, 50]] as Position[]) near(fit.fit.at(pos).map((v, i) => (i === 0 ? ((((v + 180) % 360) + 360) % 360) - 180 : v)) as Position, mapPosition(p, pos), 2e-3);
    }
  });

  it("placementFromPairs refuses too little or degenerate input", () => {
    expect(placementFromPairs([{ from: [0, 0], to: [0, 0] }])).toBeNull();
    expect(placementFromPairs([{ from: [0, 0], to: [1, 1] }, { from: [0, 10], to: [1, 11] }])).toBeNull();
    expect(placementFromPairs([{ from: [0, 0], to: [10, 0] }, { from: [10, 10], to: [0, 10] }])).toBeNull(); // mirrored
  });
});

/* ── moving content ── */

const props = { slot: "s", map: "m", color: "#c33" };
const region = (id: string, geometry: RegionGeometry, extra: Partial<RegionFeature["properties"]> = {}, map = "m"): RegionFeature => ({ type: "Feature", id, properties: { ...props, map, name: id, ...extra }, geometry });
const poly = (x0: number, y0: number, x1: number, y1: number): Position[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const pin = (id: string, at: Position, map = "m"): PinFeature => ({ type: "Feature", id, properties: { ...props, map, name: id, kind: "city", region: "r" }, geometry: { type: "Point", coordinates: at } });
const route = (id: string, geometry: RouteFeature["geometry"], map = "m"): RouteFeature => ({ type: "Feature", id, properties: { ...props, map, name: id, kind: "road", region: "r" }, geometry });
const toNew = (lon: number) => Math.round(((lon + 180) * 0.866 - 180) * 1e4) / 1e4;

describe("realign regions", () => {
  it("never writes an outline the validator refuses: a sliver flattened by rounding stays as it was and is flagged", () => {
    // Squashed to 0.4 of its height, the 0.0001° tip rounds onto the base line (4 decimals): a zero-area triangle.
    const tri: Position[] = [[0, 0], [10, 0], [5, 0.0001], [0, 0]];
    const f = region("sliver", { type: "Polygon", coordinates: [tri] });
    expect(checkGeometry(f.geometry)).toEqual([]);
    const r = realignRegion({ u0: 0, su: 1, v0: 0.3, sv: 0.4 }, f);
    expect(r.seam).toBe(true);
    expect(r.value.geometry).toBe(f.geometry);
  });


  it("moves a polygon with a hole exactly: lon' = (lon + 180) * 0.866 - 180", () => {
    const outer = poly(10, 10, 50, 40);
    const hole = poly(20, 20, 30, 30).reverse();
    const f = region("a", { type: "Polygon", coordinates: [outer, hole] }, { updated: "2024-01-01T00:00:00Z", color: "#123456" });
    const r = realignRegion(EAST, f);
    expect(r.seam).toBe(false);
    const g = r.value.geometry as { type: "Polygon"; coordinates: Position[][] };
    expect(g.coordinates[0]).toEqual(outer.map(([x, y]) => [toNew(x), y]));
    expect(g.coordinates[1]).toEqual(hole.map(([x, y]) => [toNew(x), y]));
    expect(checkGeometry(r.value.geometry)).toEqual([]);
    // Everything else, key order included, as it was.
    expect(Object.keys(r.value.properties)).toEqual(Object.keys(f.properties));
    expect(r.value.properties.updated).toBe("2024-01-01T00:00:00Z");
    expect(r.value.id).toBe("a");
    expect(f.geometry.coordinates[0]).toEqual(outer); // input untouched
  });

  it("moves latitudes with v0 and sv, keeping orientation and validity", () => {
    const p = { u0: 0.1, su: 0.7, v0: 0.2, sv: 0.6 };
    const f = region("a", { type: "Polygon", coordinates: [poly(-60, -20, 30, 50)] });
    const r = realignRegion(p, f);
    expect(r.seam).toBe(false);
    expect(checkGeometry(r.value.geometry)).toEqual([]);
    const g = r.value.geometry as { type: "Polygon"; coordinates: Position[][] };
    near(g.coordinates[0][0], mapPosition(p, [-60, -20]));
    near(g.coordinates[0][2], mapPosition(p, [30, 50]));
  });

  it("moves every part of a MultiPolygon, province borders and keeps Polygon / MultiPolygon type", () => {
    const f = region(
      "m",
      { type: "MultiPolygon", coordinates: [[poly(-100, 0, -80, 20)], [poly(60, -30, 100, 10), poly(70, -20, 80, -10).reverse()]] },
      { partLabels: ["x", "y"], provinceBorders: [[[-95, 5], [-85, 15]], [[65, -25], [95, 5], [80, 0]]] },
    );
    const r = realignRegion(EAST, f);
    expect(r.seam).toBe(false);
    expect(r.value.geometry.type).toBe("MultiPolygon");
    expect(checkGeometry(r.value.geometry)).toEqual([]);
    expect(r.value.properties.partLabels).toEqual(["x", "y"]);
    expect(r.value.properties.provinceBorders).toEqual([[[toNew(-95), 5], [toNew(-85), 15]], [[toNew(65), -25], [toNew(95), 5], [toNew(80), 0]]]);
    const g = r.value.geometry as { type: "MultiPolygon"; coordinates: Position[][][] };
    expect(g.coordinates[1][1][0]).toEqual([toNew(70), -20]);
  });

  it("flags a region across the old ±180 edge as seam, keeps it in one piece and valid", () => {
    // Spans 170 .. 190 (= -170): one piece on the old map.
    const across: Position[] = [[170, 0], [180, -10], [-170, 0], [-175, 15], [175, 15], [170, 0]];
    const f = region("x", { type: "Polygon", coordinates: [across] }, { provinceBorders: [[[172, 5], [-172, 8]]] });
    for (const p of [EAST, { u0: 0.2, su: 0.8, v0: 0, sv: 1 }, { u0: 0.134, su: 0.866, v0: 0, sv: 1 }]) {
      const r = realignRegion(p, f);
      expect(r.seam).toBe(true);
      expect(checkGeometry(r.value.geometry)).toEqual([]);
      // The piece stays together: its longitude extent shrinks by su, it doesn't tear across the new land.
      const g = r.value.geometry as { type: "Polygon"; coordinates: Position[][] };
      const xs = unwrapRing(g.coordinates[0]).map((q) => q[0]);
      const span = Math.max(...xs) - Math.min(...xs);
      expect(span).toBeCloseTo(20 * p.su, 1);
    }
    // Starting the ring on the other side gives the same shape (only maybe the other side of the edge).
    const rot = region("x", { type: "Polygon", coordinates: [[[-170, 0], [-175, 15], [175, 15], [170, 0], [180, -10], [-170, 0]]] });
    expect(realignRegion(EAST, rot).seam).toBe(true);
  });

  it("does not flag a region that only touches the edge, or is stored with a vertex at +180 and the rest just west of -180", () => {
    const atEdge = region("e", { type: "Polygon", coordinates: [[[170, 0], [180, 0], [180, 10], [170, 10], [170, 0]]] });
    expect(realignRegion(EAST, atEdge).seam).toBe(false);
    const west = region("w", { type: "Polygon", coordinates: [[[180, 0], [-170, 0], [-170, 10], [180, 10], [180, 0]]] });
    const r = realignRegion(EAST, west);
    expect(r.seam).toBe(false);
    expect(checkGeometry(r.value.geometry)).toEqual([]);
  });

  it("keeps a region valid when the placement carries it across the new image's seam", () => {
    const f = region("a", { type: "Polygon", coordinates: [poly(20, -10, 40, 30)] });
    const p = { u0: 0.5, su: 0.866, v0: 0, sv: 1 };
    const r = realignRegion(p, f);
    expect(r.seam).toBe(false);
    expect(checkGeometry(r.value.geometry)).toEqual([]);
    const xs = (r.value.geometry as { coordinates: Position[][] }).coordinates[0].map((q) => q[0]);
    expect(xs.some((x) => x > 0) && xs.some((x) => x < 0)).toBe(true); // it crosses the new ±180 now
  });

  it("moves a polar cap as one piece that still goes once round, flags it as seam, and keeps it valid", () => {
    const coast: Position[] = Array.from({ length: 24 }, (_, i) => [-170 + (360 * i) / 24, -60 + 5 * Math.sin(i)] as Position);
    const cap = closeOverPole([...coast, [coast[0][0] + 360, coast[0][1]]]);
    const geometry = toStoredGeometry([[cap]]);
    expect(checkGeometry(geometry)).toEqual([]);
    const r = realignRegion({ u0: 0, su: 0.866, v0: 0, sv: 0.9 }, region("c", geometry));
    expect(r.seam).toBe(true);
    expect(checkGeometry(r.value.geometry)).toEqual([]);
  });

  it("leaves a map that has no parts (pins only) and an empty geometry alone", () => {
    const f = region("p", { type: "MultiPolygon", coordinates: [] });
    const r = realignRegion(EAST, f);
    expect(r.value.geometry).toEqual({ type: "MultiPolygon", coordinates: [] });
    expect(r.seam).toBe(false);
  });

  it("drops no vertices a map doesn't force: rounding duplicates are removed and the ring stays valid", () => {
    // A very fine sliver: neighbouring vertices closer than 1e-4 after the shrink.
    const ring: Position[] = [[10, 10], [10.00011, 10], [10.00022, 10.00011], [10.0003, 20], [9.9, 20], [10, 10]];
    const r = realignRegion({ u0: 0, su: 0.4, v0: 0, sv: 0.4 }, region("t", { type: "Polygon", coordinates: [ring] }));
    expect(checkGeometry(r.value.geometry)).toEqual([]);
  });
});

describe("realign pins, routes and slots", () => {
  it("moves a pin and keeps its properties", () => {
    const f = pin("p", [20, 30]);
    const r = realignPin(EAST, f);
    expect(r.value.geometry.coordinates).toEqual([toNew(20), 30]);
    expect(r.value.properties).toEqual(f.properties);
    expect(r.seam).toBe(false);
    expect(realignPin({ u0: 0, su: 1, v0: 0.25, sv: 0.5 }, pin("q", [0, 0])).value.geometry.coordinates).toEqual([0, 90 - (0.25 + 0.25) * 180]);
  });

  it("moves LineString and MultiLineString routes, flagging a section across the old edge", () => {
    const line = realignRoute(EAST, route("l", { type: "LineString", coordinates: [[10, 10], [20, 15], [30, 5]] }));
    expect(line.value.geometry).toEqual({ type: "LineString", coordinates: [[toNew(10), 10], [toNew(20), 15], [toNew(30), 5]] });
    expect(line.seam).toBe(false);
    const multi = realignRoute(EAST, route("m", { type: "MultiLineString", coordinates: [[[10, 10], [20, 15]], [[-100, 0], [-90, 1]]] }));
    expect(multi.value.geometry.type).toBe("MultiLineString");
    expect(multi.seam).toBe(false);
    const across = realignRoute(EAST, route("a", { type: "LineString", coordinates: [[170, 5], [178, 6], [-175, 7]] }));
    expect(across.seam).toBe(true);
    const xs = unwrapRing(across.value.geometry.coordinates as Position[]).map((q) => q[0]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(15 * 0.866, 1); // stays one piece
  });

  it("moves a slot's globe lat/lon so the same land stays centred, honouring shift and padding", () => {
    const slot: Slot = { map: "m", lat: 20, lon: 40, north: 10, south: 5, shift: 30, zoom: 1.2 };
    const r = realignSlot(EAST, slot);
    expect(r.seam).toBe(false);
    // Image frame: lon 40 - 30 = 10 → new (10 + 180) * 0.866 - 180 = -15.46; back on the globe: + 30.
    expect(r.value.lon).toBeCloseTo(-15.46 + 30, 3);
    // lat: globe 20 → t = 70/180 → v = (t - 0.1) / 0.85 → image lat = 90 - 180 v; unchanged by su (sv = 1), so lat is the same.
    expect(r.value.lat).toBeCloseTo(20, 3);
    // Everything else stays.
    expect(r.value.north).toBe(10);
    expect(r.value.south).toBe(5);
    expect(r.value.shift).toBe(30);
    expect(r.value.zoom).toBe(1.2);
    expect(slot.lon).toBe(40);
    // A vertical move changes lat through the padding.
    const v = realignSlot({ u0: 0, su: 1, v0: 0.2, sv: 0.6 }, { map: "m", lat: 0, lon: 0, north: 10, south: 10 });
    // globe lat 0 → image lat 0 (symmetric) → v 0.5 → 0.2 + 0.3 = 0.5 → lat 0 again
    expect(v.value.lat).toBeCloseTo(0, 6);
    const w = realignSlot({ u0: 0, su: 1, v0: 0.2, sv: 0.6 }, { map: "m", lat: 45, lon: 0 });
    expect(w.value.lat).toBeCloseTo(90 - (0.2 + 0.6 * 0.25) * 180, 3);
  });

  it("leaves a slot without lat/lon alone unless asked to write them", () => {
    const slot: Slot = { map: "m", view: "flat" };
    expect(realignSlot(EAST, slot).value).toBe(slot);
    const m = realignSlot(EAST, slot, { materialize: true }).value;
    expect(m.lon).toBeCloseTo(-24.12, 3);
    expect(m.lat).toBeCloseTo(15, 3);
    expect(m.view).toBe("flat");
  });
});

describe("realignContent", () => {
  const regions = [region("a", { type: "Polygon", coordinates: [poly(10, 10, 50, 40)] }), region("o", { type: "Polygon", coordinates: [poly(10, 10, 50, 40)] }, {}, "other"), region("x", { type: "Polygon", coordinates: [[[170, 0], [180, -10], [-170, 0], [-175, 15], [175, 15], [170, 0]]] })];
  const pins = [pin("p1", [20, 30]), pin("p2", [20, 30], "other")];
  const routes = [route("r1", { type: "LineString", coordinates: [[10, 10], [20, 15]] }), route("r2", { type: "LineString", coordinates: [[170, 5], [-175, 7]] }), route("r3", { type: "LineString", coordinates: [[1, 1], [2, 2]] }, "other")];
  const slots: Record<string, Slot> = { s1: { map: "m", lat: 10, lon: 20 }, s2: { map: "other", lat: 10, lon: 20 }, s3: { map: "m" } };

  it("moves only items of the map, counts them, lists seams and leaves the rest as the same objects", () => {
    const r = realignContent(EAST, "m", { regions, pins, routes, slots });
    expect(r.moved).toEqual({ regions: 2, pins: 1, routes: 2, slots: 1 });
    expect(r.flagged).toEqual([{ item: "region:x", why: "seam" }, { item: "route:r2", why: "seam" }]);
    expect(r.touched).toEqual({ regions: ["a", "x"], pins: ["p1"], routes: ["r1", "r2"], slots: ["s1"] });
    expect(r.regions[1]).toBe(regions[1]);
    expect(r.pins[1]).toBe(pins[1]);
    expect(r.routes[2]).toBe(routes[2]);
    expect(r.slots.s2).toBe(slots.s2);
    expect(r.slots.s3).toBe(slots.s3);
    expect(r.regions[0]).not.toBe(regions[0]);
    expect(r.pins[0].geometry.coordinates).toEqual([toNew(20), 30]);
    expect(r.slots.s1.lon).toBeCloseTo(toNew(20), 3);
    expect(regions[0].geometry.coordinates[0][0]).toEqual([10, 10]);
  });

  it("does nothing for the identity placement", () => {
    const r = realignContent(IDENTITY, "m", { regions, pins, routes, slots });
    expect(r.moved).toEqual({ regions: 0, pins: 0, routes: 0, slots: 0 });
    expect(r.regions[0]).toBe(regions[0]);
    expect(r.flagged).toEqual([]);
  });

  it("caps and merges flags", () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ item: `pin:${i}`, why: "drift" as const }));
    const capped = capFlags([...many, { item: "region:z", why: "seam" }]);
    expect(capped).toHaveLength(200);
    expect(capped[0]).toEqual({ item: "region:z", why: "seam" });
    expect(mergeFlags([{ item: "region:a", why: "seam" }], [{ item: "region:a", why: "drift" }, { item: "pin:b", why: "drift" }])).toEqual([{ item: "region:a", why: "seam" }, { item: "pin:b", why: "drift" }]);
  });
});

/* ── drift check ── */

/** Land points of an image: grid positions (old frame) whose old pixel is textured land. */
function landPoints(g: Gray, count: number): Position[] {
  const out: Position[] = [];
  for (let gy = 1; gy < 12 && out.length < count; gy++)
    for (let gx = 1; gx < 24 && out.length < count; gx++) {
      const x = Math.round((gx / 24) * g.width);
      const y = Math.round((gy / 12) * g.height);
      let lo = 1;
      let hi = 0;
      for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) {
        const v = g.data[(y + dy) * g.width + x + dx];
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
      if (hi - lo > 0.25 && lo > 0.3) out.push([(x / g.width) * 360 - 180, 90 - (y / g.height) * 180]);
    }
  return out;
}

describe("drift check", () => {
  const p = { u0: 0.1, su: OLD_W / NEW_W, v0: 0, sv: 1 };
  const old = oldFor({ u0: 0.1, su: 0.866, v0: 0, sv: 1 });
  const pts = landPoints(old, 12);

  it("has some land to look at", () => {
    expect(pts.length).toBeGreaterThanOrEqual(6);
  });

  it("scores high at the right placement and low at a wrong one", () => {
    const good = verifyItem(old, neu, p, pts)!;
    expect(good).toBeGreaterThan(0.9);
    expect(good).toBeGreaterThan(DRIFT_SCORE);
    for (const wrong of [{ ...p, u0: p.u0 + 0.02 }, { ...p, v0: 0.03, sv: 0.97 }, { ...p, su: p.su * 0.96 }]) {
      const bad = verifyItem(old, neu, wrong, pts)!;
      expect(bad).toBeLessThan(DRIFT_SCORE);
    }
  });

  it("holds up against noise and redrawn detail", () => {
    const redrawn = render(NEW_W, NEW_H, undefined, 1, 0.4);
    expect(verifyItem(old, redrawn, p, pts)!).toBeGreaterThan(DRIFT_SCORE);
  });

  it("is inconclusive over flat sea and outside the image", () => {
    const sea: Position[] = [];
    for (let i = 0; i < 40 && sea.length < 3; i++) {
      const lon = -170 + i * 8;
      const x = Math.round(((lon + 180) / 360) * old.width);
      if (old.data[Math.round(old.height / 2) * old.width + x] === old.data[Math.round(old.height / 2) * old.width + x + 3] && old.data[Math.round(old.height / 2) * old.width + x] < 0.2) sea.push([lon, 0]);
    }
    expect(verifyItem(old, neu, p, sea)).toBeNull();
    expect(verifyItem(old, neu, p, [[0, 89.9]])).toBeNull();
    expect(verifyItem(old, neu, p, [])).toBeNull();
  });

  it("samples a pin's point, a region's interior and outline, and a route's vertices", () => {
    expect(samplePoints("pin", pin("p", [1, 2]))).toEqual([[1, 2]]);
    const reg = region("r", { type: "Polygon", coordinates: [poly(0, 0, 40, 40)] });
    const rp = samplePoints("region", reg);
    expect(rp.length).toBeGreaterThan(1);
    expect(rp.length).toBeLessThanOrEqual(16);
    expect(rp[0]).toEqual([20, 20]);
    const big = region("b", { type: "Polygon", coordinates: [Array.from({ length: 500 }, (_, i) => [30 * Math.cos((i / 500) * 6.2832), 30 * Math.sin((i / 500) * 6.2832)] as Position).concat([[30, 0]])] });
    expect(samplePoints("region", big).length).toBeLessThanOrEqual(16);
    const line = route("l", { type: "LineString", coordinates: Array.from({ length: 100 }, (_, i) => [i, i / 2] as Position) });
    const lp = samplePoints("route", line);
    expect(lp).toHaveLength(16);
    expect(lp[0]).toEqual([0, 0]);
    expect(lp[15]).toEqual([99, 49.5]);
  });

  it("verifyContent flags items under a wrong placement, none under the right one, and skips other maps", () => {
    const [a, b, c] = pts;
    const content = {
      regions: [region("r", { type: "Polygon", coordinates: [poly(a[0] - 3, a[1] - 3, a[0] + 3, a[1] + 3)] })],
      pins: [pin("p1", b), pin("p2", c), pin("po", b, "other")],
      routes: [route("rt", { type: "LineString", coordinates: [a, b, c] })],
    };
    const ok = verifyContent(old, neu, p, "m", content);
    expect(ok.flagged).toEqual([]);
    expect(ok.checked).toBeGreaterThanOrEqual(3);
    expect(Object.keys(ok.scores)).not.toContain("pin:po");
    const bad = verifyContent(old, neu, { ...p, u0: p.u0 + 0.03 }, "m", content);
    expect(bad.flagged.length).toBeGreaterThanOrEqual(3);
    expect(bad.flagged.every((f) => f.why === "drift")).toBe(true);
    // A single patch can match by chance (a pin is one patch); the multi-point items are the reliable ones.
    expect(bad.flagged.map((f) => f.item)).toEqual(expect.arrayContaining(["region:r", "route:rt"]));
  });
});
