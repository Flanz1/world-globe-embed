/** Overlaps between the region's own parts (render.ts): worked out once per change (clash-cache.ts), and the side panel's list of them. */
import type { Prepared } from "../../shared/clash.ts";
import { closeRing, type RegionGeometry } from "../../shared/geo.ts";
import { paintSpecOf, type Clashes } from "../../shared/region-paint.ts";
import { h } from "../dom.ts";
import { plural } from "../helpers.ts";
import { overlapsOf, type Overlaps } from "./clash-cache.ts";
import { isOccupied, type Parts } from "./model.ts";
import type { EditorCtx } from "./ctx.ts";

/** The overlaps between the parts, for one history version (and the paint spec they were worked out with). */
export type ClashState = { version: number; parts: Parts; preps: Prepared[]; clashes: Clashes; spec: ReturnType<typeof paintSpecOf> };

/** The parts as one closed MultiPolygon (what the overlaps and the paint spec are worked out from). */
export const asGeometry = (p: Parts): RegionGeometry => ({ type: "MultiPolygon", coordinates: p.map((rings) => rings.map(closeRing)) });

export interface RenderClashes {
  clashState: () => ClashState;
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
  /** The overlaps last worked out: the next state's start from them. */
  let found: Overlaps | null = null;
  /** Clashes and the paint spec for the current parts, recomputed only when they change (not on pan or zoom). */
  function clashState(): ClashState {
    if (clashCache && clashCache.version === hist.version) return clashCache;
    const ps = parts();
    found = overlapsOf(ps, found);
    const st = hist.state;
    const occupied = ps.map((_, p) => isOccupied(st, p));
    // Editing several regions together: each region is its own map, so only its own parts overlap (as in the embed).
    const own = st.owners;
    const clashes: Clashes = { internal: own ? found.pairs.filter(([i, j]) => own[i] === own[j]) : found.pairs };
    const spec = paintSpecOf(
      {
        color: st.props.color,
        ...(st.props.colorStripe ? { colorStripe: st.props.colorStripe } : {}),
        legend: st.props.legend,
        parts: st.styles,
        ...(occupied.some(Boolean) ? { occupied } : {}),
        geometry: asGeometry(ps),
        ...(st.lines?.length ? { provinceBorders: st.lines } : {}),
        ...(st.props.nationalBorders ? { nationalBorders: true } : {}),
        ...(st.props.internalBorders ? { internalBorders: true } : {}),
      },
      clashes,
    );
    clashCache = { version: hist.version, parts: ps, preps: found.preps, clashes, spec };
    return clashCache;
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
              ? `${cap(partName(lo))} and ${partName(hi)} overlap (both contested areas)`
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

  return { clashState, partName, syncClashList };
}
