/** What is under the pointer on the editor's map (G1 step 9), in screen pixels and at the nearest copy of each point: vertices, edge midpoints, edges, province borders and their points; and picking a whole ring. */
import type { Position } from "../../shared/geo.ts";
import { pointSegmentDistance, ringRefs, vkey, type History, type Parts, type VRef } from "./model.ts";
import type { ToolState } from "./tool-state.ts";

const HIT = 8;
const EDGE_HIT = 6;

export interface HitTestOptions {
  hist: History;
  tsel: ToolState;
  wx: (x: number) => number;
  sx: (lon: number) => number;
  nearest: (lon: number, near: number) => number;
  sy: (lat: number) => number;
  parts: () => Parts;
  setMsg: (text: string, kind?: "muted" | "error" | "ok") => void;
}

export interface HitTest {
  hitBorder: (x: number, y: number) => number;
  hitEdge: (x: number, y: number) => { p: number; r: number; } | null;
  hitLinePoint: (x: number, y: number) => { k: number; pos: Position; mid: boolean; } | null;
  hitMidpoint: (x: number, y: number) => { p: number; r: number; i: number; pos: Position; } | null;
  hitVertex: (x: number, y: number) => VRef | null;
  pickRing: (ring: { p: number; r: number; }, add: boolean) => void;
}

export function createHitTest(host: HitTestOptions): HitTest {
  const { hist, tsel, wx, sx, nearest, sy, parts, setMsg } = host;
  function hitVertex(x: number, y: number): VRef | null {
    const cl = wx(x);
    let best: VRef | null = null;
    let bestD = HIT;
    parts().forEach((rings, p) =>
      rings.forEach((ring, r) =>
        ring.forEach((pt, i) => {
          const d = Math.hypot(sx(nearest(pt[0], cl)) - x, sy(pt[1]) - y);
          if (d <= bestD) {
            bestD = d;
            best = { p, r, i };
          }
        }),
      ),
    );
    return best;
  }
  function hitMidpoint(x: number, y: number): { p: number; r: number; i: number; pos: Position } | null {
    const cl = wx(x);
    let best: { p: number; r: number; i: number; pos: Position } | null = null;
    let bestD = HIT - 1;
    parts().forEach((rings, p) =>
      rings.forEach((ring, r) => {
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i];
          const b = ring[(i + 1) % ring.length];
          const m: Position = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
          const lon = nearest(m[0], cl);
          const d = Math.hypot(sx(lon) - x, sy(m[1]) - y);
          if (d <= bestD) {
            bestD = d;
            best = { p, r, i, pos: m };
          }
        }
      }),
    );
    return best;
  }
  /** The ring whose line passes within EDGE_HIT pixels of the point, nearest first; vertices and midpoints are tested before this. */
  function hitEdge(x: number, y: number): { p: number; r: number } | null {
    const cl = wx(x);
    let best: { p: number; r: number } | null = null;
    let bestD = EDGE_HIT;
    parts().forEach((rings, p) =>
      rings.forEach((ring, r) => {
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i];
          const b = ring[(i + 1) % ring.length];
          const shift = nearest((a[0] + b[0]) / 2, cl) - (a[0] + b[0]) / 2;
          const d = pointSegmentDistance(x, y, sx(a[0] + shift), sy(a[1]), sx(b[0] + shift), sy(b[1]));
          if (d <= bestD) {
            bestD = d;
            best = { p, r };
          }
        }
      }),
    );
    return best;
  }
  /** Selects every vertex of a ring (Shift adds to the selection). */
  function pickRing(ring: { p: number; r: number }, add: boolean): void {
    if (!add) tsel.selection.clear();
    for (const v of ringRefs(parts(), ring.p, ring.r)) tsel.selection.set(vkey(v), v);
    setMsg(ring.r === 0 ? `Outline of part ${ring.p + 1} selected: Delete removes the whole part (asks first).` : `Hole in part ${ring.p + 1} selected: Delete removes it.`);
  }

  /** A point or midpoint of the selected province border under the pointer: {k, pos, mid}. Points win over midpoints. */
  function hitLinePoint(x: number, y: number): { k: number; pos: Position; mid: boolean } | null {
    const line = (hist.state.lines ?? [])[tsel.selLine];
    if (!line) return null;
    const cl = wx(x);
    for (let k = line.length - 1; k >= 0; k--) {
      if (Math.hypot(sx(nearest(line[k][0], cl)) - x, sy(line[k][1]) - y) <= HIT) return { k, pos: line[k], mid: false };
    }
    for (let k = 0; k + 1 < line.length; k++) {
      const m: Position = [(line[k][0] + line[k + 1][0]) / 2, (line[k][1] + line[k + 1][1]) / 2];
      if (Math.hypot(sx(nearest(m[0], cl)) - x, sy(m[1]) - y) <= HIT - 1) return { k, pos: m, mid: true };
    }
    return null;
  }

  /** The province border whose line passes within EDGE_HIT pixels of the point, or -1. */
  function hitBorder(x: number, y: number): number {
    const cl = wx(x);
    let best = -1;
    let bestD = EDGE_HIT;
    (hist.state.lines ?? []).forEach((line, l) => {
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1];
        const b = line[i];
        const shift = nearest((a[0] + b[0]) / 2, cl) - (a[0] + b[0]) / 2;
        const d = pointSegmentDistance(x, y, sx(a[0] + shift), sy(a[1]), sx(b[0] + shift), sy(b[1]));
        if (d <= bestD) {
          bestD = d;
          best = l;
        }
      }
    });
    return best;
  }

  return { hitBorder, hitEdge, hitLinePoint, hitMidpoint, hitVertex, pickRing };
}
