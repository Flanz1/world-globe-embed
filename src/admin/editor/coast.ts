/**
 * The map's coastline as snap targets for the region editor (data: shared/coast.ts, made by
 * scripts/lib/coast-mask.ts). Coast lines are an extra kind of SnapRing (src kind "coast"); the
 * editor only snaps to them when no vertex or line of a part or region is in range, so shared
 * borders keep priority.
 *
 * The traced coast is detailed (a point every pixel or two of a 16384 px map), so copies simplified
 * to the current zoom are kept for drawing, freehand following and tracing: what's added to a region
 * is never finer than the screen shows it.
 */
import { decodeCoast, type CoastData } from "../../shared/coast.ts";
import { douglasPeuckerIndices, simplifyRing, type Position } from "../../shared/geo.ts";
import { snapRing, type SnapRing } from "./snap.ts";

/** Coast data for a map, or null when it has none or it can't be loaded (the editor just goes without). */
export async function loadCoast(url: string | null): Promise<CoastData | null> {
  if (!url) return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return decodeCoast(await res.arrayBuffer());
  } catch {
    return null;
  }
}

/** Douglas–Peucker tolerance levels (degrees of longitude), each twice the one before. */
const LEVEL0 = 0.005;
const LEVELS = 10;
const levelOf = (tol: number): number => Math.min(LEVELS - 1, Math.floor(Math.log2(tol / LEVEL0)));

/** How long one go at making a level may take (ms); a single long line can take longer. */
const SLICE_MS = 8;
/** (Safari has no requestIdleCallback.) */
const idle = (f: () => void): void => {
  if (typeof requestIdleCallback === "function") requestIdleCallback(f, { timeout: 500 });
  else setTimeout(f, 16);
};

export class Coast {
  readonly data: CoastData;
  /** Latitude scale of the flat map (2 / aspect), so simplification matches what's on screen. */
  private readonly ky: number;
  private readonly full: SnapRing[];
  private readonly levels = new Map<number, SnapRing[]>();
  /** Levels begun but not finished: the lines made so far, and the next one of `full` to do. */
  private readonly partly = new Map<number, { rings: SnapRing[]; next: number }>();
  /** The level to draw with next, being made in idle time. */
  private wanted: { level: number; better: () => void } | null = null;

  constructor(data: CoastData, ky: number) {
    this.data = data;
    this.ky = ky;
    this.full = data.lines.map((l, c) => {
      const pts = toPositions(l.pts);
      // A coast right round the globe (a polar ice edge) is stored open, ending on its start one turn on. Here it's a
      // loop whose closing edge goes to that next copy (see wrapsRound), so following it can cross where it starts.
      if (!l.closed && pts.length >= 4) {
        const [a, b] = [pts[0], pts[pts.length - 1]];
        if (Math.abs(Math.abs(b[0] - a[0]) - 360) < 1e-9 && b[1] === a[1]) return snapRing(pts.slice(0, -1), { kind: "coast", c }, false);
      }
      return snapRing(pts, { kind: "coast", c }, !l.closed);
    });
  }

  /** Every coast line at full detail. */
  rings(): SnapRing[] {
    return this.full;
  }

  /** Coast lines simplified to about `tol` degrees (rounded down to a level); lines smaller than that are left out. */
  ringsAt(tol: number): SnapRing[] {
    if (tol < LEVEL0) return this.full;
    const level = levelOf(tol);
    return this.levels.get(level) ?? this.build(level, Infinity)!;
  }

  /**
   * The lines to draw at about `tol` degrees, at once: a level takes a fifth of a second to make, too long for a zoom
   * step. So the one that isn't made yet is made in idle time, and until `better` is called for it the nearest one
   * that is (or every line at full detail) stands in. Only for drawing: what goes into a map comes from ringsAt.
   */
  ringsToDraw(tol: number, better: () => void): SnapRing[] {
    if (tol < LEVEL0) return this.full;
    const level = levelOf(tol);
    const done = this.levels.get(level);
    if (done) return done;
    if (!this.wanted) idle(() => this.buildOn());
    this.wanted = { level, better };
    const near = [...this.levels.keys()].sort((a, b) => Math.abs(a - level) - Math.abs(b - level) || a - b)[0];
    return this.levels.get(near) ?? this.full;
  }

  /** A slice of the level last wanted for drawing. */
  private buildOn(): void {
    if (!this.wanted) return;
    const { level, better } = this.wanted;
    if (!this.levels.has(level) && !this.build(level, performance.now() + SLICE_MS)) return idle(() => this.buildOn());
    this.wanted = null;
    better();
  }

  /** Makes a level's lines, going on from where the last call for it stopped, until `until` (performance.now()). Null when it isn't done. */
  private build(level: number, until: number): SnapRing[] | null {
    const t = LEVEL0 * 2 ** level;
    const part = this.partly.get(level) ?? { rings: [], next: 0 };
    this.partly.set(level, part);
    while (part.next < this.full.length) {
      if (performance.now() > until) return null;
      const r = this.full[part.next++];
      const [w, s, e, n] = r.box;
      if (e - w < t && (n - s) * this.ky < t) continue;
      const scaled = r.pts.map(([x, y]) => [x, y * this.ky] as Position);
      let pts: Position[];
      // An open line keeps both its ends (simplifyRing would treat it as a ring and could drop the last one).
      if (r.open) pts = douglasPeuckerIndices(scaled, t).map((i) => r.pts[i]);
      else if (wrapsRound(r)) {
        // Simplified as the line it is, on to its start one turn on, which is then left off again.
        const [x0, y0] = scaled[0];
        const end = x0 + 360 * Math.round((scaled[scaled.length - 1][0] - x0) / 360);
        pts = douglasPeuckerIndices([...scaled, [end, y0]], t)
          .slice(0, -1)
          .map((i) => r.pts[i]);
      } else pts = simplifyRing(scaled, t).map(([x, y]) => [x, y / this.ky] as Position);
      part.rings.push(snapRing(pts, r.src, r.open));
    }
    this.partly.delete(level);
    this.levels.set(level, part.rings);
    return part.rings;
  }
}

/** Whether a closed snap ring's closing edge goes to its first point one turn east or west (a coast right round the globe). */
export function wrapsRound(r: SnapRing): boolean {
  const n = r.pts.length;
  return !r.open && n > 1 && Math.abs(r.pts[n - 1][0] - r.pts[0][0]) > 180;
}

function toPositions(flat: Float64Array): Position[] {
  const out: Position[] = new Array(flat.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = [flat[2 * i], flat[2 * i + 1]];
  return out;
}

/**
 * Thins a traced stretch of coast to `tol` degrees (latitude scaled by ky), keeping both ends.
 * `pts` are the stretch's points in order; returns the indices kept.
 */
export function thinTrace(pts: readonly Position[], tol: number, ky: number): number[] {
  const n = pts.length;
  if (n <= 2) return [...Array(n).keys()];
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    const ax = pts[s][0];
    const ay = pts[s][1] * ky;
    const dx = pts[e][0] - ax;
    const dy = pts[e][1] * ky - ay;
    const len = Math.hypot(dx, dy);
    let best = -1;
    let bestD = tol;
    for (let i = s + 1; i < e; i++) {
      const px = pts[i][0] - ax;
      const py = pts[i][1] * ky - ay;
      const d = len ? Math.abs(px * dy - py * dx) / len : Math.hypot(px, py);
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
