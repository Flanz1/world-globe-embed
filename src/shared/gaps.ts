/**
 * Gaps and slivers between neighbouring regions: places where regions that are meant to share a border don't
 * quite meet. A **gap** is a small or thin strip of unclaimed land between regions; a **sliver** is a small or
 * thin overlap of two different regions. Pure (no DOM), used by the health check (health.ts) and so by the
 * admin Health tab and `npm run health`.
 *
 * Only regions of one *group* are compared (the caller passes the slot's regions of one top-level folder: a
 * country map and a religion map overlap by design). Coordinates are lon/lat in the map image's frame and
 * wrap at ±180, so a spot across the antimeridian is found like any other.
 *
 * How it works, in short, and why it is quick:
 * 1. Along every border, sample points and find those that lie close to (but not on) another region's border.
 *    Borders the regions share exactly (the usual case, thanks to snapping) are never "close but not on".
 * 2. Only the 1.4° blocks of the map that hold such a point are drawn, at about half a pixel of a 16k-wide
 *    map, with the owner of each cell. Everything else is skipped, so the cost follows the number of near-misses,
 *    not the size of the map.
 * 3. In each block, uncovered cells (gap) and doubly covered cells (overlap) are measured by the length of their
 *    run across, and kept when thin (up to MAX_WIDTH) or, for a gap, small and closed on all sides. A big
 *    overlap, the sea and big unclaimed land have thick cells, so they are never reported.
 *
 * Limits: spots thinner than about MIN_WIDTH (one map pixel) are not seen; they are also too small to see on
 * the map. A strait or inlet narrower than MAX_WIDTH between two regions looks like a gap and is reported.
 */
import { imageToGlobe, lonDelta, polygonsOf, unwrapRing, wrapLon, type GlobeFrame, type Position, type Ring, type RegionGeometry } from "./geo.ts";

/** A region as the finder needs it. */
export interface SpotRegion {
  id: string;
  geometry: RegionGeometry;
}

export type SpotKind = "gap" | "sliver";

export interface Spot {
  kind: SpotKind;
  /** The regions that border (gap) or overlap (sliver) at the spot, the most involved first. At least two. */
  regions: string[];
  /** Centre of the spot, lon/lat in the map image's frame. */
  at: Position;
  /** [west, south, east, north] in the map image's frame; east may exceed 180 across the antimeridian. */
  bounds: [number, number, number, number];
  /** Share of the whole globe (0–1), after the slot's pole padding. */
  area: number;
  /** Approximate width in degrees (area over length). */
  width: number;
}

/** Cell size in degrees: half a pixel of a 16384 px wide map (the world is 32768 cells round). */
export const CELL = 360 / 32768;
/** Spots thicker than this (degrees) are not gaps or slivers: the sea, big unclaimed land, a deliberate overlap. About 14 km on a world of radius 8000 km. */
export const MAX_WIDTH = 0.1;
/** A spot must be at least this wide (degrees) in one place: thinner ones are indistinguishable from drawing noise. */
export const MIN_WIDTH = 2 * CELL;
/** A closed pocket of unclaimed land up to this many cells (about 0.12 square degrees) is a gap whatever its shape. */
export const MAX_POCKET_CELLS = 1000;
/** Smaller spots than this many cells are ignored. */
export const MIN_CELLS = 8;
/** Distance (degrees) within which a border counts as close to another region's border. */
export const NEAR = 0.12;
/** Borders closer than this (degrees) count as the same border: the editor stores 4 decimals. */
const SAME = 2e-5;

const W = 32768;
/** Cells per block side, and the context kept around it. */
const BLOCK = 64;
const MARGIN = 16;
const S = BLOCK + 2 * MARGIN;
const BIG = 65535;
const MAX_W_CELLS = Math.round(MAX_WIDTH / CELL);
const MIN_W_CELLS = 2;
const WEDGE_CELLS = Math.round(MAX_W_CELLS * 0.75);
const DEG = Math.PI / 180;
/** Added to the scanline height so a border that lies exactly on a cell centre is not a coin toss (the same for every polygon). */
const JITTER = CELL * 0.000713;

interface Seg {
  r: number;
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

/** A polygon part ready for filling: edges (lower end first) in one unwrapped frame, and its bounds. */
interface Poly {
  r: number;
  edges: Float64Array;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** Distance from (px, py) to the segment, with px moved to the segment's copy of the world (the one nearest its middle, so a long edge's far end counts too). */
function distToSeg(px: number, py: number, s: Seg): number {
  const mid = (s.ax + s.bx) / 2;
  px = mid + lonDelta(mid, px);
  const dx = s.bx - s.ax;
  const dy = s.by - s.ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - s.ax) * dx + (py - s.ay) * dy) / len2));
  return Math.hypot(px - (s.ax + t * dx), py - (s.ay + t * dy));
}

/** Rings of a polygon part, longitudes continuous along each, holes moved to the outer ring's copy of the world. */
function partRings(poly: readonly Ring[]): Ring[] {
  const rings = poly.map((r) => unwrapRing(r));
  const x0 = rings[0]?.[0]?.[0] ?? 0;
  return rings.map((r, i) => {
    if (i === 0 || !r.length) return r;
    const k = Math.round((x0 - r[0][0]) / 360) * 360;
    return k ? r.map(([x, y]) => [x + k, y] as Position) : r;
  });
}

const blockKey = (bx: number, by: number) => by * 4096 + bx;

/** The spots of one group of regions (see the file comment). `frame` gives the slot's pole padding for the areas. */
export function findSpots(regions: readonly SpotRegion[], frame: GlobeFrame): Spot[] {
  const steps = findSpotsSteps(regions, frame);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/**
 * The same, in small steps: the generator yields after every block it has looked at (about a millisecond each), so a
 * caller on the page's main thread can do a few at a time and let the page breathe. Its return value is the spots.
 */
export function* findSpotsSteps(regions: readonly SpotRegion[], frame: GlobeFrame): Generator<void, Spot[], void> {
  if (regions.length < 2) return [];

  // Parts and borders, in the frame each ring was written in.
  const polys: Poly[] = [];
  const segs: Seg[] = [];
  regions.forEach((reg, r) => {
    for (const part of polygonsOf(reg.geometry)) {
      const rings = partRings(part);
      let x0 = Infinity;
      let x1 = -Infinity;
      let y0 = Infinity;
      let y1 = -Infinity;
      const edges: number[] = [];
      for (const ring of rings) {
        const n = ring.length;
        for (let i = 0; i < n; i++) {
          const [ax, ay] = ring[i];
          const [bx, by] = ring[(i + 1) % n];
          if (ax < x0) x0 = ax;
          if (ax > x1) x1 = ax;
          if (ay < y0) y0 = ay;
          if (ay > y1) y1 = ay;
          if (ax === bx && ay === by) continue;
          segs.push({ r, ax, ay, bx, by });
          if (ay === by) continue;
          if (ay < by) edges.push(ax, ay, bx, by);
          else edges.push(bx, by, ax, ay);
        }
      }
      if (edges.length) polys.push({ r, edges: Float64Array.from(edges), x0, x1, y0, y1 });
    }
  });
  if (!segs.length) return [];

  // Index the borders: a segment is in the cell of every sample along it (every NEAR), a query looks at 3×3 cells.
  const CS = 2 * NEAR;
  const NX = Math.ceil(360 / CS);
  const cx = (x: number) => Math.floor((((x + 180) % 360) + 360) % 360 / CS);
  const cy = (y: number) => Math.floor((y + 90) / CS);
  const cellOf = (x: number, y: number) => cy(y) * NX + cx(x);
  const grid = new Map<number, Seg[]>();
  for (const s of segs) {
    const steps = Math.max(1, Math.ceil(Math.hypot(s.bx - s.ax, s.by - s.ay) / NEAR));
    let last = -1;
    const seen = new Set<number>();
    for (let k = 0; k <= steps; k++) {
      const c = cellOf(s.ax + ((s.bx - s.ax) * k) / steps, s.ay + ((s.by - s.ay) * k) / steps);
      if (c === last || seen.has(c)) continue;
      last = c;
      seen.add(c);
      const list = grid.get(c);
      if (list) list.push(s);
      else grid.set(c, [s]);
    }
  }

  // Blocks that hold a point lying close to, but not on, the border of another region.
  const blocks = new Set<number>();
  const mark = (x: number, y: number) => {
    const bx = Math.floor((((x + 180) % 360) + 360) % 360 / CELL / BLOCK);
    const by = Math.floor((y + 90) / CELL / BLOCK);
    blocks.add(blockKey(bx, by));
  };
  const probe = (r: number, x: number, y: number): boolean => {
    const ci = cx(x);
    const cj = cy(y);
    for (let dj = -1; dj <= 1; dj++)
      for (let di = -1; di <= 1; di++) {
        const list = grid.get((cj + dj) * NX + ((ci + di + NX) % NX));
        if (!list) continue;
        for (const s of list) {
          if (s.r === r) continue;
          const d = distToSeg(x, y, s);
          if (d > SAME && d <= NEAR) return true;
        }
      }
    return false;
  };
  for (const s of segs) {
    const steps = Math.max(1, Math.ceil(Math.hypot(s.bx - s.ax, s.by - s.ay) / (NEAR / 2)));
    for (let k = 0; k <= steps; k++) {
      const x = s.ax + ((s.bx - s.ax) * k) / steps;
      const y = s.ay + ((s.by - s.ay) * k) / steps;
      if (probe(s.r, x, y)) mark(x, y);
    }
  }
  if (!blocks.size) return [];

  const pieces: Piece[] = [];
  const own = new Uint16Array(S * S);
  const two = new Uint16Array(S * S);
  const rows: number[][] = Array.from({ length: S }, () => []);
  for (const key of blocks) {
    const bx = key % 4096;
    const by = Math.floor(key / 4096);
    own.fill(0);
    two.fill(0);
    paint(polys, bx * BLOCK - MARGIN, by * BLOCK - MARGIN, own, two, rows);
    analyse(own, two, bx * BLOCK - MARGIN, by * BLOCK - MARGIN, bx, by, blocks, frame, pieces);
    yield;
  }
  return merge(pieces, regions);
}

/** Fills the window's cells with the polygons' owners (region index + 1; `two` holds a second, different owner). */
function paint(polys: readonly Poly[], wx: number, wy: number, own: Uint16Array, two: Uint16Array, rows: number[][]): void {
  const lon0 = wx * CELL - 180;
  const lon1 = (wx + S) * CELL - 180;
  const lat0 = wy * CELL - 90;
  const lat1 = (wy + S) * CELL - 90;
  for (const p of polys) {
    if (p.y1 < lat0 || p.y0 > lat1) continue;
    for (let k = -2; k <= 2; k++) {
      const sh = k * 360;
      if (p.x1 + sh < lon0 || p.x0 + sh > lon1) continue;
      for (const row of rows) row.length = 0;
      const e = p.edges;
      for (let i = 0; i < e.length; i += 4) {
        const y1 = e[i + 1];
        const y2 = e[i + 3];
        if (y2 < lat0 || y1 > lat1) continue;
        // Rows whose centre line (plus the jitter) lies in [y1, y2).
        const j0 = Math.max(0, Math.ceil((y1 - JITTER + 90) / CELL - 0.5 - wy));
        const j1 = Math.min(S - 1, Math.ceil((y2 - JITTER + 90) / CELL - 0.5 - wy) - 1);
        if (j0 > j1) continue;
        const x1 = e[i] + sh;
        const slope = (e[i + 2] - e[i]) / (y2 - y1);
        for (let j = j0; j <= j1; j++) rows[j].push(x1 + ((wy + j + 0.5) * CELL - 90 + JITTER - y1) * slope);
      }
      const id = p.r + 1;
      for (let j = 0; j < S; j++) {
        const xs = rows[j];
        if (xs.length < 2) continue;
        xs.sort((a, b) => a - b);
        for (let q = 0; q + 1 < xs.length; q += 2) {
          const i0 = Math.max(0, Math.ceil((xs[q] + 180) / CELL - 0.5 - wx));
          const i1 = Math.min(S - 1, Math.ceil((xs[q + 1] + 180) / CELL - 0.5 - wx) - 1);
          for (let i = i0, c = j * S + i0; i <= i1; i++, c++) {
            const o = own[c];
            if (o === 0) own[c] = id;
            else if (o !== id && two[c] === 0) two[c] = id;
          }
        }
      }
    }
  }
}

/** A spot (or part of one cut at a block's edge) before pieces are joined. */
interface Piece {
  kind: SpotKind;
  /** Region indexes with the number of cells they border or overlap in. */
  regions: Map<number, number>;
  cells: number;
  /** Share of the globe. */
  area: number;
  sumX: number;
  sumY: number;
  /** Bounds in global cells (x may be outside 0..W when it wraps). */
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** Labels the 4-connected components of the cells where `mask` is set (label 0 is "none") and returns how many there are. */
function components(mask: Uint8Array, label: Int32Array, stack: Int32Array): number {
  label.fill(0);
  let n = 0;
  for (let c0 = 0; c0 < S * S; c0++) {
    if (!mask[c0] || label[c0]) continue;
    n++;
    let top = 0;
    stack[top++] = c0;
    label[c0] = n;
    while (top) {
      const c = stack[--top];
      const x = c % S;
      if (x > 0 && mask[c - 1] && !label[c - 1]) {
        label[c - 1] = n;
        stack[top++] = c - 1;
      }
      if (x < S - 1 && mask[c + 1] && !label[c + 1]) {
        label[c + 1] = n;
        stack[top++] = c + 1;
      }
      if (c >= S && mask[c - S] && !label[c - S]) {
        label[c - S] = n;
        stack[top++] = c - S;
      }
      if (c < S * (S - 1) && mask[c + S] && !label[c + S]) {
        label[c + S] = n;
        stack[top++] = c + S;
      }
    }
  }
  return n;
}

const cls = new Uint8Array(S * S);
const thick = new Uint16Array(S * S);
const label = new Int32Array(S * S);
const label2 = new Int32Array(S * S);
const stack = new Int32Array(S * S);
const mask = new Uint8Array(S * S);
const fwd = new Uint16Array(S * S);
const bwd = new Uint16Array(S * S);
const horiz = new Uint16Array(S * S);
const rowArea = new Float64Array(S);

/**
 * Thickness of every unclaimed or overlapping cell: the shorter of its run along the row and along the column
 * (within the same kind of cell). A run that reaches the window's edge is unknown and counts as BIG, so the
 * sea, or a big overlap cut by the window, never looks thin.
 */
function thickness(): void {
  for (let j = 0; j < S; j++) {
    const o = j * S;
    fwd[o] = 1;
    for (let i = 1; i < S; i++) fwd[o + i] = cls[o + i] === cls[o + i - 1] ? fwd[o + i - 1] + 1 : 1;
    bwd[o + S - 1] = 1;
    for (let i = S - 2; i >= 0; i--) bwd[o + i] = cls[o + i] === cls[o + i + 1] ? bwd[o + i + 1] + 1 : 1;
    for (let i = 0; i < S; i++) horiz[o + i] = fwd[o + i] === i + 1 || bwd[o + i] === S - i ? BIG : fwd[o + i] + bwd[o + i] - 1;
  }
  for (let c = 0; c < S; c++) fwd[c] = 1;
  for (let c = S; c < S * S; c++) fwd[c] = cls[c] === cls[c - S] ? fwd[c - S] + 1 : 1;
  for (let c = S * (S - 1); c < S * S; c++) bwd[c] = 1;
  for (let c = S * (S - 1) - 1; c >= 0; c--) bwd[c] = cls[c] === cls[c + S] ? bwd[c + S] + 1 : 1;
  for (let c = 0; c < S * S; c++) {
    const j = (c / S) | 0;
    const v = fwd[c] === j + 1 || bwd[c] === S - j ? BIG : fwd[c] + bwd[c] - 1;
    thick[c] = Math.min(horiz[c], v);
  }
}

/**
 * Finds gap and sliver pieces in one painted window. Each piece holds only the cells this block counts: its own, and
 * those of the margin that belong to a block never drawn. The rest of the margin is counted by its own block's window,
 * so a spot that runs across blocks has each cell once when merge() joins its pieces.
 */
function analyse(own: Uint16Array, two: Uint16Array, wx: number, wy: number, bx: number, by: number, processed: ReadonlySet<number>, frame: GlobeFrame, out: Piece[]): void {
  // 0 = covered once, 1 = unclaimed, 2 = overlap of two regions.
  let gaps = 0;
  let overlaps = 0;
  for (let c = 0; c < S * S; c++) {
    const k = own[c] === 0 ? 1 : two[c] ? 2 : 0;
    cls[c] = k;
    if (k === 1) gaps++;
    else if (k === 2) overlaps++;
  }
  if (gaps < MIN_CELLS && overlaps < MIN_CELLS) return;
  thickness();

  const blocksAcross = W / BLOCK;
  // The 3×3 blocks round this one (the margin is narrower than a block): 1 where another block that's drawn counts the cells.
  // Margin cells in a block that's never drawn are counted by each drawn neighbour reaching them: where two or three drawn
  // blocks meet an undrawn one, their MARGIN×MARGIN corners can count a few cells twice. Accepted: it's at most a corner.
  const drawn = new Uint8Array(9);
  for (let j = 0; j < 3; j++)
    for (let i = 0; i < 3; i++) {
      if (i === 1 && j === 1) continue;
      drawn[j * 3 + i] = processed.has(blockKey((((bx + i - 1) % blocksAcross) + blocksAcross) % blocksAcross, by + j - 1)) ? 1 : 0;
    }
  const third = (v: number) => (v < MARGIN ? 0 : v < MARGIN + BLOCK ? 1 : 2);
  const counts = (x: number, y: number): boolean => !drawn[third(y) * 3 + third(x)];
  const n = Math.min(49, Math.max(0, frame.north)) / 100;
  const sth = Math.min(49, Math.max(0, frame.south)) / 100;
  // Share of the globe of one cell in each row of the window (pole padding squeezes the map's height).
  for (let y = 0; y < S; y++) {
    const lat = imageToGlobe([0, (wy + y + 0.5) * CELL - 90], frame)[1];
    rowArea[y] = (CELL * DEG * CELL * DEG * (1 - n - sth) * Math.max(0, Math.cos(lat * DEG))) / (4 * Math.PI);
  }

  // Overlaps: a whole component that is thin (no thick cell), and that crosses the border of both regions.
  if (overlaps >= MIN_CELLS) {
    for (let c = 0; c < S * S; c++) mask[c] = cls[c] === 2 ? 1 : 0;
    const count = components(mask, label, stack);
    collect("sliver", count, label, cls, 2, own, two, wx, wy, counts, out);
  }

  // Unclaimed cells: closed small pockets whole, and the thin cells of everything else.
  if (gaps < MIN_CELLS) return;
  for (let c = 0; c < S * S; c++) mask[c] = cls[c] === 1 ? 1 : 0;
  const count = components(mask, label, stack);
  const size = new Int32Array(count + 1);
  const open = new Uint8Array(count + 1);
  for (let c = 0; c < S * S; c++) {
    const l = label[c];
    if (!l) continue;
    size[l]++;
    const x = c % S;
    const y = (c / S) | 0;
    if (x === 0 || y === 0 || x === S - 1 || y === S - 1) open[l] = 1;
  }
  let any = false;
  for (let c = 0; c < S * S; c++) {
    const l = label[c];
    const on = l && ((!open[l] && size[l] <= MAX_POCKET_CELLS) || thick[c] <= MAX_W_CELLS);
    mask[c] = on ? 1 : 0;
    if (on) any = true;
  }
  if (!any) return;
  const count2 = components(mask, label2, stack);
  // Where a thin stretch of unclaimed land opens into big unclaimed land (a mouth). A pocket has none, a gap between
  // two borders that meet at one end has one, and a strait or river between two shores has two: that is not a gap.
  const through = new Uint8Array(count2 + 1);
  const inGap = (c: number) => cls[c] === 1 && !mask[c];
  const edgeMouth = new Uint8Array(S * S);
  for (let c = 0; c < S * S; c++) {
    if (!mask[c]) continue;
    const x = c % S;
    if ((x > 0 && inGap(c - 1)) || (x < S - 1 && inGap(c + 1)) || (c >= S && inGap(c - S)) || (c < S * (S - 1) && inGap(c + S))) edgeMouth[c] = 1;
  }
  const mouths = components(edgeMouth, label, stack);
  const owner = new Int32Array(mouths + 1);
  const seen = new Uint8Array(count2 + 1);
  for (let c = 0; c < S * S; c++) {
    const m = label[c];
    if (!m || owner[m]) continue;
    owner[m] = label2[c];
    if (seen[label2[c]]++ >= 1) through[label2[c]] = 1;
  }
  // A stretch that is nearly at the width limit where it opens into big unclaimed land is a wedge of the sea (or of
  // land nobody claimed) between two coasts that meet at a point, not a gap between two borders.
  for (let c = 0; c < S * S; c++) if (edgeMouth[c] && thick[c] >= WEDGE_CELLS) through[label2[c]] = 1;
  collect("gap", count2, label2, cls, 1, own, two, wx, wy, counts, out, through);
}

/**
 * Turns the labelled components of one kind of cell into pieces, dropping the ones that are not gaps or slivers. Whether
 * a component is one is decided on all of it in the window; the piece holds only the cells `counts` says this window counts.
 */
function collect(
  kind: SpotKind,
  count: number,
  lab: Int32Array,
  kinds: Uint8Array,
  want: number,
  own: Uint16Array,
  two: Uint16Array,
  wx: number,
  wy: number,
  counts: (x: number, y: number) => boolean,
  out: Piece[],
  skip?: Uint8Array,
): void {
  if (!count) return;
  // First the cheap numbers, to throw most components away before looking at their surroundings.
  const cells = new Int32Array(count + 1);
  const widest = new Uint16Array(count + 1);
  for (let c = 0; c < S * S; c++) {
    const l = lab[c];
    if (!l || kinds[c] !== want) continue;
    cells[l]++;
    if (thick[c] > widest[l]) widest[l] = thick[c];
  }
  // A whole overlap with one thick cell (or one cut off by the window's edge) is a deliberate overlap, not a sliver.
  const ok = new Uint8Array(count + 1);
  let left = 0;
  for (let l = 1; l <= count; l++)
    if (!skip?.[l] && cells[l] >= MIN_CELLS && widest[l] >= MIN_W_CELLS && (kind === "gap" || widest[l] <= MAX_W_CELLS)) {
      ok[l] = 1;
      left++;
    }
  if (!left) return;
  const info = new Map<number, { around: Map<number, number>; pairs: Map<number, number>; cells: number; area: number; sumX: number; sumY: number; x0: number; x1: number; y0: number; y1: number; edge: boolean }>();
  for (let l = 1; l <= count; l++) if (ok[l]) info.set(l, { around: new Map(), pairs: new Map(), cells: 0, area: 0, sumX: 0, sumY: 0, x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, edge: false });
  const wall = (p: { around: Map<number, number> }, c: number, l: number) => {
    if (lab[c] === l && kinds[c] === want) return;
    const o = own[c];
    if (o && !two[c]) p.around.set(o, (p.around.get(o) ?? 0) + 1);
  };
  for (let c = 0; c < S * S; c++) {
    const l = lab[c];
    if (!l || !ok[l] || kinds[c] !== want) continue;
    const p = info.get(l)!;
    const x = c % S;
    const y = (c / S) | 0;
    if (counts(x, y)) {
      p.cells++;
      p.sumX += x + 0.5;
      p.sumY += y + 0.5;
      p.area += rowArea[y];
      if (x + wx < p.x0) p.x0 = x + wx;
      if (x + wx > p.x1) p.x1 = x + wx;
      if (y + wy < p.y0) p.y0 = y + wy;
      if (y + wy > p.y1) p.y1 = y + wy;
    }
    if (x === 0 || y === 0 || x === S - 1 || y === S - 1) p.edge = true;
    if (kind === "sliver") {
      const pair = own[c] * 65536 + two[c];
      p.pairs.set(pair, (p.pairs.get(pair) ?? 0) + 1);
    }
    if (x > 0) wall(p, c - 1, l);
    if (x < S - 1) wall(p, c + 1, l);
    if (y > 0) wall(p, c - S, l);
    if (y < S - 1) wall(p, c + S, l);
  }
  for (const [l, p] of info) {
    // All of it is another drawn block's to count.
    if (!p.cells) continue;
    const piece: Piece = { kind, regions: new Map(), cells: p.cells, area: p.area, sumX: p.sumX, sumY: p.sumY, x0: p.x0, x1: p.x1, y0: p.y0, y1: p.y1 };
    if (kind === "sliver") {
      // The two regions that overlap most; the overlap must reach out of both of them, or one is just inside the other.
      const [pair] = [...p.pairs].sort((a, b) => b[1] - a[1])[0];
      const a = Math.floor(pair / 65536);
      const b = pair % 65536;
      if (!p.edge && !(p.around.has(a) && p.around.has(b))) continue;
      piece.regions.set(a - 1, cells[l]);
      piece.regions.set(b - 1, cells[l]);
    } else {
      const walls = [...p.around].filter(([, n]) => n >= 2);
      if (walls.length < 2) continue;
      for (const [o, n] of walls) piece.regions.set(o - 1, n);
    }
    // From here on the sums are in global cells.
    piece.sumX += wx * p.cells;
    piece.sumY += wy * p.cells;
    out.push(piece);
  }
}

/** Joins the pieces of one spot that were cut at block edges, and turns cells into degrees. */
function merge(pieces: Piece[], regions: readonly SpotRegion[]): Spot[] {
  const parent = pieces.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const near = 2;
  // Cells wrap round the world: compare x modulo W.
  const gapX = (a: Piece, b: Piece) => {
    let best = Infinity;
    for (const k of [-W, 0, W]) best = Math.min(best, Math.max(b.x0 + k - a.x1, a.x0 - (b.x1 + k)));
    return best;
  };
  const order = pieces.map((_, i) => i).sort((i, j) => pieces[i].y0 - pieces[j].y0);
  for (let a = 0; a < order.length; a++) {
    const p = pieces[order[a]];
    for (let b = a + 1; b < order.length; b++) {
      const q = pieces[order[b]];
      if (q.y0 > p.y1 + near) break;
      if (p.kind !== q.kind || gapX(p, q) > near) continue;
      let shared = 0;
      for (const r of p.regions.keys()) if (q.regions.has(r)) shared++;
      if (shared >= 2) parent[find(order[a])] = find(order[b]);
    }
  }
  const groups = new Map<number, Piece[]>();
  pieces.forEach((p, i) => {
    const g = groups.get(find(i));
    if (g) g.push(p);
    else groups.set(find(i), [p]);
  });
  const out: Spot[] = [];
  for (const list of groups.values()) {
    const first = list[0];
    const regionCells = new Map<number, number>();
    let cells = 0;
    let area = 0;
    let sumX = 0;
    let sumY = 0;
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const p of list) {
      // Every piece in the first one's copy of the world.
      const k = Math.round((first.x0 - p.x0) / W) * W;
      cells += p.cells;
      area += p.area;
      sumX += p.sumX + k * p.cells;
      sumY += p.sumY;
      x0 = Math.min(x0, p.x0 + k);
      x1 = Math.max(x1, p.x1 + k);
      y0 = Math.min(y0, p.y0);
      y1 = Math.max(y1, p.y1);
      for (const [r, n] of p.regions) regionCells.set(r, (regionCells.get(r) ?? 0) + n);
    }
    // A corner of a spot whose block's own window didn't take it for one.
    if (cells < MIN_CELLS) continue;
    const west = x0 * CELL - 180;
    const east = (x1 + 1) * CELL - 180;
    const south = y0 * CELL - 90;
    const north = (y1 + 1) * CELL - 90;
    out.push({
      kind: first.kind,
      regions: [...regionCells].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([r]) => regions[r].id),
      at: [wrapLon((sumX / cells) * CELL - 180), (sumY / cells) * CELL - 90],
      bounds: [wrapLon(west), south, wrapLon(west) + (east - west), north],
      area,
      width: (cells * CELL * CELL) / Math.max(east - west, north - south, CELL),
    });
  }
  return out.sort((a, b) => (a.kind === b.kind ? b.area - a.area : a.kind === "gap" ? -1 : 1));
}
