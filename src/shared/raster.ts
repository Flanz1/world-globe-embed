/**
 * Draws a region onto a 2D canvas. Used for the globe overlay texture, the flat embed, and the admin
 * page's thumbnails and editor, so they all trace the same shape the same way.
 */
import { traceLine } from "./borders.ts";
import type { Position, RegionGeometry } from "./geo.ts";
import type { BasemapStyle, FillBlend } from "./region.ts";
import { fillBoxes, intersectBoxes, meets, polyBoxes, tracePoly, traceVisible, viewOf, type Area, type Box, type Ctx, type View } from "./raster-trace.ts";

export { traceGeometry, traceOutline, traceRing, traceRingOutline } from "./raster-trace.ts";

/** Canvas 2D filter string for flat basemap style and brightness. */
export function basemapFilter(style: BasemapStyle = "default", brightness = 1, blend: FillBlend = "wash"): string {
  const b0 = Number.isFinite(brightness) ? Math.min(1.6, Math.max(0.4, brightness)) : 1;
  // Recalibrate multiply slightly brighter so terrain shadows don't crush faction colours.
  const b = blend === "multiply" ? Math.min(1.6, Math.round(b0 * 1.14 * 100) / 100) : Math.round(b0 * 100) / 100;
  const parts: string[] = [];
  if (style === "grayscale") parts.push("grayscale(1)");
  else if (style === "muted") parts.push("saturate(0.35)");
  if (b !== 1) parts.push(`brightness(${b})`);
  return parts.length ? parts.join(" ") : "none";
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
  /** How fills blend onto the canvas (flat views & editor): wash (default), tint, or multiply. */
  fillBlend?: FillBlend;
}

/** Dim (optional), fill and outline a region. The canvas transform and size are the caller's. */
export function paintRegion(
  ctx: Ctx,
  g: RegionGeometry,
  x: (lon: number) => number,
  y: (lat: number) => number,
  offsets: number[],
  s: RegionStyle,
  area: Area,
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
  area: Area,
): void {
  const view = viewOf(area, s.lineWidth);
  ctx.save();
  if (s.dim) {
    ctx.fillStyle = "rgba(0,0,0,0.5)";
    ctx.beginPath();
    ctx.rect(area.x ?? 0, area.y ?? 0, area.w, area.h);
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
      fillWithBlend(ctx, l.color, Math.max(0, Math.min(1, s.fillOpacity)), s.fillBlend, () => ctx.fill("evenodd"));
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.strokeStyle = l.color;
    insetStroke(ctx, s.lineWidth, outline, trace);
  }
  ctx.restore();
}

/** Paints a territory fill using the requested blend mode (wash / tint / multiply), then resets composite state. */
function fillWithBlend(ctx: Ctx, style: string | CanvasPattern, alpha: number, blend: FillBlend | undefined, doFill: () => void): void {
  if (alpha <= 0) return;
  ctx.fillStyle = style;
  if (blend === "multiply") {
    ctx.save();
    ctx.globalCompositeOperation = "multiply";
    ctx.globalAlpha = Math.min(1, alpha * 1.15);
    doFill();
    ctx.restore();
    return;
  }
  if (blend === "tint") {
    // Hue/chroma tint preserves dark mountain & river linework while a soft wash keeps light areas clearly tinted.
    ctx.save();
    ctx.globalCompositeOperation = "color";
    ctx.globalAlpha = Math.min(1, alpha * 1.35);
    doFill();
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = alpha * 0.52;
    doFill();
    ctx.restore();
    return;
  }
  ctx.globalAlpha = alpha;
  doFill();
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

/** One part as the painter needs it: its polygon (outer ring then holes), colour, optional stripe colour, and whether it's an occupied area. */
export interface PaintPart {
  rings: Position[][];
  color: string;
  /** Optional second colour for a dual-colour diagonal stripe legend swatch. */
  stripeColor?: string;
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
  /** National, internal same-colour polity, and province borders, as open polylines. */
  borders?: { national: Position[][]; provincial: Position[][]; internal?: Position[][] };
}

/** National borders: dark ink over a light parchment casing; internal polity borders: crisp thin dark ink; provincial: fine ink dashes. Widths and lengths in line widths. */
export const BORDER_INK = "rgba(20,14,10,0.95)";
export const BORDER_CASING = "rgba(243,230,200,0.85)";
export const INTERNAL_INK = "rgba(20,14,10,0.72)";
export const NATIONAL_W = 1;
export const INTERNAL_W = 0.72;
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
 * Clips to outside each of the parts in `front` (the layers above one part), so it shows only where they don't cover it.
 * `target` is where the painting that follows can land: a part that doesn't reach it would clip nothing away.
 */
function clipOutside(ctx: Ctx, spec: PaintSpec, front: readonly number[], x: (lon: number) => number, y: (lat: number) => number, offsets: number[], area: Area, view: View, target: Box[]): void {
  for (const j of front) {
    const q = spec.parts[j];
    if (!q) continue;
    if (!polyBoxes(q.rings, x, y, offsets, view).some((b) => target.some((t) => meets(b, t)))) continue;
    ctx.beginPath();
    // A rectangle well past the canvas, plus the part: with evenodd that's everywhere but the part (its holes included).
    ctx.rect((area.x ?? 0) - area.w * 2, (area.y ?? 0) - area.h * 2, area.w * 5, area.h * 5);
    tracePoly(ctx, q.rings, x, y, offsets, view);
    ctx.clip("evenodd");
  }
}

/** Draws the borders (see PaintSpec.borders) at line width `lw`. Province borders show only inside the parts (where a part is on top). */
function paintBorders(ctx: Ctx, spec: PaintSpec, x: (lon: number) => number, y: (lat: number) => number, offsets: number[], lw: number, area: Area): void {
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
  if (b.internal?.length) {
    ctx.beginPath();
    for (const l of b.internal) traceLine(ctx, l, x, y, offsets);
    ctx.lineWidth = INTERNAL_W * lw;
    ctx.strokeStyle = INTERNAL_INK;
    ctx.stroke();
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
  area: Area,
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
      ctx.fillRect(area.x ?? 0, area.y ?? 0, area.w, area.h);
      ctx.restore();
    } else {
      ctx.beginPath();
      ctx.rect(area.x ?? 0, area.y ?? 0, area.w, area.h);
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
    const out = (spec.overlaps[i] ?? []).filter((j) => j > i || spec.parts[j]?.color !== p.color || spec.parts[j]?.stripeColor !== p.stripeColor);
    ctx.save();
    outside(out, boxes[i]);
    ctx.beginPath();
    trace(p);
    if (p.stripeColor) {
      const pat = stripePattern(ctx, [p.color, p.stripeColor], Math.max(2, Math.round(lw * STRIPE_W)));
      if (pat) {
        ctx.clip("evenodd");
        fillWithBlend(ctx, pat, Math.max(fo, STRIPE_ALPHA), s.fillBlend, () => fillBoxes(ctx, intersectBoxes([boxes[i]], view.canvas)));
      }
    } else {
      fillWithBlend(ctx, p.color, fo, s.fillBlend, () => ctx.fill("evenodd"));
    }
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
    fillWithBlend(ctx, pat, Math.max(fo, STRIPE_ALPHA), s.fillBlend, () => fillBoxes(ctx, intersectBoxes([boxes[i]], view.canvas)));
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
    fillWithBlend(ctx, pat, Math.max(fo, STRIPE_ALPHA), s.fillBlend, () => fillBoxes(ctx, inside));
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
  area: Area,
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
