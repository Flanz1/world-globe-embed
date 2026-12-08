/**
 * Small geometry toolkit for regions, shared by the validator, the page generator, the viewer and
 * the admin editor. No dependencies.
 *
 * Coordinates are GeoJSON-style [lon, lat] in degrees, in the *map image's own frame*
 * (lon = x / width * 360 - 180, lat = 90 - y / height * 180). An edge always takes the shorter way
 * round, so [179, 0] → [-179, 0] crosses the antimeridian and is 2° long.
 *
 * Naming: a "closed" ring repeats its first position at the end (GeoJSON); an "open" ring doesn't.
 * An "unwrapped" ring has continuous longitudes (they may leave ±180) so it can be treated as planar.
 *
 * This file holds the types, the limits, counting, the image ↔ globe frame and validation; the other sections are
 * geo-lon.ts, geo-caps.ts, geo-planar.ts, geo-simplify.ts and geo-sphere.ts, all re-exported from here.
 */

import { closeRing, lonDelta, lonSpan, openRing, round, unwrapRing, windsAroundPole, wrapLon } from "./geo-lon.ts";
import { capPole, lonBounds, splitPoleEdges } from "./geo-caps.ts";
import { findSelfIntersection, normalizeWinding, pointInRing, polygonsOf, signedArea } from "./geo-planar.ts";

export type Position = [number, number];
export type Ring = Position[];
export interface PolygonGeometry {
  type: "Polygon";
  coordinates: Ring[];
}
export interface MultiPolygonGeometry {
  type: "MultiPolygon";
  coordinates: Ring[][];
}
export type RegionGeometry = PolygonGeometry | MultiPolygonGeometry;

/**
 * Most vertices a region may have, over all its rings (closing positions not counted). A safety rail,
 * not a performance limit: a region this size is about 4 MB on disk and still edits and draws smoothly.
 */
export const MAX_VERTICES = 70000;
/** Where the editor starts warning that a region is getting close to MAX_VERTICES. */
export const WARN_VERTICES = Math.round(MAX_VERTICES * 0.8);

const EPS = 1e-12;

/* ── Counting and transforming ── */

export function vertexCount(g: RegionGeometry): number {
  let n = 0;
  for (const poly of polygonsOf(g)) for (const ring of poly) n += openRing(ring).length;
  return n;
}

export function mapGeometry(g: RegionGeometry, f: (p: Position) => Position): RegionGeometry {
  return g.type === "Polygon"
    ? { type: "Polygon", coordinates: g.coordinates.map((r) => r.map(f)) }
    : { type: "MultiPolygon", coordinates: g.coordinates.map((poly) => poly.map((r) => r.map(f))) };
}

/** Bounds in the map-image frame: [west, south, east, north], east >= west (east may exceed 180). */
export function geometryBounds(g: RegionGeometry): [number, number, number, number] {
  const lons: number[] = [];
  let s = Infinity;
  let n = -Infinity;
  for (const poly of polygonsOf(g))
    for (const ring of poly)
      for (const [x, y] of ring) {
        lons.push(x);
        s = Math.min(s, y);
        n = Math.max(n, y);
      }
  if (!lons.length) return [-180, -90, 180, 90];
  // A polar cap goes all the way round.
  const cap = polygonsOf(g).some((poly) => poly.length && capPole(openRing(unwrapRing(poly[0]))));
  const [w, e] = cap ? [-180, 180] : lonBounds(lons);
  return [w, s, e, n];
}

/* ── Image frame ↔ globe frame ── */

/** The slot settings that move a map on the globe: pole padding (percent) and prime meridian shift (degrees). */
export interface GlobeFrame {
  north: number;
  south: number;
  shift: number;
}

const pad = (v: number) => Math.min(49, Math.max(0, Number.isFinite(v) ? v : 0));

/**
 * Where a point of the map image ends up on the globe. The texture is stretched over the band between the
 * padded caps and moved east by `shift`, so this is the transform regions must follow to stay on the land.
 */
export function imageToGlobe([lon, lat]: Position, f: GlobeFrame): Position {
  const n = pad(f.north) / 100;
  const s = pad(f.south) / 100;
  const v = (90 - lat) / 180;
  const t = n + v * (1 - n - s);
  return [wrapLon(lon + (Number.isFinite(f.shift) ? f.shift : 0)), 90 - t * 180];
}

/** Inverse of imageToGlobe. Latitudes inside the padded caps map outside ±90 (they're not on the map). */
export function globeToImage([lon, lat]: Position, f: GlobeFrame): Position {
  const n = pad(f.north) / 100;
  const s = pad(f.south) / 100;
  const t = (90 - lat) / 180;
  const v = (t - n) / (1 - n - s);
  return [wrapLon(lon - (Number.isFinite(f.shift) ? f.shift : 0)), 90 - v * 180];
}

/* ── Validation ── */

/**
 * Geometry rules beyond the JSON schema. Returns readable problems (empty when fine).
 * `where` prefixes each message, e.g. `content/regions/x.json: geometry`.
 */
export function checkGeometry(g: RegionGeometry, where = "geometry"): string[] {
  const errs: string[] = [];
  const polys = polygonsOf(g);
  const multi = g.type === "MultiPolygon";
  let total = 0;
  polys.forEach((poly, pi) => {
    poly.forEach((ring, ri) => {
      const name = `${multi ? `part ${pi + 1}, ` : ""}${ri === 0 ? "outer ring" : `hole ${ri}`}`;
      const at = `${where}: ${name}`;
      if (!ring.every((p) => p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]))) {
        errs.push(`${at} has a position that isn't two finite numbers`);
        return;
      }
      if (ring.length < 4) {
        errs.push(`${at} has ${ring.length} positions; a ring needs at least 4 (3 corners plus the first one repeated at the end)`);
        return;
      }
      const first = ring[0];
      const last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) {
        errs.push(`${at} isn't closed: the last position must repeat the first (${JSON.stringify(first)})`);
        return;
      }
      total += ring.length - 1;
      for (let i = 1; i < ring.length; i++) {
        if (Math.abs(lonDelta(ring[i - 1][0], ring[i][0])) === 180) {
          errs.push(`${at}: the edge from ${JSON.stringify(ring[i - 1])} to ${JSON.stringify(ring[i])} is exactly 180° of longitude, so it's ambiguous which way round it goes`);
          return;
        }
      }
      if (windsAroundPole(ring)) {
        errs.push(`${at} goes all the way round a pole without closing over it: run it along the pole (latitude ±90) back to where it went round, as the editor does`);
        return;
      }
      const un = unwrapRing(ring);
      const span = lonSpan(un);
      // An outer ring may close over a pole (a polar cap, exactly one turn wide); a hole may not.
      if (span > 180 && !(ri === 0 && capPole(openRing(un)))) {
        errs.push(`${at} spans ${round(span, 1)}° of longitude; a single ring may span at most 180°. Split it into two parts`);
        return;
      }
      const hit = findSelfIntersection(openRing(un));
      if (hit) {
        const o = openRing(ring);
        const e = (i: number) => `${JSON.stringify(o[i])}→${JSON.stringify(o[(i + 1) % o.length])}`;
        errs.push(`${at} crosses itself: edge ${e(hit[0])} meets edge ${e(hit[1])}`);
        return;
      }
      const area = signedArea(un);
      // A 3-corner ring with its corners in a line passes the crossing check (it has no non-adjacent edges).
      if (Math.abs(area) <= EPS) {
        errs.push(`${at} has no area: its corners lie in a line`);
        return;
      }
      const ccw = area > 0;
      if (ri === 0 && !ccw) errs.push(`${at} must be counter-clockwise (the admin page fixes this on save; or reverse the positions)`);
      if (ri > 0 && ccw) errs.push(`${at} must be clockwise, because it's a hole (or reverse the positions)`);
      if (ri > 0 && poly[0].length >= 4 && !pointInRing(ring[0], poly[0])) errs.push(`${at} lies outside its outer ring`);
    });
  });
  if (total > MAX_VERTICES) errs.push(`${where} has ${total} vertices; the limit is ${MAX_VERTICES.toLocaleString("en")}. Simplify it in the admin page`);
  return errs;
}

/**
 * Turns editor rings (open, unwrapped, any winding) into a stored geometry: wrapped to ±180, rounded,
 * consecutive duplicates removed, closed, wound per RFC 7946. One part → Polygon, more → MultiPolygon.
 */
export function toStoredGeometry(parts: Position[][][]): RegionGeometry {
  const polys = parts
    .map((rings) =>
      normalizeWinding(
        rings
          .map((r) => {
            const out: Ring = [];
            // A cap's pole edge keeps steps under 180°, so it still goes the same way round once wrapped.
            for (const [x, y] of splitPoleEdges(r)) {
              const p: Position = [round(wrapLon(x)), round(Math.max(-90, Math.min(90, y)))];
              const prev = out[out.length - 1];
              if (!prev || prev[0] !== p[0] || prev[1] !== p[1]) out.push(p);
            }
            while (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
            return out;
          })
          .filter((r, _i, all) => r.length >= 3 && all[0].length >= 3),
      ).map(closeRing),
    )
    .filter((rings) => rings.length > 0);
  return polys.length === 1 ? { type: "Polygon", coordinates: polys[0] } : { type: "MultiPolygon", coordinates: polys };
}

/**
 * A point inside a part (inside its outer ring, outside its holes), in the part's own unwrapped
 * coordinates, for a part's badge or label: the outer ring's centroid when that lands inside,
 * otherwise the middle of the widest inside stretch along the centroid's latitude.
 */
export function partAnchor(rings: Ring[]): Position | null {
  const outer = rings[0];
  if (!outer || outer.length < 3) return null;
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, n = outer.length; i < n; i++) {
    const [x0, y0] = outer[i];
    const [x1, y1] = outer[(i + 1) % n];
    const c = x0 * y1 - x1 * y0;
    a += c;
    cx += (x0 + x1) * c;
    cy += (y0 + y1) * c;
  }
  let c: Position;
  if (Math.abs(a) < 1e-12) {
    const n = outer.length;
    c = [outer.reduce((t, p) => t + p[0], 0) / n, outer.reduce((t, p) => t + p[1], 0) / n];
  } else c = [cx / (3 * a), cy / (3 * a)];
  const inside = (p: Position) => pointInRing(p, outer) && !rings.slice(1).some((h) => pointInRing(p, h));
  if (inside(c)) return c;
  // Scan along the centroid's latitude (nudged off any vertex) for the widest stretch inside the part.
  const y = c[1] + 1e-7;
  const xs: number[] = [];
  for (const ring of rings)
    for (let i = 0, n = ring.length; i < n; i++) {
      const [x0, y0] = ring[i];
      const [x1, y1] = ring[(i + 1) % n];
      if (y0 > y !== y1 > y) xs.push(x0 + ((y - y0) / (y1 - y0)) * (x1 - x0));
    }
  xs.sort((p, q) => p - q);
  let best: Position | null = null;
  let width = 0;
  for (let i = 0; i + 1 < xs.length; i += 2) {
    const w = xs[i + 1] - xs[i];
    const m: Position = [(xs[i] + xs[i + 1]) / 2, y];
    if (w > width && inside(m)) {
      width = w;
      best = m;
    }
  }
  return best ?? outer[0];
}

/* ── Longitude wrapping, polar caps, planar helpers and winding, simplification and spherical helpers: their own modules ── */

export * from "./geo-lon.ts";
export * from "./geo-caps.ts";
export * from "./geo-planar.ts";
export * from "./geo-simplify.ts";
export * from "./geo-sphere.ts";
