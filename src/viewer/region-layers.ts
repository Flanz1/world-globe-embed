/**
 * What a region embed shows of stacked regions and layers, shared by the globe and flat viewers: which members exist in
 * the embed's year and which are switched off (the region to paint), the main legend list, and the legend's layer
 * switches. Split out of region-ui.ts, which re-exports it.
 */
import { mergeRegions, type LegendEntry, type RegionData } from "../shared/region.ts";
import { legendRowsFor } from "../shared/region-paint.ts";
import { activeAt, hasDates } from "../shared/timeline.ts";
import { currentYear } from "./timeline.ts";
import type { LegendSection, makeLegend } from "./region-legend.ts";

/** A region with nothing in it: what an embed paints for a region in a year it doesn't exist. */
export const emptyRegion = (r: RegionData): RegionData => ({
  ...r,
  colorLabel: "",
  legend: [],
  parts: [],
  labels: [],
  geometry: { type: "MultiPolygon", coordinates: [] },
  occupied: undefined,
  labelHidden: undefined,
  provinceBorders: undefined,
  members: undefined,
  clip: undefined,
});

/**
 * Whether a region (or a member of a stack) exists in `year` (shared/timeline.ts): an underlay goes with the region
 * it's under. `byId` finds that region among the stack's members.
 */
export function aliveAt(m: RegionData, year: number | null, byId?: ReadonlyMap<string, RegionData>): boolean {
  if (year === null) return true;
  if (!activeAt(m, year)) return false;
  const host = m.underOf ? byId?.get(m.underOf) : undefined;
  return !host || activeAt(host, year);
}

/** Which of a region's members (or the region itself) exist in `year`, as a short key; "" when dates don't matter. */
export function aliveKey(r: RegionData, year: number | null): string {
  if (year === null) return "";
  const list = r.members ?? [r];
  if (!list.some(hasDates)) return "";
  const byId = new Map(list.map((m) => [m.id, m]));
  return list.map((m) => (aliveAt(m, year, byId) ? "1" : "0")).join("");
}

/**
 * Stacked regions (?regions=a,b,c): which are shown. `of(r)` is the region to paint: r without the hidden
 * ones and without those that don't exist in the embed's year (timeline.ts), the same object for the same
 * state (so painters can cache on it). The last one can't be hidden.
 */
export function makeVisibility(): { hidden: Set<string>; /** Ids of regions with a legend section of their own (layer groups): their colours are not in the main list. */ grouped: Set<string>; of(r: RegionData): RegionData } {
  const hidden = new Set<string>();
  const grouped = new Set<string>();
  let last: { r: RegionData; key: string; out: RegionData } | null = null;
  return {
    hidden,
    grouped,
    of(r) {
      const year = currentYear();
      const alive = aliveKey(r, year);
      if (!alive && (!r.members || !hidden.size)) return r;
      const key = `${[...hidden].sort().join(",")}|${alive}`;
      if (last && last.r === r && last.key === key) return last.out;
      let out: RegionData;
      if (!r.members) out = aliveAt(r, year) ? r : emptyRegion(r);
      else {
        const byId = new Map(r.members.map((m) => [m.id, m]));
        const top = r.members[r.members.length - 1];
        // A region over its underlays takes them with it when it doesn't exist that year.
        const shown = r.clip && !aliveAt(top, year, byId) ? [] : r.members.filter((m) => aliveAt(m, year, byId) && !hidden.has(m.id) && !(m.underOf && hidden.has(m.underOf)));
        const topHidden = !!r.clip && hidden.has(top.id);
        // Still a map over its layers only while the map itself is among those shown.
        out = shown.length ? mergeRegions(shown, r.clip && !topHidden, !!r.layered && shown[shown.length - 1] === top) : alive ? emptyRegion(r) : r;
      }
      last = { r, key, out };
      return out;
    },
  };
}

/** The main legend list: the colours of what is shown, minus the regions that list theirs in a layer section. */
export function mainLegendRows(shown: RegionData, visible: { grouped: ReadonlySet<string> }): LegendEntry[] {
  if (!visible.grouped.size) return legendRowsFor(shown);
  if (!shown.members) return visible.grouped.has(shown.id) ? [] : legendRowsFor(shown);
  return legendRowsFor(shown, (m) => !visible.grouped.has(m.id));
}

/**
 * The legend's layer switches. A layer group (`layers.groups`: name + member ids) is one section with one switch and
 * its members' colours; any other region gets a switch of its own, named by `layers.names` (else its name or id).
 * The last shown region stays on (its switch snaps back).
 */
export function setupLayers(
  legend: { layers: ReturnType<typeof makeLegend>["layers"] },
  r: RegionData,
  visible: ReturnType<typeof makeVisibility>,
  redraw: () => void,
  layers?: { names: Record<string, string>; title: string; hidden: string[]; own?: boolean; groups?: { n: string; ids: string[] }[] },
): () => void {
  const members = r.members;
  visible.grouped.clear();
  if (!members) {
    // No switches: nothing is hidden (an earlier stack's, e.g. another era's, ids no longer apply).
    visible.hidden.clear();
    legend.layers([], visible.hidden, () => {});
    return () => {};
  }
  // A region over its underlays is always shown, with no toggle, unless it is given one of its own (layers.own).
  const top = layers?.own === false || (r.clip && !layers?.own) ? members[members.length - 1] : undefined;
  const byId = new Map(members.map((m) => [m.id, m]));
  const taken = new Set<string>();
  const sections: LegendSection[] = [];
  for (const g of layers?.groups ?? []) {
    const ids = g.ids.filter((id) => byId.has(id) && id !== top?.id && !taken.has(id));
    if (!ids.length || !g.n.trim()) continue;
    ids.forEach((id) => (taken.add(id), visible.grouped.add(id)));
    const set = new Set(ids);
    sections.push({ ids, name: g.n.trim(), rows: legendRowsFor(r, (m) => set.has(m.id)) });
  }
  // Regions outside any group: a switch each, in order.
  for (const m of members) if (m !== top && !taken.has(m.id)) sections.push({ ids: [m.id], name: layers?.names[m.id]?.trim() || m.name || m.id, rows: [] });
  visible.hidden.clear();
  for (const id of layers?.hidden ?? []) if (id !== top?.id) visible.hidden.add(id);
  // Only the sections with a region that exists in the embed's year (rebuilt when the year changes).
  const now = (sec: LegendSection): boolean => sec.ids.some((id) => byId.has(id) && aliveAt(byId.get(id)!, currentYear(), byId));
  const build = (): void =>
    legend.layers(sections.filter(now), visible.hidden, (ids, show) => {
      if (show) ids.forEach((id) => visible.hidden.delete(id));
      else {
        const nextHidden = new Set([...visible.hidden, ...ids]);
        // Shown and existing in the embed's year: hiding the last region of that year leaves nothing either.
        const year = currentYear();
        const left = members.some((m) => !nextHidden.has(m.id) && !(m.underOf && nextHidden.has(m.underOf)) && aliveAt(m, year, byId));
        if (top || left) ids.forEach((id) => visible.hidden.add(id));
        else return build();
      }
      redraw();
    });
  build();
  return build;
}
