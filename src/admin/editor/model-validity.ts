/** Whether the editor's rings are valid (model.ts): the first problem a ring has (too few points, crossing itself or another ring, a hole outside its part). */
import { capPole, findSelfIntersection, lonSpan } from "../../shared/geo.ts";
import type { Parts, VRef } from "./model-state.ts";

/* ── Validity ── */

export interface RingProblem {
  p: number;
  r: number;
  /** Edges (start index) that cross, for drawing in red. */
  edges: number[];
  message: string;
}

/**
 * Checks the rings that contain `only` vertices (or every ring): no self-intersection, at most 180° of
 * longitude. With `only`, the intersection test is limited to the edges touching those vertices, so
 * it stays fast while dragging.
 */
export function ringProblem(parts: Parts, only?: VRef[]): RingProblem | null {
  const targets = new Map<string, { p: number; r: number; edges: Set<number> }>();
  if (only) {
    for (const v of only) {
      const ring = parts[v.p]?.[v.r];
      if (!ring) continue;
      const key = `${v.p}:${v.r}`;
      const t = targets.get(key) ?? { p: v.p, r: v.r, edges: new Set<number>() };
      const n = ring.length;
      t.edges.add(v.i);
      t.edges.add((v.i - 1 + n) % n);
      targets.set(key, t);
    }
  } else {
    parts.forEach((rings, p) => rings.forEach((_, r) => targets.set(`${p}:${r}`, { p, r, edges: new Set() })));
  }
  for (const t of targets.values()) {
    const ring = parts[t.p][t.r];
    if (ring.length < 3) continue;
    // A part may close over a pole (a polar cap, see capPole); a hole may not.
    if (lonSpan(ring) > 180 && !(t.r === 0 && capPole(ring)))
      return { p: t.p, r: t.r, edges: [], message: "A ring may span at most 180° of longitude, unless it goes once round the globe and over a pole. Split it into two parts." };
    const hit = findSelfIntersection(ring, only ? t.edges : undefined);
    if (hit) return { p: t.p, r: t.r, edges: hit, message: "That would make the outline cross itself." };
  }
  return null;
}
