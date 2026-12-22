import { describe, expect, it } from "vitest";
import { createHitTest } from "../src/admin/editor/hit-test.ts";
import { createToolState } from "../src/admin/editor/tool-state.ts";
import type { EditorCtx } from "../src/admin/editor/ctx.ts";
import type { History, Parts } from "../src/admin/editor/model.ts";
import { partsAt, pointSegmentDistance } from "../src/admin/editor/model.ts";
import { pointInRing, type Position } from "../src/shared/geo.ts";

// A flat map at 10 px per degree, (0, 0) at the screen's top left, latitude up.
const K = 10;
const square: Parts = [[[[0, 0], [10, 0], [10, 10], [0, 10]]]] as Parts;
const border: Position[] = [[0, -5], [10, -5]];

function setup(parts: Parts = square, lines: Position[][] = [border]) {
  const msgs: string[] = [];
  const tsel = createToolState();
  const hit = createHitTest({
    hist: { state: { parts, lines } } as unknown as History,
    tsel,
    wx: (x: number) => x / K,
    sx: (lon: number) => lon * K,
    sy: (lat: number) => -lat * K,
    nearest: (lon: number, near: number) => lon + 360 * Math.round((near - lon) / 360),
    parts: () => parts,
    setMsg: (text: string) => void msgs.push(text),
  } as Partial<EditorCtx> as EditorCtx);
  return { hit, tsel, msgs };
}

describe("editor hit testing", () => {
  it("finds the vertex under the pointer within 8 px, and nothing further away", () => {
    const { hit } = setup();
    expect(hit.hitVertex(100 + 3, -100 - 3)).toEqual({ p: 0, r: 0, i: 2 });
    expect(hit.hitVertex(100 + 9, -100)).toBeNull();
  });

  it("finds a vertex at its nearest copy round the globe", () => {
    const { hit } = setup();
    expect(hit.hitVertex((10 + 360) * K, -100)).toEqual({ p: 0, r: 0, i: 2 });
  });

  it("finds an edge's midpoint (within 7 px), and the edge itself (within 6 px)", () => {
    const { hit } = setup();
    expect(hit.hitMidpoint(50, 0)).toEqual({ p: 0, r: 0, i: 0, pos: [5, 0] });
    expect(hit.hitMidpoint(50, 8)).toBeNull();
    expect(hit.hitEdge(30, 5)).toEqual({ p: 0, r: 0 });
    expect(hit.hitEdge(30, 7)).toBeNull();
  });

  it("finds a province border, and the selected border's points before its midpoints", () => {
    const { hit, tsel } = setup();
    expect(hit.hitBorder(40, 52)).toBe(0);
    expect(hit.hitBorder(40, 60)).toBe(-1);
    expect(hit.hitLinePoint(0, 50)).toBeNull();
    tsel.selLine = 0;
    expect(hit.hitLinePoint(2, 50)).toEqual({ k: 0, pos: [0, -5], mid: false });
    expect(hit.hitLinePoint(50, 50)).toEqual({ k: 0, pos: [5, -5], mid: true });
  });

  it("picks every vertex of a ring, adding to the selection only with Shift", () => {
    const { hit, tsel, msgs } = setup();
    tsel.selection.set("x", { p: 9, r: 0, i: 0 });
    hit.pickRing({ p: 0, r: 0 }, true);
    expect(tsel.selection.size).toBe(5);
    hit.pickRing({ p: 0, r: 0 }, false);
    expect([...tsel.selection.values()]).toEqual([0, 1, 2, 3].map((i) => ({ p: 0, r: 0, i })));
    expect(msgs.at(-1)).toMatch(/^Outline of part 1 selected/);
  });
});

describe("rings ruled out by their bounds", () => {
  /** Repeatable numbers in [0, 1). */
  const numbers = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const near = (lon: number, at: number) => lon + 360 * Math.round((at - lon) / 360);
  /** Small parts all over (some in the next copy of the map, some with a hole), one across the antimeridian, a polar cap and one ring wider than half the globe. */
  const world = (r: () => number): Parts => {
    const blob = (x: number, y: number, s: number, n: number): Position[] => Array.from({ length: n }, (_, i) => [x + Math.cos((i / n) * 6.283) * s * (0.5 + r()), y + Math.sin((i / n) * 6.283) * s * (0.5 + r())]);
    const parts = Array.from({ length: 60 }, (_, i) => {
      const [x, y] = [r() * 360 - 180 + (i % 7 ? 0 : 360), r() * 140 - 70];
      return [blob(x, y, 8, 14), ...(i % 4 ? [] : [blob(x, y, 2, 6).reverse()])];
    });
    const cap: Position[] = [...Array.from({ length: 37 }, (_, i) => [-180 + i * 10, 70 + (i % 2) * 4] as Position), [180, 90], [-180, 90]];
    const wide: Position[] = [[-120, -30], [0, -35], [110, -30], [110, -28], [0, -33], [-120, -28]];
    return [...parts, [blob(179, 0, 9, 16)], [cap], [wide]] as Parts;
  };

  it("never change what is under the pointer", () => {
    const r = numbers(11);
    const found = { vertex: 0, mid: 0, edge: 0 };
    for (const k of [2, 9, 40]) {
      const parts = world(r);
      const [cx, cy] = [r() * 300 - 150, r() * 60 - 30];
      const sx = (lon: number) => 400 + (lon - cx) * k;
      const sy = (lat: number) => 300 - (lat - cy) * k;
      const wx = (x: number) => cx + (x - 400) / k;
      const hit = createHitTest({ hist: { state: { parts, lines: [] } } as unknown as History, tsel: createToolState(), wx, sx, sy, nearest: near, parts: () => parts, setMsg: () => {} } as Partial<EditorCtx> as EditorCtx);
      for (let n = 0; n < 1200; n++) {
        // Half of them right by a vertex or an edge.
        const ring = parts[Math.floor(r() * parts.length)][0];
        const i = Math.floor(r() * ring.length);
        const [a, b] = [ring[i], ring[(i + 1) % ring.length]];
        const t = r() < 0.5 ? 0 : 0.5;
        const at: [number, number] = n % 2 ? [r() * 800, r() * 600] : [sx(near(a[0] + (b[0] - a[0]) * t, cx)) + r() * 14 - 7, sy(a[1] + (b[1] - a[1]) * t) + r() * 14 - 7];
        const cl = wx(at[0]);
        const best = { vertex: null as unknown, mid: null as unknown, edge: null as unknown };
        const d = { vertex: 8, mid: 7, edge: 6 };
        const take = (what: keyof typeof best, dist: number, v: unknown) => dist <= d[what] && ((d[what] = dist), (best[what] = v));
        parts.forEach((rings, p) => rings.forEach((q, ri) => q.forEach((u, j) => {
          const v = q[(j + 1) % q.length];
          const m: Position = [(u[0] + v[0]) / 2, (u[1] + v[1]) / 2];
          take("vertex", Math.hypot(sx(near(u[0], cl)) - at[0], sy(u[1]) - at[1]), { p, r: ri, i: j });
          take("mid", Math.hypot(sx(near(m[0], cl)) - at[0], sy(m[1]) - at[1]), { p, r: ri, i: j, pos: m });
          const s = near(m[0], cl) - m[0];
          take("edge", pointSegmentDistance(at[0], at[1], sx(u[0] + s), sy(u[1]), sx(v[0] + s), sy(v[1])), { p, r: ri });
        })));
        const got = { vertex: hit.hitVertex(...at), mid: hit.hitMidpoint(...at), edge: hit.hitEdge(...at) };
        expect(got).toEqual(best);
        for (const what of ["vertex", "mid", "edge"] as const) if (got[what]) found[what]++;
      }
    }
    expect(Math.min(found.vertex, found.mid, found.edge)).toBeGreaterThan(300);
  });

  it("never change which parts a point is in", () => {
    const r = numbers(23);
    let inside = 0;
    for (let round = 0; round < 3; round++) {
      const parts = world(r);
      const contested = parts.map((_, p) => (p % 9 ? -1 : 0));
      for (let n = 0; n < 1500; n++) {
        const v = parts[Math.floor(r() * parts.length)][0][0];
        const at: Position = n % 3 ? [r() * 1000 - 500, r() * 180 - 90] : [v[0] + (n % 2 ? 0 : 360), v[1] + (n % 6 ? 0 : r() - 0.5)];
        const want = parts.flatMap((rings, p) => (pointInRing(at, rings[0]) && !rings.slice(1).some((h) => pointInRing(at, h)) ? [p] : []));
        const zone = (p: number) => (contested[p] >= 0 ? 0 : 1);
        want.sort((a, b) => zone(a) - zone(b) || b - a);
        expect(partsAt(parts, at, contested)).toEqual(want);
        inside += want.length;
      }
    }
    expect(inside).toBeGreaterThan(300);
  });
});
