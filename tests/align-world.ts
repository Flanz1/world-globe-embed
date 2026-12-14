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

/** Value noise, periodic in u (period 1) with cx × cy cells. */
function vnoise(u: number, v: number, cx: number, cy: number, seed: number): number {
  const x = u * cx;
  const y = v * cy;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const tx = smooth(x - x0);
  const ty = smooth(y - y0);
  const hx0 = ((x0 % cx) + cx) % cx;
  const hx1 = (hx0 + 1) % cx;
  const a = hash(hx0, y0, seed);
  const b = hash(hx1, y0, seed);
  const c = hash(hx0, y0 + 1, seed);
  const d = hash(hx1, y0 + 1, seed);
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}

/** Gray value of the world at (u, v), both 0..1 (u wraps). */
export function world(u: number, v: number, seed = 1, wobble = 0): number {
  u -= Math.floor(u);
  let n = 0;
  let amp = 0.5;
  let norm = 0;
  for (let o = 0; o < 6; o++) {
    n += amp * vnoise(u, v, 4 * 2 ** o, 2 * 2 ** o, seed * 31 + o);
    norm += amp;
    amp *= 0.55;
  }
  n /= norm;
  const land = Math.min(1, Math.max(0, (n - 0.48) / 0.04));
  const detail = vnoise(u, v, 96, 48, seed * 17 + 7);
  let val = 0.12 + land * (0.4 + 0.45 * detail);
  if (wobble) val += wobble * (vnoise(u, v, 64, 32, seed * 5 + 3) - 0.5);
  return val;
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

function draw(w: number, h: number, p: Placement, seed: number, wobble: number): Gray {
  const data = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = world(p.u0 + (p.su * (x + 0.5)) / w, p.v0 + (p.sv * (y + 0.5)) / h, seed, wobble);
  return { width: w, height: h, data };
}
