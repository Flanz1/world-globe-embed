/**
 * Vector base maps: the format process-maps writes (public/maps/<id>/<hash>-vector.json) from an uploaded Illustrator
 * SVG, and the pure helpers the viewers use to read it (no DOM here: the Worker-safe layer rules apply).
 *
 * Coordinates are in the map image's own frame, like regions, pins and routes: lon −180..180 across the artboard's
 * width (west to east), lat 90..−90 down its height. The viewers move them onto the globe with imageToGlobe (pole
 * padding and prime-meridian shift), exactly as they do the raster map, so a vector map lines up with everything drawn
 * on the raster made from it.
 *
 * Each ring is stored once, delta-encoded in integers, with a per-vertex importance (Visvalingam effective area) so a
 * viewer can drop the vertices it can't see at the current zoom without simplifying anything at run time.
 */

/** Format version, bumped on any incompatible change. */
export const VECTOR_VERSION = 1;

/** Width of the raster process-maps renders from a vector map (textures, poster, coast lines, alignment). */
export const VECTOR_RASTER_WIDTH = 8192;

/**
 * Importance encoding: z = round(log2(area in deg²) × Z_SCALE) + Z_OFFSET, clamped to 0..Z_KEEP − 1;
 * Z_KEEP marks a vertex that is always kept (the ends of a line, the anchor vertices of a ring).
 */
export const Z_SCALE = 2;
export const Z_OFFSET = 80;
export const Z_KEEP = 255;

/** Paint of one item, in SVG terms. Widths and dash lengths are in artboard units (they scale with the map). */
export interface VectorStyle {
  /** Fill colour (#rrggbb); absent: no fill. */
  f?: string;
  /** Fill opacity 0..1 (default 1). */
  fo?: number;
  /** Stroke colour (#rrggbb); absent: no stroke. */
  s?: string;
  /** Stroke opacity 0..1 (default 1). */
  so?: number;
  /** Stroke width in artboard units (default 1). */
  sw?: number;
  /** Opacity of the whole item 0..1 (default 1). */
  o?: number;
  /** Stroke dash array, artboard units. */
  d?: number[];
  lc?: "butt" | "round" | "square";
  lj?: "miter" | "round" | "bevel";
}

/**
 * One ring (a polygon's outline or hole) or one line.
 * `c`: [lon0·q, lat0·q, Δlon1·q, Δlat1·q, …] integers (q from VectorMap.q). Rings are stored without the closing vertex.
 * `z`: one importance per vertex (see Z_SCALE), same length as c / 2.
 */
export interface VectorRing {
  c: number[];
  z: number[];
}

/**
 * Something drawn: `k` "a" an area (each part a polygon: its first ring the outline, the rest holes) or "l" lines
 * (each part a single open line, in parts[i][0]). Exterior rings wind clockwise and holes anticlockwise in (lon, lat)
 * with lat pointing up (d3-geo's spherical convention).
 */
export interface VectorItem {
  /** Index into VectorMap.styles. */
  s: number;
  k: "a" | "l";
  p: VectorRing[][];
}

export interface VectorLayer {
  /** The Illustrator layer's name. */
  n: string;
  items: VectorItem[];
}

/** A text label, placed at a point (its anchor) and drawn upright. */
export interface VectorLabel {
  t: string;
  /** [lon, lat] of the anchor, image frame. */
  at: [number, number];
  /** Font size in artboard units. */
  size: number;
  /** Fill colour (#rrggbb), default black. */
  f?: string;
  /** CSS font-family list. */
  ff?: string;
  /** CSS font-weight. */
  fw?: string;
  /** CSS font-style. */
  fs?: string;
  /** text-anchor (default start). */
  a?: "start" | "middle" | "end";
  /** Rotation in degrees, clockwise (as the SVG had it). */
  r?: number;
  /** Letter spacing in artboard units. */
  ls?: number;
  /** Opacity 0..1. */
  o?: number;
}

export interface VectorMap {
  v: typeof VECTOR_VERSION;
  /** Artboard width and height in its own units (from the SVG's viewBox). */
  w: number;
  h: number;
  /** Coordinate quantisation: integer units per degree. */
  q: number;
  styles: VectorStyle[];
  /** Back to front, in drawing order. */
  layers: VectorLayer[];
  labels: VectorLabel[];
}

/* ── Reading ── */

const HEX = /^#[0-9a-f]{6}$/i;
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isIntArray = (x: unknown): x is number[] => Array.isArray(x) && x.every((n) => Number.isInteger(n));

/** Checks a fetched vector map's shape (cheaply: it is our own output, but it crosses the network). Null when it isn't one. */
export function parseVectorMap(x: unknown): VectorMap | null {
  const m = x as Partial<VectorMap> | null;
  if (!m || typeof m !== "object" || m.v !== VECTOR_VERSION) return null;
  if (!isNum(m.w) || !isNum(m.h) || m.w <= 0 || m.h <= 0 || !isNum(m.q) || m.q <= 0) return null;
  if (!Array.isArray(m.styles) || !Array.isArray(m.layers) || !Array.isArray(m.labels)) return null;
  for (const s of m.styles) {
    if (!s || typeof s !== "object") return null;
    if ((s.f !== undefined && !HEX.test(s.f)) || (s.s !== undefined && !HEX.test(s.s))) return null;
  }
  for (const l of m.layers) {
    if (!l || typeof l.n !== "string" || !Array.isArray(l.items)) return null;
    for (const it of l.items) {
      if (!it || !Number.isInteger(it.s) || it.s < 0 || it.s >= m.styles.length || (it.k !== "a" && it.k !== "l") || !Array.isArray(it.p)) return null;
      for (const part of it.p) {
        if (!Array.isArray(part)) return null;
        for (const r of part) if (!r || !isIntArray(r.c) || !isIntArray(r.z) || r.c.length !== r.z.length * 2) return null;
      }
    }
  }
  for (const t of m.labels) if (!t || typeof t.t !== "string" || !Array.isArray(t.at) || !isNum(t.at[0]) || !isNum(t.at[1]) || !isNum(t.size)) return null;
  return m as VectorMap;
}

/** Importance threshold for a tolerance in degrees: vertices whose effective area is under about tol² go. */
export function zThreshold(tolDeg: number): number {
  const area = Math.max(1e-30, tolDeg * tolDeg);
  return Math.round(Math.log2(area) * Z_SCALE) + Z_OFFSET;
}

/**
 * The vertices of a ring kept at importance threshold `zMin`, decoded to degrees ([lon, lat] pairs, image frame).
 * Rings that would have fewer than `min` vertices left are dropped (null): 3 for areas, 2 for lines.
 */
export function decodeRing(r: VectorRing, q: number, zMin: number, min: number): [number, number][] | null {
  const out: [number, number][] = [];
  let x = 0;
  let y = 0;
  const n = r.z.length;
  for (let i = 0; i < n; i++) {
    x += r.c[2 * i];
    y += r.c[2 * i + 1];
    if (r.z[i] >= zMin) out.push([x / q, y / q]);
  }
  return out.length >= min ? out : null;
}

/**
 * Splits edges longer than `maxDeg` (in either coordinate) into straight steps in the image frame, so they follow the
 * map's own grid (parallels and meridians) once on the sphere instead of great circles. `closed` adds the closing edge.
 */
export function densify(pts: [number, number][], maxDeg: number, closed: boolean): [number, number][] {
  const n = pts.length;
  const out: [number, number][] = [];
  const last = closed ? n : n - 1;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    out.push(a);
    if (i >= last) continue;
    const b = pts[(i + 1) % n];
    const steps = Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) / maxDeg);
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

/* ── SVG uploads: recognising one and reading its artboard (the admin page and process-maps share these) ── */

/** Whether text (the start of a file is enough) is an SVG document: an <svg element first, after any XML prolog. */
export function isSvgText(head: string): boolean {
  const rest = head.replace(/^\uFEFF/, "").replace(/^(\s|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^[>]*(\[[\s\S]*?\])?\s*>)*/i, "");
  return /^<svg[\s>/]/i.test(rest);
}

/** The artboard of an SVG document from its root element: the viewBox, else width and height in user units (no %). */
export function svgArtboard(text: string): { width: number; height: number } | null {
  const m = /<svg\b((?:[^>"']|"[^"]*"|'[^']*')*)>/i.exec(text.replace(/<!--[\s\S]*?-->/g, ""));
  if (!m) return null;
  const attr = (n: string) => new RegExp(`(?:^|\\s)${n}\\s*=\\s*(["'])([^"']*)\\1`).exec(m[1])?.[2];
  const vb = (attr("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  if (vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0) return { width: vb[2], height: vb[3] };
  const w = attr("width") ?? "";
  const h = attr("height") ?? "";
  const pw = parseFloat(w);
  const ph = parseFloat(h);
  return pw > 0 && ph > 0 && !w.trim().endsWith("%") && !h.trim().endsWith("%") ? { width: pw, height: ph } : null;
}

/** The raster process-maps renders for a vector map of this artboard: VECTOR_RASTER_WIDTH wide, same proportions. */
export const vectorRasterSize = (w: number, h: number): { width: number; height: number } => ({ width: VECTOR_RASTER_WIDTH, height: Math.max(1, Math.round((VECTOR_RASTER_WIDTH * h) / w)) });
