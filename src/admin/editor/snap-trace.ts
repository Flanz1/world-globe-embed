/** Tracing along a border (snap.ts): the path along a ring between two snaps, the shorter way or the other, and following borders from snap to snap. */
import { douglasPeuckerIndices, simplifyRing, type Position } from "../../shared/geo.ts";
import { nearest, type Snap, type SnapRing } from "./snap-rings.ts";

/** A vertex passed by a trace: its position and index on the ring. */
export interface TracePoint {
  pos: Position;
  at: number;
}

/**
 * The ring's vertices strictly between two snapped positions on it, going forward (dir 1, increasing
 * index) or backward (-1). Longitudes follow on from `from.pos`, so the trace stays in that copy.
 */
export function tracePath(ring: readonly Position[], from: { pos: Position; at: number }, to: { at: number }, dir: 1 | -1, open = false): TracePoint[] {
  const n = ring.length;
  if (n < 2) return [];
  const eps = 1e-9;
  const gone = (x: number) => (dir === 1 ? x - from.at : from.at - x);
  // An open line doesn't wrap round: a vertex the other way is out of reach.
  const end = open ? gone(to.at) : ((gone(to.at) % n) + n) % n;
  if (end < eps) return [];
  const out: TracePoint[] = [];
  let prev = from.pos[0];
  // From the first vertex past `from` on to the last one before `to`; `i` runs on past the ring's end, so it only grows (or shrinks).
  for (let i = dir === 1 ? Math.floor(from.at + eps) + 1 : Math.ceil(from.at - eps) - 1; gone(i) < end - eps; i += dir) {
    const at = ((i % n) + n) % n;
    const lon = nearest(ring[at][0], prev);
    out.push({ pos: [lon, ring[at][1]], at });
    prev = lon;
  }
  return out;
}

/** Length of a path in screen-proportional units (latitude scaled by ky). */
function pathLength(pts: Position[], ky: number): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], (pts[i][1] - pts[i - 1][1]) * ky);
  return s;
}

/** The shorter way round the ring between two snaps (by length), or the other way when `flip`. Along an open line there's only one way. */
export function traceBetween(ring: readonly Position[], from: Snap, to: Snap, ky: number, flip = false, open = false): TracePoint[] {
  if (open) return tracePath(ring, from, to, to.at >= from.at ? 1 : -1, true);
  const f = tracePath(ring, from, to, 1);
  const b = tracePath(ring, from, to, -1);
  // Both ways end at the copy of `to` next to where they got to: `to` may have been snapped in another copy of the
  // map (zoomed out), and the hop between copies would otherwise count for one way and not the other.
  const len = (tr: TracePoint[]) => {
    const pts = [from.pos, ...tr.map((q) => q.pos)];
    const end = pts[pts.length - 1];
    return pathLength([...pts, [nearest(to.pos[0], end[0]), to.pos[1]]], ky);
  };
  const lf = len(f);
  const lb = len(b);
  const fwd = lf <= lb;
  return fwd !== flip ? f : b;
}

/** Signed shortest step from index a to b on a ring of n vertices (fractional indices). */
const ringStep = (a: number, b: number, n: number): number => {
  let d = (((b - a) % n) + n) % n;
  if (d > n / 2) d -= n;
  return d;
};

/**
 * A freehand sketch with the stretches drawn along a border replaced by that border's own vertices, so
 * a part drawn against a neighbour shares its border exactly. A stretch counts when at least `minRun`
 * consecutive sketch points snap to the same ring; shorter ones (a stroke just crossing a border) stay
 * as drawn. Everything not on a border is simplified with Douglas–Peucker at `tol` (degrees of
 * longitude, latitude scaled by ky). `closed`: the sketch is a ring (else an open line).
 */
export function followBorders(
  sketch: readonly Position[],
  snapAt: (p: Position) => Snap | null,
  rings: readonly SnapRing[],
  ky: number,
  tol: number,
  closed: boolean,
  minRun = 3,
): { pts: Position[]; followed: number } {
  const snaps = sketch.map((p) => snapAt(p));
  const out: { pos: Position; keep: boolean }[] = [];
  let followed = 0;
  let i = 0;
  while (i < sketch.length) {
    const s = snaps[i];
    let j = i + 1;
    if (s) while (j < sketch.length && snaps[j]?.ring === s.ring) j++;
    if (!s || j - i < minRun) {
      for (let q = i; q < j; q++) out.push({ pos: sketch[q], keep: false });
      i = j;
      continue;
    }
    // A run along ring s.ring: which way round did the pen go?
    const ring = rings[s.ring].pts;
    const open = rings[s.ring].open;
    let sum = 0;
    for (let q = i + 1; q < j; q++) sum += open ? snaps[q]!.at - snaps[q - 1]!.at : ringStep(snaps[q - 1]!.at, snaps[q]!.at, ring.length);
    let last = snaps[j - 1]!;
    const dir = open ? (last.at >= s.at ? 1 : -1) : sum >= 0 ? 1 : -1;
    // The pen went right round the ring (back to or past where it started): follow it once round, back to the start,
    // instead of the short way from start to end (nothing, when the run ends where it began).
    if (!open && Math.abs(sum) - (((dir * (last.at - s.at)) % ring.length) + ring.length) % ring.length > ring.length / 2) last = { ...s, at: s.at - dir * 1e-6 };
    out.push({ pos: s.pos, keep: true });
    let prev = s.pos[0];
    for (const t of tracePath(ring, s, last, dir, open)) {
      const pos: Position = [nearest(t.pos[0], prev), t.pos[1]];
      out.push({ pos, keep: true });
      prev = pos[0];
    }
    if (last.at !== s.at) out.push({ pos: [nearest(last.pos[0], prev), last.pos[1]], keep: true });
    followed++;
    i = j;
  }
  // Simplify only the hand-drawn stretches: between kept points (and the ends of an open line).
  const n = out.length;
  const keep = new Uint8Array(n);
  out.forEach((q, k) => (keep[k] = q.keep ? 1 : 0));
  const scaled = out.map((q) => [q.pos[0], q.pos[1] * ky] as Position);
  const anchors = [...keep.keys()].filter((k) => keep[k]);
  if (!anchors.length) {
    // Nothing followed: plain simplification, as the freehand tool always did.
    if (!closed) return { pts: douglasPeuckerIndices(scaled, tol).map((k) => out[k].pos), followed };
    return { pts: simplifyRing(scaled, tol).map(([x, y]) => [x, y / ky] as Position), followed };
  }
  if (!closed) {
    keep[0] = keep[n - 1] = 1;
    if (anchors[0] !== 0) anchors.unshift(0);
    if (anchors[anchors.length - 1] !== n - 1) anchors.push(n - 1);
  }
  const stretches: [number, number][] = [];
  for (let a = 1; a < anchors.length; a++) stretches.push([anchors[a - 1], anchors[a]]);
  if (closed) stretches.push([anchors[anchors.length - 1], anchors[0] + n]); // round past the end
  for (const [s, e] of stretches) {
    if (e - s < 2) continue;
    const seg = Array.from({ length: e - s + 1 }, (_, q) => scaled[(s + q) % n]);
    for (const q of douglasPeuckerIndices(seg, tol)) keep[(s + q) % n] = 1;
  }
  const pts: Position[] = [];
  for (let k = 0; k < n; k++) {
    if (!keep[k]) continue;
    const p = out[k].pos;
    const prev = pts[pts.length - 1];
    if (prev && Math.abs(prev[0] - p[0]) < 1e-12 && Math.abs(prev[1] - p[1]) < 1e-12) continue;
    pts.push(p);
  }
  if (closed && pts.length > 1) {
    const a = pts[0];
    const z = pts[pts.length - 1];
    if (Math.abs(a[0] - z[0]) < 1e-12 && Math.abs(a[1] - z[1]) < 1e-12) pts.pop();
  }
  return { pts, followed };
}
