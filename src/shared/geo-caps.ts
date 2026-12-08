/** Polar caps for geo.ts: rings that wind around a pole (cap edges, closing over the pole), hole shifts and longitude bounds. Re-exported from geo.ts. */
import type { Position, Ring } from "./geo.ts";
import { lonDelta, lonSpan, openRing, unwrapRing, wrapLon } from "./geo-lon.ts";
import { segmentsIntersect } from "./geo-planar.ts";

/* ── Polar caps ── */

/** Tolerance for "on the pole" and "on the same meridian" (stored positions are rounded to 4 decimals). */
const CAP_EPS = 1e-6;
const atPole = (lat: number, pole: number): boolean => pole * lat >= 90 - CAP_EPS;

/**
 * A polar cap is a ring that runs once round the globe and closes over a pole (the land round the south
 * pole, say). Unwrapped it spans exactly 360° of longitude: the border goes from longitude L to L ± 360,
 * then down a meridian to the pole, back along latitude ±90 in steps under 180° (the pole edge), and up the
 * same meridian to the start (the seam). On the flat map that's an ordinary polygon in a strip one turn
 * wide, so filling and point-in-ring work as for any ring; the seam and the pole edge aren't borders, so
 * outlines skip them (capEdge).
 *
 * Returns the cap's pole for an open, unwrapped ring: 1 north, -1 south, 0 when the ring isn't a cap.
 */
export function capPole(unwrapped: Ring): 1 | -1 | 0 {
  const n = unwrapped.length;
  if (n < 4) return 0;
  let pole = 0;
  let count = 0;
  for (const [, y] of unwrapped) {
    if (Math.abs(y) < 90 - CAP_EPS) continue;
    const p = y > 0 ? 1 : -1;
    if (pole && p !== pole) return 0;
    pole = p;
    count++;
  }
  if (!pole || count < 2 || count > n - 2) return 0;
  // The pole vertices are one run (round the ring): a starts it, b ends it.
  const on = (i: number) => atPole(unwrapped[((i % n) + n) % n][1], pole);
  let a = -1;
  for (let i = 0; i < n; i++) if (on(i) && !on(i - 1)) a = a < 0 ? i : -2;
  if (a < 0) return 0;
  const b = (a + count - 1) % n;
  for (let k = 0; k < count; k++) if (!on(a + k)) return 0;
  const pa = unwrapped[a];
  const pb = unwrapped[b];
  const before = unwrapped[(a - 1 + n) % n];
  const after = unwrapped[(b + 1) % n];
  // The pole edge spans exactly one turn and the seam comes down and goes up the same meridian, at the same point
  // of the border one turn apart. (The border itself may wiggle a little past the seam, but not go round again.)
  if (Math.abs(Math.abs(pb[0] - pa[0]) - 360) > CAP_EPS) return 0;
  if (Math.abs(before[0] - pa[0]) > CAP_EPS || Math.abs(after[0] - pb[0]) > CAP_EPS || Math.abs(before[1] - after[1]) > CAP_EPS) return 0;
  if (lonSpan(unwrapped) > 540) return 0;
  // Every other edge takes the short way, as stored edges do: one half a turn or wider would wrap the wrong way.
  for (let i = 0; i < n; i++) {
    const p = unwrapped[i];
    const q = unwrapped[(i + 1) % n];
    if (!(atPole(p[1], pole) && atPole(q[1], pole)) && Math.abs(q[0] - p[0]) >= 180) return 0;
  }
  return pole as 1 | -1;
}

/** Whether the edge a → b of a cap round `pole` (capPole) is its pole edge or its seam, which aren't drawn as border. */
export function capEdge(a: Position, b: Position, pole: number): boolean {
  if (!pole) return false;
  const ap = atPole(a[1], pole);
  const bp = atPole(b[1], pole);
  return (ap && bp) || ((ap || bp) && Math.abs(lonDelta(a[0], b[0])) < CAP_EPS);
}

/** For each edge i → i+1 of an open, unwrapped ring: true where it's a cap's pole edge or seam. Null when the ring isn't a cap. */
export function capEdges(unwrapped: Ring): boolean[] | null {
  const pole = capPole(unwrapped);
  if (!pole) return null;
  const n = unwrapped.length;
  return unwrapped.map((a, i) => capEdge(a, unwrapped[(i + 1) % n], pole));
}

/** A polar cap's border without its seam and pole edge, as open lines (unwrapped); null when the ring isn't a cap. Takes any ring. */
export function capBorder(ring: Ring): Ring[] | null {
  const u = openRing(unwrapRing(ring));
  const cap = capEdges(u);
  if (!cap) return null;
  const n = u.length;
  const s = cap.indexOf(true);
  const out: Ring[] = [];
  let run: Ring | null = null;
  for (let k = 1; k <= n; k++) {
    const i = (s + k) % n;
    if (cap[i]) {
      run = null;
      continue;
    }
    if (!run) out.push((run = [u[i]]));
    run.push(u[(i + 1) % n]);
  }
  return out;
}

/**
 * An open, unwrapped outline that goes once round the globe (its last point is its first one turn east or
 * west, so closing it would cross the whole map) closed over the nearer pole as a cap: on to the start's
 * copy, down to the pole, back along it and up the seam. Any other ring is returned as it is.
 */
export function closeOverPole(ring: Ring): Ring {
  const n = ring.length;
  if (n < 3 || capPole(ring)) return ring;
  const [x0, y0] = ring[0];
  const last = ring[n - 1];
  const turn = 360 * Math.round((last[0] - x0) / 360);
  if (Math.abs(Math.abs(turn) - 360) > CAP_EPS) return ring;
  // Only an outline that ends on its start one turn on (the editor adds that point when it's closed there): one whose
  // last point is merely over 180° from its start is just too wide.
  if (Math.abs(last[0] - x0 - turn) > CAP_EPS || Math.abs(last[1] - y0) > CAP_EPS) return ring;
  // The outline as a loop: point i + m is point i one turn on.
  const loop = ring.slice(0, -1);
  const m = loop.length;
  if (m < 3) return ring;
  const at = (i: number): Position => {
    const k = Math.floor(i / m);
    const p = loop[i - k * m];
    return [p[0] + k * turn, p[1]];
  };
  let sum = 0;
  for (const [, y] of loop) sum += y;
  const lat = sum > 0 ? 90 : -90;
  // The seam runs from a point of the outline straight to the pole: the first point (from the start on) where
  // that meridian meets the outline nowhere else, or the cap would cross itself.
  const clear = (s: number): boolean => {
    const top = loop[s];
    if (Math.abs(top[1]) >= 90 - CAP_EPS) return false;
    const foot: Position = [top[0], lat];
    for (let i = 0; i < m; i++) {
      if (i === s || (i + 1) % m === s) continue;
      const a = at(i);
      const b = at(i + 1);
      for (const k of [-turn, 0, turn]) if (segmentsIntersect(top, foot, [a[0] + k, a[1]], [b[0] + k, b[1]])) return false;
    }
    return true;
  };
  // From the start if that's clear, else from the point nearest the pole (nothing of the outline lies beyond it).
  let s = 0;
  if (!clear(0)) {
    for (let i = 1; i < m; i++) if (loop[i][1] * lat > loop[s][1] * lat) s = i;
    if (!clear(s)) return ring;
  }
  const out: Ring = [];
  for (let i = s; i <= s + m; i++) out.push(at(i));
  const start = out[0][0];
  const end = out[m][0];
  for (let k = 0; k <= 36; k++) out.push([end + ((start - end) * k) / 36, lat]);
  return out;
}

/** The whole turns that put a hole (first longitude `lon`) in the copy of its outer ring (unwrapped) that holds it. */
export function holeShift(outer: Ring, lon: number): number {
  if (!outer.length) return 0;
  if (capPole(outer)) {
    // A cap is a full turn wide: put the hole inside its strip, not just near its first vertex.
    let w = Infinity;
    for (const [x, y] of outer) if (Math.abs(y) >= 90 - CAP_EPS) w = Math.min(w, x);
    return -360 * Math.floor((lon - w) / 360) || 0;
  }
  return Math.round((outer[0][0] - lon) / 360) * 360;
}

/**
 * Splits every edge along a pole into steps of at most POLE_STEP: it keeps its way round once wrapped, and with the
 * slot's pole padding (where latitude ±90 of the map is a circle on the globe) it stays close to that circle.
 */
const POLE_STEP = 10;
export function splitPoleEdges(ring: Ring): Ring {
  const out: Ring = [];
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    out.push(a);
    const b = ring[(i + 1) % n];
    if (Math.abs(a[1]) < 90 - CAP_EPS || a[1] !== b[1]) continue;
    const steps = Math.ceil(Math.abs(b[0] - a[0]) / POLE_STEP - CAP_EPS);
    for (let k = 1; k < steps; k++) out.push([a[0] + ((b[0] - a[0]) * k) / steps, a[1]]);
  }
  return out;
}

/**
 * The smallest longitude interval that contains all the given longitudes, as [west, east] with
 * east >= west (east may exceed 180 when the interval crosses the antimeridian).
 */
export function lonBounds(lons: number[]): [number, number] {
  if (!lons.length) return [-180, 180];
  const s = [...new Set(lons.map((l) => ((wrapLon(l) + 540) % 360) - 180))].sort((a, b) => a - b);
  if (s.length === 1) return [s[0], s[0]];
  // The interval is the complement of the largest gap between neighbours (the wrap-round gap included).
  let gap = s[0] + 360 - s[s.length - 1];
  let west = s[0];
  for (let i = 1; i < s.length; i++) {
    const g = s[i] - s[i - 1];
    if (g > gap) {
      gap = g;
      west = s[i];
    }
  }
  return [west, west + 360 - gap];
}
