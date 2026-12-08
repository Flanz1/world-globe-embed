/** Planar helpers for geo.ts (on unwrapped rings: area, crossings, point in ring) and winding. Re-exported from geo.ts. */
import type { Position, RegionGeometry, Ring } from "./geo.ts";
import { openRing, unwrapRing } from "./geo-lon.ts";

const EPS = 1e-12;

/* ── Planar helpers (on unwrapped rings, x = lon, y = lat) ── */

/** Shoelace area of an open or closed ring; positive when counter-clockwise (east = +x, north = +y). */
export function signedArea(ring: Ring): number {
  const r = openRing(ring);
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const [x1, y1] = r[i];
    const [x2, y2] = r[(i + 1) % r.length];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

const orient = (a: Position, b: Position, c: Position): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const onSegment = (a: Position, b: Position, p: Position): boolean =>
  Math.min(a[0], b[0]) - EPS <= p[0] && p[0] <= Math.max(a[0], b[0]) + EPS && Math.min(a[1], b[1]) - EPS <= p[1] && p[1] <= Math.max(a[1], b[1]) + EPS;

/** True if segments ab and cd touch or cross (shared endpoints count). */
export function segmentsIntersect(a: Position, b: Position, c: Position, d: Position): boolean {
  if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) - EPS || Math.max(c[0], d[0]) < Math.min(a[0], b[0]) - EPS) return false;
  if (Math.max(a[1], b[1]) < Math.min(c[1], d[1]) - EPS || Math.max(c[1], d[1]) < Math.min(a[1], b[1]) - EPS) return false;
  const d1 = orient(c, d, a);
  const d2 = orient(c, d, b);
  const d3 = orient(a, b, c);
  const d4 = orient(a, b, d);
  if (((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) && ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS))) return true;
  if (Math.abs(d1) <= EPS && onSegment(c, d, a)) return true;
  if (Math.abs(d2) <= EPS && onSegment(c, d, b)) return true;
  if (Math.abs(d3) <= EPS && onSegment(a, b, c)) return true;
  if (Math.abs(d4) <= EPS && onSegment(a, b, d)) return true;
  return false;
}

/** Adjacent edges a→b→c fold back on themselves (a spike of zero width). */
function foldsBack(a: Position, b: Position, c: Position): boolean {
  if (Math.abs(orient(a, b, c)) > EPS) return false;
  return (a[0] - b[0]) * (c[0] - b[0]) + (a[1] - b[1]) * (c[1] - b[1]) > 0;
}

/**
 * Indices of the first pair of edges that intersect in an open, unwrapped ring (edge i runs from
 * vertex i to i+1), or null. Only the edges in `only` are tested against the rest when given, which
 * keeps checks during a drag linear.
 */
export function findSelfIntersection(open: Ring, only?: Iterable<number>): [number, number] | null {
  const n = open.length;
  if (n < 3) return null;
  const edge = (i: number): [Position, Position] => [open[i], open[(i + 1) % n]];
  const check = (i: number, j: number): boolean => {
    if (i === j) return false;
    const adjacent = (i + 1) % n === j || (j + 1) % n === i;
    const [a, b] = edge(i);
    const [c, d] = edge(j);
    if (adjacent) {
      if (n === 3) return false;
      // Shared vertex: only a fold-back (overlap) counts.
      return (j + 1) % n === i ? foldsBack(c, a, b) : foldsBack(a, b, d);
    }
    return segmentsIntersect(a, b, c, d);
  };
  if (only) {
    for (const i of new Set(only)) for (let j = 0; j < n; j++) if (check(((i % n) + n) % n, j)) return [i, j];
    return null;
  }
  // Sweep by min-x so only edges whose x ranges overlap are compared.
  const order = [...Array(n).keys()].map((i) => {
    const [a, b] = edge(i);
    return { i, lo: Math.min(a[0], b[0]), hi: Math.max(a[0], b[0]) };
  });
  order.sort((p, q) => p.lo - q.lo);
  for (let s = 0; s < n; s++) {
    for (let t = s + 1; t < n && order[t].lo <= order[s].hi + EPS; t++) {
      if (check(order[s].i, order[t].i)) return [order[s].i, order[t].i];
    }
  }
  return null;
}

/** Ray-casting point-in-ring on an unwrapped ring; tries the point's ±360° copies so the antimeridian is handled. */
export function pointInRing(p: Position, ring: Ring): boolean {
  const r = openRing(unwrapRing(ring));
  if (r.length < 3) return false;
  let lo = Infinity;
  let hi = -Infinity;
  for (const [x] of r) {
    lo = Math.min(lo, x);
    hi = Math.max(hi, x);
  }
  for (const k of [0, -360, 360, -720, 720]) {
    const x = p[0] + k;
    if (x < lo || x > hi) continue;
    let inside = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i];
      const [xj, yj] = r[j];
      if (yi > p[1] !== yj > p[1] && x < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
    }
    // A ring at most 180° wide holds one copy of the point at most; a polar cap that wiggles past its seam may hold the next one.
    if (inside) return true;
  }
  return false;
}

/** Point in a polygon (outer ring followed by holes). */
export function pointInPolygon(p: Position, polygon: Ring[]): boolean {
  if (!polygon.length || !pointInRing(p, polygon[0])) return false;
  for (let i = 1; i < polygon.length; i++) if (pointInRing(p, polygon[i])) return false;
  return true;
}

export const polygonsOf = (g: RegionGeometry): Ring[][] => (g.type === "Polygon" ? [g.coordinates] : g.coordinates);

export function pointInGeometry(p: Position, g: RegionGeometry): boolean {
  return polygonsOf(g).some((poly) => pointInPolygon(p, poly));
}

/* ── Winding ── */

/** Outer rings counter-clockwise, holes clockwise (RFC 7946). Rings are unwrapped for the test, the input is not changed. */
export function normalizeWinding(polygon: Ring[]): Ring[] {
  return polygon.map((ring, i) => {
    const ccw = signedArea(unwrapRing(ring)) > 0;
    return ccw === (i === 0) ? ring.slice() : ring.slice().reverse();
  });
}
