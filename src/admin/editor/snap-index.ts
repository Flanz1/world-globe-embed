/** The snap rings' spatial index (snap.ts): a grid of each big ring's edges, so findSnap looks only at the edges near the pointer. */
import type { SnapRing } from "./snap-rings.ts";

/* ── Spatial index: findSnap on a big ring looks only at the edges near the pointer ── */

/** Rings with fewer vertices than this are scanned linearly (an index costs more than it saves). */
const INDEX_MIN = 64;

/**
 * A uniform grid over a ring's bounding box: each cell lists the edges whose own box touches it
 * (CSR layout: `start[c]..start[c+1]` index into `items`). Built once per ring and kept in a WeakMap,
 * so it lives exactly as long as the ring; rings are never mutated (an edit makes new ones).
 */
interface RingGrid {
  nx: number;
  ny: number;
  cw: number;
  ch: number;
  start: Uint32Array;
  items: Uint32Array;
  /** Per-edge "seen in this query" stamps, so an edge in several cells is tested once. */
  stamp: Uint32Array;
  query: number;
}

const grids = new WeakMap<SnapRing, RingGrid | null>();

export function gridOf(ring: SnapRing): RingGrid | null {
  const hit = grids.get(ring);
  if (hit !== undefined) return hit;
  const pts = ring.pts;
  const n = pts.length;
  const [w, s, e, nn] = ring.box;
  // A ring wider than half the world could meet the pointer in two copies at once: keep the plain scan for those.
  if (n < INDEX_MIN || e - w >= 180) {
    grids.set(ring, null);
    return null;
  }
  const edges = ring.open ? n - 1 : n;
  const cells = Math.max(1, Math.ceil(edges / 2));
  const bw = Math.max(e - w, 1e-9);
  const bh = Math.max(nn - s, 1e-9);
  const nx = Math.max(1, Math.min(1024, Math.round(Math.sqrt((cells * bw) / bh))));
  const ny = Math.max(1, Math.min(1024, Math.round(cells / nx)));
  const cw = bw / nx;
  const ch = bh / ny;
  const cx = (x: number) => Math.min(nx - 1, Math.max(0, Math.floor((x - w) / cw)));
  const cy = (y: number) => Math.min(ny - 1, Math.max(0, Math.floor((y - s) / ch)));
  const count = new Uint32Array(nx * ny + 1);
  const spans = new Int32Array(edges * 4);
  for (let i = 0; i < edges; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const x0 = cx(Math.min(a[0], b[0]));
    const x1 = cx(Math.max(a[0], b[0]));
    const y0 = cy(Math.min(a[1], b[1]));
    const y1 = cy(Math.max(a[1], b[1]));
    spans.set([x0, x1, y0, y1], i * 4);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) count[y * nx + x + 1]++;
  }
  for (let c = 0; c < nx * ny; c++) count[c + 1] += count[c];
  const items = new Uint32Array(count[nx * ny]);
  const fill = count.slice(0, nx * ny);
  for (let i = 0; i < edges; i++) {
    const [x0, x1, y0, y1] = [spans[i * 4], spans[i * 4 + 1], spans[i * 4 + 2], spans[i * 4 + 3]];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) items[fill[y * nx + x]++] = i;
  }
  const g: RingGrid = { nx, ny, cw, ch, start: count, items, stamp: new Uint32Array(edges), query: 0 };
  grids.set(ring, g);
  return g;
}

/** The edge numbers of `ring` that may lie within the window (lon/lat bounds in the ring's own copy), each once. */
export function edgesNear(ring: SnapRing, g: RingGrid, x0: number, y0: number, x1: number, y1: number): number[] {
  const [w, s] = ring.box;
  const out: number[] = [];
  const cx0 = Math.max(0, Math.floor((x0 - w) / g.cw));
  const cx1 = Math.min(g.nx - 1, Math.floor((x1 - w) / g.cw));
  const cy0 = Math.max(0, Math.floor((y0 - s) / g.ch));
  const cy1 = Math.min(g.ny - 1, Math.floor((y1 - s) / g.ch));
  if (cx0 > cx1 || cy0 > cy1) return out;
  const q = ++g.query;
  for (let y = cy0; y <= cy1; y++)
    for (let x = cx0; x <= cx1; x++) {
      const c = y * g.nx + x;
      for (let k = g.start[c]; k < g.start[c + 1]; k++) {
        const e = g.items[k];
        if (g.stamp[e] === q) continue;
        g.stamp[e] = q;
        out.push(e);
      }
    }
  return out;
}
