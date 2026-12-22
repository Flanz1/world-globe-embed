/** Attached (glued) vertices (snap.ts): vertices of the region's own rings that sit on the same spot, the edges two parts share, and inserting a point on them. */
import { posKey, type Position } from "../../shared/geo.ts";
import type { Parts, VRef } from "./model.ts";
import { nearest } from "./snap-rings.ts";

/* ── Attached (glued) vertices: vertices of the region's own rings that sit on the same spot ── */

/** Every vertex, grouped by position. */
export function vertexIndex(parts: Parts): Map<string, VRef[]> {
  const m = new Map<string, VRef[]>();
  parts.forEach((rings, p) =>
    rings.forEach((ring, r) =>
      ring.forEach((pt, i) => {
        const k = posKey(pt);
        const list = m.get(k);
        if (list) list.push({ p, r, i });
        else m.set(k, [{ p, r, i }]);
      }),
    ),
  );
  return m;
}

/** `refs` plus every vertex attached to one of them (on the same spot, in another ring or the same one). */
export function withGlued(parts: Parts, refs: readonly VRef[], index = vertexIndex(parts)): VRef[] {
  const seen = new Set<string>();
  const out: VRef[] = [];
  const add = (v: VRef) => {
    const k = `${v.p}:${v.r}:${v.i}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push(v);
  };
  for (const v of refs) {
    add(v);
    const pt = parts[v.p]?.[v.r]?.[v.i];
    if (pt) for (const g of index.get(posKey(pt)) ?? []) add(g);
  }
  return out;
}

/**
 * Lines of the region's other rings that run between the same two spots as edge i → i+1 of ring
 * (p, r): the other side of a shared border. Returned as {p, r, i} (the line's first vertex).
 */
export function sharedEdges(parts: Parts, p: number, r: number, i: number, index = vertexIndex(parts)): VRef[] {
  const ring = parts[p]?.[r];
  if (!ring || ring.length < 2) return [];
  const ka = posKey(ring[i]);
  const kb = posKey(ring[(i + 1) % ring.length]);
  const out: VRef[] = [];
  for (const v of index.get(ka) ?? []) {
    if (v.p === p && v.r === r) continue;
    const other = parts[v.p][v.r];
    const n = other.length;
    if (posKey(other[(v.i + 1) % n]) === kb) out.push({ p: v.p, r: v.r, i: v.i });
    else if (posKey(other[(v.i - 1 + n) % n]) === kb) out.push({ p: v.p, r: v.r, i: (v.i - 1 + n) % n });
  }
  return out;
}

/**
 * Inserts the point `pos` on each of the given lines ({p, r, i}: after vertex i), shifted to each
 * line's copy of the map. Returns the new parts and the new vertices.
 */
export function insertOnEdges(parts: Parts, edges: readonly VRef[], pos: Position): { parts: Parts; refs: VRef[] } {
  const cut = new Set(edges.map((e) => parts[e.p][e.r]));
  const out = parts.map((rings) => rings.map((ring) => (cut.has(ring) ? [...ring] : ring)));
  // Later lines of a ring first, so earlier indices stay valid.
  const order = [...edges].sort((a, b) => a.p - b.p || a.r - b.r || b.i - a.i);
  const refs: VRef[] = [];
  for (const e of order) {
    const ring = out[e.p][e.r];
    const lon = nearest(pos[0], ring[e.i][0]);
    ring.splice(e.i + 1, 0, [lon, pos[1]]);
    // Earlier-recorded refs in this ring after the insertion point move up by one.
    for (const q of refs) if (q.p === e.p && q.r === e.r && q.i > e.i) q.i++;
    refs.push({ p: e.p, r: e.r, i: e.i + 1 });
  }
  return { parts: out, refs };
}
