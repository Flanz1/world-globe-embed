/** Part colours and the legend in the editor (model.ts): the stored geometry with its per-part fields, legend entries (remove, move, next colour) and the order parts are painted in. */
import { polygonsOf, round, toStoredGeometry, wrapLon, type Position, type RegionGeometry } from "../../shared/geo.ts";
import { OWN_COLOUR, type PartLabelOverride } from "../../shared/region.ts";
import { remapContested } from "./model-contested.ts";
import { cloneState, type EditorState, type Parts } from "./model-state.ts";

/* ── Part colours and the legend ── */

const cleanOffset = (o: PartLabelOverride | null | undefined): PartLabelOverride | null => {
  if (!o) return null;
  const out: PartLabelOverride = {};
  if (o.at) out.at = [round(wrapLon(o.at[0])), round(Math.max(-90, Math.min(90, o.at[1])))] as Position;
  if (o.anchor) out.anchor = [round(wrapLon(o.anchor[0])), round(Math.max(-90, Math.min(90, o.anchor[1])))] as Position;
  if (o.leader) out.leader = true;
  if (o.style) out.style = o.style;
  if (o.tier) out.tier = o.tier;
  return Object.keys(out).length ? out : null;
};

/**
 * Stored geometry plus the matching partLegend, partLabels, partContested, partLocked and optional partLabelOffsets,
 * dropping any part that doesn't survive storing (too few vertices). Zones of a dropped part become normal parts.
 */
export function toStyledGeometry(
  parts: Parts,
  styles: number[],
  labels: string[] = [],
  contested: number[] = [],
  locked: boolean[] = [],
  labelHidden: boolean[] = [],
  labelOffsets?: (PartLabelOverride | null)[],
): { geometry: RegionGeometry; partLegend: number[]; partLabels: string[]; partLabelHidden: boolean[]; partLabelOffsets?: (PartLabelOverride | null)[]; partContested: number[]; partOccupied: boolean[]; partLocked: boolean[] } {
  const keep: Parts = [];
  const kept: number[] = [];
  const partLegend: number[] = [];
  const partLabels: string[] = [];
  const partLocked: boolean[] = [];
  const partLabelHidden: boolean[] = [];
  const partLabelOffsets: (PartLabelOverride | null)[] = [];
  parts.forEach((rings, p) => {
    if (polygonsOf(toStoredGeometry([rings])).length) {
      keep.push(rings);
      kept.push(p);
      partLegend.push(styles[p] ?? OWN_COLOUR);
      partLabels.push(labels[p] ?? "");
      partLocked.push(locked[p] !== false);
      partLabelHidden.push(labelHidden[p] === true);
      partLabelOffsets.push(cleanOffset(labelOffsets?.[p]));
    }
  });
  const partContested = remapContested(contested, kept).contested;
  return {
    geometry: toStoredGeometry(keep),
    partLegend,
    partLabels,
    partLabelHidden,
    ...(partLabelOffsets.some(Boolean) ? { partLabelOffsets } : {}),
    partContested,
    partOccupied: partContested.map((k) => k !== -1),
    partLocked,
  };
}

/** Removes legend entry `k`: its parts go back to the region's colour, later indices shift down. */
export function removeLegendEntry(s: EditorState, k: number): EditorState {
  const next = cloneState(s);
  next.props.legend.splice(k, 1);
  next.styles = next.styles.map((v) => (v === k ? OWN_COLOUR : v > k ? v - 1 : v));
  return next;
}

/** Moves legend entry `k` by `d` places (up −1, down +1, or further), keeping each part's colour. */
export function moveLegendEntry(s: EditorState, k: number, d: number): EditorState {
  const n = s.props.legend.length;
  const j = k + d;
  if (k < 0 || k >= n || j < 0 || j >= n || j === k) return s;
  const next = cloneState(s);
  const [e] = next.props.legend.splice(k, 1);
  next.props.legend.splice(j, 0, e);
  next.styles = next.styles.map((v) => {
    if (v === k) return j;
    if (k < j && v > k && v <= j) return v - 1;
    if (j < k && v >= j && v < k) return v + 1;
    return v;
  });
  return next;
}

/**
 * Moves part `p` so it ends up at index `to` (parts in between shift by one), with its colour, label
 * and lock. Part order is layer order: a later part is drawn on top where parts overlap.
 */
export function reorderPart(s: EditorState, p: number, to: number): EditorState {
  const n = s.parts.length;
  if (p < 0 || p >= n || to < 0 || to >= n || p === to) return s;
  const order = [...Array(n).keys()];
  order.splice(p, 1);
  order.splice(to, 0, p);
  const inv: number[] = [];
  order.forEach((old, i) => (inv[old] = i));
  const next = cloneState(s);
  next.parts = order.map((i) => next.parts[i]);
  next.styles = order.map((i) => s.styles[i] ?? OWN_COLOUR);
  next.labels = order.map((i) => s.labels[i] ?? "");
  next.labelHidden = order.map((i) => s.labelHidden?.[i] === true);
  if (s.labelOffsets) next.labelOffsets = order.map((i) => s.labelOffsets![i] ?? null);
  next.contested = order.map((i) => ((s.contested[i] ?? -1) >= 0 ? inv[s.contested[i]] : (s.contested[i] ?? -1)));
  next.locked = order.map((i) => s.locked[i] ?? true);
  if (s.owners) next.owners = order.map((i) => s.owners![i] ?? "");
  return next;
}

/**
 * Where "Bring forward" (dir 1) or "Send backward" (dir -1) puts part p: just past the nearest part it
 * overlaps in that direction (so the move always changes what's on top), else one place along; -1 when
 * it's already the top (or bottom) layer. `overlaps` are pairs [i, j] of parts that overlap.
 */
export function layerTarget(n: number, overlaps: readonly (readonly [number, number])[], p: number, dir: 1 | -1): number {
  if (p < 0 || p >= n || (dir > 0 ? p >= n - 1 : p <= 0)) return -1;
  const other = overlaps.flatMap(([i, j]) => (i === p ? [j] : j === p ? [i] : []));
  const ahead = other.filter((q) => (dir > 0 ? q > p : q < p));
  if (!ahead.length) return p + dir;
  return dir > 0 ? Math.min(...ahead) : Math.max(...ahead);
}

/** Colours offered for a new legend entry, in order, skipping ones already in use. */
export const LEGEND_PALETTE = ["#2e86c1", "#28b463", "#f1c40f", "#8e44ad", "#e67e22", "#16a085", "#d35400", "#7f8c8d", "#c0392b", "#1abc9c", "#9b59b6", "#34495e"];

export function nextLegendColour(used: string[]): string {
  const u = new Set(used.map((c) => c.toLowerCase()));
  return LEGEND_PALETTE.find((c) => !u.has(c)) ?? LEGEND_PALETTE[used.length % LEGEND_PALETTE.length];
}
