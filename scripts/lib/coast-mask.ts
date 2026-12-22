/**
 * Finds land and open sea in a painted map, and traces the coast between them.
 *
 * The map's sea is one flat colour (found as the most common colour). Everything else is a
 * question of what counts as sea:
 *
 *  - Rivers, river deltas, marsh channels and lakes are often painted in the sea colour too.
 *    They count as land: sea is only what can be reached from the open ocean through water at
 *    least `riverWidth` wide (a morphological opening of the sea colour, kept where it connects
 *    to the ocean). Narrow channels are cut off, and everything they lead to stays land.
 *  - Big inland seas that reach the ocean through a narrow mouth (wider inside than
 *    `inlandSeaWidth`) still count as sea when `inlandSeas` is on.
 *  - Sea names painted in white over the water are not islands: white blobs surrounded by sea
 *    are checked for lettering (crisp edges, pure white, even stroke width) and the lettering goes.
 *    Ice and snow (soft edges, textured, uneven) stay land.
 *  - Name boxes standing in the sea go back to sea, and so does the water they cut off from it.
 *  - Pictures drawn in the sea (ships, mermaids, sea monsters, a whirlpool's black eye and its
 *    swirls) are not islands either: they're inked, so a blob of up to island size whose edge is
 *    mostly near-black line work around a brighter inside goes, and so does a blob that is
 *    nearly all darker than the sea. Painted islands have soft, coloured shores; dark islands
 *    (dark all through, not just at the edge) stay.
 *  - Specks smaller than `minIsland` are dropped.
 *
 * Works on a raw RGB(A) raster; sizes are tuned for a 16384 px wide map and scale with the width.
 * The map wraps east–west, so everything here wraps horizontally.
 */
import { CORE, REACH, SEA, SEA_COLOUR, SEEN, Stack, distance2, findSeaColour, flood } from "./coast-sea.ts";
import { looksLikeLettering } from "./coast-lettering.ts";

export interface CoastOptions {
  /** Sea colour; found automatically (most common colour) when left out. */
  seaColour?: [number, number, number];
  /** Largest per-channel difference from the sea colour that still counts as sea (default 22). */
  tolerance?: number;
  /** Water narrower than this many px (at 16384 wide) is river/marsh, not sea (default 5). */
  riverWidth?: number;
  /** Inland seas: water wider than this many px (at 16384 wide) reached through any channel counts as sea (default 50). */
  inlandSeaWidth?: number;
  /** Count big inland seas as sea (default true). Off: only water connected through `riverWidth` is sea. */
  inlandSeas?: boolean;
  /** Smallest island kept, in px at 16384 wide (default 16). */
  minIsland?: number;
  /** Douglas–Peucker tolerance for the traced lines, in px of this raster (default 0.6). */
  simplify?: number;
}

export interface CoastStats {
  seaColour: [number, number, number];
  width: number;
  height: number;
  seaPixels: number;
  /** Sea-coloured pixels that count as land (rivers, lakes, marshes, deltas). */
  inlandWaterPixels: number;
  /** Inland seas counted as sea. */
  inlandSeas: number;
  /** White blobs taken for lettering and removed. */
  labelsRemoved: number;
  /** Name boxes (cream labels) standing mostly in the sea, taken out. */
  boxesRemoved: number;
  /** Pictures in the sea (ships, sea creatures, whirlpools) taken out. */
  decorationsRemoved: number;
  /** Specks dropped. */
  specksRemoved: number;
  lines: number;
  points: number;
}

/** Cream of the parchment name boxes ("Tiazol" etc.). */
const isCream = (r: number, g: number, b: number) => r >= 225 && g >= 200 && g <= 252 && b >= 160 && b <= 225 && r - b >= 28;

/**
 * Name boxes (cream rectangles with the name in them) that stand mostly in the sea would make
 * square islands or bumps on the coast: they go back to sea. Boxes mostly on land stay land.
 * Returns how many were removed.
 */
function removeLabelBoxes(rgb: Uint8Array, ch: number, w: number, h: number, st: Uint8Array, s: number, stack: Stack): number[][] {
  const n = w * h;
  const cream = new Uint8Array(n);
  let any = false;
  for (let i = 0; i < n; i++) {
    const o = i * ch;
    if (isCream(rgb[o], rgb[o + 1], rgb[o + 2])) {
      cream[i] = 1;
      any = true;
    }
  }
  if (!any) return [];
  // Close the cream (grow 3 px, shrink 3 px) so the lettering inside a box becomes part of it.
  const r = Math.max(1, Math.round(3 * s));
  const grown = distance2((i) => !cream[i], w, h, r + 2);
  const shrunk = distance2((i) => grown[i] <= r * r, w, h, r + 2);
  const box = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (grown[i] <= r * r && shrunk[i] > r * r) box[i] = 1;
  const minArea = 300 * s * s;
  const maxArea = 60000 * s * s;
  const removed: number[][] = [];
  let buf = new Int32Array(1 << 14);
  const BOXSEEN = 2;
  for (let i0 = 0; i0 < n; i0++) {
    if (box[i0] !== 1) continue;
    let count = 0;
    let x0 = w;
    let x1 = 0;
    let y0 = h;
    let y1 = 0;
    box[i0] = BOXSEEN;
    stack.push(i0);
    while (stack.n) {
      const i = stack.pop();
      if (count === buf.length) {
        const b = new Int32Array(buf.length * 2);
        b.set(buf);
        buf = b;
      }
      buf[count++] = i;
      const x = i % w;
      const y = (i - x) / w;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (const j of [y > 0 ? i - w : -1, y < h - 1 ? i + w : -1, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1])
        if (j >= 0 && box[j] === 1) {
          box[j] = BOXSEEN;
          stack.push(j);
        }
    }
    // A box: big enough, and filling most of its bounding rectangle.
    const rect = (x1 - x0 + 1) * (y1 - y0 + 1);
    if (count < minArea || count > maxArea || count < 0.8 * rect) continue;
    // Look at a band 3–6 px outside the rectangle (outside its dark frame).
    let seaN = 0;
    let all = 0;
    const m0 = Math.max(3, Math.round(3 * s));
    const m1 = Math.max(6, Math.round(6 * s));
    for (let y = y0 - m1; y <= y1 + m1; y++) {
      if (y < 0 || y >= h) continue;
      for (let x = x0 - m1; x <= x1 + m1; x++) {
        if (x >= x0 - m0 && x <= x1 + m0 && y >= y0 - m0 && y <= y1 + m0) continue;
        const i = y * w + ((x + w) % w);
        all++;
        if (st[i] & SEA) seaN++;
      }
    }
    if (seaN < 0.5 * all) continue;
    // Into the sea with it, frame included.
    for (let y = y0 - m0; y <= y1 + m0; y++) {
      if (y < 0 || y >= h) continue;
      for (let x = x0 - m0; x <= x1 + m0; x++) st[y * w + ((x + w) % w)] |= SEA;
    }
    removed.push([x0 - m0, y0 - m0, x1 + m0, y1 + m0]);
  }
  return removed;
}

/**
 * Water a removed name box was standing in front of (between the box and the shore) was cut off
 * from the sea by the box: it is opened again around each box, the same way as the whole map
 * (water at least `riverR` deep, connected to the sea, grown back), so rivers behind it stay land.
 */
function reopenAroundBoxes(st: Uint8Array, w: number, h: number, rects: number[][], riverR: number, margin: number) {
  const cap = Math.ceil(riverR) + 2;
  const r2 = riverR * riverR;
  const b2 = (riverR + 0.5) ** 2;
  for (const [rx0, ry0, rx1, ry1] of rects) {
    // A window around the box, padded with `cap` px of land so its edges add nothing.
    const X0 = rx0 - margin - cap;
    const Y0 = Math.max(0, ry0 - margin) - cap;
    const lw = rx1 + margin + cap - X0 + 1;
    const lh = Math.min(h - 1, ry1 + margin) + cap - Y0 + 1;
    const gi = (lx: number, ly: number) => {
      const y = Y0 + ly;
      if (lx < cap || lx >= lw - cap || ly < cap || ly >= lh - cap || y < 0 || y >= h) return -1;
      return y * w + ((((X0 + lx) % w) + w) % w);
    };
    const idx = new Int32Array(lw * lh);
    for (let ly = 0; ly < lh; ly++) for (let lx = 0; lx < lw; lx++) idx[ly * lw + lx] = gi(lx, ly);
    const water = (li: number) => idx[li] >= 0 && (st[idx[li]] & (SEA_COLOUR | SEA)) !== 0;
    const d2 = distance2(water, lw, lh, cap);
    // Deep water connected to the sea that's already there.
    const open = new Uint8Array(lw * lh);
    const stack: number[] = [];
    for (let li = 0; li < lw * lh; li++)
      if (d2[li] > r2 && st[idx[li]] & SEA) {
        open[li] = 1;
        stack.push(li);
      }
    while (stack.length) {
      const li = stack.pop()!;
      const lx = li % lw;
      for (const lj of [li - lw, li + lw, lx > 0 ? li - 1 : -1, lx < lw - 1 ? li + 1 : -1])
        if (lj >= 0 && lj < lw * lh && !open[lj] && d2[lj] > r2) {
          open[lj] = 1;
          stack.push(lj);
        }
    }
    const back = distance2((li) => !open[li], lw, lh, cap);
    for (let li = 0; li < lw * lh; li++) if (idx[li] >= 0 && back[li] <= b2 && st[idx[li]] & SEA_COLOUR) st[idx[li]] |= SEA;
  }
}

export interface LandMask {
  /** 1 = land, 0 = open sea; width × height. */
  land: Uint8Array;
  width: number;
  height: number;
  stats: Omit<CoastStats, "lines" | "points">;
}

const lum3 = (r: number, g: number, b: number) => 0.3 * r + 0.59 * g + 0.11 * b;

/** Offsets within Manhattan distance 3 (the band along a blob's edge). */
const EDGE_BAND: [number, number][] = [];
for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) if ((dx || dy) && Math.abs(dx) + Math.abs(dy) <= 3) EDGE_BAND.push([dx, dy]);

/**
 * How inked a land blob looks: `dark` is the share of its pixels darker than the sea, `edgeInk` the
 * share of near-black pixels in the 3 px band along its edge, `lum` its mean brightness.
 */
export function inkFeatures(
  rgb: Uint8Array,
  ch: number,
  w: number,
  h: number,
  st: Uint8Array,
  pixels: Int32Array,
  count: number,
  seaLum: number,
): { dark: number; edgeInk: number; lum: number } {
  let dark = 0;
  let band = 0;
  let ink = 0;
  let sum = 0;
  for (let k = 0; k < count; k++) {
    const i = pixels[k];
    const o = i * ch;
    const l = lum3(rgb[o], rgb[o + 1], rgb[o + 2]);
    sum += l;
    if (l < 0.86 * seaLum) dark++;
    const x = i % w;
    const y = (i - x) / w;
    let edge = false;
    for (const [dx, dy] of EDGE_BAND) {
      const yy = y + dy;
      if (yy < 0 || yy >= h || st[yy * w + ((x + dx + w) % w)] & SEA) {
        edge = true;
        break;
      }
    }
    if (edge) {
      band++;
      if (l < 0.68 * seaLum) ink++;
    }
  }
  return { dark: dark / count, edgeInk: band ? ink / band : 0, lum: sum / count };
}

/** Land/sea mask of a raw raster (channels 3 or 4). See the file comment for the rules. */
export function buildLandMask(rgb: Uint8Array, w: number, h: number, ch: number, opts: CoastOptions = {}): LandMask {
  const s = w / 16384;
  const tol = opts.tolerance ?? 22;
  const riverR = Math.max(1, ((opts.riverWidth ?? 5) * s) / 2);
  const inlandR = ((opts.inlandSeaWidth ?? 50) * s) / 2;
  const minIsland = Math.max(2, (opts.minIsland ?? 16) * s * s);
  const maxLabel = 2_000_000 * s * s;
  // Pictures in the sea: from a few hundred px to the size of a big ship or sea monster.
  const minDecoration = 300 * s * s;
  const maxDecoration = 80_000 * s * s;
  const sea = opts.seaColour ?? findSeaColour(rgb, w, h, ch);
  // Blobs mostly in shades between the sea colour and white are checked for lettering (outlined
  // lettering has dark outline pixels, so away from the poles, where there's no drifting ice, half is enough).
  const [wr, wg, wb] = [255 - sea[0], 255 - sea[1], 255 - sea[2]];
  const wl2 = wr * wr + wg * wg + wb * wb;
  const midLatitude = (y0: number, y1: number) => Math.abs(90 - ((y0 + y1) / 2 / h) * 180) < 45;
  const n = w * h;
  const st = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * ch;
    if (Math.abs(rgb[o] - sea[0]) <= tol && Math.abs(rgb[o + 1] - sea[1]) <= tol && Math.abs(rgb[o + 2] - sea[2]) <= tol) st[i] = SEA_COLOUR;
  }
  const seaLike = (i: number) => (st[i] & SEA_COLOUR) !== 0;
  const cap = Math.ceil(Math.max(riverR, inlandR)) + 2;
  const d2 = distance2(seaLike, w, h, cap);
  // The ocean: the biggest stretch of eroded sea. (Not just the point farthest from any shore: distances stop at the cap,
  // so any lake as wide as the cap ties, and the first in raster order, often a northern lake, would win and invert the mask.)
  const stack = new Stack();
  const r2 = riverR * riverR;
  const deep = (i: number) => d2[i] > r2;
  let seed = 0;
  let biggest = 0;
  for (let i = 0; i < n; i++) {
    if (st[i] & SEEN || !deep(i)) continue;
    let size = 0;
    flood(st, w, h, i, SEEN, deep, stack, () => size++);
    if (size > biggest) {
      biggest = size;
      seed = i;
    }
  }
  for (let i = 0; i < n; i++) st[i] &= ~SEEN;
  flood(st, w, h, seed, CORE, deep, stack);
  let inlandSeas = 0;
  if (opts.inlandSeas !== false) {
    flood(st, w, h, seed, REACH, seaLike, stack);
    const in2 = inlandR * inlandR;
    for (let i = 0; i < n; i++)
      if (d2[i] >= in2 && st[i] & REACH && !(st[i] & CORE)) {
        flood(st, w, h, i, CORE, deep, stack);
        inlandSeas++;
      }
  }
  // Grow the eroded sea back by the same radius, within the sea colour (the opening).
  const back = distance2((i) => !(st[i] & CORE), w, h, Math.ceil(riverR) + 2);
  const b2 = (riverR + 0.5) ** 2;
  let seaPixels = 0;
  let seaColourPixels = 0;
  for (let i = 0; i < n; i++) {
    if (st[i] & SEA_COLOUR) seaColourPixels++;
    if (st[i] & SEA_COLOUR && back[i] <= b2) {
      st[i] |= SEA;
      seaPixels++;
    }
  }
  const boxes = removeLabelBoxes(rgb, ch, w, h, st, s, stack);
  const boxesRemoved = boxes.length;
  reopenAroundBoxes(st, w, h, boxes, riverR, Math.ceil(40 * s));
  // Land blobs (8-connected): lettering and pictures go back to sea, specks go.
  let labelsRemoved = 0;
  let decorationsRemoved = 0;
  let specksRemoved = 0;
  const seaLum = lum3(sea[0], sea[1], sea[2]);
  let buf = new Int32Array(1 << 16);
  for (let i0 = 0; i0 < n; i0++) {
    if (st[i0] & (SEA | SEEN)) continue;
    let count = 0;
    let ink = 0;
    let white = 0;
    let yMin = h;
    let yMax = 0;
    st[i0] |= SEEN;
    stack.push(i0);
    while (stack.n) {
      const i = stack.pop();
      if (count < maxLabel + 1) {
        if (count === buf.length) {
          const b = new Int32Array(buf.length * 2);
          b.set(buf);
          buf = b;
        }
        buf[count] = i;
      }
      count++;
      const yy0 = (i / w) | 0;
      if (yy0 < yMin) yMin = yy0;
      if (yy0 > yMax) yMax = yy0;
      // Read only for blobs small enough to be lettering, so the rest of a continent can skip it.
      if (count <= maxLabel && !(st[i] & SEA_COLOUR)) {
        ink++;
        const o = i * ch;
        // On the line from the sea colour to white: white lettering and its anti-aliased edge, or ice.
        const pr = rgb[o] - sea[0];
        const pg = rgb[o + 1] - sea[1];
        const pb = rgb[o + 2] - sea[2];
        const t = Math.max(0, Math.min(1, (pr * wr + pg * wg + pb * wb) / wl2));
        if (Math.hypot(pr - t * wr, pg - t * wg, pb - t * wb) <= 20) white++;
      }
      const x = i % w;
      const y = (i - x) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const xx = (x + dx + w) % w;
          const j = yy * w + xx;
          if (!(st[j] & (SEA | SEEN))) {
            st[j] |= SEEN;
            stack.push(j);
          }
        }
      }
    }
    let drop = false;
    if (count < minIsland) {
      drop = true;
      specksRemoved++;
    } else if (count <= maxLabel && white > (midLatitude(yMin, yMax) ? 0.5 : 0.6) * ink && looksLikeLettering(rgb, ch, w, buf, count, seaLike)) {
      drop = true;
      labelsRemoved++;
    } else if (count <= maxDecoration) {
      const { dark, edgeInk, lum } = inkFeatures(rgb, ch, w, h, st, buf, count, seaLum);
      if (dark >= 0.8 || (count >= minDecoration && edgeInk >= 0.2 && lum >= 1.4 * seaLum)) {
        drop = true;
        decorationsRemoved++;
      }
    }
    if (drop) for (let k = 0; k < count; k++) st[buf[k]] |= SEA;
  }
  const land = new Uint8Array(n);
  let finalSea = 0;
  for (let i = 0; i < n; i++) {
    if (st[i] & SEA) finalSea++;
    else land[i] = 1;
  }
  return {
    land,
    width: w,
    height: h,
    stats: {
      seaColour: sea,
      width: w,
      height: h,
      seaPixels: finalSea,
      inlandWaterPixels: seaColourPixels - seaPixels,
      inlandSeas,
      labelsRemoved,
      boxesRemoved,
      decorationsRemoved,
      specksRemoved,
    },
  };
}
