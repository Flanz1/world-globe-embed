/**
 * The maths of the embed's locator inset (a small orthographic globe in a corner, see viewer/inset.ts): which
 * size it gets, how a place on the planet lands on the little disc, and what part of the planet the main view
 * shows (its "footprint"). No DOM, so it is unit tested.
 *
 * Positions are [lon, lat] degrees. Unless a function says "image frame", they are on the globe: after the
 * slot's pole padding and prime meridian shift (see imageToGlobe in geo.ts). The disc is the unit disc: x east,
 * y north, and `z` is how far a point faces the viewer (visible when z >= 0).
 */
import { imageToGlobe, lonDelta, wrapLon, type GlobeFrame, type Position } from "./geo.ts";
import { FOV_DEG, diameterFraction } from "./params.ts";

const DEG = Math.PI / 180;

/** Smallest embed (CSS px) that gets an inset at all. */
export const INSET_MIN_W = 320;
export const INSET_MIN_H = 240;
/** Smallest disc (CSS px) worth drawing. */
export const INSET_FLOOR = 48;

/**
 * Side of the inset's disc in CSS px: 96 in a roomy embed, 80 in a medium one, 64 in a narrow or short one, and 0 (none)
 * when the embed is under 320×240 or `room` (the free height above the corner buttons) is under the floor.
 */
export function insetSize(w: number, h: number, room = Infinity): number {
  if (!(w >= INSET_MIN_W && h >= INSET_MIN_H)) return 0;
  const m = Math.min(w, h);
  const size = Math.min(m >= 520 ? 96 : m >= 380 ? 80 : 64, Math.floor(room));
  return size >= INSET_FLOOR ? size : 0;
}

/** ?inset=1 shows the inset, ?inset=0 hides it; without the param region embeds have one and plain slot embeds don't. */
export const insetWanted = (param: boolean | undefined, hasRegion: boolean): boolean => param ?? hasRegion;

/* ── Orthographic projection ── */

/** Where a place lands on a disc facing `centre`. Visible when z >= 0 (the near side). */
export function orthoProject([lon, lat]: Position, [lon0, lat0]: Position): { x: number; y: number; z: number } {
  const p = lat * DEG;
  const p0 = lat0 * DEG;
  const dl = (lon - lon0) * DEG;
  const c = Math.cos(p);
  return { x: c * Math.sin(dl), y: Math.cos(p0) * Math.sin(p) - Math.sin(p0) * c * Math.cos(dl), z: Math.sin(p0) * Math.sin(p) + Math.cos(p0) * c * Math.cos(dl) };
}

/** The place under a point of the unit disc (x east, y north), or null outside the disc. Inverse of orthoProject. */
export function orthoInverse(x: number, y: number, [lon0, lat0]: Position): Position | null {
  const rho2 = x * x + y * y;
  if (rho2 > 1) return null;
  const cosc = Math.sqrt(1 - rho2);
  const p0 = lat0 * DEG;
  const lat = Math.asin(Math.max(-1, Math.min(1, cosc * Math.sin(p0) + y * Math.cos(p0))));
  const lon = lon0 + Math.atan2(x, cosc * Math.cos(p0) - y * Math.sin(p0)) / DEG;
  return [wrapLon(lon), lat / DEG];
}

/** A point on the far side drawn at the edge of the disc instead, in the direction it lies. */
export function onLimb(x: number, y: number): [number, number] {
  const r = Math.hypot(x, y);
  return r < 1e-9 ? [1, 0] : [x / r, y / r];
}

/**
 * Splits a line of positions so no step is longer than `maxStep` degrees (straight in lon/lat, longitude the short
 * way round), because a region's edges are straight in the map and must follow it on the disc. `shortWay` false: longitude
 * goes from a to b as written instead (b - a), for lines whose longitudes are already continuous and may run more than half
 * way round, such as the edge of a flat view.
 */
export function densify(line: readonly Position[], maxStep = 3, shortWay = true): Position[] {
  const out: Position[] = [];
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i];
    const b = line[i + 1];
    const dl = shortWay ? lonDelta(a[0], b[0]) : b[0] - a[0];
    const dp = b[1] - a[1];
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(dl), Math.abs(dp)) / maxStep));
    for (let j = 0; j < n; j++) out.push([a[0] + (dl * j) / n, a[1] + (dp * j) / n]);
  }
  if (line.length) out.push(line[line.length - 1]);
  return out;
}

/**
 * A ring of the map image (lon/lat in the image frame) as points of the unit disc facing `centre`: edges
 * densified, far-side points pulled to the edge of the disc, points closer than `minStep` (disc units) to the
 * last one dropped. The ring's last point is always kept.
 */
export function ringOnDisc(ring: readonly Position[], centre: Position, frame: GlobeFrame, minStep = 0): [number, number][] {
  const out: [number, number][] = [];
  const min2 = minStep * minStep;
  const pts = densify(ring);
  pts.forEach((p, i) => {
    const o = orthoProject(imageToGlobe(p, frame), centre);
    const [x, y] = o.z >= 0 ? [o.x, o.y] : onLimb(o.x, o.y);
    const last = out[out.length - 1];
    if (last && i < pts.length - 1 && (x - last[0]) ** 2 + (y - last[1]) ** 2 < min2) return;
    out.push([x, y]);
  });
  return out;
}

/* ── What the main view shows ── */

/** The main view as the viewers hold it: the flat map's centre and scale, or the globe's camera. `w`×`h` is the stage in CSS px. */
export type InsetView =
  | {
      kind: "flat";
      /** Image-frame lon/lat at the middle of the stage. */
      cx: number;
      cy: number;
      /** Pixels per degree of longitude; latitude uses k * ky. */
      k: number;
      ky: number;
      w: number;
      h: number;
    }
  | {
      kind: "globe";
      yaw: number;
      pitch: number;
      distance: number;
      w: number;
      h: number;
    };

/** A line on the globe, closed (an outline) or open. */
export interface FootLine {
  pts: Position[];
  closed: boolean;
}

/** True when the main view already shows the whole planet, so a locator would only repeat it. */
export function wholeWorldVisible(v: InsetView): boolean {
  if (v.kind === "globe") return diameterFraction(v.distance) <= 1;
  return v.w / v.k >= 356 && v.h / (v.k * v.ky) >= 178;
}

/** Rotates a direction in the camera's frame (x right, y up, z towards the camera) into the globe's own frame, and reads its lon/lat. */
function cameraToGlobe(x: number, y: number, z: number, yaw: number, pitch: number): Position {
  // The globe is turned by Rx(pitch)·Ry(yaw) (Three's Euler "XYZ"); undo it.
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const ax = x;
  const ay = cp * y + sp * z;
  const az = -sp * y + cp * z;
  const lx = cy * ax - sy * az;
  const ly = ay;
  const lz = sy * ax + cy * az;
  return [Math.atan2(-lz, lx) / DEG, Math.asin(Math.max(-1, Math.min(1, ly))) / DEG];
}

/** Lon/lat the globe view faces (the middle of the stage). */
export const globeCentre = (yaw: number, pitch: number): Position => cameraToGlobe(0, 0, 1, yaw, pitch);

/** Where the main view is centred, on the globe. */
export function viewCentre(v: InsetView, frame: GlobeFrame): Position {
  return v.kind === "flat" ? imageToGlobe([v.cx, Math.max(-90, Math.min(90, v.cy))], frame) : globeCentre(v.yaw, v.pitch);
}

/**
 * The part of the planet the globe view shows: its stage's edge cast onto the sphere. Rays that miss the planet
 * (the stage is wider than the globe) are put on the horizon, in the direction of the miss, so the outline
 * follows the limb. `steps` points per side.
 */
export function globeFootprint(v: Extract<InsetView, { kind: "globe" }>, steps = 16): FootLine[] {
  const half = Math.tan((FOV_DEG / 2) * DEG);
  const aspect = Math.max(1e-6, v.w) / Math.max(1, v.h);
  // The field of view spans the shorter side (see viewer/globe.ts resize()).
  const tv = aspect >= 1 ? half : half / aspect;
  const th = tv * aspect;
  const D = v.distance;
  const edge: [number, number][] = [];
  for (let i = 0; i < steps; i++) edge.push([-1 + (2 * i) / steps, 1]);
  for (let i = 0; i < steps; i++) edge.push([1, 1 - (2 * i) / steps]);
  for (let i = 0; i < steps; i++) edge.push([1 - (2 * i) / steps, -1]);
  for (let i = 0; i < steps; i++) edge.push([-1, -1 + (2 * i) / steps]);
  const pts = edge.map(([nx, ny]): Position => {
    // Ray from the camera (0, 0, D) along (dx, dy, -1) against the unit sphere.
    const dx = nx * th;
    const dy = ny * tv;
    const dd = dx * dx + dy * dy + 1;
    const b = -D; // origin · direction
    const disc = b * b - dd * (D * D - 1);
    if (disc < 0) {
      // Missed: the tangent point towards where the ray points, on the horizon circle (z = 1/D, radius √(1 - 1/D²)).
      const r = Math.hypot(dx, dy) || 1;
      const rad = Math.sqrt(Math.max(0, 1 - 1 / (D * D)));
      return cameraToGlobe((dx / r) * rad, (dy / r) * rad, 1 / D, v.yaw, v.pitch);
    }
    const t = (-b - Math.sqrt(disc)) / dd;
    return cameraToGlobe(t * dx, t * dy, D - t, v.yaw, v.pitch);
  });
  return [{ pts, closed: true }];
}

/**
 * The part of the map the flat view shows, as lon/lat on the globe: the stage's edge in the image frame (latitude cut at the
 * poles), moved onto the globe by the slot's padding and shift. A view that spans every longitude gives its top and bottom
 * edges as two open lines.
 */
export function flatFootprint(v: Extract<InsetView, { kind: "flat" }>, frame: GlobeFrame): FootLine[] {
  const hw = v.w / (2 * v.k);
  const hh = v.h / (2 * v.k * v.ky);
  const n = Math.min(90, v.cy + hh);
  const s = Math.max(-90, v.cy - hh);
  if (!(n > s)) return [];
  // The edges run the way they're written (west to east), not the short way round: a view 180–360° wide would otherwise
  // outline the back of the globe, and one the full width of the map (-180 → 180, no difference the short way) a dot.
  const toGlobe = (line: Position[]) => densify(line, 3, false).map((p) => imageToGlobe(p, frame));
  if (hw * 2 >= 360) {
    return [
      { pts: toGlobe([[-180, n], [180, n]]), closed: false },
      { pts: toGlobe([[-180, s], [180, s]]), closed: false },
    ];
  }
  const w = v.cx - hw;
  const e = v.cx + hw;
  return [{ pts: toGlobe([[w, n], [e, n], [e, s], [w, s], [w, n]]), closed: true }];
}

/** What the main view shows, as outlines on the globe. */
export const viewFootprint = (v: InsetView, frame: GlobeFrame): FootLine[] => (v.kind === "flat" ? flatFootprint(v, frame) : globeFootprint(v));
