/**
 * Self-aligning map uploads: when a new image replaces a map's old one (same id), find where the old image sits
 * inside the new one, move every pin, region, route and slot camera of that map accordingly, and check the result.
 *
 * Contract: types.ts `Placement` (new u = u0 + su * old u, taken mod 1; new v = v0 + sv * old v; u = x / width,
 * v = y / height over the whole image). Everything here is pure TypeScript, deterministic, dependency free (besides
 * geo.ts / warp.ts) and runs in Node and the browser. Registration is synchronous and CPU bound: a caller that cares
 * about the UI thread runs it in a Worker.
 *
 * Sections: images (Gray, toGray, resize, downscale) · FFT · registration (registerMaps, placementScore) ·
 * placement maths · moving content · drift check.
 *
 * Moving content never touches metadata (`updated`, `updatedBy`, `created`…): the caller (process-maps) decides on
 * stamping. Items on other maps are returned as the very same objects.
 */
import { DEFAULT_VIEW, type MapAlignment, type Placement, type Slot } from "./types.ts";
import type { PinFeature } from "./pins.ts";
import type { RegionFeature } from "./region.ts";
import type { RouteFeature } from "./routes.ts";
import { capPole, checkGeometry, globeToImage, imageToGlobe, lonDelta, openRing, partAnchor, polygonsOf, round, unwrapRing, wrapLon, wrapLonHalfOpen, type Position, type RegionGeometry, type Ring } from "./geo.ts";
import { repairRing, type WarpPair } from "./warp.ts";

/* ══════════════════════════════ Images ══════════════════════════════ */

/** A luminance image, row major, values 0 (black) … 1 (white). */
export interface Gray {
  width: number;
  height: number;
  data: Float32Array;
}

/**
 * Luminance (Rec. 601) of 8-bit pixels with 1 (gray), 2 (gray + alpha), 3 (RGB) or 4 (RGBA) channels.
 * Alpha is multiplied in (a transparent pixel is black, 0): the same as compositing over black, so a transparent
 * margin and a black one look alike.
 */
export function toGray(data: Uint8Array | Uint8ClampedArray, width: number, height: number, channels: 1 | 2 | 3 | 4): Gray {
  const n = width * height;
  const out = new Float32Array(n);
  const k = 1 / 255;
  for (let i = 0, j = 0; i < n; i++, j += channels) {
    let v: number;
    if (channels < 3) v = data[j] * k;
    else v = (0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2]) * k;
    if (channels === 2) v *= data[j + 1] * k;
    else if (channels === 4) v *= data[j + 3] * k;
    out[i] = v;
  }
  return { width, height, data: out };
}

interface Taps {
  start: Int32Array;
  count: Int32Array;
  off: Int32Array;
  w: Float32Array;
}

/** Source taps and weights for resampling an axis from `src` to `dst` samples: area averaging when shrinking, linear when growing. */
function axisTaps(src: number, dst: number): Taps {
  const start = new Int32Array(dst);
  const count = new Int32Array(dst);
  const off = new Int32Array(dst);
  const ws: number[] = [];
  const r = src / dst;
  for (let i = 0; i < dst; i++) {
    off[i] = ws.length;
    if (dst < src) {
      const a = i * r;
      const b = a + r;
      const j0 = Math.floor(a + 1e-9);
      const j1 = Math.min(src, Math.ceil(b - 1e-9));
      start[i] = j0;
      count[i] = j1 - j0;
      for (let j = j0; j < j1; j++) ws.push((Math.min(b, j + 1) - Math.max(a, j)) / r);
    } else {
      const x = (i + 0.5) * r - 0.5;
      const j0 = Math.floor(x);
      const f = x - j0;
      const a = Math.min(src - 1, Math.max(0, j0));
      const b = Math.min(src - 1, Math.max(0, j0 + 1));
      start[i] = a;
      if (a === b) {
        count[i] = 1;
        ws.push(1);
      } else {
        count[i] = 2;
        ws.push(1 - f, f);
      }
    }
  }
  return { start, count, off, w: Float32Array.from(ws) };
}

/** Resamples to width × height: area averaging along an axis that shrinks, linear along one that grows. */
export function resize(g: Gray, width: number, height: number): Gray {
  if (width === g.width && height === g.height) return g;
  const tx = axisTaps(g.width, width);
  const ty = axisTaps(g.height, height);
  const tmp = new Float32Array(width * g.height);
  const src = g.data;
  for (let y = 0; y < g.height; y++) {
    const row = y * g.width;
    const orow = y * width;
    for (let i = 0; i < width; i++) {
      let s = 0;
      const o = tx.off[i];
      const st = row + tx.start[i];
      for (let k = 0, c = tx.count[i]; k < c; k++) s += src[st + k] * tx.w[o + k];
      tmp[orow + i] = s;
    }
  }
  const out = new Float32Array(width * height);
  for (let j = 0; j < height; j++) {
    const o = ty.off[j];
    const c = ty.count[j];
    const s0 = ty.start[j];
    const orow = j * width;
    for (let k = 0; k < c; k++) {
      const w = ty.w[o + k];
      const row = (s0 + k) * width;
      for (let i = 0; i < width; i++) out[orow + i] += tmp[row + i] * w;
    }
  }
  return { width, height, data: out };
}

/** Area-averaging downscale to `width` (height keeps the proportions). Returns `g` itself when it is not wider than that. */
export function downscale(g: Gray, width: number): Gray {
  const w = Math.max(1, Math.round(width));
  if (w >= g.width) return g;
  return resize(g, w, Math.max(1, Math.round((g.height * w) / g.width)));
}

/* ══════════════════════════════ FFT ══════════════════════════════ */

interface FftTables {
  cos: Float64Array;
  sin: Float64Array;
  rev: Uint32Array;
}
const fftCache = new Map<number, FftTables>();

function fftTables(n: number): FftTables {
  let t = fftCache.get(n);
  if (t) return t;
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let k = 0; k < n / 2; k++) {
    cos[k] = Math.cos((2 * Math.PI * k) / n);
    sin[k] = Math.sin((2 * Math.PI * k) / n);
  }
  const rev = new Uint32Array(n);
  const bits = Math.round(Math.log2(n));
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
    rev[i] = r;
  }
  t = { cos, sin, rev };
  fftCache.set(n, t);
  return t;
}

/** In-place radix-2 FFT of n samples (n a power of two) at re/im[off + i * stride]; the inverse is unscaled. */
function fft(re: Float64Array, im: Float64Array, off: number, stride: number, n: number, inverse: boolean): void {
  const { cos, sin, rev } = fftTables(n);
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) {
      const a = off + i * stride;
      const b = off + j * stride;
      const tr = re[a];
      re[a] = re[b];
      re[b] = tr;
      const ti = im[a];
      im[a] = im[b];
      im[b] = ti;
    }
  }
  const sgn = inverse ? 1 : -1;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let s = 0; s < n; s += size) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * step];
        const wi = sgn * sin[k * step];
        const a = off + (s + k) * stride;
        const b = off + (s + k + half) * stride;
        const xr = re[b] * wr - im[b] * wi;
        const xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
      }
    }
  }
}

/* ══════════════════════════════ Registration ══════════════════════════════ */

/** Score (NCC of old vs new over the old footprint) from which a match counts as sure. Calibrated in tests/align.test.ts. */
export const SURE_SCORE = 0.5;
/** Lead over the best clearly different placement from which a match counts as sure. */
export const SURE_MARGIN = 0.2;

export interface RegisterOptions {
  /** Width (pixels, power of two; capped by the new image) of the FFT search level. Default 256. */
  coarseWidth?: number;
  /** Width of the last refinement level. Default 1024 (capped by the new image). */
  fineWidth?: number;
  /** Smallest scale tried, as a fraction of the largest that still fits (square pixels). Default 0.4. */
  minScale?: number;
  /** Ratio between neighbouring scales of the coarse search. Default 1.015. */
  scaleStep?: number;
  /** How many distinct coarse peaks are refined. Default 4. */
  candidates?: number;
  /** Refine the horizontal and vertical scale independently after the square-pixel solution. Default false. */
  independentScales?: boolean;
  /** Snap to identity / the image edges within this many pixels of the fine level. Default 0.6; 0 to switch snapping off. */
  snapPx?: number;
}

export interface Registration {
  placement: Placement;
  /** NCC of the old image against the new one over the old footprint, 0..1. */
  score: number;
  /** score minus the score of the best clearly different placement (0..1); equals score when there was none. */
  margin: number;
  /** score >= SURE_SCORE and margin >= SURE_MARGIN. */
  sure: boolean;
}

export const IDENTITY: Placement = Object.freeze({ u0: 0, su: 1, v0: 0, sv: 1 });

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const wrap1 = (u: number) => u - Math.floor(u);

/** A new image prepared at one resolution for integer-placement search. */
interface Level {
  W: number;
  H: number;
  g: Gray;
  /** The image twice side by side, so a window wrapping east–west is contiguous. */
  nd: Float32Array;
  /** Integral images of the doubled image (values, squares): (2W + 1) × (H + 1). */
  I1: Float64Array;
  I2: Float64Array;
  /** Old image at about twice this level's width, the source of the templates. */
  oldBase: Gray;
  tpl: Map<number, { t: Float32Array; tt: number }>;
  /** highpass(g), made when first needed. */
  hp?: Gray;
}

function makeLevel(old: Gray, neu: Gray, W: number): Level {
  const g = downscale(neu, W);
  const H = g.height;
  const w = g.width;
  const nd = new Float32Array(2 * w * H);
  const S = 2 * w + 1;
  const I1 = new Float64Array(S * (H + 1));
  const I2 = new Float64Array(S * (H + 1));
  for (let y = 0; y < H; y++) {
    let r1 = 0;
    let r2 = 0;
    for (let x = 0; x < 2 * w; x++) {
      const v = g.data[y * w + (x % w)];
      nd[y * 2 * w + x] = v;
      r1 += v;
      r2 += v * v;
      I1[(y + 1) * S + x + 1] = I1[y * S + x + 1] + r1;
      I2[(y + 1) * S + x + 1] = I2[y * S + x + 1] + r2;
    }
  }
  return { W: w, H, g, nd, I1, I2, oldBase: downscale(old, 2 * w), tpl: new Map() };
}

/** The old image resampled to fw × fh, minus its mean, and its energy. Cached (a few sizes). */
function template(L: Level, fw: number, fh: number): { t: Float32Array; tt: number } {
  const key = fw * 65536 + fh;
  let c = L.tpl.get(key);
  if (c) return c;
  const r = resize(L.oldBase, fw, fh);
  const t = new Float32Array(r.data);
  let m = 0;
  for (let i = 0; i < t.length; i++) m += t[i];
  m /= t.length;
  let tt = 0;
  for (let i = 0; i < t.length; i++) {
    t[i] -= m;
    tt += t[i] * t[i];
  }
  c = { t, tt };
  if (L.tpl.size >= 8) L.tpl.delete(L.tpl.keys().next().value as number);
  L.tpl.set(key, c);
  return c;
}

/** NCC of the old image resampled to fw × fh at (dx, dy) of the level (dx wraps). -2 when the window doesn't fit. */
function nccInt(L: Level, fw: number, fh: number, dx: number, dy: number): number {
  if (fw < 2 || fh < 2 || fw > L.W || fh > L.H || dy < 0 || dy + fh > L.H) return -2;
  dx = ((dx % L.W) + L.W) % L.W;
  const { t, tt } = template(L, fw, fh);
  if (tt < 1e-9) return 0;
  const S = 2 * L.W + 1;
  const x1 = dx + fw;
  const y1 = dy + fh;
  const s1 = L.I1[y1 * S + x1] - L.I1[dy * S + x1] - L.I1[y1 * S + dx] + L.I1[dy * S + dx];
  const s2 = L.I2[y1 * S + x1] - L.I2[dy * S + x1] - L.I2[y1 * S + dx] + L.I2[dy * S + dx];
  const varF = s2 - (s1 * s1) / (fw * fh);
  if (varF <= 1e-9) return 0;
  let dot = 0;
  const W2 = 2 * L.W;
  const nd = L.nd;
  for (let y = 0; y < fh; y++) {
    let fi = (dy + y) * W2 + dx;
    let ti = y * fw;
    for (let x = 0; x < fw; x++) dot += nd[fi++] * t[ti++];
  }
  return dot / Math.sqrt(varF * tt);
}

/** A copy blurred over about `f` pixels (box down, linear up). */
function blur(g: Gray, f: number): Gray {
  return resize(resize(g, Math.max(2, Math.round(g.width / f)), Math.max(2, Math.round(g.height / f))), g.width, g.height);
}

/**
 * Detail only: the image blurred over ~2 px (noise, dither, JPEG blocks drop out) minus a copy blurred over ~BAND_WIDE px
 * (flat areas and slow shading drop out; coasts and texture stay). Matching this instead of the raw luminance is what
 * keeps unrelated maps apart: two worlds with similar amounts of land correlate well as blobs, but not as coastlines.
 */
const BAND_WIDE = 8;
function highpass(g: Gray): Gray {
  const a = blur(g, 2);
  const b = blur(g, BAND_WIDE);
  const d = new Float32Array(g.data.length);
  for (let i = 0; i < d.length; i++) d[i] = a.data[i] - b.data[i];
  return { width: g.width, height: g.height, data: d };
}

/**
 * NCC between `neu` (a level's image) and `old` resampled bilinearly into the footprint of `p` on it, over the pixels
 * of the footprint inside the image. Sub-pixel exact; `stride` samples every n-th pixel.
 */
function nccBilinear(neu: Gray, old: Gray, p: Placement, stride = 1): number {
  const W = neu.width;
  const H = neu.height;
  const fw = p.su * W;
  const fh = p.sv * H;
  const x0 = p.u0 * W;
  const y0 = p.v0 * H;
  if (!(fw >= 2 && fh >= 2) || fw > W * 1.0001) return 0;
  const kx = old.width / fw;
  const ky = old.height / fh;
  const xs = Math.ceil(x0 - 0.5);
  const xe = Math.ceil(x0 + fw - 0.5);
  const nx = Math.max(0, Math.ceil((xe - xs) / stride));
  const ox0 = new Int32Array(nx);
  const oxf = new Float32Array(nx);
  const nxi = new Int32Array(nx);
  for (let i = 0; i < nx; i++) {
    const x = xs + i * stride;
    const ox = Math.min(old.width - 1, Math.max(0, (x + 0.5 - x0) * kx - 0.5));
    const i0 = Math.min(old.width - 2, Math.floor(ox));
    ox0[i] = Math.max(0, i0);
    oxf[i] = old.width > 1 ? ox - ox0[i] : 0;
    nxi[i] = ((x % W) + W) % W;
  }
  let sa = 0;
  let sb = 0;
  let saa = 0;
  let sbb = 0;
  let sab = 0;
  let n = 0;
  const ys = Math.ceil(y0 - 0.5);
  const ye = Math.ceil(y0 + fh - 0.5);
  const ow = old.width;
  for (let y = ys; y < ye; y += stride) {
    if (y < 0 || y >= H) continue;
    const oy = Math.min(old.height - 1, Math.max(0, (y + 0.5 - y0) * ky - 0.5));
    const j0 = Math.max(0, Math.min(old.height - 2, Math.floor(oy)));
    const fy = old.height > 1 ? oy - j0 : 0;
    const r0 = j0 * ow;
    const r1 = Math.min(old.height - 1, j0 + 1) * ow;
    const nrow = y * W;
    for (let i = 0; i < nx; i++) {
      const a = ox0[i];
      const b = Math.min(ow - 1, a + 1);
      const fx = oxf[i];
      const top = old.data[r0 + a] * (1 - fx) + old.data[r0 + b] * fx;
      const bot = old.data[r1 + a] * (1 - fx) + old.data[r1 + b] * fx;
      const bv = top * (1 - fy) + bot * fy;
      const av = neu.data[nrow + nxi[i]];
      sa += av;
      sb += bv;
      saa += av * av;
      sbb += bv * bv;
      sab += av * bv;
      n++;
    }
  }
  if (n < 16) return 0;
  const va = saa - (sa * sa) / n;
  const vb = sbb - (sb * sb) / n;
  if (va <= 1e-9 || vb <= 1e-9) return 0;
  return (sab - (sa * sb) / n) / Math.sqrt(va * vb);
}

/**
 * NCC (zero-mean normalised cross-correlation, 0..1) of the DETAIL of the old image (band-pass, see BAND_WIDE) against that of the new one over the old image's footprint
 * under `p`. Both are compared at `width` pixels (default 1024, capped by the new image). Sub-pixel exact.
 */
export function placementScore(old: Gray, neu: Gray, p: Placement, width = 1024): number {
  return detailScore(downscale(neu, width), old, p);
}

/**
 * Detail-NCC (0..1) of `old` against `g` (the new image at some resolution) under p. Both are compared at the pixel scale
 * of the coarser of the two, so an old image of fewer pixels than its footprint isn't blamed for detail it never had.
 * `gHp` is highpass(g) when the caller has it.
 */
function detailScore(g: Gray, old: Gray, p: Placement, gHp?: Gray): number {
  const foot = p.su * g.width;
  if (old.width >= foot * 0.95) {
    const o = downscale(old, Math.max(2, Math.round(foot)));
    return clamp01(nccBilinear(gHp ?? highpass(g), highpass(o), p));
  }
  const g2 = downscale(g, Math.max(16, Math.round(old.width / p.su)));
  return clamp01(nccBilinear(highpass(g2), highpass(old), p));
}

const levelScore = (L: Level, p: Placement) => detailScore(L.g, L.oldBase, p, (L.hp ??= highpass(L.g)));

const pow2floor = (n: number) => 2 ** Math.floor(Math.log2(Math.max(1, n)));

interface Cand {
  fw: number;
  fh: number;
  dx: number;
  dy: number;
  score: number;
}

/** Peaks of the coarse NCC search over all scales, distinct ones only, best first. */
function coarseSearch(old: Gray, neu: Gray, o: Required<RegisterOptions>): { cands: Cand[]; W: number; H: number } {
  const P = Math.max(16, pow2floor(Math.min(o.coarseWidth, neu.width)));
  const nG = downscale(neu, P);
  const Wn = nG.width === P ? nG : resize(nG, P, Math.max(1, Math.round((neu.height * P) / neu.width)));
  const H = Wn.height;
  const Q = 2 ** Math.ceil(Math.log2(Math.max(2, H)));
  const ao = old.width / old.height;
  const an = neu.width / neu.height;
  const suMax = Math.min(1, ao / an);
  const baseOld = downscale(old, 2 * P);
  const ratio = old.height / old.width;

  // Scales, largest first: (fw, fh) in level pixels.
  const sizes: [number, number][] = [];
  for (let su = suMax; su >= suMax * o.minScale; su /= o.scaleStep) {
    const fw = Math.min(P, Math.round(su * P));
    const fh = Math.min(H, Math.round(fw * ratio));
    if (fw < 8 || fh < 4) break;
    const last = sizes[sizes.length - 1];
    if (!last || last[0] !== fw || last[1] !== fh) sizes.push([fw, fh]);
  }

  // Integral images of the doubled new image, FFT of the new image.
  const S = 2 * P + 1;
  const I1 = new Float64Array(S * (H + 1));
  const I2 = new Float64Array(S * (H + 1));
  let mean = 0;
  for (let y = 0; y < H; y++) {
    let r1 = 0;
    let r2 = 0;
    for (let x = 0; x < 2 * P; x++) {
      const v = Wn.data[y * P + (x % P)];
      if (x < P) mean += v;
      r1 += v;
      r2 += v * v;
      I1[(y + 1) * S + x + 1] = I1[y * S + x + 1] + r1;
      I2[(y + 1) * S + x + 1] = I2[y * S + x + 1] + r2;
    }
  }
  mean /= P * H;
  let varAll = 0;
  for (let i = 0; i < Wn.data.length; i++) varAll += (Wn.data[i] - mean) ** 2;
  varAll /= Wn.data.length;
  // Ocean-like windows must not win by dividing noise by almost nothing: a floor on the window variance.
  const floorVar = 0.15 * 0.15 * varAll;

  const fre = new Float64Array(P * Q);
  const fim = new Float64Array(P * Q);
  for (let y = 0; y < H; y++) for (let x = 0; x < P; x++) fre[y * P + x] = Wn.data[y * P + x] - mean;
  for (let y = 0; y < H; y++) fft(fre, fim, y * P, 1, P, false);
  for (let x = 0; x < P; x++) fft(fre, fim, x, P, Q, false);

  const tre = new Float64Array(P * Q);
  const tim = new Float64Array(P * Q);
  const raw: Cand[] = [];
  const PEAKS = 3;
  const rx = Math.max(3, Math.round(0.04 * P));
  const ry = Math.max(3, Math.round(0.04 * H));

  for (let k = 0; k < sizes.length; k += 2) {
    const pair = k + 1 < sizes.length ? 2 : 1;
    tre.fill(0);
    tim.fill(0);
    const tts: number[] = [];
    for (let m = 0; m < pair; m++) {
      const [fw, fh] = sizes[k + m];
      const r = resize(baseOld, fw, fh);
      let mu = 0;
      for (let i = 0; i < r.data.length; i++) mu += r.data[i];
      mu /= r.data.length;
      const dst = m === 0 ? tre : tim;
      let tt = 0;
      for (let y = 0; y < fh; y++)
        for (let x = 0; x < fw; x++) {
          const v = r.data[y * fw + x] - mu;
          dst[y * P + x] = v;
          tt += v * v;
        }
      tts.push(tt);
    }
    const rows = Math.max(...sizes.slice(k, k + pair).map((s) => s[1]));
    for (let y = 0; y < rows; y++) fft(tre, tim, y * P, 1, P, false);
    for (let x = 0; x < P; x++) fft(tre, tim, x, P, Q, false);
    // corr = IFFT(F · conj(T)): real part is the first template, minus the imaginary part the second.
    for (let i = 0; i < P * Q; i++) {
      const a = fre[i];
      const b = fim[i];
      const c = tre[i];
      const d = tim[i];
      tre[i] = a * c + b * d;
      tim[i] = b * c - a * d;
    }
    for (let x = 0; x < P; x++) fft(tre, tim, x, P, Q, true);
    const need = Math.max(...sizes.slice(k, k + pair).map((s) => H - s[1] + 1));
    for (let y = 0; y < need; y++) fft(tre, tim, y * P, 1, P, true);
    const norm = 1 / (P * Q);
    for (let m = 0; m < pair; m++) {
      const [fw, fh] = sizes[k + m];
      const tt = tts[m];
      if (tt < 1e-9) continue;
      const rowsN = H - fh + 1;
      const sc = new Float32Array(rowsN * P);
      const src = m === 0 ? tre : tim;
      const sign = m === 0 ? 1 : -1;
      const N = fw * fh;
      for (let dy = 0; dy < rowsN; dy++) {
        const y1 = dy + fh;
        for (let dx = 0; dx < P; dx++) {
          const x1 = dx + fw;
          const s1 = I1[y1 * S + x1] - I1[dy * S + x1] - I1[y1 * S + dx] + I1[dy * S + dx];
          const s2 = I2[y1 * S + x1] - I2[dy * S + x1] - I2[y1 * S + dx] + I2[dy * S + dx];
          const varF = s2 - (s1 * s1) / N;
          sc[dy * P + dx] = (sign * src[dy * P + dx] * norm) / Math.sqrt((Math.max(0, varF) + N * floorVar) * tt);
        }
      }
      for (let pk = 0; pk < PEAKS; pk++) {
        let best = -Infinity;
        let bi = -1;
        for (let i = 0; i < sc.length; i++) {
          if (sc[i] > best) {
            best = sc[i];
            bi = i;
          }
        }
        if (bi < 0 || best === -Infinity) break;
        const bdy = Math.floor(bi / P);
        const bdx = bi % P;
        raw.push({ fw, fh, dx: bdx, dy: bdy, score: best });
        for (let yy = Math.max(0, bdy - ry); yy <= Math.min(rowsN - 1, bdy + ry); yy++)
          for (let xx = bdx - rx; xx <= bdx + rx; xx++) sc[yy * P + (((xx % P) + P) % P)] = -Infinity;
      }
    }
  }

  raw.sort((a, b) => b.score - a.score);
  const cands: Cand[] = [];
  for (const c of raw) {
    const same = cands.some((a) => {
      const ddx = Math.abs(((c.dx - a.dx + P * 1.5) % P) - P / 2);
      return Math.abs(Math.log(c.fw / a.fw)) <= 0.08 && ddx <= 0.07 * P && Math.abs(c.dy - a.dy) <= 0.07 * H;
    });
    if (!same) cands.push(c);
    if (cands.length >= o.candidates) break;
  }
  return { cands, W: P, H };
}

interface State {
  fw: number;
  fh: number;
  dx: number;
  dy: number;
}

/** Steepest-ascent pattern search of the integer NCC over a window (fw, fh, dx, dy) with shrinking steps. */
function climb(L: Level, start: State, step0: number, ratio: number, free: boolean): { st: State; v: number } {
  const tied = (fw: number) => Math.min(L.H, Math.max(2, Math.round(fw * ratio)));
  let st: State = { ...start };
  if (!free) st.fh = tied(st.fw);
  st.dx = ((st.dx % L.W) + L.W) % L.W;
  st.dy = Math.max(0, Math.min(L.H - st.fh, st.dy));
  let v = nccInt(L, st.fw, st.fh, st.dx, st.dy);
  // Stay near the start: unrelated images "improve" without limit by shrinking the window.
  const lo = Math.floor(start.fw * 0.88);
  const hi = Math.ceil(start.fw * 1.12);
  for (let step = step0; step >= 1; step = Math.floor(step / 2)) {
    for (let iter = 0; iter < 40; iter++) {
      let best = v;
      let bs: State | null = null;
      const tryState = (fw: number, fh: number, dx: number, dy: number) => {
        if (fw < lo || fw > hi) return;
        const nv = nccInt(L, fw, fh, dx, dy);
        if (nv > best + 1e-9) {
          best = nv;
          bs = { fw, fh, dx: ((dx % L.W) + L.W) % L.W, dy };
        }
      };
      const s = step;
      tryState(st.fw, st.fh, st.dx + s, st.dy);
      tryState(st.fw, st.fh, st.dx - s, st.dy);
      tryState(st.fw, st.fh, st.dx, st.dy + s);
      tryState(st.fw, st.fh, st.dx, st.dy - s);
      for (const d of [s, -s]) {
        const nfw = st.fw + d;
        const nfh = free ? st.fh : tied(nfw);
        const dfw = nfw - st.fw;
        const dfh = nfh - st.fh;
        // Left/top anchored, centred, right/bottom anchored.
        tryState(nfw, nfh, st.dx, st.dy);
        tryState(nfw, nfh, st.dx - Math.round(dfw / 2), st.dy - Math.round(dfh / 2));
        tryState(nfw, nfh, st.dx - dfw, st.dy - dfh);
        if (free) {
          const hfh = st.fh + d;
          const dh = hfh - st.fh;
          tryState(st.fw, hfh, st.dx, st.dy);
          tryState(st.fw, hfh, st.dx, st.dy - Math.round(dh / 2));
          tryState(st.fw, hfh, st.dx, st.dy - dh);
        }
      }
      if (!bs) break;
      st = bs;
      v = best;
    }
  }
  return { st, v };
}

/** Vertex offset (-0.5..0.5) of the parabola through values at -1, 0, +1 (0 when it isn't a maximum). */
function parabola(a: number, b: number, c: number): number {
  const d = a - 2 * b + c;
  if (!(d < -1e-12) || a < -1 || c < -1) return 0;
  return Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / d));
}

const placementOf = (L: { W: number; H: number }, u0: number, fw: number, v0: number, fh: number): Placement => ({ u0: u0 / L.W, su: fw / L.W, v0: v0 / L.H, sv: fh / L.H });

/**
 * Finds where `old` sits inside `neu`: pixels of both are square and the old image is placed whole (axis-aligned,
 * possibly across the new image's east–west seam), at one scale. Coarse FFT search over scales and positions at ~256 px, refinement of the
 * best peaks at 512 and ~1024 px, sub-pixel parabola fit, then snapping to identity / the image edges when within
 * `snapPx`. Callers should pass images no wider than ~2400 px (downscale first): the cost is dominated by the
 * coarse FFTs (fixed) and the refinement (grows with the fine level, not with the input size).
 *
 * Not supported: a new image that is a crop of the old one (the old footprint must lie inside the new image).
 */
export function registerMaps(old: Gray, neu: Gray, opts: RegisterOptions = {}): Registration {
  const o: Required<RegisterOptions> = { coarseWidth: 256, fineWidth: 1024, minScale: 0.4, scaleStep: 1.015, candidates: 4, independentScales: false, snapPx: 0.6, ...opts };
  const none: Registration = { placement: { ...IDENTITY }, score: 0, margin: 0, sure: false };
  if (old.width < 8 || old.height < 8 || neu.width < 8 || neu.height < 8) return none;

  const { cands, W: P, H: Hc } = coarseSearch(old, neu, o);
  if (!cands.length) return none;
  const ratio = old.height / old.width;

  const w1 = Math.min(neu.width, 2 * P);
  const w2 = Math.min(neu.width, o.fineWidth);
  const L1 = w1 > P ? makeLevel(old, neu, w1) : null;
  const L2 = w2 > w1 && w2 > P ? makeLevel(old, neu, w2) : null;
  // Level the candidates are ranked at.
  const Lr = L1 ?? makeLevel(old, neu, P);

  const refined: { p: Placement; v: number }[] = [];
  for (const c of cands) {
    const kx = Lr.W / P;
    const ky = Lr.H / Hc;
    const st0: State = { fw: Math.round(c.fw * kx), fh: Math.round(c.fh * ky), dx: Math.round(c.dx * kx), dy: Math.round(c.dy * ky) };
    const r = climb(Lr, st0, L1 ? 4 : 1, ratio, false);
    const p = placementOf(Lr, r.st.dx, r.st.fw, r.st.dy, r.st.fh);
    refined.push({ p, v: levelScore(Lr, p) });
  }
  refined.sort((a, b) => b.v - a.v);

  // Distinct placements only: the same peak found from two coarse candidates is not a competitor.
  const different = (a: Placement, b: Placement) => {
    const du = Math.abs(((a.u0 - b.u0 + 1.5) % 1) - 0.5);
    return du > 0.02 || Math.abs(a.v0 - b.v0) > 0.02 || Math.abs(Math.log(a.su / b.su)) > 0.03;
  };
  const best = refined[0];
  const others = refined.slice(1).filter((r) => different(r.p, best.p));

  // Final refinement of the best at the fine level.
  let L = L1 ?? Lr;
  let p = best.p;
  if (L2) {
    L = L2;
    const st0: State = { fw: Math.round(p.su * L2.W), fh: Math.round(p.sv * L2.H), dx: Math.round(p.u0 * L2.W), dy: Math.round(p.v0 * L2.H) };
    const r = climb(L2, st0, 2, ratio, false);
    p = subPixel(L2, r.st, ratio, false);
  } else {
    const st0: State = { fw: Math.round(p.su * L.W), fh: Math.round(p.sv * L.H), dx: Math.round(p.u0 * L.W), dy: Math.round(p.v0 * L.H) };
    const r = climb(L, st0, 1, ratio, false);
    p = subPixel(L, r.st, ratio, false);
  }
  if (o.independentScales) {
    const st0: State = { fw: Math.round(p.su * L.W), fh: Math.round(p.sv * L.H), dx: Math.round(p.u0 * L.W), dy: Math.round(p.v0 * L.H) };
    const r = climb(L, st0, 2, ratio, true);
    p = subPixel(L, r.st, ratio, true);
  }

  const scoreAt = (q: Placement) => levelScore(L, q);
  let score = scoreAt(p);
  if (o.snapPx > 0) {
    const sn = snapPlacement(p, o.snapPx, L.W, L.H, old.width / old.height / (neu.width / neu.height), !o.independentScales);
    if (sn !== p) {
      const s2 = scoreAt(sn);
      if (s2 >= score - 0.005) {
        p = sn;
        score = s2;
      }
    }
  }
  let second = 0;
  for (const r of others) second = Math.max(second, scoreAt(r.p));
  const margin = Math.max(0, score - second);
  return { placement: p, score, margin, sure: score >= SURE_SCORE && margin >= SURE_MARGIN };
}

/** Sub-pixel placement around an integer state: parabola through the neighbouring integer scores along each parameter. */
function subPixel(L: Level, st: State, ratio: number, free: boolean): Placement {
  const tied = (fw: number) => Math.min(L.H, Math.max(2, Math.round(fw * ratio)));
  const e = (fw: number, fh: number, dx: number, dy: number) => nccInt(L, fw, fh, dx, dy);
  const b = e(st.fw, st.fh, st.dx, st.dy);
  const ox = parabola(e(st.fw, st.fh, st.dx - 1, st.dy), b, e(st.fw, st.fh, st.dx + 1, st.dy));
  const oy = parabola(e(st.fw, st.fh, st.dx, st.dy - 1), b, e(st.fw, st.fh, st.dx, st.dy + 1));
  // Scale: the window grows from its left/top edge in the probes, so move the edge by the same amount it would have shifted.
  const ow = parabola(e(st.fw - 1, free ? st.fh : tied(st.fw - 1), st.dx, st.dy), b, e(st.fw + 1, free ? st.fh : tied(st.fw + 1), st.dx, st.dy));
  const oh = free ? parabola(e(st.fw, st.fh - 1, st.dx, st.dy), b, e(st.fw, st.fh + 1, st.dx, st.dy)) : 0;
  const fw = st.fw + ow;
  const fh = free ? st.fh + oh : fw * ratio;
  // For tied heights the integer window had its own rounding of the height: keep the window centre.
  const dyc = st.dy + oy + (free ? 0 : (st.fh - fh) / 2);
  return placementOf(L, st.dx + ox, fw, dyc, fh);
}

/** Pulls a placement onto identity and the image's edges when it is within `tol` pixels of them (at width × height). Returns `p` itself when nothing snaps. */
function snapPlacement(p: Placement, tol: number, W: number, H: number, aspectRatio: number, tied: boolean): Placement {
  if (isIdentity(p, tol, W, H)) return { ...IDENTITY };
  let { u0, su, v0, sv } = p;
  const q = { ...p };
  u0 = wrap1(u0);
  if (Math.abs(1 - sv) * H <= tol && Math.abs(v0) * H <= tol) {
    v0 = 0;
    sv = 1;
    if (tied && aspectRatio <= 1 && Math.abs(su - aspectRatio) * W <= 2.5 * tol) su = aspectRatio;
  } else if (Math.abs(1 - su) * W <= tol && Math.abs(u0 > 0.5 ? u0 - 1 : u0) * W <= tol) {
    u0 = 0;
    su = 1;
    if (tied && aspectRatio >= 1 && Math.abs(sv - 1 / aspectRatio) * H <= 2.5 * tol) sv = 1 / aspectRatio;
  }
  if (Math.abs(1 - su) * W <= tol) su = 1;
  if (su < 1) {
    const uc = u0 > 1 - 0.5 / W ? u0 - 1 : u0;
    if (Math.abs(uc) * W <= tol) u0 = 0;
    else if (Math.abs(u0 + su - 1) * W <= tol) u0 = 1 - su;
    else if (Math.abs(u0 - (1 - su) / 2) * W <= tol) u0 = (1 - su) / 2;
  } else u0 = 0;
  if (sv < 1) {
    if (Math.abs(v0) * H <= tol) v0 = 0;
    else if (Math.abs(v0 + sv - 1) * H <= tol) v0 = 1 - sv;
    else if (Math.abs(v0 - (1 - sv) / 2) * H <= tol) v0 = (1 - sv) / 2;
  }
  q.u0 = u0;
  q.su = su;
  q.v0 = v0;
  q.sv = sv;
  return q;
}

/* ══════════════════════════════ Placement maths ══════════════════════════════ */

/**
 * True when `p` is the identity within `tolPx` pixels of a w × h image (u0 taken mod 1; defaults 0.5 px at 2048 × 1024).
 */
export function isIdentity(p: Placement, tolPx = 0.5, w = 2048, h = 1024): boolean {
  const u0 = wrap1(p.u0 + 1e-12);
  const du = Math.min(u0, 1 - u0);
  return du * w <= tolPx && Math.abs(1 - p.su) * w <= tolPx && Math.abs(p.v0) * h <= tolPx && Math.abs(1 - p.sv) * h <= tolPx;
}

/** Raw (unwrapped) longitude: the old frame's longitude, possibly outside ±180 for a ring continued across the edge, in the new frame. */
const lonRaw = (p: Placement, lon: number) => (p.u0 + (p.su * (lon + 180)) / 360) * 360 - 180;
const latRaw = (p: Placement, lat: number) => 90 - (p.v0 + (p.sv * (90 - lat)) / 180) * 180;
const clampLat = (y: number) => Math.max(-90, Math.min(90, y));

/**
 * Where a position of the old map lands on the new one: [lon, lat] degrees in the image frame, longitude wrapped into
 * [-180, 180), both rounded to DECIMALS.
 */
export function mapPosition(p: Placement, [lon, lat]: Position): Position {
  return [round(wrapLonHalfOpen(lonRaw(p, lon))), round(clampLat(latRaw(p, lat)))];
}

/**
 * Inverse of mapPosition for a position inside the footprint: where a spot of the new map was on the old one. (The
 * longitude is taken the way round that lands inside the old image, so it is exact also when the footprint
 * straddles the new image's seam.) Outside the footprint the result is outside the old image (|lon| > 180 is wrapped,
 * lat beyond ±90 is clamped).
 */
export function unmapPosition(p: Placement, [lon, lat]: Position): Position {
  const u = (lon + 180) / 360;
  // The turn of the new image that puts u closest to the footprint's middle.
  const mid = p.u0 + p.su / 2;
  const un = u + Math.round(mid - u);
  const lonOld = ((un - p.u0) / p.su) * 360 - 180;
  const latOld = 90 - ((((90 - lat) / 180 - p.v0) / p.sv) * 180);
  return [round(wrapLon(lonOld)), round(clampLat(latOld))];
}

/**
 * The inverse as a Placement. Exact (as an affine map) for any placement; as a *position* map through mapPosition it
 * is exact for footprints that don't straddle the new image's seam (u0 + su <= 1 with u0 in [0, 1)); otherwise use unmapPosition.
 */
export function invertPlacement(p: Placement): Placement {
  return { u0: -p.u0 / p.su, su: 1 / p.su, v0: -p.v0 / p.sv, sv: 1 / p.sv };
}

/**
 * First `a`, then `b`: one placement doing both. Exact through mapPosition when `a`'s footprint doesn't straddle
 * the seam of its target image (otherwise the wrap of the middle image is lost).
 */
export function composePlacements(a: Placement, b: Placement): Placement {
  return { u0: b.u0 + b.su * a.u0, su: b.su * a.su, v0: b.v0 + b.sv * a.v0, sv: b.sv * a.sv };
}

const PAIR_LONS = [-120, 0, 120];
const PAIR_LATS = [-60, 0, 60];

/**
 * Point pairs for the admin Warp tool (shared/warp.ts WarpPair, old → new): a 3 × 3 grid of spots of the old
 * map and where `p` puts them. Fitting them (straight) gives back the placement.
 */
export function placementPairs(p: Placement): WarpPair[] {
  const out: WarpPair[] = [];
  for (const lat of PAIR_LATS) for (const lon of PAIR_LONS) out.push({ from: [lon, lat], to: mapPosition(p, [lon, lat]) });
  return out;
}

/**
 * The placement closest (least squares) to point pairs old → new, or null with fewer than two pairs, pairs on one
 * meridian / parallel, or a non-positive scale. Longitudes are compared the shorter way round from the first pair.
 */
export function placementFromPairs(pairs: readonly WarpPair[]): Placement | null {
  if (pairs.length < 2) return null;
  const xs: number[] = [];
  const xo: number[] = [];
  const ys: number[] = [];
  const yo: number[] = [];
  // lon' + 180 = a * (lon + 180) + b, unwrapped relative to the first pair's displacement.
  let ref = 0;
  pairs.forEach((q, i) => {
    const x = q.from[0] + 180;
    const d = lonDelta(q.from[0], q.to[0]);
    let y = x + d;
    if (i === 0) ref = y - x;
    else y += 360 * Math.round((ref + x - y) / 360);
    xs.push(x);
    ys.push(y);
    xo.push(90 - q.from[1]);
    yo.push(90 - q.to[1]);
  });
  const fit = (a: number[], b: number[]): [number, number] | null => {
    const n = a.length;
    const ma = a.reduce((t, v) => t + v, 0) / n;
    const mb = b.reduce((t, v) => t + v, 0) / n;
    let sxx = 0;
    let sxy = 0;
    for (let i = 0; i < n; i++) {
      sxx += (a[i] - ma) ** 2;
      sxy += (a[i] - ma) * (b[i] - mb);
    }
    if (sxx < 1e-9) return null;
    const s = sxy / sxx;
    return [s, mb - s * ma];
  };
  const fx = fit(xs, ys);
  const fy = fit(xo, yo);
  if (!fx || !fy || !(fx[0] > 0) || !(fy[0] > 0)) return null;
  return { u0: wrap1(fx[1] / 360), su: fx[0], v0: fy[1] / 180, sv: fy[0] };
}

/* ══════════════════════════════ Moving content ══════════════════════════════ */

/** A moved value and whether it crossed the old image's ±180° edge (and so may not be where it belongs). */
export interface Moved<T> {
  value: T;
  seam: boolean;
}

/** Longitude shift (a multiple of 360, in degrees) that fits an unwrapped run [lo, hi] into [-180, 180], else the one centring it; seam when none fits. */
function fitTurn(lo: number, hi: number): { k: number; seam: boolean } {
  for (const k of [0, -360, 360]) if (lo + k >= -180 - 1e-9 && hi + k <= 180 + 1e-9) return { k, seam: false };
  return { k: -360 * Math.floor(((lo + hi) / 2 + 180) / 360), seam: true };
}

const samePos = (a: Position, b: Position) => a[0] === b[0] && a[1] === b[1];

/** Drops consecutive duplicates (and, for a ring, a last position equal to the first). */
function dedupe(pts: Position[], ring: boolean): Position[] {
  const out: Position[] = [];
  for (const q of pts) if (!out.length || !samePos(out[out.length - 1], q)) out.push(q);
  if (ring) while (out.length > 1 && samePos(out[0], out[out.length - 1])) out.pop();
  return out;
}

const bounds = (un: Position[]): [number, number] => {
  let lo = Infinity;
  let hi = -Infinity;
  for (const [x] of un) {
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  return [lo, hi];
};

/** Maps an unwrapped run to stored positions. `lon` gives the unmapped, unwrapped longitude's new (raw) longitude. */
function mapRun(un: Position[], k: number, lon: (x: number) => number, lat: (y: number) => number): Position[] {
  return un.map(([x, y]) => [round(wrapLonHalfOpen(lon(x + k))), round(clampLat(lat(y)))] as Position);
}

/**
 * A polygon's rings moved: outline and holes are taken in unwrapped longitudes (one continuous piece even across the old
 * seam), mapped affinely (so winding, validity and shared geometry are kept) and wrapped per vertex. A polar cap keeps
 * its full turn: only its start moves, its pole vertices stay on the pole.
 */
function placePolygon(p: Placement, rings: Ring[]): { rings: Ring[] | null; seam: boolean } {
  const outerOpen = openRing(rings[0]);
  const un = unwrapRing(outerOpen);
  const [lo, hi] = bounds(un);
  const cap = capPole(un) !== 0;
  const { k, seam } = cap ? { k: 0, seam: true } : fitTurn(lo, hi);
  const x0 = un[0][0];
  const lonF = cap ? (x: number) => lonRaw(p, x0) + (x - x0) : (x: number) => lonRaw(p, x);
  const latF = cap ? (y: number) => (Math.abs(y) >= 90 - 1e-6 ? y : latRaw(p, y)) : (y: number) => latRaw(p, y);
  const outerMid = (lo + hi) / 2 + k;
  const out: Ring[] = [];
  for (let i = 0; i < rings.length; i++) {
    const u = i === 0 ? un : unwrapRing(openRing(rings[i]));
    let kk = k;
    if (i > 0) {
      const [hl, hh] = bounds(u);
      kk = cap ? 360 * Math.round((x0 - u[0][0]) / 360) : 360 * Math.round((outerMid - (hl + hh) / 2) / 360);
    }
    let pts = dedupe(mapRun(u, kk, lonF, latF), true);
    if (!cap && pts.length >= 4) pts = repairRing(pts);
    // A hole that collapsed is dropped; an outline that collapsed takes the polygon with it.
    if (pts.length < 3) {
      if (i === 0) return { rings: null, seam };
      continue;
    }
    out.push([...pts, [pts[0][0], pts[0][1]]]);
  }
  return { rings: out, seam };
}

/** Moves a region (outline parts, holes, province borders). Everything else on it stays as it is. */
export function realignRegion(p: Placement, f: RegionFeature): Moved<RegionFeature> {
  const g: RegionGeometry = f.geometry;
  let seam = false;
  const polys: Ring[][] = [];
  for (const poly of polygonsOf(g)) {
    if (!poly.length) continue;
    const r = placePolygon(p, poly);
    if (r.seam) seam = true;
    if (r.rings && r.rings[0] && poly[0].length >= 4) polys.push(r.rings);
  }
  const hadParts = polygonsOf(g).length > 0;
  let geometry: RegionGeometry = g;
  if (hadParts) {
    if (polys.length === polygonsOf(g).length) geometry = g.type === "Polygon" ? { type: "Polygon", coordinates: polys[0] } : { type: "MultiPolygon", coordinates: polys };
    else seam = true; // a part collapsed: keep the outline as it was and have someone look
    // Rounding or a scale above 1 (undo, a manual placement) can still leave an outline the validator refuses (a sliver,
    // a hole poking out, a crossing). Never write one: keep the outline as it was and flag it, as for a collapsed part.
    if (geometry !== g && checkGeometry(geometry).length && !checkGeometry(g).length) {
      geometry = g;
      seam = true;
    }
  }
  let properties = f.properties;
  const lines = f.properties.provinceBorders;
  if (lines?.length) {
    const moved: Position[][] = [];
    for (const l of lines) {
      const r = moveLine(p, l);
      if (r.seam) seam = true;
      moved.push(r.value);
    }
    properties = { ...properties, provinceBorders: moved };
  }
  return { value: { ...f, properties, geometry }, seam };
}

/** An open line of positions moved the same way as a ring: continuous across the old seam, mapped affinely, wrapped per vertex. */
function moveLine(p: Placement, line: readonly Position[]): Moved<Position[]> {
  if (!line.length) return { value: [], seam: false };
  const un = unwrapRing(line as Position[]);
  const [lo, hi] = bounds(un);
  const { k, seam } = fitTurn(lo, hi);
  const pts = mapRun(un, k, (x) => lonRaw(p, x), (y) => latRaw(p, y));
  const d = dedupe(pts, false);
  return { value: d.length >= 2 || pts.length < 2 ? d : pts, seam };
}

/** Moves a pin. A point can't straddle a seam, so `seam` is always false. */
export function realignPin(p: Placement, f: PinFeature): Moved<PinFeature> {
  const [lon, lat] = f.geometry.coordinates;
  const at = mapPosition(p, [lon, lat]);
  return { value: { ...f, geometry: { ...f.geometry, coordinates: [at[0], at[1]] } }, seam: false };
}

/** Moves a route (every section on its own). */
export function realignRoute(p: Placement, f: RouteFeature): Moved<RouteFeature> {
  const g = f.geometry;
  if (g.type === "LineString") {
    const r = moveLine(p, g.coordinates);
    return { value: { ...f, geometry: { type: "LineString", coordinates: r.value } }, seam: r.seam };
  }
  let seam = false;
  const coordinates = g.coordinates.map((l) => {
    const r = moveLine(p, l);
    if (r.seam) seam = true;
    return r.value;
  });
  return { value: { ...f, geometry: { type: "MultiLineString", coordinates } }, seam };
}

export interface RealignSlotOptions {
  /** Write lat/lon even where the slot sets none (the viewer then falls back to DEFAULT_VIEW's 15 / 0), moving that default view too. Default false. */
  materialize?: boolean;
}

/**
 * Moves a slot's camera so the same land stays centred. The slot's `lat` / `lon` are *globe* angles facing the viewer;
 * the image's land sits at lon + shift and at the padded latitude band (geo.ts imageToGlobe), so each is taken back
 * to the image frame, moved with the placement and sent forward again with the same `north`, `south`, `shift`.
 * Those three, `zoom` and everything else are left as they are: the grid's prime meridian and the pole padding are
 * choices about the globe, not about the picture. `seam` is always false.
 */
export function realignSlot(p: Placement, slot: Slot, o: RealignSlotOptions = {}): Moved<Slot> {
  const hasLat = typeof slot.lat === "number";
  const hasLon = typeof slot.lon === "number";
  if (!o.materialize && !hasLat && !hasLon) return { value: slot, seam: false };
  const frame = { north: slot.north ?? DEFAULT_VIEW.north, south: slot.south ?? DEFAULT_VIEW.south, shift: slot.shift ?? DEFAULT_VIEW.shift };
  const lat = slot.lat ?? DEFAULT_VIEW.lat;
  const lon = slot.lon ?? DEFAULT_VIEW.lon;
  const img = globeToImage([lon, lat], frame);
  const moved = mapPosition(p, [img[0], img[1]]);
  const g = imageToGlobe(moved, frame);
  const value: Slot = { ...slot };
  if (hasLat || o.materialize) value.lat = round(clampLat(g[1]));
  if (hasLon || o.materialize) value.lon = round(wrapLon(g[0]));
  return { value, seam: false };
}

/** Most flagged items a MapAlignment keeps. */
export const MAX_FLAGGED = 200;

export type AlignFlag = MapAlignment["flagged"][number];

export interface AlignContent {
  regions?: readonly RegionFeature[];
  pins?: readonly PinFeature[];
  routes?: readonly RouteFeature[];
  /** The `slots` record of slots.json. */
  slots?: Readonly<Record<string, Slot>>;
}

export interface AlignResult {
  /** Same order and length as the input; items not on the map (or untouched) are the very same objects. */
  regions: RegionFeature[];
  pins: PinFeature[];
  routes: RouteFeature[];
  slots: Record<string, Slot>;
  moved: MapAlignment["moved"];
  /** Ids of the items that were replaced (for writing only those files). Slots by slug. */
  touched: { regions: string[]; pins: string[]; routes: string[]; slots: string[] };
  /** Items that crossed the old edge, in the MapAlignment shape (not capped: see capFlags). */
  flagged: AlignFlag[];
}

/**
 * Moves everything of map `mapId` (items whose `properties.map` / slot `map` equals it) with `p`. The identity
 * placement moves nothing. Items on other maps are returned untouched. `updated`, `updatedBy` and the like are NOT
 * changed: process-maps decides on stamping.
 */
export function realignContent(p: Placement, mapId: string, content: AlignContent, o: RealignSlotOptions = {}): AlignResult {
  const res: AlignResult = {
    regions: [],
    pins: [],
    routes: [],
    slots: {},
    moved: { regions: 0, pins: 0, routes: 0, slots: 0 },
    touched: { regions: [], pins: [], routes: [], slots: [] },
    flagged: [],
  };
  const same = isIdentity(p, 1e-6, 1e6, 1e6);
  const each = <T extends { id: string; properties: { map: string } }>(items: readonly T[] | undefined, kind: "region" | "pin" | "route", fn: (p: Placement, f: T) => Moved<T>, into: T[], count: "regions" | "pins" | "routes") => {
    for (const f of items ?? []) {
      if (same || f.properties.map !== mapId) {
        into.push(f);
        continue;
      }
      const r = fn(p, f);
      into.push(r.value);
      res.moved[count]++;
      res.touched[count].push(f.id);
      if (r.seam) res.flagged.push({ item: `${kind}:${f.id}`, why: "seam" });
    }
  };
  each(content.regions, "region", realignRegion, res.regions, "regions");
  each(content.pins, "pin", realignPin, res.pins, "pins");
  each(content.routes, "route", realignRoute, res.routes, "routes");
  for (const [slug, s] of Object.entries(content.slots ?? {})) {
    if (same || s.map !== mapId) {
      res.slots[slug] = s;
      continue;
    }
    const r = realignSlot(p, s, o);
    res.slots[slug] = r.value;
    if (r.value !== s) {
      res.moved.slots++;
      res.touched.slots.push(slug);
    }
  }
  return res;
}

/** Keeps at most `max` flags: seams first (they are certain), then drifts, each in the given order. */
export function capFlags(flags: readonly AlignFlag[], max = MAX_FLAGGED): AlignFlag[] {
  return [...flags.filter((f) => f.why === "seam"), ...flags.filter((f) => f.why === "drift")].slice(0, max);
}

/** Seam flags and drift flags together, one flag per item and reason; an item that crossed the seam isn't also flagged for drift (its parts moved on purpose). */
export function mergeFlags(seam: readonly AlignFlag[], drift: readonly AlignFlag[]): AlignFlag[] {
  const s = new Set(seam.map((f) => f.item));
  return [...seam, ...drift.filter((f) => !s.has(f.item))];
}

/* ══════════════════════════════ Drift check ══════════════════════════════ */

/** An item whose image under it matches the old one worse than this (median patch NCC) after the move is flagged "drift". Calibrated in tests/align.test.ts. */
export const DRIFT_SCORE = 0.5;
/** Half side of a compared patch: 4 gives 9 × 9 pixels. */
const PATCH = 6;
/** Patches of the old image with a standard deviation below this (0..1 gray) are flat (ocean) and say nothing. */
const MIN_STD = 0.02;
/** Shifts (pixels of the check level) tried around the mapped point: 0, since registration is sub-pixel exact and a search makes chance matches likely. */
const SEARCH = 0;
/** Most points one item is checked at. */
const MAX_POINTS = 16;
/** Pixel width of the level the patches are taken from. */
const VERIFY_WIDTH = 2048;

export type ItemKind = "region" | "pin" | "route";

/** Evenly spaced picks of n things (always the first and, with n > 1, the last), at most `max`. */
function spaced<T>(a: readonly T[], max: number): T[] {
  if (a.length <= max) return [...a];
  const out: T[] = [];
  for (let i = 0; i < max; i++) out.push(a[Math.round((i * (a.length - 1)) / (max - 1))]);
  return out;
}

/**
 * Where to compare the old and the new image for an item, in the OLD frame ([lon, lat]; pass the item as it was before
 * the move): a pin's point; a region's interior points (one per part, up to 3) plus evenly spaced outline vertices
 * (up to MAX_POINTS in all); a route's evenly spaced vertices.
 */
export function samplePoints(kind: "pin", f: PinFeature): Position[];
export function samplePoints(kind: "region", f: RegionFeature): Position[];
export function samplePoints(kind: "route", f: RouteFeature): Position[];
export function samplePoints(kind: ItemKind, f: PinFeature | RegionFeature | RouteFeature): Position[] {
  if (kind === "pin") {
    const [lon, lat] = (f as PinFeature).geometry.coordinates;
    return [[lon, lat]];
  }
  if (kind === "route") {
    const g = (f as RouteFeature).geometry;
    const pts = (g.type === "LineString" ? [g.coordinates] : g.coordinates).flat();
    return spaced(pts, MAX_POINTS).map(([x, y]) => [x, y] as Position);
  }
  const polys = polygonsOf((f as RegionFeature).geometry).filter((r) => r.length && r[0].length >= 4);
  const out: Position[] = [];
  for (const poly of polys.slice(0, 3)) {
    const a = partAnchor(poly.map((r) => unwrapRing(openRing(r))));
    if (a) out.push([wrapLon(a[0]), a[1]]);
  }
  const verts = polys.flatMap((poly) => openRing(poly[0]));
  for (const v of spaced(verts, Math.max(0, MAX_POINTS - out.length))) out.push([v[0], v[1]]);
  return out;
}

/** The two images prepared at one resolution for repeated patch comparisons. */
export interface VerifyContext {
  neu: Gray;
  old: Gray;
  p: Placement;
}

/** Prepares `old` and `neu` for verifyItem calls (the downscales are the expensive part): both at about `width` px per new image width, band-passed like the registration's score. */
export function prepareVerify(old: Gray, neu: Gray, p: Placement, width = VERIFY_WIDTH): VerifyContext {
  const n = downscale(neu, width);
  const o = downscale(old, Math.max(2, Math.round(p.su * n.width)));
  return { neu: highpass(n), old: highpass(o), p };
}

function bilinear(g: Gray, x: number, y: number, wrapX: boolean): number {
  const fx = x - 0.5;
  const fy = y - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const px = (i: number) => (wrapX ? ((i % g.width) + g.width) % g.width : Math.min(g.width - 1, Math.max(0, i)));
  const py = (j: number) => Math.min(g.height - 1, Math.max(0, j));
  const a = g.data[py(y0) * g.width + px(x0)];
  const b = g.data[py(y0) * g.width + px(x0 + 1)];
  const c = g.data[py(y0 + 1) * g.width + px(x0)];
  const d = g.data[py(y0 + 1) * g.width + px(x0 + 1)];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}

/** NCC of the old patch around a point with the new patch around its image under the placement, ; null when the old patch is flat or leaves the image. */
function patchScore(c: VerifyContext, [lon, lat]: Position): number | null {
  const { old, neu, p } = c;
  const n = 2 * PATCH + 1;
  const ox = ((lon + 180) / 360) * old.width;
  const oy = ((90 - lat) / 180) * old.height;
  if (oy - PATCH - 1 < 0 || oy + PATCH + 1 > old.height) return null;
  const u = p.u0 + (p.su * (lon + 180)) / 360;
  const nx = u * neu.width;
  const ny = (p.v0 + (p.sv * (90 - lat)) / 180) * neu.height;
  if (ny - PATCH - 2 < 0 || ny + PATCH + 2 > neu.height) return null;
  // Old pixels per new pixel along each axis (the old level may not be exactly 1:1).
  const kx = old.width / (p.su * neu.width);
  const ky = old.height / (p.sv * neu.height);
  const a = new Float64Array(n * n);
  let ma = 0;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const v = bilinear(old, ox + (i - PATCH) * kx, oy + (j - PATCH) * ky, true);
      a[j * n + i] = v;
      ma += v;
    }
  ma /= n * n;
  let va = 0;
  for (let i = 0; i < a.length; i++) {
    a[i] -= ma;
    va += a[i] * a[i];
  }
  if (Math.sqrt(va / a.length) < MIN_STD) return null;
  let best = -1;
  const b = new Float64Array(n * n);
  for (let sy = -SEARCH; sy <= SEARCH; sy++)
    for (let sx = -SEARCH; sx <= SEARCH; sx++) {
      let mb = 0;
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          const v = bilinear(neu, nx + sx + i - PATCH, ny + sy + j - PATCH, true);
          b[j * n + i] = v;
          mb += v;
        }
      mb /= n * n;
      let vb = 0;
      let ab = 0;
      for (let i = 0; i < b.length; i++) {
        const d = b[i] - mb;
        vb += d * d;
        ab += a[i] * d;
      }
      const s = vb < 1e-9 ? 0 : ab / Math.sqrt(va * vb);
      if (s > best) best = s;
    }
  return best;
}

/**
 * How well the new image under the moved points still looks like the old image around them: the median NCC (-1..1) of
 * 9 × 9 patches at `points` (old frame, e.g. from samplePoints), . Patches where the old image
 * is flat (ocean) or leaves the image don't count; null when none counts (inconclusive). Pass a prepared `ctx`
 * when checking many items.
 */
export function verifyItem(old: Gray, neu: Gray, p: Placement, points: readonly Position[], ctx?: VerifyContext): number | null {
  const c = ctx ?? prepareVerify(old, neu, p);
  const scores: number[] = [];
  for (const q of points) {
    const s = patchScore(c, q);
    if (s !== null) scores.push(s);
  }
  if (!scores.length) return null;
  scores.sort((a, b) => a - b);
  const m = scores.length >> 1;
  return scores.length % 2 ? scores[m] : (scores[m - 1] + scores[m]) / 2;
}

export interface VerifyResult {
  /** "drift" flags, in the order of the input (regions, pins, routes). */
  flagged: AlignFlag[];
  /** Items with a conclusive check / without one (flat ocean under all points). */
  checked: number;
  inconclusive: number;
  /** The score of each checked item, by `<kind>:<id>`. */
  scores: Record<string, number>;
}

/**
 * Checks every item of map `mapId` with verifyItem and flags those under DRIFT_SCORE. Pass the content as it was BEFORE
 * the move (points are taken in the old frame). Combine with the seam flags through mergeFlags.
 */
export function verifyContent(old: Gray, neu: Gray, p: Placement, mapId: string, content: Pick<AlignContent, "regions" | "pins" | "routes">, threshold = DRIFT_SCORE): VerifyResult {
  const ctx = prepareVerify(old, neu, p);
  const out: VerifyResult = { flagged: [], checked: 0, inconclusive: 0, scores: {} };
  const check = (item: string, pts: Position[]) => {
    const s = verifyItem(old, neu, p, pts, ctx);
    if (s === null) {
      out.inconclusive++;
      return;
    }
    out.checked++;
    out.scores[item] = s;
    if (s < threshold) out.flagged.push({ item, why: "drift" });
  };
  for (const f of content.regions ?? []) if (f.properties.map === mapId) check(`region:${f.id}`, samplePoints("region", f));
  for (const f of content.pins ?? []) if (f.properties.map === mapId) check(`pin:${f.id}`, samplePoints("pin", f));
  for (const f of content.routes ?? []) if (f.properties.map === mapId) check(`route:${f.id}`, samplePoints("route", f));
  return out;
}
