import { describe, expect, it } from "vitest";
import {
  capBorder,
  capEdges,
  capPole,
  chaikin,
  checkGeometry,
  closeOverPole,
  geometryBounds,
  holeShift,
  lonDelta,
  pointInGeometry,
  toStoredGeometry,
  type Position,
  type RegionGeometry,
} from "../src/shared/geo.ts";
import { partsFromGeometry, ringProblem } from "../src/admin/editor/model.ts";
import { borderLoop, findSnap, snapRing, traceBetween } from "../src/admin/editor/snap.ts";
import { Coast } from "../src/admin/editor/coast.ts";
import { traceOutline } from "../src/shared/raster.ts";

/** A wavy south polar coast from lon `x0` once round the globe eastward, `n` points (not repeating the start one turn on). */
const coast = (x0 = -170, n = 24): Position[] => Array.from({ length: n }, (_, i) => [x0 + (360 * i) / n, -60 + 5 * Math.sin(i)] as Position);

/** The coast closed over the south pole as the editor does it. */
const southCap = (x0 = -170): Position[] => closeOverPole(coast(x0));

describe("closing an outline over a pole", () => {
  it("closes an outline that went once round the globe over the nearer pole", () => {
    const ring = southCap();
    expect(capPole(ring)).toBe(-1);
    // On to the start one turn on, down the seam, back along the pole, and the closing edge goes up the seam.
    const n = ring.length;
    expect(ring[24]).toEqual([190, coast()[0][1]]);
    expect(ring[25]).toEqual([190, -90]);
    expect(ring[n - 1]).toEqual([-170, -90]);
    expect(ring.slice(25).every(([, y]) => y === -90)).toBe(true);
  });

  it("closes a northern one over the north pole", () => {
    const north = coast().map(([x, y]) => [x, -y] as Position);
    expect(capPole(closeOverPole(north))).toBe(1);
  });

  it("leaves an ordinary outline alone", () => {
    const sq: Position[] = [
      [0, 0],
      [10, 0],
      [10, 10],
    ];
    expect(closeOverPole(sq)).toBe(sq);
  });

  it("puts the seam where it meets the coast nowhere else", () => {
    // The coast starts at -170, swings back west and then crosses the -170 meridian again further south:
    // a seam from the start down to the pole would cut it.
    const c = coast();
    const curl: Position[] = [c[0], [-176, -62], [-164, -66], ...c.slice(2)];
    const ring = closeOverPole(curl);
    expect(capPole(ring)).toBe(-1);
    expect(ring[0]).toEqual([-176, -62]);
    expect(checkGeometry(toStoredGeometry([[ring]]))).toEqual([]);
  });

  it("is a valid ring in the editor", () => {
    expect(ringProblem([[southCap()]])).toBeNull();
    // A hole may not go round a pole.
    const outer = southCap();
    expect(ringProblem([[outer, outer.slice().reverse()]])?.r).toBe(1);
  });
});

describe("stored polar caps", () => {
  const stored = (ring: Position[]): RegionGeometry => toStoredGeometry([[ring]]);

  it("saves as valid geometry that contains the pole and not the rest of the world", () => {
    const g = stored(southCap());
    expect(checkGeometry(g)).toEqual([]);
    expect(pointInGeometry([0, -89], g)).toBe(true);
    expect(pointInGeometry([123, -75], g)).toBe(true);
    expect(pointInGeometry([-170, -75], g)).toBe(true);
    expect(pointInGeometry([0, -30], g)).toBe(false);
    expect(pointInGeometry([0, 80], g)).toBe(false);
  });

  it("keeps the pole edge in small steps, so it goes the same way round once wrapped", () => {
    // A pole edge cut down to one edge across the whole width (as simplifying does) is split again on save.
    const c = southCap();
    const thin = [...c.slice(0, 26), c[c.length - 1]];
    const g = stored(thin);
    expect(checkGeometry(g)).toEqual([]);
    const ring = (g as { coordinates: Position[][] }).coordinates[0];
    for (let i = 1; i < ring.length; i++) if (ring[i][1] === -90 && ring[i - 1][1] === -90) expect(Math.abs(lonDelta(ring[i - 1][0], ring[i][0]))).toBeLessThanOrEqual(10 + 1e-9);
  });

  it("loads back into the editor as the same cap", () => {
    const parts = partsFromGeometry(stored(southCap()));
    expect(capPole(parts[0][0])).toBe(-1);
    expect(ringProblem(parts)).toBeNull();
  });

  it("is a full turn wide", () => {
    expect(geometryBounds(stored(southCap()))).toEqual([-180, -90, 180, expect.closeTo(-55, 0)]);
  });

  it("puts a hole anywhere in the cap in the cap's copy of the world", () => {
    const outer = southCap();
    const hole: Position[] = [
      [160, -80],
      [150, -80],
      [150, -75],
    ];
    // The hole is 330° east of the first vertex: nearest-copy would put it a world west, outside the strip.
    expect(holeShift(outer, 160)).toBe(0);
    expect(holeShift(outer, 160 - 360)).toBe(360);
    const g = toStoredGeometry([[outer, hole]]);
    expect(checkGeometry(g)).toEqual([]);
    expect(pointInGeometry([155, -79], g)).toBe(false);
    const parts = partsFromGeometry(g);
    expect(parts[0][1][0][0]).toBeGreaterThan(-170);
    expect(parts[0][1][0][0]).toBeLessThan(190);
  });

  it("still rejects a ring that goes round a pole without closing over it", () => {
    const ring = coast();
    const g: RegionGeometry = { type: "Polygon", coordinates: [[...ring, ring[0]]] };
    expect(checkGeometry(g)[0]).toMatch(/round a pole/);
  });
});

describe("the seam and the pole edge aren't border", () => {
  it("marks exactly the seam and the pole edge", () => {
    const ring = southCap();
    const cap = capEdges(ring)!;
    const n = ring.length;
    // Coast edges (including the one on to the start one turn on) are border; from the seam down on, none are.
    expect(cap.slice(0, 24).every((c) => !c)).toBe(true);
    expect(cap.slice(24).every((c) => c)).toBe(true);
    expect(cap).toHaveLength(n);
    expect(capEdges(coast())).toBeNull();
  });

  it("gives the border as one line once round", () => {
    const runs = capBorder(southCap())!;
    expect(runs).toHaveLength(1);
    expect(runs[0]).toHaveLength(25);
    expect(runs[0][24][0] - runs[0][0][0]).toBe(360);
  });

  it("outlines leave them out", () => {
    const moves: [number, number][] = [];
    const lines: [number, number][] = [];
    const ctx = { moveTo: (x: number, y: number) => moves.push([x, y]), lineTo: (x: number, y: number) => lines.push([x, y]), closePath: () => {} } as unknown as CanvasRenderingContext2D;
    traceOutline(ctx, toStoredGeometry([[southCap()]]), (x) => x, (y) => y);
    // Nothing is drawn at the pole, and no line runs down a meridian to it.
    expect(lines.some(([, y]) => y === -90)).toBe(false);
    expect(moves.length).toBeGreaterThan(0);
  });

  it("smoothing keeps the seam and the pole where they are", () => {
    const s = chaikin(southCap());
    expect(capPole(s)).toBe(-1);
    expect(ringProblem([[s]])).toBeNull();
  });
});

describe("following a coast right round the globe", () => {
  // As stored: open, ending on its start one turn on.
  const line = [...coast(), [190, coast()[0][1]] as Position];
  const flat = new Float64Array(line.flat());
  const c = new Coast({ width: 360, height: 180, lines: [{ pts: flat, closed: false }] }, 1);
  const ring = c.rings()[0];

  it("is a loop in the editor, closing on its start one turn on", () => {
    expect(ring.open).toBe(false);
    expect(ring.pts).toHaveLength(24);
  });

  it("follows it the short way across where it starts", () => {
    const sc = { k: 10, ky: 1 };
    // Either side of the start (-170): at -175 (that is 185) and -160.
    const a = findSnap([ring], [180, -60], sc, 200)!;
    const b = findSnap([ring], [-160, -59], sc, 200)!;
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    const tr = traceBetween(ring.pts, a, b, 1);
    // The short way passes only the start vertex (in the copy next to a), not 20-odd vertices round the globe.
    expect(tr.length).toBeLessThanOrEqual(2);
    for (const t of tr) expect(Math.abs(t.pos[0] - a.pos[0])).toBeLessThan(30);
  });

  it("snaps onto the edge that closes the loop", () => {
    const s = findSnap([ring], [182.5, -62.1], { k: 10, ky: 1 }, 20);
    expect(s?.kind).toBe("edge");
    expect(s!.at).toBeGreaterThan(23);
  });

  it("a neighbour's polar cap is a snap loop of its border only", () => {
    const loop = borderLoop(southCap());
    expect(loop).toHaveLength(24);
    expect(loop.some(([, y]) => y === -90)).toBe(false);
    const r = snapRing(loop, { kind: "neighbour", n: 0, r: 0 }, false);
    const a = findSnap([r], [185, -60], { k: 10, ky: 1 }, 200)!;
    const b = findSnap([r], [-160, -59], { k: 10, ky: 1 }, 200)!;
    expect(traceBetween(r.pts, a, b, 1).length).toBeLessThanOrEqual(2);
  });
});
