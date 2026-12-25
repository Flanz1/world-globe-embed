/** Synthetic worlds for the align tests: procedural continents (flat ocean, textured land) that wrap east–west. */
import type { Gray } from "../src/shared/align.ts";
import type { Placement } from "../src/shared/types.ts";

function hash(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 2246822519)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/** Value noise, periodic in u (period 1) with cx × cy cells, sampled at the columns `us` of one row at a time. */
class Noise {
  /** Per column: its cell, the next one, and how far between them it is. */
  private readonly left: Int32Array;
  private readonly right: Int32Array;
  private readonly tx: Float64Array;
  /** The lattice values of the cells above and below the current row, and the row of cells they are of. */
  private above: Float64Array;
  private below: Float64Array;
  private cell = NaN;
  private ty = 0;
  constructor(us: Float64Array, private readonly cx: number, private readonly cy: number, private readonly seed: number) {
    this.left = new Int32Array(us.length);
    this.right = new Int32Array(us.length);
    this.tx = new Float64Array(us.length);
    for (let i = 0; i < us.length; i++) {
      const x = us[i] * cx;
      const x0 = Math.floor(x);
      this.left[i] = ((x0 % cx) + cx) % cx;
      this.right[i] = (this.left[i] + 1) % cx;
      this.tx[i] = smooth(x - x0);
    }
    this.above = new Float64Array(cx);
    this.below = new Float64Array(cx);
  }
  /** Moves on to the row at v. Rows of pixels that share a row of cells share its values too: they are hashed once, not per pixel. */
  row(v: number): void {
    const y = v * this.cy;
    const y0 = Math.floor(y);
    this.ty = smooth(y - y0);
    if (y0 === this.cell) return;
    this.cell = y0;
    for (let i = 0; i < this.cx; i++) {
      this.above[i] = hash(i, y0, this.seed);
      this.below[i] = hash(i, y0 + 1, this.seed);
    }
  }
  at(i: number): number {
    const l = this.left[i];
    const r = this.right[i];
    const tx = this.tx[i];
    return (this.above[l] * (1 - tx) + this.above[r] * tx) * (1 - this.ty) + (this.below[l] * (1 - tx) + this.below[r] * tx) * this.ty;
  }
}

/** Renders (and remembers: callers must not modify the result) the window p of the world (u0 + su * x / w, v0 + sv * y / h) as a w × h image. */
export function render(w: number, h: number, p: Placement = { u0: 0, su: 1, v0: 0, sv: 1 }, seed = 1, wobble = 0): Gray {
  const key = JSON.stringify([w, h, p, seed, wobble]);
  const hit = cache.get(key);
  if (hit) return hit;
  const g = draw(w, h, p, seed, wobble);
  cache.set(key, g);
  return g;
}

const cache = new Map<string, Gray>();

const draw = (w: number, h: number, p: Placement, seed: number, wobble: number): Gray =>
  world(Float64Array.from({ length: w }, (_, x) => p.u0 + (p.su * (x + 0.5)) / w), Float64Array.from({ length: h }, (_, y) => p.v0 + (p.sv * (y + 0.5)) / h), seed, wobble);

/** The world's gray values at the columns `u` and rows `v` (0..1; u wraps): flat ocean, and land where six octaves of noise are high enough, with detail of its own. */
export function world(u: Float64Array, v: Float64Array, seed = 1, wobble = 0): Gray {
  const [w, h] = [u.length, v.length];
  const us = u.map((x) => x - Math.floor(x));
  const octaves = Array.from({ length: 6 }, (_, o) => new Noise(us, 4 * 2 ** o, 2 * 2 ** o, seed * 31 + o));
  const amps: number[] = [];
  let norm = 0;
  for (let o = 0, amp = 0.5; o < 6; o++, amp *= 0.55) {
    amps.push(amp);
    norm += amp;
  }
  const details = new Noise(us, 96, 48, seed * 17 + 7);
  const wobbles = new Noise(us, 64, 32, seed * 5 + 3);
  const data = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (const n of octaves) n.row(v[y]);
    details.row(v[y]);
    if (wobble) wobbles.row(v[y]);
    for (let x = 0; x < w; x++) {
      let n = 0;
      for (let o = 0; o < 6; o++) n += amps[o] * octaves[o].at(x);
      const land = Math.min(1, Math.max(0, (n / norm - 0.48) / 0.04));
      let val = 0.12 + land * (0.4 + 0.45 * details.at(x));
      if (wobble) val += wobble * (wobbles.at(x) - 0.5);
      data[y * w + x] = val;
    }
  }
  return { width: w, height: h, data };
}
