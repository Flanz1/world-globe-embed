/** Finding a snap (snap.ts): the nearest vertex or edge of the snap rings within the snap distance of a point. */
import type { Position } from "../../shared/geo.ts";
import { edgesNear, gridOf } from "./snap-index.ts";
import { nearest, type Scale, type Snap, type SnapRing } from "./snap-rings.ts";

/**
 * The nearest vertex within `radius` pixels of `pos`, else the nearest point on a line within `radius`,
 * else null. `skipRing(i)` leaves ring i out; `skipVertex(i, v)` leaves out vertex v of ring i and the
 * two lines that touch it (the vertices being dragged, so nothing snaps to itself).
 */
export function findSnap(
  rings: readonly SnapRing[],
  pos: Position,
  sc: Scale,
  radius: number,
  skipRing?: (ring: number) => boolean,
  skipVertex?: (ring: number, v: number) => boolean,
): Snap | null {
  const rx = radius / sc.k;
  const ry = radius / (sc.k * sc.ky);
  let best: Snap | null = null;
  let bestD = radius;
  const near: { ri: number; shift: number }[] = [];
  rings.forEach((ring, ri) => {
    if (ring.pts.length < 2 || skipRing?.(ri)) return;
    const [w, s, e, n] = ring.box;
    if (pos[1] < s - ry || pos[1] > n + ry) return;
    const mid = (w + e) / 2;
    const shift = nearest(mid, pos[0]) - mid;
    if (pos[0] < w + shift - rx || pos[0] > e + shift + rx) return;
    near.push({ ri, shift });
  });
  // Per ring, the edges that can be within reach: all of them for a small ring, the grid's for a big one.
  const cand = near.map(({ ri, shift }) => {
    const ring = rings[ri];
    const g = gridOf(ring);
    return g ? edgesNear(ring, g, pos[0] - shift - rx, pos[1] - ry, pos[0] - shift + rx, pos[1] + ry) : null;
  });
  // Equal distances go to the later vertex or edge, as the linear scan always did.
  let bestRi = -1;
  let bestI = -1;
  const better = (d: number, ri: number, i: number) => d < bestD || (d === bestD && (best === null ? d <= radius : ri > bestRi || (ri === bestRi && i > bestI)));
  const tryVertex = (ri: number, pts: Position[], i: number) => {
    if (skipVertex?.(ri, i)) return;
    const lon = nearest(pts[i][0], pos[0]);
    const d = Math.hypot((lon - pos[0]) * sc.k, (pts[i][1] - pos[1]) * sc.k * sc.ky);
    if (better(d, ri, i)) {
      bestD = d;
      bestRi = ri;
      bestI = i;
      best = { pos: [lon, pts[i][1]], ring: ri, at: i, kind: "vertex" };
    }
  };
  near.forEach(({ ri }, ni) => {
    const pts = rings[ri].pts;
    const list = cand[ni];
    if (!list) for (let i = 0; i < pts.length; i++) tryVertex(ri, pts, i);
    else {
      // Every vertex in reach is an end of some candidate edge (or of one next to it).
      const seen = new Set<number>();
      for (const e of list) {
        for (const i of [e, (e + 1) % pts.length]) {
          if (seen.has(i)) continue;
          seen.add(i);
          tryVertex(ri, pts, i);
        }
      }
    }
  });
  if (best) return best;
  bestD = radius;
  bestRi = -1;
  bestI = -1;
  near.forEach(({ ri }, ni) => {
    const pts = rings[ri].pts;
    const n = pts.length;
    const last = rings[ri].open ? n - 1 : n;
    const list = cand[ni];
    const each = (i: number) => {
      const j = (i + 1) % n;
      if (skipVertex?.(ri, i) || skipVertex?.(ri, j)) return;
      const a = pts[i];
      // The ring is unwrapped, so a and b are continuous; but a coast right round the globe closes on its first point
      // one turn on, so b is taken in the copy nearest a.
      const b: Position = j ? pts[j] : [nearest(pts[j][0], a[0]), pts[j][1]];
      // The copy of this line nearest the point.
      const sh = nearest((a[0] + b[0]) / 2, pos[0]) - (a[0] + b[0]) / 2;
      const ax = (a[0] + sh - pos[0]) * sc.k;
      const ay = (a[1] - pos[1]) * sc.k * sc.ky;
      const bx = (b[0] + sh - pos[0]) * sc.k;
      const by = (b[1] - pos[1]) * sc.k * sc.ky;
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      if (!len2) return;
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      if (t > 0 && t < 1 && better(d, ri, i)) {
        bestD = d;
        bestRi = ri;
        bestI = i;
        best = { pos: [a[0] + sh + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], ring: ri, at: i + t, kind: "edge" };
      }
    };
    if (list) for (const i of list) each(i);
    else for (let i = 0; i < last; i++) each(i);
  });
  return best;
}
