/** Simplification and smoothing for geo.ts (Douglas-Peucker, Chaikin), keeping polar cap edges. Re-exported from geo.ts. */
import type { Position } from "./geo.ts";
import { capEdges } from "./geo-caps.ts";

/* ── Simplification and smoothing (planar, on whatever 2D units the caller passes) ── */

function perpDist(p: Position, a: Position, b: Position): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Douglas–Peucker on an open polyline. Returns the indices to keep (first and last always kept). */
export function douglasPeuckerIndices(pts: Position[], tol: number): number[] {
  const n = pts.length;
  if (n <= 2) return [...Array(n).keys()];
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let best = -1;
    let bestD = tol;
    for (let i = s + 1; i < e; i++) {
      const d = perpDist(pts[i], pts[s], pts[e]);
      if (d > bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([s, best], [best, e]);
    }
  }
  const out: number[] = [];
  keep.forEach((k, i) => k && out.push(i));
  return out;
}

export const douglasPeucker = (pts: Position[], tol: number): Position[] => douglasPeuckerIndices(pts, tol).map((i) => pts[i]);

/**
 * Douglas–Peucker for an open ring (closed shape, no repeated end). Splits at the vertex farthest
 * from the first one so both halves are simplified evenly. Never returns fewer than 3 vertices.
 */
export function simplifyRing(open: Position[], tol: number): Position[] {
  const n = open.length;
  if (n <= 3) return open.slice();
  let far = 1;
  let farD = -1;
  for (let i = 1; i < n; i++) {
    const d = Math.hypot(open[i][0] - open[0][0], open[i][1] - open[0][1]);
    if (d > farD) {
      farD = d;
      far = i;
    }
  }
  const a = douglasPeucker(open.slice(0, far + 1), tol);
  const b = douglasPeucker([...open.slice(far), open[0]], tol);
  const out = [...a, ...b.slice(1, -1)];
  if (out.length >= 3) return out;
  // Too aggressive: keep the three most spread-out vertices.
  const third = open.reduce((best, p, i) => (perpDist(p, open[0], open[far]) > perpDist(open[best], open[0], open[far]) ? i : best), 1);
  return [0, far, third].sort((x, y) => x - y).map((i) => open[i]);
}

/**
 * One pass of Chaikin corner cutting on an open ring (closed shape). Doubles the vertex count. A polar cap
 * (unwrapped) keeps its seam and pole edge as they are: only its border is smoothed.
 */
export function chaikin(open: Position[]): Position[] {
  const n = open.length;
  if (n < 3) return open.slice();
  const cap = capEdges(open);
  const out: Position[] = [];
  for (let i = 0; i < n; i++) {
    const [x0, y0] = open[i];
    const [x1, y1] = open[(i + 1) % n];
    if (!cap) {
      out.push([0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1], [0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1]);
      continue;
    }
    // A vertex on the seam or the pole edge stays where it is.
    const fa = cap[i] || cap[(i - 1 + n) % n];
    const fb = cap[(i + 1) % n] || cap[i];
    if (fa) out.push([x0, y0]);
    if (cap[i]) continue;
    if (!fa) out.push([0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1]);
    if (!fb) out.push([0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1]);
  }
  return out;
}
