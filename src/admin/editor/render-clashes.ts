/** Overlaps between the region's own parts (render.ts): worked out once per change (only the moving parts' pairs during a drag), and the side panel's list of them. */
import { findClashes, prepare, type Prepared } from "../../shared/clash.ts";
import { closeRing, type RegionGeometry } from "../../shared/geo.ts";
import { paintSpecOf, type Clashes } from "../../shared/region-paint.ts";
import { h } from "../dom.ts";
import { plural } from "../helpers.ts";
import { isOccupied, type Parts } from "./model.ts";
import type { EditorCtx } from "./ctx.ts";

/** The overlaps between the parts, for one history version (and the paint spec they were worked out with). */
export type ClashState = { version: number; parts: Parts; preps: Prepared[]; clashes: Clashes; spec: ReturnType<typeof paintSpecOf> };

/** The parts as one closed MultiPolygon (what the overlaps and the paint spec are worked out from). */
export const asGeometry = (p: Parts): RegionGeometry => ({ type: "MultiPolygon", coordinates: p.map((rings) => rings.map(closeRing)) });

export interface RenderClashes {
  beginClashDrag: (moving: Iterable<number>) => void;
  clashState: () => ClashState;
  endClashDrag: () => void;
  partName: (p: number) => string;
  syncClashList: (cs: ClashState) => void;
}

export function createRenderClashes(c: EditorCtx): RenderClashes {
  const { hist, parts } = c;
  const { clashList, clashChip, overlapsBox } = c.ui;
  /*
   * ── Overlaps (clashes) between this region's own parts ──
   * Neighbours (other regions on the slot) are separate maps: they're drawn as outlines to trace against
   * and snap to, but never compared with this region, so they never cover or mark its parts.
   */
  let clashCache: ClashState | null = null;
  /** During a drag: the clashes where it began, and which parts the drag moves. */
  let dragBase: { cs: ClashState; moving: Set<number> } | null = null;
  /**
   * Clashes and the paint spec for the current parts, recomputed only when they change (not on pan or
   * zoom). While a drag moves some parts, only the pairs involving those parts are tested again.
   */
  const own0 = () => !!hist.state.owners;
  function clashState(): ClashState {
    if (clashCache && clashCache.version === hist.version) return clashCache;
    const ps = parts();
    let preps: Prepared[];
    let clashes: Clashes;
    const base = dragBase && hist.dragging && dragBase.cs.preps.length === ps.length ? dragBase : null;
    if (clashCache && clashCache.parts === ps && !own0()) {
      // Only a property changed (colour, label, opacity…): the geometry is the same objects, so the overlaps are too.
      preps = clashCache.preps;
      clashes = clashCache.clashes;
    } else if (ps.length < 2) {
      // One part can't overlap anything: nothing to prepare (a big ring would cost milliseconds per drag move).
      preps = [];
      clashes = { internal: [] };
    } else if (base && base.moving.size < ps.length) {
      const mv = base.moving;
      preps = ps.map((r, i) => (mv.has(i) ? prepare(r) : base.cs.preps[i]));
      clashes = {
        internal: [...base.cs.clashes.internal.filter(([i, j]) => !mv.has(i) && !mv.has(j)), ...findClashes(preps, mv)],
      };
    } else {
      preps = ps.map((r) => prepare(r));
      clashes = { internal: findClashes(preps) };
    }
    const st = hist.state;
    const occupied = ps.map((_, p) => isOccupied(st, p));
    // Editing several regions together: each region is its own map, so only its own parts overlap (as in the embed).
    const own = st.owners;
    if (own) clashes = { internal: clashes.internal.filter(([i, j]) => own[i] === own[j]) };
    const spec = paintSpecOf({ color: st.props.color, legend: st.props.legend, parts: st.styles, ...(occupied.some(Boolean) ? { occupied } : {}), geometry: asGeometry(ps), ...(st.lines?.length ? { provinceBorders: st.lines } : {}), ...(st.props.nationalBorders ? { nationalBorders: true } : {}) }, clashes);
    clashCache = { version: hist.version, parts: ps, preps, clashes, spec };
    return clashCache;
  }
  /** Call when a drag starts: later clashState() calls only re-test the moving parts. */
  function beginClashDrag(moving: Iterable<number>): void {
    dragBase = { cs: clashState(), moving: new Set(moving) };
  }
  const partName = (p: number): string => {
    const t = hist.state.labels[p]?.trim();
    return t ? `part ${p + 1} (${t})` : `part ${p + 1}`;
  };
  let clashListVersion = -1;
  /** The side panel's list of overlaps (plain text only: labels and names are untrusted). */
  function syncClashList(cs: ClashState): void {
    if (clashListVersion === cs.version || hist.dragging) return;
    clashListVersion = cs.version;
    const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
    const rows: HTMLElement[] = [];
    for (const [i, j] of cs.clashes.internal) {
      const [lo, hi] = i < j ? [i, j] : [j, i];
      const contested = c.partColour(hi) !== c.partColour(lo);
      const [oh, ol] = [isOccupied(hist.state, hi), isOccupied(hist.state, lo)];
      rows.push(
        h(
          "li",
          { dataset: { clash: `${i}:${j}` } },
          oh !== ol
            ? `${cap(partName(oh ? hi : lo))} occupies part of ${partName(oh ? lo : hi)}`
            : oh
              ? `${cap(partName(lo))} and ${partName(hi)} overlap (both occupied areas)`
              : !contested
                ? `${cap(partName(lo))} and ${partName(hi)} overlap (same colour)`
                : `${cap(partName(lo))} and ${partName(hi)}: contested, striped in both colours`,
        ),
      );
    }
    // No overlaps: no chip and no list (nothing is shown).
    clashList.replaceChildren(...rows);
    clashChip.textContent = plural(rows.length, "overlap");
    clashChip.title = rows.length ? `Where parts overlap: ${plural(rows.length, "overlap")}` : "";
    clashChip.hidden = !rows.length;
    if (!rows.length) {
      overlapsBox.hidden = true;
      clashChip.setAttribute("aria-expanded", "false");
    }
  }

  function endClashDrag(): void {
    dragBase = null;
  }

  return { beginClashDrag, clashState, endClashDrag, partName, syncClashList };
}
