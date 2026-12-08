/**
 * Draws a region onto a 2D canvas. Used for the globe overlay texture, the flat embed, and the admin
 * page's thumbnails and editor, so they all trace the same shape the same way.
 */
import { traceLine } from "./borders.ts";
import { capEdges, holeShift, openRing, polygonsOf, unwrapRing, type Position, type RegionGeometry } from "./geo.ts";

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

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
type Box = [number, number, number, number];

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

/** What a paint can show: the canvas area and the margin to keep around shapes (both in canvas units). */
interface View {
  canvas: Box;
  pad: number;
}

const viewOf = (area: { w: number; h: number }, lineWidth: number): View => {
  const pad = lineWidth * 2 + CULL_PAD;
  return { canvas: [-pad, -pad, area.w + pad, area.h + pad], pad };
};

// Written so that a NaN never counts as "apart": nothing is culled that can't be measured.
const meets = (a: Box, b: Box): boolean => !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]);

/** The canvas bounds (with the view's margin) of a copy of a polygon `off` degrees east. */
function copyBox(box: Box, off: number, x: (lon: number) => number, y: (lat: number) => number, pad: number): Box {
  const xa = x(box[0] + off);
  const xb = x(box[2] + off);
  const ya = y(box[1]);
  const yb = y(box[3]);
  return [Math.min(xa, xb) - pad, Math.min(ya, yb) - pad, Math.max(xa, xb) + pad, Math.max(ya, yb) + pad];
}

/** The canvas bounds of every copy of a polygon that reaches the canvas (none: it can't be seen). */
function polyBoxes(rings: Position[][], x: (lon: number) => number, y: (lat: number) => number, offsets: number[], view: View): Box[] {
  const { box } = unwrappedPoly(rings);
  return offsets.map((off) => copyBox(box, off, x, y, view.pad)).filter((b) => meets(b, view.canvas));
}

/** Where all of `sets` (each a union of boxes) can overlap on the canvas, as boxes; empty: nowhere. */
function intersectBoxes(sets: Box[][], canvas: Box): Box[] {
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
function fillBoxes(ctx: Ctx, boxes: Box[]): void {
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
function traceVisible(ctx: Ctx, g: RegionGeometry, x: (lon: number) => number, y: (lat: number) => number, offsets: number[], view: View, outline = false): void {
  for (const poly of polygonsOf(g)) tracePoly(ctx, poly, x, y, offsets, view, undefined, outline);
}

export interface RegionStyle {
  color: string;
  fillOpacity: number;
  /** Border width in canvas pixels. */
  lineWidth: number;
  /** Dim everything outside the region. */
  dim?: boolean;
  /** Draw only the borders: no fill, no contested stripes (a region under the layers shown over it). */
  noFill?: boolean;
}

/** Dim (optional), fill and outline a region. The canvas transform and size are the caller's. */
export function paintRegion(
  ctx: Ctx,
  g: RegionGeometry,
  x: (lon: number) => number,
  y: (lat: number) => number,
  offsets: number[],
  s: RegionStyle,
  area: { w: number; h: number },
): void {
  paintLayers(ctx, [{ color: s.color, geometry: g }], x, y, offsets, s, area);
}

/**
 * Like paintRegion, for a region whose parts have different colours (see regionLayers): the dim
 * covers everything outside all of them, then each layer is filled and outlined in its own colour.
 */
export function paintLayers(
  ctx: Ctx,
  layers: { color: string; geometry: RegionGeometry }[],
  x: (lon: number) => number,
  y: (lat: number) => number,
  offsets: number[],
  s: Omit<RegionStyle, "color">,
  area: { w: number; h: number },
): void {
  const view = viewOf(area, s.lineWidth);
  ctx.save();
  if (s.dim) {
    ctx.fillStyle = "rgba(0,0,0,0.5)";
    ctx.beginPath();
    ctx.rect(0, 0, area.w, area.h);
    for (const l of layers) traceVisible(ctx, l.geometry, x, y, offsets, view);
    ctx.fill("evenodd");
  }
  ctx.lineJoin = "round";
  ctx.lineWidth = s.lineWidth;
  for (const l of layers) {
    const trace = () => traceVisible(ctx, l.geometry, x, y, offsets, view);
    const outline = () => traceVisible(ctx, l.geometry, x, y, offsets, view, true);
    if (!s.noFill) {
      ctx.beginPath();
      trace();
      ctx.globalAlpha = Math.max(0, Math.min(1, s.fillOpacity));
      ctx.fillStyle = l.color;
      ctx.fill("evenodd");
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = l.color;
    insetStroke(ctx, s.lineWidth, outline, trace);
  }
  ctx.restore();
}

/**
 * Strokes an outline that sits just inside the shape: double width, clipped to the shape's own interior.
 * Where two parts touch, each keeps its own line beside the other's instead of one covering the other.
 * `trace` draws the lines to stroke, `interior` the closed shape to clip to (the same unless edges are left out).
 */
function insetStroke(ctx: Ctx, lw: number, trace: () => void, interior: () => void = trace): void {
  ctx.save();
  ctx.beginPath();
  interior();
  ctx.clip("evenodd");
  ctx.beginPath();
  trace();
  ctx.lineWidth = lw * 2;
  ctx.stroke();
  ctx.restore();
}

/* ── Layered parts ── */

/** One part as the painter needs it: its polygon (outer ring then holes), colour, and whether it's an occupied area (it leaves the borders under it as they are). */
export interface PaintPart {
  rings: Position[][];
  color: string;
  occupied?: boolean;
  /** Per ring: edges shared with another part, left out of this part's coloured outline (see borders.ts). */
  hide?: Set<number>[];
}

/**
 * Everything needed to draw a region. `plain` regions (no overlapping parts, no shared or province
 * borders) are drawn by paintLayers from `layers`, exactly as before; the rest part by part, in order.
 */
export interface PaintSpec {
  plain: boolean;
  layers: { color: string; geometry: RegionGeometry }[];
  parts: PaintPart[];
  /** Per part: the later parts that overlap it (province borders are drawn once, in the topmost part). */
  front: number[][];
  /** Per part: every part that overlaps it. */
  overlaps: number[][];
  /**
   * Contested land: each area covered by exactly `parts` (overlapping each other, of two or more colours),
   * which `outside` (the other parts overlapping them) don't cover. Filled with equal stripes of `colors`,
   * and the parts' borders through it dashed in those colours, except that an occupied area leaves the
   * borders of the parts under it as they are (see paintSpec).
   */
  cells: { parts: number[]; colors: string[]; outside: number[] }[];
  /** National borders (lines parts of different legend colours share) and province borders (lines drawn inside the region), as open polylines. */
  borders?: { national: Position[][]; provincial: Position[][] };
}

/** National borders: dark ink over a light parchment casing; provincial: fine ink dashes, thinner than the outline and longer than their gaps. Widths and lengths in line widths. */
export const BORDER_INK = "rgba(20,14,10,0.95)";
export const BORDER_CASING = "rgba(243,230,200,0.85)";
export const NATIONAL_W = 1;
export const CASING_W = 1.8;
export const PROVINCIAL_W = 0.6;
export const PROVINCIAL_DASH = 5;
export const PROVINCIAL_GAP = 2.5;

/** Contested stripes: their opacity, and their width in line widths (every colour's stripe is the same width). */
const STRIPE_ALPHA = 0.5;
const STRIPE_W = 2.5;
/** Contested borders: each colour's dash, in line widths. */
const CONTESTED_DASH = 4;

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
const patterns = new WeakMap<object, Map<string, CanvasPattern | null>>();

/**
 * Diagonal stripes cycling through `colors` ("" for a transparent stripe), each `w` px wide (along x) and
 * `colors` repeated over and over; cached per canvas.
 */
function stripePattern(ctx: Ctx, colors: readonly string[], w: number): CanvasPattern | null {
  const key = `${colors.join(",")}|${w}`;
  let m = patterns.get(ctx.canvas);
  if (!m) patterns.set(ctx.canvas, (m = new Map()));
  if (m.has(key)) return m.get(key)!;
  const n = colors.length;
  const s = w * n;
  let tile: AnyCanvas;
  if (typeof OffscreenCanvas !== "undefined") tile = new OffscreenCanvas(s, s);
  else {
    tile = document.createElement("canvas");
    tile.width = tile.height = s;
  }
  const t = tile.getContext("2d") as Ctx | null;
  let pat: CanvasPattern | null = null;
  if (t) {
    // The band where x + y runs from c to c + w, for each colour, over two periods so the tile wraps seamlessly.
    for (let j = 0; j < 2; j++)
      colors.forEach((c, k) => {
        if (!c) return;
        const c0 = j * s + k * w;
        t.beginPath();
        t.moveTo(c0, 0);
        t.lineTo(c0 + w, 0);
        t.lineTo(c0 + w - s, s);
        t.lineTo(c0 - s, s);
        t.closePath();
        t.fillStyle = c;
        t.fill();
      });
    pat = ctx.createPattern(tile as CanvasImageSource, "repeat");
  }
  m.set(key, pat);
  return pat;
}
/** Equal contested stripes of every colour. */
const contestedStripes = (ctx: Ctx, colors: readonly string[], lw: number) => stripePattern(ctx, colors, Math.max(2, Math.round(lw * STRIPE_W)));

/**
 * Adds a polygon's rings to the current path, once per offset; with a `view`, only the copies that can be seen in it.
 * `hide`: per ring, edges to leave out; `outline`: also leave out a polar cap's seam and pole edge (for strokes).
 */
function tracePoly(ctx: Ctx, rings: Position[][], x: (lon: number) => number, y: (lat: number) => number, offsets: number[], view?: View, hide?: Set<number>[], outline = false): void {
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

/**
 * Clips to outside each of the parts in `front` (the layers above one part), so it shows only where they don't cover it.
 * `target` is where the painting that follows can land: a part that doesn't reach it would clip nothing away.
 */
function clipOutside(ctx: Ctx, spec: PaintSpec, front: readonly number[], x: (lon: number) => number, y: (lat: number) => number, offsets: number[], area: { w: number; h: number }, view: View, target: Box[]): void {
  for (const j of front) {
    const q = spec.parts[j];
    if (!q) continue;
    if (!polyBoxes(q.rings, x, y, offsets, view).some((b) => target.some((t) => meets(b, t)))) continue;
    ctx.beginPath();
    // A rectangle well past the canvas, plus the part: with evenodd that's everywhere but the part (its holes included).
    ctx.rect(-area.w * 2, -area.h * 2, area.w * 5, area.h * 5);
    tracePoly(ctx, q.rings, x, y, offsets, view);
    ctx.clip("evenodd");
  }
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

/** Draws the borders (see PaintSpec.borders) at line width `lw`. Province borders show only inside the parts (where a part is on top). */
function paintBorders(ctx: Ctx, spec: PaintSpec, x: (lon: number) => number, y: (lat: number) => number, offsets: number[], lw: number, area: { w: number; h: number }): void {
  const b = spec.borders!;
  const view = viewOf(area, lw);
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  if (b.provincial.length) {
    spec.parts.forEach((p, i) => {
      const boxes = polyBoxes(p.rings, x, y, offsets, view);
      if (!boxes.length) return;
      ctx.save();
      clipOutside(ctx, spec, spec.front[i] ?? [], x, y, offsets, area, view, boxes);
      ctx.beginPath();
      tracePoly(ctx, p.rings, x, y, offsets, view);
      ctx.clip("evenodd");
      ctx.beginPath();
      for (const l of b.provincial) traceLine(ctx, l, x, y, offsets);
      ctx.lineCap = "butt";
      ctx.setLineDash([PROVINCIAL_DASH * lw, PROVINCIAL_GAP * lw]);
      ctx.lineWidth = PROVINCIAL_W * lw;
      ctx.strokeStyle = BORDER_INK;
      ctx.stroke();
      ctx.restore();
    });
  }
  if (b.national.length) {
    ctx.beginPath();
    for (const l of b.national) traceLine(ctx, l, x, y, offsets);
    ctx.lineWidth = CASING_W * lw;
    ctx.strokeStyle = BORDER_CASING;
    ctx.stroke();
    ctx.lineWidth = NATIONAL_W * lw;
    ctx.strokeStyle = BORDER_INK;
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Draws a region from a PaintSpec. Plain regions go through paintLayers unchanged. Otherwise each part is
 * filled and outlined in its colour where no part of another colour overlaps it; contested land (parts of
 * several colours overlapping) gets equal stripes of all of them and borders dashed in all of them;
 * an occupied area does the same, but leaves the borders of the parts under it solid, as they were;
 * then the national and province borders.
 */
export function paintSpec(
  ctx: Ctx,
  spec: PaintSpec,
  x: (lon: number) => number,
  y: (lat: number) => number,
  offsets: number[],
  s: Omit<RegionStyle, "color">,
  area: { w: number; h: number },
): void {
  if (spec.plain) return paintLayers(ctx, spec.layers, x, y, offsets, s, area);
  const lw = s.lineWidth;
  const fo = Math.max(0, Math.min(1, s.fillOpacity));
  const view = viewOf(area, lw);
  // Per part, where its copies land on the canvas: parts that don't are skipped altogether.
  const boxes = spec.parts.map((p) => polyBoxes(p.rings, x, y, offsets, view));
  // Per contested cell, where all its parts' bounds overlap (empty: nothing of it can be seen).
  const cellBoxes = new Map(spec.cells.map((c) => [c, intersectBoxes(c.parts.map((j) => boxes[j]), view.canvas)]));
  const trace = (p: PaintPart) => tracePoly(ctx, p.rings, x, y, offsets, view);
  const outside = (front: readonly number[], target: Box[]) => clipOutside(ctx, spec, front, x, y, offsets, area, view, target);
  ctx.save();
  if (s.dim) {
    ctx.fillStyle = "rgba(0,0,0,0.5)";
    if (spec.overlaps.some((o) => o.length)) {
      // With every part in one evenodd path, two parts that overlap cancel out there and their overlap is dimmed:
      // clip to outside each part in turn instead.
      ctx.save();
      outside(spec.parts.map((_, i) => i), [view.canvas]);
      ctx.fillRect(0, 0, area.w, area.h);
      ctx.restore();
    } else {
      ctx.beginPath();
      ctx.rect(0, 0, area.w, area.h);
      for (const p of spec.parts) trace(p);
      ctx.fill("evenodd");
    }
  }
  ctx.lineJoin = "round";
  ctx.lineWidth = lw;
  const clipCell = (cell: PaintSpec["cells"][number]) => {
    for (const j of cell.parts) {
      ctx.beginPath();
      trace(spec.parts[j]);
      ctx.clip("evenodd");
    }
    outside(cell.outside, cellBoxes.get(cell)!);
  };
  // Fills: each part where no part of another colour overlaps it (and, within one colour, only once).
  if (!s.noFill) spec.parts.forEach((p, i) => {
    if (p.occupied || !boxes[i].length) return; // occupied: hatched below
    const out = (spec.overlaps[i] ?? []).filter((j) => j > i || spec.parts[j]?.color !== p.color);
    ctx.save();
    outside(out, boxes[i]);
    ctx.beginPath();
    trace(p);
    ctx.globalAlpha = fo;
    ctx.fillStyle = p.color;
    ctx.fill("evenodd");
    ctx.restore();
  });
  // An occupied area is hatched in its colour (stripes with gaps) wherever no part of another colour overlaps it;
  // where one does, the contested stripes below take over.
  if (!s.noFill) spec.parts.forEach((p, i) => {
    if (!p.occupied || !boxes[i].length) return;
    const pat = stripePattern(ctx, [p.color, ""], Math.max(2, Math.round(lw * STRIPE_W)));
    if (!pat) return;
    const out = (spec.overlaps[i] ?? []).filter((j) => spec.parts[j]?.color !== p.color);
    ctx.save();
    outside(out, boxes[i]);
    ctx.beginPath();
    trace(p);
    ctx.clip("evenodd");
    ctx.globalAlpha = Math.max(fo, STRIPE_ALPHA);
    ctx.fillStyle = pat;
    // The pattern is anchored to the canvas, not the rectangle: filling just the part's bounds paints the same stripes.
    fillBoxes(ctx, intersectBoxes([boxes[i]], view.canvas));
    ctx.restore();
  });
  // Contested land: equal stripes of every colour there.
  for (const cell of s.noFill ? [] : spec.cells) {
    const inside = cellBoxes.get(cell)!;
    if (!inside.length) continue;
    const pat = contestedStripes(ctx, cell.colors, lw);
    if (!pat) continue;
    ctx.save();
    clipCell(cell);
    ctx.globalAlpha = Math.max(fo, STRIPE_ALPHA);
    ctx.fillStyle = pat;
    fillBoxes(ctx, inside);
    ctx.restore();
  }
  // Borders: a thin solid line in the part's colour, inset so touching parts keep both their lines…
  const outline = (p: PaintPart) => () => tracePoly(ctx, p.rings, x, y, offsets, view, p.hide, true);
  const interior = (p: PaintPart) => () => trace(p);
  // (An occupied area doesn't change the borders under it: they stay solid through it.)
  spec.parts.forEach((p, i) => {
    if (!boxes[i].length) return;
    ctx.save();
    outside((spec.overlaps[i] ?? []).filter((j) => p.occupied || !spec.parts[j]?.occupied), boxes[i]);
    ctx.strokeStyle = p.color;
    insetStroke(ctx, lw, outline(p), interior(p));
    ctx.restore();
  });
  // …and where it runs through contested land, equal dashes of every colour there (each colour starting where the last one stops).
  const dash = CONTESTED_DASH * lw;
  ctx.globalAlpha = 1;
  for (const cell of spec.cells) {
    if (!cellBoxes.get(cell)!.length) continue;
    ctx.save();
    clipCell(cell);
    // A normal part's border is dashed only in the colours of the normal parts here (occupied areas leave it be).
    const normal = [...new Set(cell.parts.filter((i) => !spec.parts[i].occupied).map((i) => spec.parts[i].color))];
    for (const i of cell.parts) {
      const colors = spec.parts[i].occupied ? cell.colors : normal.length >= 2 ? normal : [];
      const n = colors.length;
      colors.forEach((c, k) => {
        ctx.setLineDash([dash, dash * (n - 1)]);
        ctx.lineDashOffset = ((n - k) % n) * dash;
        ctx.strokeStyle = c;
        insetStroke(ctx, lw, outline(spec.parts[i]), interior(spec.parts[i]));
      });
    }
    ctx.restore();
  }
  ctx.setLineDash([]);
  if (spec.borders) paintBorders(ctx, spec, x, y, offsets, lw, area);
  ctx.restore();
}

/** One region's paint spec with its own fill opacity; `clip` cuts it to the given polygons (outer ring first, then holes). */
export interface PaintLayer {
  spec: PaintSpec;
  opacity: number;
  /** Polygons to cut the layer to, wound as normalizeWinding leaves them (outer rings one way, holes the other). */
  clip?: Position[][][];
  /** Borders only (see RegionStyle.noFill). */
  noFill?: boolean;
}

/** Paints stacked regions bottom to top, each as its own map. Dimming (outside the region) is the top layer's. */
export function paintLayerStack(
  ctx: Ctx,
  layers: readonly PaintLayer[],
  x: (lon: number) => number,
  y: (lat: number) => number,
  offsets: number[],
  s: Omit<RegionStyle, "color" | "fillOpacity" | "noFill">,
  area: { w: number; h: number },
): void {
  const view = viewOf(area, s.lineWidth);
  layers.forEach((l, i) => {
    ctx.save();
    if (l.clip) {
      // Nonzero over consistently wound polygons: overlapping clip polygons add up instead of cancelling (as evenodd would), holes still cut out.
      ctx.beginPath();
      for (const poly of l.clip) tracePoly(ctx, poly, x, y, offsets, view);
      ctx.clip("nonzero");
    }
    paintSpec(ctx, l.spec, x, y, offsets, { ...s, fillOpacity: l.opacity, dim: s.dim && i === layers.length - 1, noFill: l.noFill }, area);
    ctx.restore();
  });
}
