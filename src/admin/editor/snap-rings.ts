/** Snap targets for the editor (snap.ts): a ring or line as a snap target, the snap found on it, and the screen scale distances are measured in. */
import { capBorder, type Position } from "../../shared/geo.ts";
import type { Parts } from "./model.ts";

/** A ring that can be snapped to: one of the region's own rings, or a neighbouring region's. */
export interface SnapRing {
  /** Open, unwrapped. */
  pts: Position[];
  /** The region's own ring (part p, ring r), a neighbour's polygon n (its ring r), province border line l (open: no closing line), or coast line c (see coast.ts). */
  src: { kind: "part"; p: number; r: number } | { kind: "neighbour"; n: number; r: number } | { kind: "line"; l: number } | { kind: "coast"; c: number };
  /** Bounds of pts: [west, south, east, north]. */
  box: [number, number, number, number];
  /** An open line (no closing edge from the last vertex back to the first): province border lines, and coast lines that aren't closed. */
  open: boolean;
}

/** A snapped position: on ring `ring` (index into the rings list) at `at` = i + t along edge i → i+1. */
export interface Snap {
  pos: Position;
  ring: number;
  at: number;
  kind: "vertex" | "edge";
}

export interface Scale {
  k: number;
  ky: number;
}

export const nearest = (lon: number, near: number) => lon + 360 * Math.round((near - lon) / 360);

export function snapRing(pts: Position[], src: SnapRing["src"], open = src.kind === "line"): SnapRing {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const [x, y] of pts) {
    if (x < w) w = x;
    if (x > e) e = x;
    if (y < s) s = y;
    if (y > n) n = y;
  }
  // A loop right round the globe (a polar coast, see coast.ts) closes on its first point one turn on: that's in the box too.
  if (!open && pts.length > 1) {
    const x0 = pts[0][0];
    const x1 = pts[pts.length - 1][0];
    const end = nearest(x0, x1);
    if (end !== x0) [w, e] = [Math.min(w, end), Math.max(e, end)];
  }
  return { pts, src, box: [w, s, e, n], open };
}

/**
 * A neighbour's ring as a snap target. A polar cap (see capPole in geo.ts) is only its border: a loop whose closing
 * edge goes on to its start one turn east or west, like a coast right round the globe, so following it crosses the
 * seam the short way and never runs down to the pole.
 */
export function borderLoop(open: Position[]): Position[] {
  const runs = capBorder(open);
  if (!runs || runs.length !== 1 || runs[0].length < 4) return open;
  return runs[0].slice(0, -1);
}

/** The region's own rings as snap rings. */
export const partRings = (parts: Parts): SnapRing[] => parts.flatMap((rings, p) => rings.map((pts, r) => snapRing(pts, { kind: "part", p, r })));
