/**
 * The overlaps between a map's parts, kept from one state to the next (render-clashes.ts): only the pairs with a part
 * whose outline changed are tested again. The result is what testing every pair gives, in the same order (the order
 * decides which stripes are painted on top). No DOM.
 */
import { findClashes, prepare, type Prepared } from "../../shared/clash.ts";
import type { Position } from "../../shared/geo.ts";
import type { Parts } from "./model.ts";

type Pair = [number, number];

export interface Overlaps {
  parts: Parts;
  /** The parts prepared for the tests (none for a single part: it can't overlap anything). */
  preps: Prepared[];
  pairs: Pair[];
}

const sameRings = (a: Position[][], b: Position[][]): boolean => a === b || (a.length === b.length && a.every((ring, r) => ring === b[r]));

/** `pairs` in the order findClashes gives them: its sweep goes east, and a pair comes up where it meets the later part (then by the earlier one). */
function inSweepOrder(preps: readonly Prepared[], pairs: Pair[]): Pair[] {
  const items = preps.flatMap((p, i) => (p.edges.length ? [{ i, x0: p.x0, x1: p.x1 }, { i, x0: p.x0 + 360, x1: p.x1 + 360 }] : []));
  items.sort((p, q) => p.x0 - q.x0);
  const copies = new Map<number, number[]>();
  items.forEach((it, rank) => copies.set(it.i, [...(copies.get(it.i) ?? []), rank]));
  const n = items.length;
  const met = ([i, j]: Pair): number => {
    let first = Infinity;
    for (const a of copies.get(i) ?? [])
      for (const b of copies.get(j) ?? []) {
        const [early, late] = a < b ? [a, b] : [b, a];
        if (items[early].x1 >= items[late].x0) first = Math.min(first, late * n + early);
      }
    return first;
  };
  return pairs
    .map((pair) => ({ pair, at: met(pair) }))
    .sort((p, q) => p.at - q.at)
    .map((x) => x.pair);
}

/** The overlaps between `parts`, from those of an earlier state (`was`). Outlines are never edited in place, so the same ring objects are the same outlines. */
export function overlapsOf(parts: Parts, was: Overlaps | null): Overlaps {
  if (was?.parts === parts) return was;
  // One part can't overlap anything: nothing to prepare (a big ring would cost milliseconds per drag move).
  if (parts.length < 2) return { parts, preps: [], pairs: [] };
  if (was && was.preps.length === parts.length) {
    const changed = new Set(parts.flatMap((rings, p) => (sameRings(rings, was.parts[p]) ? [] : [p])));
    if (!changed.size) return { ...was, parts };
    if (changed.size * 2 <= parts.length) {
      const preps = parts.map((rings, p) => (changed.has(p) ? prepare(rings) : was.preps[p]));
      const kept = was.pairs.filter(([i, j]) => !changed.has(i) && !changed.has(j));
      return { parts, preps, pairs: inSweepOrder(preps, [...kept, ...findClashes(preps, changed)]) };
    }
  }
  const preps = parts.map((rings) => prepare(rings));
  return { parts, preps, pairs: findClashes(preps) };
}
