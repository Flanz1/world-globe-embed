/**
 * Gaps and slivers in the region editor: opening the editor on a spot the Health tab found (centred, zoomed, with a
 * marker ring and a small bar on the map) and "Snap to neighbour", the one-step fix. No DOM except the bar; the
 * maths (view, snapping) is pure so it's unit-tested directly.
 *
 * Snap to neighbour: every vertex of the open region near the spot that lies within a tolerance of a neighbour's
 * border moves onto that border (onto the neighbour's own vertex when one is about as near, so the two outlines
 * share points exactly), and where two moved vertices are neighbours on the outline, the neighbour's vertices
 * between them are added, so the new edge follows the border and doesn't cut across it. Vertices that other parts
 * of the region share move together. One undo step. It does what it can: a vertex that is too far from the
 * neighbour's border stays where it is (draw it over the border by hand), and the check on the Health tab says
 * whether the spot is gone after saving.
 */
import { lonDelta, openRing, posKey, unwrapRing, type Position, type Ring } from "../../shared/geo.ts";
import type { HealthSpot } from "../../shared/health.ts";
import { h } from "../dom.ts";
import type { Parts } from "./model.ts";

/** What the editor needs to open on a spot: the Health tab's spot and the sentence that names it. */
export type SpotFocus = HealthSpot & { text?: string };

/** Furthest zoom the editor allows (pixels per degree). */
const K_MAX = 400;

/** A view that shows the spot with the borders around it: centre, zoom (pixels per degree) for a canvas of vw × vh and map height factor ky. */
export function spotView(spot: Pick<HealthSpot, "at" | "bounds">, ky: number, vw: number, vh: number): { cx: number; cy: number; k: number } {
  const [w, s, e, n] = spot.bounds;
  const span = (len: number) => Math.max(0.6, len * 3);
  const k = Math.min(K_MAX, vw / span(e - w), vh / (span(n - s) * ky));
  return { cx: spot.at[0], cy: spot.at[1], k: Math.max(1, k) };
}

/** Tolerance (degrees) within which Snap to neighbour reaches for a border: about one and a half times how thick the spot is. */
export const snapTolerance = (spot: Pick<HealthSpot, "width">): number => Math.min(0.3, Math.max(0.02, spot.width * 1.5));

/** Two positions this close (degrees) are the same point. */
const SAME = 1e-9;
/** A neighbour's vertex is preferred over the nearest point on its edge when it is no more than this much further. */
const VERTEX_BIAS = 1.25;

interface Target {
  ring: Position[];
}

/** The part of `ring` (open, unwrapped) near a place, in the copy of the world nearest to `near`. */
function shifted(ring: Position[], near: number): Position[] {
  const k = 360 * Math.round((near - ring[0][0]) / 360);
  return k ? ring.map(([x, y]) => [x + k, y] as Position) : ring;
}

interface Hit {
  d: number;
  pos: Position;
  /** Where on the ring: edge index + fraction along it. */
  at: number;
  /** The ring's vertex that is nearest, with its distance. */
  vertex: { i: number; d: number };
}

/** Nearest point on a ring's outline to p, with the nearest vertex. */
function nearestOn(ring: Position[], p: Position): Hit {
  const n = ring.length;
  let best: Hit = { d: Infinity, pos: p, at: 0, vertex: { i: 0, d: Infinity } };
  for (let i = 0; i < n; i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[(i + 1) % n];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / len2));
    const q: Position = [ax + t * dx, ay + t * dy];
    const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (d < best.d) best = { ...best, d, pos: q, at: i + t };
    const dv = Math.hypot(p[0] - ax, p[1] - ay);
    if (dv < best.vertex.d) best.vertex = { i, d: dv };
  }
  return best;
}

export interface SnapResult {
  parts: Parts;
  /** Vertices that moved onto a neighbour's border. */
  moved: number;
  /** Vertices added where an edge now follows the border. */
  added: number;
}

/**
 * Moves the vertices of `parts` that lie near the spot onto the border of the `neighbours` (the polygons of the other
 * regions involved, each a list of rings). Returns null when nothing is within reach.
 */
export function snapToNeighbours(parts: Parts, neighbours: readonly (readonly Ring[])[], spot: Pick<HealthSpot, "at" | "bounds" | "width">): SnapResult | null {
  const tol = snapTolerance(spot);
  const [w, s, e, n] = spot.bounds;
  const mid = w + (e - w) / 2;
  const inZone = (p: Position) => p[1] >= s - tol && p[1] <= n + tol && Math.abs(lonDelta(mid, p[0])) <= (e - w) / 2 + tol;
  const targets: Target[] = neighbours.flatMap((poly) => poly.map((ring) => ({ ring: openRing(unwrapRing(ring)) })));
  if (!targets.length) return null;

  // Where each distinct position goes (vertices of other parts sitting on the same spot move together).
  const moves = new Map<string, { to: Position; target: number; at: number }>();
  const lookup = (p: Position) => {
    const key = posKey(p);
    if (moves.has(key)) return moves.get(key)!;
    let best: { d: number; hit: Hit; t: number } | null = null;
    targets.forEach((t, ti) => {
      const hit = nearestOn(shifted(t.ring, p[0]), p);
      if (!best || hit.d < best.d) best = { d: hit.d, hit, t: ti };
    });
    const found = best as { d: number; hit: Hit; t: number } | null;
    if (!found || found.d <= SAME || found.d > tol) return null;
    const ring = shifted(targets[found.t].ring, p[0]);
    const useVertex = found.hit.vertex.d <= found.d * VERTEX_BIAS && found.hit.vertex.d <= tol;
    const to: Position = useVertex ? [ring[found.hit.vertex.i][0], ring[found.hit.vertex.i][1]] : [found.hit.pos[0], found.hit.pos[1]];
    const at = useVertex ? found.hit.vertex.i : found.hit.at;
    const m = { to, target: found.t, at };
    moves.set(key, m);
    return m;
  };

  let moved = 0;
  let added = 0;
  const seen = new Set<string>();
  const next: Parts = parts.map((rings) =>
    rings.map((ring) => {
      // First the moves, then the border vertices between two moved neighbours on the outline.
      const hits = ring.map((p) => (inZone(p) ? lookup(p) : null));
      const placed = ring.map((p, i) => hits[i]?.to ?? p);
      ring.forEach((p, i) => {
        const key = posKey(p);
        if (hits[i] && !seen.has(key)) {
          seen.add(key);
          moved++;
        }
      });
      const out: Position[] = [];
      const m = ring.length;
      for (let i = 0; i < m; i++) {
        out.push([placed[i][0], placed[i][1]]);
        const a = hits[i];
        const b = hits[(i + 1) % m];
        if (!a || !b || a.target !== b.target) continue;
        const border = shifted(targets[a.target].ring, placed[i][0]);
        const path = along(border, a.at, b.at, placed[i], placed[(i + 1) % m], tol);
        for (const q of path) {
          out.push(q);
          added++;
        }
      }
      return out;
    }),
  );
  if (!moved) return null;
  return { parts: next, moved, added };
}

/**
 * The vertices of a border ring that lie between two points on it (`from` and `to`, as edge index + fraction along
 * it), when that stretch hugs the straight edge a → b (within `tol`). Tries both ways round and takes the shorter
 * one that does.
 */
function along(ring: Position[], from: number, to: number, a: Position, b: Position, tol: number): Position[] {
  const n = ring.length;
  const take = (first: number, count: number, step: 1 | -1): Position[] | null => {
    if (count > 64) return null;
    const out: Position[] = [];
    for (let c = 0; c < count; c++) {
      const v = ring[(((first + step * c) % n) + n) % n];
      out.push([v[0], v[1]]);
    }
    return out;
  };
  const firstF = Math.floor(from) + 1;
  const lastF = Math.ceil(to) - 1;
  const firstB = Math.ceil(from) - 1;
  const lastB = Math.floor(to) + 1;
  const forward = take(firstF, Math.max(0, lastF - firstF + 1 + (to >= from ? 0 : n)), 1);
  const backward = take(firstB, Math.max(0, firstB - lastB + 1 + (to <= from ? 0 : n)), -1);
  let best: Position[] | null = null;
  for (const path of [forward, backward]) {
    if (!path?.length || path.some((p) => distToEdge(p, a, b) > tol)) continue;
    if (!best || path.length < best.length) best = path;
  }
  return best ?? [];
}

function distToEdge(p: Position, a: Position, b: Position): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** The marker: two rings round the spot, light on dark so it shows on any map colour. Drawn on the editor's canvas. */
export function drawSpotRing(g: CanvasRenderingContext2D, spot: Pick<HealthSpot, "at" | "bounds">, sx: (lon: number) => number, sy: (lat: number) => number, offs: readonly number[], k: number, ky: number): void {
  const [w, s, e, n] = spot.bounds;
  const r = Math.max(22, 0.5 * Math.hypot((e - w) * k, (n - s) * k * ky)) + 14;
  g.save();
  for (const off of offs) {
    const x = sx(spot.at[0] + off);
    const y = sy(spot.at[1]);
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.lineWidth = 5;
    g.strokeStyle = "rgba(0,0,0,.65)";
    g.stroke();
    g.lineWidth = 2.5;
    g.strokeStyle = "#ffd54f";
    g.setLineDash([8, 5]);
    g.stroke();
    g.setLineDash([]);
  }
  g.restore();
}

export interface SpotBar {
  el: HTMLElement;
  /** Whether the ring is still shown. */
  shown: () => boolean;
  /** Greys the Snap button out (with the reason) or re-enables it. */
  setSnap: (why: string) => void;
}

/** The bar at the map's top left: what the spot is, Snap to neighbour and Hide marker. */
export function createSpotBar(spot: SpotFocus, o: { snap: () => void; onHide: () => void }): SpotBar {
  let shown = true;
  const snap = h("button", { type: "button", className: "ghost", textContent: "Snap to neighbour", dataset: { act: "spot-snap" }, onclick: o.snap });
  const hide = h("button", { type: "button", className: "ghost", textContent: "Hide marker", ariaPressed: "false", dataset: { act: "spot-hide" } });
  const text = h("span", { className: "ed-spot-text", textContent: spot.text ?? (spot.kind === "gap" ? "A gap between regions." : "A thin overlap of regions.") });
  const el = h("div", { className: "ed-spot-bar", role: "group", ariaLabel: spot.kind === "gap" ? "Gap to fix" : "Sliver to fix", dataset: { spot: spot.kind } }, text, h("span", { className: "ed-spot-act" }, snap, hide));
  for (const t of ["pointerdown", "mousedown", "wheel"] as const) el.addEventListener(t, (e) => e.stopPropagation());
  hide.addEventListener("click", () => {
    shown = !shown;
    hide.textContent = shown ? "Hide marker" : "Show marker";
    o.onHide();
  });
  return {
    el,
    shown: () => shown,
    setSnap: (why) => {
      snap.disabled = !!why;
      snap.title = why || "Moves the vertices near the spot onto the neighbour's border (one undo step)";
    },
  };
}
