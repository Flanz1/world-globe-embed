/** Tidying the editor's shapes (model.ts): simplify and smooth parts, and trim the overshoot at the end of a freehand stroke. */
import { MAX_VERTICES, capPole, chaikin, findSelfIntersection, segmentsIntersect, simplifyRing, splitPoleEdges, type Position } from "../../shared/geo.ts";
import { countVertices, type Parts } from "./model-state.ts";

/**
 * Douglas–Peucker with `tol` in degrees of longitude, measured in the map image's proportions
 * (latitude scaled by ky = 2 / aspect, like pixels). A ring that would cross itself keeps its old shape.
 */
export function simplifyParts(parts: Parts, tol: number, ky: number): { parts: Parts; kept: number } {
  let kept = 0;
  const out = parts.map((rings) =>
    rings.map((ring) => {
      if (ring.length <= 3 || tol <= 0) return ring.map(([x, y]) => [x, y] as Position);
      let s = simplifyRing(ring.map(([x, y]) => [x, y * ky]), tol).map(([x, y]) => [x, y / ky] as Position);
      // A polar cap keeps its pole edge in short steps (or every later unwrap would fold it), and its seam corners.
      if (capPole(ring)) s = splitPoleEdges(s);
      if (findSelfIntersection(s) || (capPole(ring) && !capPole(s))) {
        kept++;
        return ring.map(([x, y]) => [x, y] as Position);
      }
      return s;
    }),
  );
  return { parts: out, kept };
}

/** One Chaikin pass on every ring. Refused (null) past the vertex cap. */
export function smoothParts(parts: Parts): Parts | null {
  const out = parts.map((rings) => rings.map((r) => chaikin(r)));
  return countVertices(out) > MAX_VERTICES ? null : out;
}

/**
 * Tidies the end of a freehand stroke that overshot its start: when the last stretch crosses one of
 * the first edges, the loop between the crossing and the end is kept and the little tails on either side
 * are dropped, with the crossing itself as the new vertex. Only trims when the tails are short (at most
 * a quarter of the stroke), so a deliberate figure-eight is still refused as self-crossing. `ky` scales
 * latitude to the screen's aspect so "short" matches what was drawn.
 */
export function trimStrokeOvershoot(open: Position[], ky = 1): Position[] {
  const n = open.length;
  if (n < 4 || n > 3000) return open;
  const len = (a: Position, b: Position) => Math.hypot(b[0] - a[0], (b[1] - a[1]) * ky);
  const cum = [0];
  for (let i = 1; i < n; i++) cum.push(cum[i - 1] + len(open[i - 1], open[i]));
  const total = cum[n - 1];
  let best: { j: number; i: number; x: Position } | null = null;
  for (let j = 0; j < n - 3 && !best; j++) {
    for (let i = n - 2; i > j + 1; i--) {
      if (!segmentsIntersect(open[j], open[j + 1], open[i], open[i + 1])) continue;
      const x = crossingPoint(open[j], open[j + 1], open[i], open[i + 1]);
      if (!x) continue;
      // What would be thrown away: the start up to the crossing, and the end past it.
      const dropped = cum[j] + len(open[j], x) + (total - cum[i + 1]) + len(open[i + 1], x);
      if (dropped <= total * 0.25) best = { j, i, x };
      break;
    }
  }
  if (!best) return open;
  // A crossing exactly on a vertex (where the loop starts or ends) is that vertex: keep it once.
  const x = best.x;
  const same = (p: Position) => Math.abs(p[0] - x[0]) < 1e-12 && Math.abs(p[1] - x[1]) < 1e-12;
  const loop = open.slice(best.j + 1, best.i + 1);
  if (loop.length && same(loop[0])) loop.shift();
  if (loop.length && same(loop[loop.length - 1])) loop.pop();
  const out = [x, ...loop];
  return out.length >= 3 ? out : open;
}

/** Where segments ab and cd cross, or null when they are parallel. */
function crossingPoint(a: Position, b: Position, c: Position, d: Position): Position | null {
  const r: Position = [b[0] - a[0], b[1] - a[1]];
  const q: Position = [d[0] - c[0], d[1] - c[1]];
  const den = r[0] * q[1] - r[1] * q[0];
  if (Math.abs(den) < 1e-12) return null;
  const t = ((c[0] - a[0]) * q[1] - (c[1] - a[1]) * q[0]) / den;
  return [a[0] + t * r[0], a[1] + t * r[1]];
}
