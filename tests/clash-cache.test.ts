import { describe, expect, it } from "vitest";
import { overlapsOf, type Overlaps } from "../src/admin/editor/clash-cache.ts";
import { insertVertex, moveVertices, translate, type Parts } from "../src/admin/editor/model.ts";
import { findClashes, prepare } from "../src/shared/clash.ts";
import type { Position } from "../src/shared/geo.ts";

/** Repeatable numbers in [0, 1). */
const numbers = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
/** A wobbly blob of `n` points round (x, y). */
const blob = (x: number, y: number, r: number, n: number, rnd: () => number): Position[] =>
  Array.from({ length: n }, (_, i) => {
    const a = (i / n) * 2 * Math.PI;
    const d = r * (0.6 + rnd() * 0.8);
    return [x + Math.cos(a) * d, y + Math.sin(a) * d];
  });
const inFull = (parts: Parts) => findClashes(parts.map((rings) => prepare(rings)));

describe("the overlaps kept from state to state (clash-cache.ts)", () => {
  it("are what testing every pair gives, in the same order, over random edits", () => {
    let some = 0;
    let reused = 0;
    for (const seed of [3, 41, 977]) {
      const r = numbers(seed);
      // Crowded round the antimeridian, so pairs overlap in different copies of the map; every fifth one has a hole.
      let parts: Parts = Array.from({ length: 30 }, (_, i) => {
        const [x, y, size] = [150 + r() * 70, -20 + r() * 40, 3 + r() * 6];
        return [blob(x, y, size, 12, r), ...(i % 5 ? [] : [blob(x, y, size * 0.3, 5, r).reverse()])];
      });
      let was: Overlaps | null = null;
      for (let step = 0; step < 120; step++) {
        const p = Math.floor(r() * parts.length);
        const kind = r();
        if (kind < 0.45) parts = parts.map((rings, q) => (q === p ? moveVertices([rings], [{ p: 0, r: 0, i: Math.floor(r() * rings[0].length) }], r() * 8 - 4, r() * 8 - 4)[0] : rings));
        else if (kind < 0.7) parts = translate(parts, [p, (p + 1) % parts.length], r() * 20 - 10, r() * 10 - 5);
        else if (kind < 0.8) parts = insertVertex(parts, p, 0, 0, [parts[p][0][0][0] + 1, parts[p][0][0][1] + 1]).parts;
        else if (kind < 0.85) parts = translate(parts, [p], 360, 0);
        else if (kind < 0.9) parts = translate(parts, null, 1, 0);
        else if (kind < 0.95 && parts.length > 20) parts = parts.filter((_, q) => q !== p);
        else if (kind < 0.97) parts = [...parts, [blob(180, 0, 8, 10, r)]];
        else parts = [parts[p], ...parts.filter((_, q) => q !== p)];
        const now = overlapsOf(parts, was);
        expect(now.pairs).toEqual(inFull(parts));
        some += now.pairs.length;
        reused += now.preps.filter((q, i) => was?.preps[i] === q).length;
        was = now;
      }
    }
    // (Not a test of nothing: plenty of pairs, and most parts were carried over.)
    expect(some).toBeGreaterThan(5000);
    expect(reused).toBeGreaterThan(5000);
  });

  it("prepares only the part that changed", () => {
    const r = numbers(5);
    const parts: Parts = Array.from({ length: 10 }, (_, i) => [blob(i * 4, 0, 3, 8, r)]);
    const a = overlapsOf(parts, null);
    expect(overlapsOf(parts, a)).toBe(a);
    const b = overlapsOf(translate(parts, [4], 1, 0), a);
    expect(b.preps.map((p, i) => p === a.preps[i])).toEqual(parts.map((_, i) => i !== 4));
    // The same outlines in new lists: nothing is prepared or tested again.
    const c = overlapsOf(b.parts.map((rings) => [...rings]), b);
    expect(c.preps).toBe(b.preps);
    expect(c.pairs).toBe(b.pairs);
  });
});
