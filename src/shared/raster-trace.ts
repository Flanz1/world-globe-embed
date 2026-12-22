/**
 * Traces regions onto a 2D canvas path: each ring unwrapped across the antimeridian and drawn once per copy of the
 * world, with the copies that can't be seen culled. raster.ts paints with these. Draws on a canvas (no other DOM).
 */
import { capEdges, holeShift, openRing, polygonsOf, unwrapRing, type Position, type RegionGeometry } from "./geo.ts";

export type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Adds one already-unwrapped open ring (once per offset) to the current path. `shift` moves it that many degrees east first. */
export function traceRing(ctx: Ctx, ring: Position[], x: (lon: number) => number, y: (lat: number) => number, offsets: number[] = [0], shift = 0): void {
  if (ring.length < 2) return;
  for (const off of offsets) {
    ctx.moveTo(x(ring[0][0] + shift + off), y(ring[0][1]));
    for (let i = 1; i < ring.length; i++) ctx.lineTo(x(ring[i][0] + shift + off), y(ring[i][1]));
    ctx.closePath();
  }
}

/** traceRing for stroking an outline: a polar cap's seam and pole edge (see capPole in geo.ts) are left out. */
export function traceRingOutline(ctx: Ctx, ring: Position[], x: (lon: number) => number, y: (lat: number) => number, offsets: number[] = [0]): void {
  const { cap } = unwrappedRing(ring);
  if (cap) traceRingEdges(ctx, ring, cap, x, y, offsets, 0);
  else traceRing(ctx, ring, x, y, offsets);
}

/* ── Unwrapped rings and culling ── */

/** [x0, y0, x1, y1], in degrees or in canvas units. */
export type Box = [number, number, number, number];

/**
 * Each ring unwrapped, with its bounds, worked out once per ring array. Rings must not be edited in place once
 * painted: the editor and the viewers always make new arrays.
 */
const unwrapped = new WeakMap<Position[], { ring: Position[]; box: Box; cap: Set<number> | null }>();

/** `cap`: a polar cap's seam and pole edges (see capPole in geo.ts), which outlines leave out. */
function unwrappedRing(ring: Position[]): { ring: Position[]; box: Box; cap: Set<number> | null } {
  let out = unwrapped.get(ring);
  if (!out) {
    const u = unwrapRing(ring);
    const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [lon, lat] of u) {
      box[0] = Math.min(box[0], lon);
      box[1] = Math.min(box[1], lat);
      box[2] = Math.max(box[2], lon);
      box[3] = Math.max(box[3], lat);
    }
    const edges = capEdges(openRing(u));
    const cap = edges ? new Set(edges.flatMap((c, i) => (c ? [i] : []))) : null;
    unwrapped.set(ring, (out = { ring: u, box, cap }));
  }
  return out;
}

/** A polygon's rings unwrapped, each hole with the whole turns that put it in its outer ring's copy of the world, and their joint bounds. */
function unwrappedPoly(rings: Position[][]): { rings: { ring: Position[]; shift: number; cap: Set<number> | null }[]; box: Box } {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  let outer: Position[] = [];
  const out = rings.map((r, i) => {
    const u = unwrappedRing(r);
    if (i === 0) outer = u.ring;
    const shift = i > 0 && u.ring.length ? holeShift(outer, u.ring[0][0]) : 0;
    box[0] = Math.min(box[0], u.box[0] + shift);
    box[1] = Math.min(box[1], u.box[1]);
    box[2] = Math.max(box[2], u.box[2] + shift);
    box[3] = Math.max(box[3], u.box[3]);
    return { ring: u.ring, shift, cap: u.cap };
  });
  return { rings: out, box };
}

/** Space left around a shape's bounds (canvas units, on top of its stroke) so culling never touches an antialiased pixel. */
const CULL_PAD = 4;

/** The canvas being painted, in the units of `x(lon)` and `y(lat)`: w × h with its top left corner at (x, y), which is 0, 0 unless it is cut out of a larger picture. */
export interface Area {
  w: number;
  h: number;
  x?: number;
  y?: number;
}

/** What a paint can show: the canvas area and the margin to keep around shapes (both in canvas units). */
export interface View {
  canvas: Box;
  pad: number;
}

export const viewOf = ({ w, h, x = 0, y = 0 }: Area, lineWidth: number): View => {
  const pad = lineWidth * 2 + CULL_PAD;
  return { canvas: [x - pad, y - pad, x + w + pad, y + h + pad], pad };
};

// Written so that a NaN never counts as "apart": nothing is culled that can't be measured.
export const meets = (a: Box, b: Box): boolean => !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]);

/** The canvas bounds (with the view's margin) of a copy of a polygon `off` degrees east. */
function copyBox(box: Box, off: number, x: (lon: number) => number, y: (lat: number) => number, pad: number): Box {
  const xa = x(box[0] + off);
  const xb = x(box[2] + off);
  const ya = y(box[1]);
  const yb = y(box[3]);
  return [Math.min(xa, xb) - pad, Math.min(ya, yb) - pad, Math.max(xa, xb) + pad, Math.max(ya, yb) + pad];
}

/** A polygon's bounds in unwrapped degrees: one across the antimeridian passes ±180. */
export const polyBounds = (rings: Position[][]): Box => unwrappedPoly(rings).box;

/** The canvas bounds of every copy of a polygon that reaches the canvas (none: it can't be seen). */
export function polyBoxes(rings: Position[][], x: (lon: number) => number, y: (lat: number) => number, offsets: number[], view: View): Box[] {
  const { box } = unwrappedPoly(rings);
  return offsets.map((off) => copyBox(box, off, x, y, view.pad)).filter((b) => meets(b, view.canvas));
}

/** Where all of `sets` (each a union of boxes) can overlap on the canvas, as boxes; empty: nowhere. */
export function intersectBoxes(sets: Box[][], canvas: Box): Box[] {
  let out: Box[] = [canvas];
  for (const set of sets) {
    const next: Box[] = [];
    for (const a of out)
      for (const b of set)
        if (meets(a, b)) next.push([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]);
    out = next;
    if (!out.length) break;
  }
  return out;
}

/** One rectangle around some boxes (at least one), filled once so translucent paint isn't doubled. */
export function fillBoxes(ctx: Ctx, boxes: Box[]): void {
  const x0 = Math.min(...boxes.map((b) => b[0]));
  const y0 = Math.min(...boxes.map((b) => b[1]));
  const x1 = Math.max(...boxes.map((b) => b[2]));
  const y1 = Math.max(...boxes.map((b) => b[3]));
  ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
}

/**
 * Adds every ring of `g` to the current path. `x(lon)` and `y(lat)` map unwrapped coordinates to canvas
 * pixels; each ring is drawn once per entry in `offsets` (in degrees of longitude, e.g. [-360, 0, 360]),
 * so shapes that cross the antimeridian show on both sides of a wrapping map.
 */
export function traceGeometry(
  ctx: Ctx,
  g: RegionGeometry,
  x: (lon: number) => number,
  y: (lat: number) => number,
  offsets: number[] = [0],
): void {
  // Holes go in their outer ring's copy of the world (see tracePoly), or one across the antimeridian is drawn a world away.
  for (const poly of polygonsOf(g)) tracePoly(ctx, poly, x, y, offsets);
}

/**
 * traceGeometry for stroking a region's outline: a polar cap's seam and pole edge (see capPole in geo.ts) are left
 * out, as they aren't borders. Fill and clip with traceGeometry.
 */
export function traceOutline(
  ctx: Ctx,
  g: RegionGeometry,
  x: (lon: number) => number,
  y: (lat: number) => number,
  offsets: number[] = [0],
): void {
  for (const poly of polygonsOf(g)) tracePoly(ctx, poly, x, y, offsets, undefined, undefined, true);
}

/** traceGeometry (or traceOutline, with `outline`) leaving out the copies of polygons that can't be seen. */
export function traceVisible(ctx: Ctx, g: RegionGeometry, x: (lon: number) => number, y: (lat: number) => number, offsets: number[], view: View, outline = false): void {
  for (const poly of polygonsOf(g)) tracePoly(ctx, poly, x, y, offsets, view, undefined, outline);
}

/**
 * Adds a polygon's rings to the current path, once per offset; with a `view`, only the copies that can be seen in it.
 * `hide`: per ring, edges to leave out; `outline`: also leave out a polar cap's seam and pole edge (for strokes).
 */
export function tracePoly(ctx: Ctx, rings: Position[][], x: (lon: number) => number, y: (lat: number) => number, offsets: number[], view?: View, hide?: Set<number>[], outline = false): void {
  // Holes in the outer ring's copy, so a clip or fill with evenodd cuts them out at every offset.
  const poly = unwrappedPoly(rings);
  // A copy wholly off the canvas changes no pixel on it (outside a closed ring the winding is zero).
  const offs = view ? offsets.filter((off) => meets(copyBox(poly.box, off, x, y, view.pad), view.canvas)) : offsets;
  if (!offs.length) return;
  poly.rings.forEach(({ ring, shift, cap }, i) => {
    let skip = hide?.[i];
    if (outline && cap) skip = skip?.size ? new Set([...skip, ...cap]) : cap;
    if (skip?.size) traceRingEdges(ctx, ring, skip, x, y, offs, shift);
    else traceRing(ctx, ring, x, y, offs, shift);
  });
}

/** Like traceRing for an outline, leaving out the edges in `skip` (edge i runs from vertex i to i + 1). */
function traceRingEdges(ctx: Ctx, ring: Position[], skip: Set<number>, x: (lon: number) => number, y: (lat: number) => number, offsets: number[], shift: number): void {
  // The ring may be closed (last position repeats the first): edges are over the open ring.
  const closed = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1];
  const n = closed ? ring.length - 1 : ring.length;
  if (n < 2) return;
  for (const off of offsets) {
    let pen = false;
    for (let i = 0; i < n; i++) {
      if (skip.has(i)) {
        pen = false;
        continue;
      }
      const a = ring[i];
      const b = i + 1 < ring.length ? ring[i + 1] : ring[0];
      if (!pen) ctx.moveTo(x(a[0] + shift + off), y(a[1]));
      ctx.lineTo(x(b[0] + shift + off), y(b[1]));
      pen = true;
    }
  }
}
