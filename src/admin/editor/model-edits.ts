/** The editor's shape edits (model.ts), each returning new parts: move, insert and delete vertices, delete parts, pick whole rings, translate, add a part or a hole. */
import { holeShift, pointInRing, type Position, type Ring } from "../../shared/geo.ts";
import { cloneParts, type Parts, type VRef } from "./model-state.ts";

/* ── Edits (each returns new parts; a ring that stays as it was may be the same object, and is never written to) ── */

export function moveVertices(parts: Parts, refs: VRef[], dLon: number, dLat: number): Parts {
  const out = cloneParts(parts);
  for (const v of refs) {
    const pt = out[v.p]?.[v.r]?.[v.i];
    if (!pt) continue;
    pt[0] += dLon;
    pt[1] = Math.max(-90, Math.min(90, pt[1] + dLat));
  }
  return out;
}

/** Inserts a vertex after index `i` (i.e. on the edge i → i+1). Returns the new parts and the new vertex. */
export function insertVertex(parts: Parts, p: number, r: number, i: number, pos: Position): { parts: Parts; v: VRef } {
  const next = [...parts[p][r]];
  next.splice(i + 1, 0, [pos[0], pos[1]]);
  return { parts: parts.map((rings, q) => (q === p ? rings.map((ring, k) => (k === r ? next : ring)) : rings)), v: { p, r, i: i + 1 } };
}

/**
 * Deletes whole parts (outer ring and holes) by index. `kept[i]` is the old index of new part i, so
 * colours, labels and contested zones can follow (see remapContested).
 */
export function deleteParts(parts: Parts, ps: readonly number[]): { parts: Parts; kept: number[] } {
  const drop = new Set(ps);
  const kept = parts.map((_, p) => p).filter((p) => !drop.has(p));
  return { parts: kept.map((p) => parts[p].map((ring) => ring.map(([x, y]) => [x, y] as Position))), kept };
}

/**
 * Deletes vertices. A ring may not drop below 3 vertices: a hole that would is removed, and an outer
 * ring that would takes its whole part with it.
 */
export function deleteVertices(parts: Parts, refs: VRef[]): { parts: Parts; removedParts: number; removedHoles: number; kept: number[] } {
  const byRing = new Map<string, Set<number>>();
  for (const v of refs) {
    const k = `${v.p}:${v.r}`;
    (byRing.get(k) ?? byRing.set(k, new Set()).get(k)!).add(v.i);
  }
  let removedParts = 0;
  let removedHoles = 0;
  const out: Parts = [];
  const keptParts: number[] = [];
  parts.forEach((rings, p) => {
    const kept: Ring[] = [];
    let dropPart = false;
    rings.forEach((ring, r) => {
      const del = byRing.get(`${p}:${r}`);
      const next = del ? ring.filter((_, i) => !del.has(i)) : ring.map(([x, y]) => [x, y] as Position);
      if (next.length >= 3) kept.push(next);
      else if (r === 0) dropPart = true;
      else removedHoles++;
    });
    if (dropPart) removedParts++;
    else {
      out.push(kept);
      keptParts.push(p);
    }
  });
  return { parts: out, removedParts, removedHoles, kept: keptParts };
}

/** Every vertex of one ring (outer ring r = 0, or a hole), as vertex refs. */
export function ringRefs(parts: Parts, p: number, r: number): VRef[] {
  return (parts[p]?.[r] ?? []).map((_, i) => ({ p, r, i }));
}

/** The rings (`{p, r}`) that every one of whose vertices is in `refs`. */
export function fullyChosenRings(parts: Parts, refs: readonly VRef[]): { p: number; r: number }[] {
  const count = new Map<string, number>();
  const seen = new Set<string>();
  for (const v of refs) {
    const key = `${v.p}:${v.r}:${v.i}`;
    if (seen.has(key)) continue;
    seen.add(key);
    count.set(`${v.p}:${v.r}`, (count.get(`${v.p}:${v.r}`) ?? 0) + 1);
  }
  const out: { p: number; r: number }[] = [];
  parts.forEach((rings, p) => rings.forEach((ring, r) => ring.length && count.get(`${p}:${r}`) === ring.length && out.push({ p, r })));
  return out;
}

/**
 * Moves the whole shape (null), one part, or several parts (with their holes). Latitude is limited so
 * nothing that moves leaves ±90.
 */
export function translate(parts: Parts, part: number | readonly number[] | null, dLon: number, dLat: number): Parts {
  const moves = part === null ? null : new Set(typeof part === "number" ? [part] : part);
  const skip = (p: number) => moves !== null && !moves.has(p);
  let lo = Infinity;
  let hi = -Infinity;
  parts.forEach((rings, p) => {
    if (skip(p)) return;
    for (const r of rings)
      for (const [, y] of r) {
        lo = Math.min(lo, y);
        hi = Math.max(hi, y);
      }
  });
  const dy = Math.max(-90 - lo, Math.min(90 - hi, dLat));
  if (!Number.isFinite(lo)) return cloneParts(parts);
  return parts.map((rings, p) => (skip(p) ? rings : rings.map((r) => r.map(([x, y]) => [x + dLon, y + dy] as Position))));
}

export function addPart(parts: Parts, ring: Ring): Parts {
  return [...cloneParts(parts), [ring.map(([x, y]) => [x, y] as Position)]];
}

/** Adds a hole to the part whose outer ring contains the hole's first point. */
export function addHole(parts: Parts, ring: Ring): Parts | null {
  const p = parts.findIndex((rings) => rings[0] && pointInRing(ring[0], rings[0]));
  if (p < 0) return null;
  const out = cloneParts(parts);
  const k = holeShift(out[p][0], ring[0][0]);
  out[p].push(ring.map(([x, y]) => [x + k, y] as Position));
  return out;
}
