/** Longitude wrapping for geo.ts: wrapping, unwrapped rings, rounding to the stored decimals. Re-exported from geo.ts. */
import type { Position, Ring } from "./geo.ts";

/** Coordinates are stored with this many decimals (about 1 m on an Earth-sized globe at 1e-5; 4 is ~10 m). */
export const DECIMALS = 4;

/* ── Longitude wrapping ── */

/** Wraps a longitude into [-180, 180]. Values already in range (including ±180) are returned as is. */
export function wrapLon(lon: number): number {
  if (lon >= -180 && lon <= 180) return lon;
  return wrapLonHalfOpen(lon);
}

/**
 * Wraps a longitude into [-180, 180) by the plain modulo formula, so 180 (and 540, …) becomes -180. Unlike wrapLon,
 * which leaves every value in [-180, 180] alone, this one always applies the formula: use it where a freshly computed
 * longitude (a click on the map) is stored.
 */
export function wrapLonHalfOpen(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/** A key for a position, the same in every copy of the map (longitude taken modulo 360). */
export const posKey = ([x, y]: Position): string => `${Math.round((((x % 360) + 360) % 360) * 1e6) % 360000000}:${Math.round(y * 1e6)}`;

/** Signed shortest longitude difference b - a, in (-180, 180]. */
export function lonDelta(a: number, b: number): number {
  let d = (b - a) % 360;
  if (d > 180) d -= 360;
  else if (d <= -180) d += 360;
  return d;
}

/** Makes longitudes continuous along the ring: each step takes the shorter way round. Works on open or closed rings. */
export function unwrapRing(ring: Ring): Ring {
  if (!ring.length) return [];
  const out: Ring = [[ring[0][0], ring[0][1]]];
  for (let i = 1; i < ring.length; i++) {
    // The point's own longitude plus whole turns (not a running sum of deltas), so rounding doesn't
    // build up and a closing point that equals the first one stays exactly equal.
    const prev = out[i - 1][0];
    const x = ring[i][0];
    out.push([x + 360 * Math.round((prev - x) / 360), ring[i][1]]);
  }
  return out;
}

export const openRing = (ring: Ring): Ring =>
  ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? ring.slice(0, -1) : ring.slice();

export const closeRing = (ring: Ring): Ring => (ring.length ? [...ring, [ring[0][0], ring[0][1]]] : []);

export const round = (v: number, d = DECIMALS): number => {
  const k = 10 ** d;
  const r = Math.round(v * k) / k;
  return Object.is(r, -0) ? 0 : r;
};

/** Distance from point (px, py) to the segment (ax, ay)-(bx, by), in the units of the arguments. */
export function pointSegmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Longitude extent (degrees) of an unwrapped ring. */
export function lonSpan(unwrapped: Ring): number {
  let lo = Infinity;
  let hi = -Infinity;
  for (const [x] of unwrapped) {
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  return unwrapped.length ? hi - lo : 0;
}

/**
 * True if walking round the closed ring (each edge the shorter way) adds up to a full turn in longitude,
 * which means the ring goes round a pole.
 */
export function windsAroundPole(closed: Ring): boolean {
  let total = 0;
  for (let i = 1; i < closed.length; i++) total += lonDelta(closed[i - 1][0], closed[i][0]);
  return Math.abs(total) > 180;
}
