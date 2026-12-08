/** Spherical helpers for geo.ts: unit vectors, angles, areas, centroid and bounding cap on the sphere. Re-exported from geo.ts. */
import type { Position, RegionGeometry, Ring } from "./geo.ts";
import { openRing } from "./geo-lon.ts";
import { normalizeWinding, polygonsOf } from "./geo-planar.ts";

const DEG = Math.PI / 180;

/* ── Spherical helpers ── */

export type Vec3 = [number, number, number];

export function toVec([lon, lat]: Position): Vec3 {
  const c = Math.cos(lat * DEG);
  return [c * Math.cos(lon * DEG), c * Math.sin(lon * DEG), Math.sin(lat * DEG)];
}

export function toLonLat([x, y, z]: Vec3): Position {
  const r = Math.hypot(x, y, z) || 1;
  return [Math.atan2(y, x) / DEG, Math.asin(Math.max(-1, Math.min(1, z / r))) / DEG];
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Angular distance in degrees. */
export const angleBetween = (a: Position, b: Position): number => Math.acos(Math.max(-1, Math.min(1, dot(toVec(a), toVec(b))))) / DEG;

/**
 * Signed area of a ring on the unit sphere (steradians), edges as great-circle arcs. Positive when
 * counter-clockwise. Triangle fan from the first vertex, each triangle by the Van Oosterom–Strackee formula.
 */
export function sphericalRingArea(ring: Ring): number {
  const r = openRing(ring).map(toVec);
  let sum = 0;
  for (let i = 1; i + 1 < r.length; i++) {
    const [a, b, c] = [r[0], r[i], r[i + 1]];
    const num = dot(a, cross(b, c));
    const den = 1 + dot(a, b) + dot(b, c) + dot(c, a);
    sum += 2 * Math.atan2(num, den);
  }
  return sum;
}

/** Area of a geometry on the unit sphere in steradians (outer rings minus holes). */
export function sphericalArea(g: RegionGeometry): number {
  let total = 0;
  for (const poly of polygonsOf(g)) {
    poly.forEach((ring, i) => {
      const a = Math.abs(sphericalRingArea(ring));
      total += i === 0 ? a : -a;
    });
  }
  return Math.max(0, total);
}

/** Area as a percentage of the whole sphere. */
export const areaPercent = (g: RegionGeometry): number => (sphericalArea(g) / (4 * Math.PI)) * 100;

/**
 * Spherical centroid: the direction of ∫ x dA over the region, which by Stokes' theorem is
 * ½ Σ θ_e n_e over the boundary edges (θ = arc length, n = unit normal of the arc's great circle).
 * Rings are normalised (outer CCW, holes CW) first so holes subtract.
 */
export function sphericalCentroid(g: RegionGeometry): Position {
  const m: Vec3 = [0, 0, 0];
  let n = 0;
  const mean: Vec3 = [0, 0, 0];
  for (const poly of polygonsOf(g)) {
    for (const ring of normalizeWinding(poly)) {
      const r = openRing(ring).map(toVec);
      for (let i = 0; i < r.length; i++) {
        const a = r[i];
        const b = r[(i + 1) % r.length];
        const c = cross(a, b);
        const s = Math.hypot(...c);
        mean[0] += a[0];
        mean[1] += a[1];
        mean[2] += a[2];
        n++;
        if (s < 1e-15) continue;
        const theta = Math.atan2(s, dot(a, b));
        for (let k = 0; k < 3; k++) m[k] += (theta / 2) * (c[k] / s);
      }
    }
  }
  // Degenerate (no area): fall back to the mean of the vertices.
  const v = Math.hypot(...m) > 1e-12 ? m : mean;
  return n ? toLonLat(v) : [0, 0];
}

/** Smallest angular radius (degrees) around `centre` that contains every vertex. */
export function boundingCapRadius(g: RegionGeometry, centre: Position): number {
  let r = 0;
  for (const poly of polygonsOf(g)) for (const ring of poly) for (const p of ring) r = Math.max(r, angleBetween(centre, p));
  return r;
}

export function boundingCap(g: RegionGeometry): { centre: Position; radius: number } {
  const centre = sphericalCentroid(g);
  return { centre, radius: boundingCapRadius(g, centre) };
}
