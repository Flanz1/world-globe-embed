// The coast finder's distance transform and flood fill are written for speed (scripts/lib/coast-sea.ts); here they are held
// against plain versions of themselves, and whole masks against what they were before that.
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildLandMask, type CoastOptions } from "../scripts/lib/coast-mask.ts";
import { Stack, distance2, flood } from "../scripts/lib/coast-sea.ts";

vi.mock("../scripts/lib/coast-sea.ts", async (original) => {
  const real = await original<typeof import("../scripts/lib/coast-sea.ts")>();
  return { ...real, distance2: vi.fn(real.distance2) };
});
beforeEach(() => vi.mocked(distance2).mockClear());

/* ── Plain versions ── */

/** Squared distance to the nearest pixel outside, found by looking at the pixels around one by one. */
function plainDistance2(inside: (i: number) => boolean, w: number, h: number, cap: number): Uint16Array {
  const out = new Uint16Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let best = cap * cap;
      for (let dy = -cap; dy <= cap; dy++) {
        if (y + dy < 0 || y + dy >= h) continue;
        for (let dx = -cap; dx <= cap; dx++) {
          const d = dx * dx + dy * dy;
          if (d < best && !inside((y + dy) * w + ((((x + dx) % w) + w) % w))) best = d;
        }
      }
      out[y * w + x] = best;
    }
  return out;
}

/** Sets `bit` on what can be reached from `seed`, looking at all pixels until nothing changes. Returns how many it set. */
function plainFlood(st: Uint8Array, w: number, h: number, seed: number, bit: number, ok: (i: number) => boolean): number {
  if (st[seed] & bit || !ok(seed)) return 0;
  const mine = new Set([seed]);
  for (let before = 0; before !== mine.size; ) {
    before = mine.size;
    for (let i = 0; i < w * h; i++) {
      if (mine.has(i) || st[i] & bit || !ok(i)) continue;
      const row = i - (i % w);
      if ([i - w, i + w, row + ((i + 1) % w), row + ((i + w - 1) % w)].some((j) => mine.has(j))) mine.add(i);
    }
  }
  for (const i of mine) st[i] |= bit;
  return mine.size;
}

/* ── Masks ── */

/** A repeatable stand-in for Math.random. */
function random(seed: number): () => number {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

type Mask = { name: string; w: number; h: number; land: Uint8Array };
function mask(name: string, w: number, h: number, isLand: (x: number, y: number) => boolean): Mask {
  return { name: `${name}, ${w}x${h}`, w, h, land: Uint8Array.from({ length: w * h }, (_, i) => (isLand(i % w, Math.floor(i / w)) ? 1 : 0)) };
}
const rnd = random(7);
const blobs = Array.from({ length: 6 }, () => [rnd() * 37, rnd() * 23, 2 + rnd() * 6]);
const MASKS: Mask[] = [
  mask("all land", 21, 12, () => true),
  mask("all sea", 21, 12, () => false),
  mask("one pixel of land", 15, 9, (x, y) => x === 7 && y === 4),
  mask("one pixel of sea in a corner", 15, 9, (x, y) => x > 0 || y > 0),
  mask("land on the left edge", 33, 14, (x, y) => x < 5 && y > 3 && y < 11),
  mask("land on the right edge", 33, 14, (x, y) => x > 27 && y > 3 && y < 11),
  mask("land across both edges", 33, 14, (x, y) => (x < 4 || x > 29) && y > 3 && y < 11),
  mask("land from edge to edge", 32, 14, (_, y) => y > 4 && y < 9),
  mask("polar ice under a wavy edge", 35, 14, (x, y) => y > 9 + (x % 5 < 2 ? 1 : 0)),
  mask("blobs", 37, 23, (x, y) => blobs.some(([bx, by, r]) => Math.hypot(x - bx, y - by) < r)),
  mask("noise", 29, 17, () => rnd() < 0.5),
  mask("sparse sea", 40, 17, () => rnd() < 0.97),
  mask("one column", 1, 9, (_, y) => y > 5),
  mask("two columns", 2, 9, (x, y) => x === 1 && y > 2),
  mask("one row", 19, 1, (x) => x % 6 > 2),
];

describe.each(MASKS)("$name", ({ w, h, land }) => {
  it("has the plain distances, to the sea and to land, at any cap", () => {
    // 45 is over twice the width of the small ones: the padding then reaches right round them.
    for (const cap of [1, 3, 6, 45])
      for (const side of [1, 0]) expect(distance2((i) => land[i] === side, w, h, cap), `cap ${cap}, side ${side}`).toEqual(plainDistance2((i) => land[i] === side, w, h, cap));
  });

  it("floods what the plain fill does", () => {
    const [a, b] = [new Uint8Array(w * h).fill(4), new Uint8Array(w * h).fill(4)];
    const stack = new Stack();
    for (const side of [1, 0])
      for (const seed of [0, w - 1, Math.floor((w * h) / 2), w * h - 1]) {
        let visited = 0;
        flood(a, w, h, seed, 2, (i) => land[i] === side, stack, () => visited++);
        expect(visited).toBe(plainFlood(b, w, h, seed, 2, (i) => land[i] === side));
        expect(a).toEqual(b);
      }
  });
});

/* ── Whole masks ── */

const SEA = [30, 50, 54];
const LAND = [90, 138, 60];
const CREAM = [240, 226, 190];
const INK = [12, 12, 12];
type Rgb = number[];
const W = 1025;
const box = (x: number, y: number, x0: number, y0: number, x1: number, y1: number) => x >= x0 && x < x1 && y >= y0 && y < y1;
/** Strokes like lettering: thin, white, of even width. */
const letters = (x: number, y: number, x0: number, y0: number) => box(x, y, x0, y0, x0 + 42, y0 + 14) && ((x - x0) % 7 < 2 || ((y - y0) % 6 < 2 && (x - x0) % 21 < 14));

const world = (x: number, y: number): Rgb => {
  // A continent across the left and right edges, with a lake, and an inland sea at the end of a river.
  const coast = 250 + 30 * Math.sin(y / 17) + 11 * Math.sin(y / 5);
  if (Math.hypot(x - 90, y - 200) < 18 || Math.hypot(x - 60, y - 380) < 40 || box(x, y, 60, 380, 300, 381)) return SEA;
  if ((x < coast || x > W - 40) && y > 110 && y < 450) return LAND;
  // An island, a speck, lettering and an inked picture in the sea.
  if (Math.hypot(x - 620, (y - 150) * 1.3) < 34) return LAND;
  if (x === 700 && y === 300) return LAND;
  if (letters(x, y, 480, 300)) return [255, 255, 255];
  if (Math.hypot(x - 820, y - 400) < 6) return INK;
  return SEA;
};
/** The same with three name boxes (cream, in a dark frame), one of them on land. */
const boxed = (x: number, y: number): Rgb => {
  for (const [bx, by] of [[560, 380], [600, 60], [150, 260]]) {
    if (!box(x, y, bx, by, bx + 26, by + 10)) continue;
    return box(x, y, bx + 1, by + 1, bx + 25, by + 9) && !(y === by + 5 && x % 3 === 0 && x > bx + 4 && x < bx + 20) ? CREAM : INK;
  }
  return world(x, y);
};
const grain = random(11);
/** The same painted unevenly, some of the sea just off the sea's colour. */
const speckled = (x: number, y: number): Rgb => {
  const k = Math.round((grain() - 0.5) * 52);
  return world(x, y).map((v) => Math.max(0, Math.min(255, v + k)));
};

/**
 * `mask` (the start of the land mask's SHA-256) and `stats` are what buildLandMask gave before its parts were made faster.
 * `distances`: how often it works out distances. Two are for the sea, two for name boxes (when anything is cream), two for each box it takes out.
 */
const SCENES: { name: string; w: number; h: number; at: (x: number, y: number) => Rgb; opts?: CoastOptions; mask: string; stats: Record<string, number>; distances: number }[] = [
  {
    name: "a world with its land across the edges", w: W, h: 512, at: world, mask: "b6ac8265316f1b07", distances: 2,
    stats: { seaPixels: 428560, inlandWaterPixels: 1309, inlandSeas: 1, labelsRemoved: 2, boxesRemoved: 0, decorationsRemoved: 1, specksRemoved: 1 },
  },
  {
    name: "the same without inland seas", w: W, h: 512, at: world, opts: { inlandSeas: false }, mask: "6e45a198540311f8", distances: 2,
    stats: { seaPixels: 423546, inlandWaterPixels: 6323, inlandSeas: 0, labelsRemoved: 2, boxesRemoved: 0, decorationsRemoved: 1, specksRemoved: 1 },
  },
  {
    name: "name boxes", w: W, h: 512, at: boxed, mask: "b6ac8265316f1b07", distances: 8,
    stats: { seaPixels: 428560, inlandWaterPixels: 1309, inlandSeas: 1, labelsRemoved: 2, boxesRemoved: 2, decorationsRemoved: 1, specksRemoved: 1 },
  },
  {
    name: "uneven colours", w: W, h: 512, at: speckled, mask: "4e70c6084d70a2dc", distances: 2,
    stats: { seaPixels: 118333, inlandWaterPixels: 183302, inlandSeas: 5738, labelsRemoved: 0, boxesRemoved: 0, decorationsRemoved: 79, specksRemoved: 254 },
  },
  {
    name: "all sea", w: 301, h: 150, at: () => SEA, mask: "85e07116d55f5dc2", distances: 2,
    stats: { seaPixels: 45150, inlandWaterPixels: 0, inlandSeas: 0, labelsRemoved: 0, boxesRemoved: 0, decorationsRemoved: 0, specksRemoved: 0 },
  },
  {
    name: "all land", w: 301, h: 150, at: () => LAND, opts: { seaColour: [30, 50, 54] }, mask: "caf57cb2e438bdaf", distances: 2,
    stats: { seaPixels: 0, inlandWaterPixels: 0, inlandSeas: 0, labelsRemoved: 0, boxesRemoved: 0, decorationsRemoved: 0, specksRemoved: 0 },
  },
  {
    name: "land on the left edge only", w: 300, h: 150, at: (x, y) => (x < 20 && y > 30 && y < 90 ? LAND : SEA), mask: "0acbb15116f2bc56", distances: 2,
    stats: { seaPixels: 43820, inlandWaterPixels: 0, inlandSeas: 158, labelsRemoved: 0, boxesRemoved: 0, decorationsRemoved: 0, specksRemoved: 0 },
  },
  {
    name: "land on the right edge only", w: 300, h: 150, at: (x, y) => (x >= 280 && y > 30 && y < 90 ? LAND : SEA), mask: "958eff43464b389c", distances: 2,
    stats: { seaPixels: 43820, inlandWaterPixels: 0, inlandSeas: 158, labelsRemoved: 0, boxesRemoved: 0, decorationsRemoved: 0, specksRemoved: 0 },
  },
];

const paint = (w: number, h: number, at: (x: number, y: number) => Rgb) => {
  const rgb = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgb.set(at(x, y), (y * w + x) * 3);
  return rgb;
};

describe("buildLandMask", () => {
  it.each(SCENES)("gives the same mask and statistics as ever: $name", ({ w, h, at, opts, mask: expected, stats, distances }) => {
    const r = buildLandMask(paint(w, h, at), w, h, 3, opts);
    expect(r.stats).toMatchObject({ width: w, height: h, ...stats });
    expect(createHash("sha256").update(r.land).digest("hex").slice(0, 16)).toBe(expected);
    expect(distance2).toHaveBeenCalledTimes(distances);
  }, 60_000);
});
