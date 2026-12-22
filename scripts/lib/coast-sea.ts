/**
 * The sea side of the coast finder (see coast-mask.ts): the per-pixel state bits, the sea colour,
 * the distance transform and the flood fill that the land/sea mask is built from. Everything here
 * wraps east–west, like the map.
 */
// Bits of the per-pixel state.
export const SEA_COLOUR = 1;
export const CORE = 2; // eroded sea connected to the ocean
export const REACH = 4; // sea colour connected to the ocean at any width
export const SEA = 8; // final: open sea
export const SEEN = 16; // flood-fill scratch

/** Most common colour, from a sample of the raster, quantized to 4 levels. */
export function findSeaColour(rgb: Uint8Array, w: number, h: number, ch: number): [number, number, number] {
  const counts = new Map<number, number>();
  const n = w * h;
  const step = Math.max(1, Math.floor(n / 2_000_000)) | 1;
  for (let i = 0; i < n; i += step) {
    const o = i * ch;
    const k = ((rgb[o] >> 2) << 12) | ((rgb[o + 1] >> 2) << 6) | (rgb[o + 2] >> 2);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  let best = 0;
  let bestN = -1;
  for (const [k, c] of counts)
    if (c > bestN) {
      bestN = c;
      best = k;
    }
  return [((best >> 12) << 2) + 2, (((best >> 6) & 63) << 2) + 2, ((best & 63) << 2) + 2];
}

/**
 * Squared Euclidean distance from every pixel with `inside(i)` to the nearest pixel without it,
 * capped at cap² (Felzenszwalb–Huttenlocher, two passes). Wraps east–west; beyond the top and
 * bottom edges counts as inside, so the edges don't erode anything.
 */
export function distance2(inside: (i: number) => boolean, w: number, h: number, cap: number): Uint16Array {
  const big = Math.min(255, cap);
  const g = new Uint8Array(w * h);
  // Columns: distance to the nearest outside pixel above or below. Row by row, down and then up: on a big map, going down
  // each column on its own misses the cache at every pixel.
  for (let x = 0; x < w; x++) if (inside(x)) g[x] = big;
  for (let i = w; i < g.length; i++) if (inside(i)) g[i] = Math.min(big, g[i - w] + 1);
  for (let i = g.length - w - 1; i >= 0; i--) {
    const d = g[i + w] + 1;
    if (d < g[i]) g[i] = d;
  }
  // Rows: lower envelope of parabolas over the row padded by `cap` px from the other side.
  const pad = Math.min(w, cap + 1);
  const n = w + 2 * pad;
  const f = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  const out = new Uint16Array(w * h);
  const cap2 = Math.min(65535, cap * cap);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    // Open sea or solid land right across: every pixel is as far as its column says.
    let x0 = 1;
    while (x0 < w && g[row + x0] === g[row]) x0++;
    if (x0 >= w) {
      out.fill(Math.min(cap2, g[row] * g[row]), row, row + w);
      continue;
    }
    for (let x = 0; x < w; x++) f[pad + x] = g[row + x] * g[row + x];
    for (let q = 0; q < pad; q++) {
      f[q] = f[q + w];
      f[pad + w + q] = f[pad + q];
    }
    let k = 0;
    v[0] = 0;
    z[0] = -Infinity;
    z[1] = Infinity;
    for (let q = 1; q < n; q++) {
      const fq = f[q] + q * q;
      let p = v[k];
      let s = (fq - (f[p] + p * p)) / (2 * q - 2 * p);
      while (s <= z[k]) {
        k--;
        p = v[k];
        s = (fq - (f[p] + p * p)) / (2 * q - 2 * p);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = pad; q < pad + w; q++) {
      while (z[k + 1] < q) k++;
      const d = (q - v[k]) * (q - v[k]) + f[v[k]];
      out[row + q - pad] = d > cap2 ? cap2 : d;
    }
  }
  return out;
}

/** Growable int stack for flood fills. */
export class Stack {
  a = new Int32Array(1 << 16);
  n = 0;
  push(v: number) {
    if (this.n === this.a.length) {
      const b = new Int32Array(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    this.a[this.n++] = v;
  }
  pop() {
    return this.a[--this.n];
  }
}

/**
 * Flood fill (4-connected, wrapping east–west) from `seed` over pixels where `ok(i)`, setting
 * `bit` on each. Calls `visit` for each pixel. Pixels that already have `bit` are not entered.
 */
export function flood(st: Uint8Array, w: number, h: number, seed: number, bit: number, ok: (i: number) => boolean, stack: Stack, visit?: (i: number) => void) {
  const reach = (i: number) => {
    if (st[i] & bit || !ok(i)) return;
    st[i] |= bit;
    stack.push(i);
  };
  reach(seed);
  while (stack.n) {
    const i = stack.pop();
    visit?.(i);
    const x = i % w;
    const y = (i - x) / w;
    if (y > 0) reach(i - w);
    if (y < h - 1) reach(i + w);
    reach(x > 0 ? i - 1 : i + w - 1);
    reach(x < w - 1 ? i + 1 : i - w + 1);
  }
}
