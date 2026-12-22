/**
 * Which part of the globe the region overlay covers, and how it is painted. A region is a few hundredths of a percent
 * of the world, so its overlay is a patch around it instead of a picture of the whole world: a cut out of that same
 * picture, painted with the same coordinates, on the cells of the globe's own mesh so that its facets lie on the
 * globe's. Used on both sides of the paint: globe-overlay.ts (through region-kit.ts) and overlay-worker.ts. No DOM.
 */
import { paintLayerStack, type PaintLayer } from "../shared/raster.ts";
import { polyBounds, type Area, type Box, type Ctx } from "../shared/raster-trace.ts";

/** A box of the globe's mesh: its edges in the map image's frame (degrees; `east` may pass 180), and its cells. */
export interface Patch {
  west: number;
  east: number;
  north: number;
  south: number;
  cols: number;
  rows: number;
}

/** The globe's mesh over the map's band, and the map's shift against it (degrees). */
export interface MeshGrid {
  cols: number;
  rows: number;
  shift: number;
}

/** What a patch's canvas may take up. */
export interface PatchLimits {
  side: number;
  area: number;
}

/**
 * The bounds of everything the layers can paint, as [west, south, east, north] with west in -180..180; null when it goes
 * right round the world, or can't be told. A layer with a `clip` shows only inside it. Nothing to paint: a point.
 */
export function paintedBox(layers: readonly PaintLayer[]): Box | null {
  const spans: [number, number][] = [];
  let south = Infinity;
  let north = -Infinity;
  for (const l of layers)
    for (const rings of l.clip ?? l.spec.parts.map((p) => p.rings)) {
      const [x0, y0, x1, y1] = polyBounds(rings);
      if (x0 === Infinity) continue; // no points
      if (!(x1 - x0 < 360) || !(y1 >= y0)) return null;
      const from = ((((x0 + 180) % 360) + 360) % 360) - 180;
      spans.push([from, from + x1 - x0]);
      south = Math.min(south, y0);
      north = Math.max(north, y1);
    }
  if (!spans.length) return [0, 0, 0, 0];
  // The parts may lie either side of the antimeridian: the box starts after the widest gap between them.
  spans.sort((a, b) => a[0] - b[0]);
  let reach = Math.max(...spans.map((s) => s[1])) - 360;
  let west = 0;
  let gap = 0;
  for (const [from, to] of spans) {
    if (from - reach > gap) {
      gap = from - reach;
      west = from;
    }
    reach = Math.max(reach, to);
  }
  return gap > 0 ? [west, south, west + 360 - gap, north] : null;
}

/**
 * The mesh cells around `box` with `margin` degrees to spare. Null when only the whole band will do: the box goes round
 * the world, or reaches the band's first or last row, where the cells may be the triangles that meet at a pole.
 */
export function patchAround(box: Box | null, grid: MeshGrid, margin: number): Patch | null {
  if (!box) return null;
  const turn = grid.shift / 360;
  const col = (lon: number) => ((lon + 180) / 360 + turn) * grid.cols;
  const row = (lat: number) => ((90 - lat) / 180) * grid.rows;
  const c0 = Math.floor(col(box[0] - margin));
  const c1 = Math.ceil(col(box[2] + margin));
  const r0 = Math.floor(row(box[3] + margin));
  const r1 = Math.ceil(row(box[1] - margin));
  if (!(c1 - c0 < grid.cols) || !(r0 > 0) || !(r1 < grid.rows)) return null;
  return {
    west: (c0 / grid.cols - turn) * 360 - 180,
    east: (c1 / grid.cols - turn) * 360 - 180,
    north: 90 - (r0 / grid.rows) * 180,
    south: 90 - (r1 / grid.rows) * 180,
    cols: c1 - c0,
    rows: r1 - r0,
  };
}

/**
 * The width of the whole-world picture `patch` is cut out of: `want`, or as near as the limits allow, but never under
 * `least`. A whole number of pixels per mesh column, so the cut is too.
 */
export function pictureWidth(patch: Patch, grid: MeshGrid, want: number, least: number, max: PatchLimits): number {
  const u = patch.cols / grid.cols;
  const v = patch.rows / grid.rows / 2;
  const w = Math.min(Math.ceil(want / grid.cols) * grid.cols, max.side / u, max.side / v, Math.sqrt(max.area / (u * v)));
  return Math.max(least, Math.floor(w / grid.cols) * grid.cols);
}

/** Where the canvas of `patch` (null: the whole world) lies in a world picture `W` wide. `fill`: the share of its height the patch takes, from the bottom. */
export function patchArea(patch: Patch | null, W: number): Required<Area> & { fill: number } {
  if (!patch) return { x: 0, y: 0, w: W, h: W / 2, fill: 1 };
  const tall = ((patch.north - patch.south) / 180) * (W / 2);
  // Rows needn't be whole pixels tall: the spare part of one goes above the patch, where nothing is painted.
  const h = Math.ceil(tall - 1e-6);
  return { x: ((patch.west + 180) / 360) * W, y: ((90 - patch.south) / 180) * (W / 2) - h, w: Math.round(((patch.east - patch.west) / 360) * W), h, fill: tall / h };
}

/**
 * Paints the `area` of a world picture `W` wide. Map-image frame → pixels exactly like the map texture's own UVs, and in
 * the whole picture's pixels, so that hatching, which is anchored to them, stays put when the area changes.
 */
export function paintOverlay(ctx: Ctx, layers: readonly PaintLayer[], W: number, area: Required<Area>, s: { lineWidth: number; dim: boolean }): void {
  ctx.save();
  ctx.translate(-area.x, -area.y);
  paintLayerStack(ctx, layers, (lon) => ((lon + 180) / 360) * W, (lat) => ((90 - lat) / 180) * (W / 2), [-360, 0, 360], s, area);
  ctx.restore();
}
