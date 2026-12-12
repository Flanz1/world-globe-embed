/**
 * Tells sea names painted in white over the water from ice and snow (see coast-mask.ts): edge
 * crispness, pure white, a flat inside and even stroke width of a white blob.
 */
/** Features of a white blob that tell lettering from ice; see buildLandMask. Exported for tests. */
export function looksLikeLettering(rgb: Uint8Array, ch: number, w: number, pixels: Int32Array, count: number, seaLike: (i: number) => boolean): boolean {
  const f = letteringFeatures(rgb, ch, w, pixels, count, seaLike);
  if (!f) return false;
  const crisp = f.trans < 0.9;
  const votes = +crisp + +(f.white > 0.38) + +(f.roughness >= 0 && f.roughness < 0.75) + +(f.cv >= 0 && f.cv < 0.6);
  // Drifting ice only shows up towards the poles; away from them one sign of lettering is enough.
  if (Math.abs(f.lat) < 45) return votes >= 1;
  // Towards the poles the edge decides: lettering is always crisp (0.6–0.9 here), floes always soft
  // (1 and up). A plain, solid floe looks flat and evenly thick too, so without that it went for a
  // letter and was wiped into the sea.
  return crisp && votes >= 2;
}

export interface LetteringFeatures {
  trans: number;
  white: number;
  roughness: number;
  cv: number;
  /** Latitude of the blob's middle. */
  lat: number;
}

export function letteringFeatures(
  rgb: Uint8Array,
  ch: number,
  w: number,
  pixels: Int32Array,
  count: number,
  seaLike: (i: number) => boolean,
): LetteringFeatures | null {
  // Bounding box (blobs crossing the seam are left alone: there's no lettering that big).
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (let k = 0; k < count; k++) {
    const i = pixels[k];
    const x = i % w;
    const y = (i - x) / w;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  if (x1 - x0 > w / 2) return null;
  const M = 6;
  const bx = x0 - M;
  const by = y0 - M;
  const cw = x1 - x0 + 1 + 2 * M;
  const chh = y1 - y0 + 1 + 2 * M;
  const H = (Math.floor(rgb.length / ch) / w) | 0;
  const m = new Uint8Array(cw * chh); // 1 = blob
  const ink = new Uint8Array(cw * chh); // blob and not sea-coloured
  const gray = new Float32Array(cw * chh);
  for (let cy = 0; cy < chh; cy++)
    for (let cx = 0; cx < cw; cx++) {
      const x = (((bx + cx) % w) + w) % w;
      const y = Math.min(H - 1, Math.max(0, by + cy));
      const o = (y * w + x) * ch;
      gray[cy * cw + cx] = (rgb[o] + rgb[o + 1] + rgb[o + 2]) / 3;
    }
  for (let k = 0; k < count; k++) {
    const i = pixels[k];
    const x = i % w;
    const y = (i - x) / w;
    const c = (y - by) * cw + (x - bx);
    m[c] = 1;
    if (!seaLike(i)) ink[c] = 1;
  }
  const at = (a: Uint8Array, x: number, y: number) => (x < 0 || y < 0 || x >= cw || y >= chh ? 0 : a[y * cw + x]);
  const step = (a: Uint8Array, grow: boolean) => {
    const b = new Uint8Array(a.length);
    for (let y = 0; y < chh; y++)
      for (let x = 0; x < cw; x++) {
        const s = at(a, x, y) + at(a, x - 1, y) + at(a, x + 1, y) + at(a, x, y - 1) + at(a, x, y + 1);
        b[y * cw + x] = grow ? (s > 0 ? 1 : 0) : s === 5 ? 1 : 0;
      }
    return b;
  };
  // 1. Edge crispness: anti-aliased lettering has ~1 px of in-between colour per px of outline,
  //    soft-edged ice has more.
  let per = 0;
  const e1 = step(m, false);
  for (let i = 0; i < m.length; i++) if (m[i] && !e1[i]) per++;
  let d5 = m;
  let e5 = m;
  for (let k = 0; k < 5; k++) {
    d5 = step(d5, true);
    e5 = step(e5, false);
  }
  let mid = 0;
  for (let i = 0; i < m.length; i++) if (d5[i] && !e5[i] && gray[i] > 70 && gray[i] < 200) mid++;
  const trans = mid / Math.max(1, per);
  // 2. Pure white: lettering is (near) 255 in green and blue; ice is a grey-white.
  let bright = 0;
  let tw = 0;
  for (let cy = 0; cy < chh; cy++)
    for (let cx = 0; cx < cw; cx++) {
      const c = cy * cw + cx;
      if (!ink[c]) continue;
      const x = (((bx + cx) % w) + w) % w;
      const o = ((by + cy) * w + x) * ch;
      const r = rgb[o];
      const g = rgb[o + 1];
      const b = rgb[o + 2];
      if (Math.min(r, g, b) < 200) continue;
      bright++;
      if (g >= 254 && b >= 254 && r >= 236) tw++;
    }
  const white = tw / Math.max(1, bright);
  // 3. Flat inside: lettering is one colour, ice is textured.
  // (Bright pixels only: some lettering has a dark outline, which isn't part of the stroke.)
  const lit = new Uint8Array(cw * chh);
  for (let c = 0; c < lit.length; c++) if (ink[c] && gray[c] >= 200) lit[c] = 1;
  const dInk = localDist(lit, cw, chh);
  const roughAt = (depth: number): number => {
    let inner = 0;
    let rough = 0;
    for (let y = 1; y < chh - 1; y++)
      for (let x = 1; x < cw - 1; x++) {
        const c = y * cw + x;
        if (dInk[c] < depth) continue;
        let s = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += gray[c + dy * cw + dx];
        rough += Math.abs(gray[c] - s / 9);
        inner++;
      }
    return inner >= 20 ? rough / inner : -1;
  };
  // Thin strokes have hardly any pixels 3 deep: look 2 deep then.
  let roughness = roughAt(3);
  if (roughness < 0) roughness = roughAt(2);
  // 4. Even strokes: distance-to-edge along the middle of the strokes hardly varies for lettering.
  const dM = localDist(m, cw, chh);
  let rn = 0;
  let rs = 0;
  let rss = 0;
  for (let y = 1; y < chh - 1; y++)
    for (let x = 1; x < cw - 1; x++) {
      const c = y * cw + x;
      const d = dM[c];
      if (d <= 1.5) continue;
      let ridge = true;
      for (let dy = -1; dy <= 1 && ridge; dy++) for (let dx = -1; dx <= 1; dx++) if (dM[c + dy * cw + dx] > d) ridge = false;
      if (!ridge) continue;
      rn++;
      rs += d;
      rss += d * d;
    }
  const cv = rn > 5 ? Math.sqrt(Math.max(0, rss / rn - (rs / rn) ** 2)) / (rs / rn) : -1;
  return { trans, white, roughness, cv, lat: 90 - ((y0 + y1) / 2 / H) * 180 };
}

/** Exact distance to the nearest 0 for a small crop (outside the crop counts as 0). */
function localDist(a: Uint8Array, w: number, h: number): Float32Array {
  const cap = Math.max(w, h) + 1;
  const d2 = distance2Box(a, w, h, cap);
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = Math.sqrt(d2[i]);
  return out;
}

function distance2Box(a: Uint8Array, w: number, h: number, cap: number): Float64Array {
  const g = new Float64Array(w * h);
  for (let x = 0; x < w; x++) {
    let d = 0;
    for (let y = 0; y < h; y++) {
      d = a[y * w + x] ? d + 1 : 0;
      g[y * w + x] = d;
    }
    d = 0;
    for (let y = h - 1; y >= 0; y--) {
      d = a[y * w + x] ? d + 1 : 0;
      if (d < g[y * w + x]) g[y * w + x] = d;
    }
  }
  const out = new Float64Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!a[y * w + x]) continue;
      let best = cap * cap;
      // Outside the crop is 0: the edges are at distance x+1, w-x, y-ish.
      best = Math.min(best, (x + 1) ** 2, (w - x) ** 2);
      for (let q = 0; q < w; q++) {
        const dx = q - x;
        if (dx * dx >= best) continue;
        const gv = g[y * w + q];
        const v = dx * dx + gv * gv;
        if (v < best) best = v;
      }
      out[y * w + x] = best;
    }
  return out;
}
