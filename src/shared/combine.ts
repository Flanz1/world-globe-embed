/**
 * Combining several saved regions into one new region. Pure data: the admin page shows the result in
 * the editor as a new, unsaved region, so the originals are never touched.
 */
import { GROUPS_MAX, groupRegionIds, regionGroups } from "./groups.ts";
import { MAX_VERTICES, polygonsOf, vertexCount, type Position, type RegionGeometry } from "./geo.ts";
import {
  DEFAULT_FILL_OPACITY,
  LEGEND_LABEL_MAX,
  LEGEND_MAX,
  OWN_COLOUR,
  REGION_COLOR,
  migrateZoneColours,
  normalizePartOccupied,
  normalizePartLabels,
  normalizePartLegend,
  displayName,
  NAME_MAX,
  type LegendEntry,
  type LinkedNames,
  UNDER_MAX,
  type RegionFeature,
  type RegionProperties,
} from "./region.ts";

/** Most parts a region may have (schema maxItems of partLabels / partLegend / partContested). */
export const PARTS_MAX = 1000;

/** Where a region was drawn: the slot that shows it and the map image its coordinates belong to. */
export interface RegionBase {
  slot: string;
  map: string;
}

export const baseKey = (b: RegionBase) => `${b.slot}\u0000${b.map}`;

/** The distinct (slot, map) pairs the regions were drawn on, in first-seen order, with the region ids on each. */
export function regionBases(sources: readonly RegionFeature[]): (RegionBase & { ids: string[] })[] {
  const out = new Map<string, RegionBase & { ids: string[] }>();
  for (const f of sources) {
    const b = { slot: f.properties.slot, map: f.properties.map };
    const k = baseKey(b);
    if (!out.has(k)) out.set(k, { ...b, ids: [] });
    out.get(k)!.ids.push(f.id);
  }
  return [...out.values()];
}

/** A default name for the combined region: the source names joined ("Albesan + Bassira"), or the first one's and "combined" when that is too long. */
export function combinedName(sources: readonly RegionFeature[]): string {
  const names = sources.map((f) => displayName(f.properties, f.id));
  const joined = names.length > 3 ? `${names[0]} combined` : names.join(" + ");
  return (joined.length > NAME_MAX ? `${names[0]} combined` : joined).slice(0, NAME_MAX);
}

export interface CombineResult {
  /** The new region, or null when the regions can't be combined (see errors). */
  feature: RegionFeature | null;
  /** Why it couldn't be combined. */
  errors: string[];
  /** Things that changed on the way, to tell the user (renamed legend entries, …). */
  notes: string[];
}

export const hex6 = (c: string) => (c.length === 4 ? `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}` : c).toLowerCase();
const safeColour = (c: unknown, fallback: string) => (typeof c === "string" && REGION_COLOR.test(c) ? hex6(c) : fallback);

/** The label a source region's own colour gets in a combined legend (its colour label, else its name, else its id made readable). */
export function ownLabel(p: { colorLabel?: string; name?: string }, id: string): string {
  return (typeof p.colorLabel === "string" && p.colorLabel.trim()) || displayName(p, id);
}

/** `label` as a linked region's own names rename it (colour and label as in the linked regions), else unchanged. */
function renamed(names: LinkedNames | undefined, label: string, color: string): string {
  const hit = names?.legend?.find((e) => e.from === label.slice(0, LEGEND_LABEL_MAX) && hex6(e.color) === color);
  return hit ? hit.label : label;
}

/** `label`, or `label (2)`, `label (3)`, … — the first that isn't in `used`, kept within the length limit. */
function freeLabel(label: string, used: Set<string>): string {
  if (!used.has(label)) return label;
  for (let i = 2; ; i++) {
    const suffix = ` (${i})`;
    const l = label.slice(0, LEGEND_LABEL_MAX - suffix.length) + suffix;
    if (!used.has(l)) return l;
  }
}

/**
 * Merges `sources` (in order; the first is the base for the region-wide settings) into one region with
 * every part of every source: geometry, part labels, colours (each source's own colour becomes a
 * legend entry where it differs from the base's), and legend entries, in order (later sources' parts are drawn on top). Legend labels
 * that clash (same text, different colour) get a " (2)" suffix; identical entries are shared.
 */
export function combineRegions(sources: readonly RegionFeature[], target: { id: string; base: RegionBase }, minSources = 2, names?: LinkedNames): CombineResult {
  const errors: string[] = [];
  const notes: string[] = [];
  if (sources.length < minSources || !sources.length) return { feature: null, errors: ["Pick at least two maps to combine."], notes };

  const first = sources[0].properties;
  const colour = safeColour(first.color, "#c0392b");
  const legend: LegendEntry[] = [];
  const used = new Set<string>();
  /** Index of an existing identical entry (same label and colour), or a new entry. */
  const entryFor = (label: string, color: string, from: string): number => {
    const l = renamed(names, label, color).slice(0, LEGEND_LABEL_MAX);
    const same = legend.findIndex((e) => e.label === l && e.color === color);
    if (same >= 0) return same;
    const free = freeLabel(l, used);
    if (free !== l) notes.push(`Legend entry "${l}" from ${from} renamed "${free}" (that label already has another colour).`);
    used.add(free);
    legend.push({ label: free, color });
    return legend.length - 1;
  };

  let baseUsesOwn = false;
  const polygons: Position[][][] = [];
  const labels: string[] = [];
  const hidden: boolean[] = [];
  const styles: number[] = [];
  const occupied: boolean[] = [];

  for (const [si, f] of sources.entries()) {
    const p = f.properties;
    const polys = polygonsOf(f.geometry);
    const n = polys.length;
    const srcLegend = Array.isArray(p.legend) ? p.legend.slice(0, LEGEND_MAX) : [];
    const partLegend = migrateZoneColours(normalizePartLegend(Array.isArray(p.partLegend) ? p.partLegend : undefined, n, srcLegend.length), Array.isArray(p.partContested) ? p.partContested : undefined);
    // Legend entries this source's parts use, mapped into the combined legend. Unused entries are kept too.
    const map = srcLegend.map((e) => entryFor(String(e?.label ?? ""), safeColour(e?.color, "#7f8c8d"), f.id));
    if (si === 0) baseUsesOwn = partLegend.some((k) => k === OWN_COLOUR);
    const own = safeColour(p.color, colour);
    let ownIndex = OWN_COLOUR;
    if (si > 0 && own !== colour && partLegend.some((k) => k === OWN_COLOUR)) {
      const name = ownLabel(p, f.id);
      ownIndex = entryFor(name, own, f.id);
    }
    // Older regions have one name instead of part labels: it becomes the first part's label (as in the editor).
    const legacy = !Array.isArray(p.partLabels) && p.name && (p.label ?? true) ? [p.name] : undefined;
    const partLabels = normalizePartLabels(Array.isArray(p.partLabels) ? p.partLabels : legacy, n);
    const occ = normalizePartOccupied(Array.isArray(p.partOccupied) ? p.partOccupied : undefined, Array.isArray(p.partContested) ? p.partContested : undefined, n);
    for (let i = 0; i < n; i++) {
      occupied.push(occ[i]);
      polygons.push(polys[i]);
      labels.push(partLabels[i]);
      hidden.push(p.partLabelHidden?.[i] === true);
      styles.push(partLegend[i] === OWN_COLOUR ? ownIndex : map[partLegend[i]]);
    }
  }

  if (legend.length > LEGEND_MAX)
    errors.push(`Too many legend colours: ${legend.length} (max ${LEGEND_MAX}). Combine fewer maps or merge colours first.`);
  if (polygons.length > PARTS_MAX) errors.push(`Too many parts: ${polygons.length} (max ${PARTS_MAX}).`);
  const geometry: RegionGeometry = polygons.length === 1 ? { type: "Polygon", coordinates: polygons[0] } : { type: "MultiPolygon", coordinates: polygons };
  const vertices = vertexCount(geometry);
  if (vertices > MAX_VERTICES) errors.push(`Too many vertices: ${vertices} (max ${MAX_VERTICES.toLocaleString("en")}). Leave some maps out.`);

  const others = regionBases(sources).filter((b) => baseKey(b) !== baseKey(target.base));
  for (const b of others)
    notes.push(
      b.map !== target.base.map
        ? `${b.ids.join(", ")} ${b.ids.length > 1 ? "were" : "was"} drawn on base map "${b.map}", not "${target.base.map}": ${b.ids.length > 1 ? "their" : "its"} areas don't move, so they only line up if both layouts match.`
        : `${b.ids.join(", ")} ${b.ids.length > 1 ? "move" : "moves"} from slot "${b.slot}" to "${target.base.slot}" (same base map).`,
    );
  if (errors.length) return { feature: null, errors, notes };
  if (new Set(sources.map((f) => f.properties.label ?? true)).size > 1)
    notes.push("The combined map shows part labels. To hide them, turn off Part labels in the editor.");

  const desc = sources.map((f) => f.properties.description?.trim()).find((d) => d);
  const legendTitle = (names?.legendTitle !== undefined ? names.legendTitle.trim() : sources.map((f) => f.properties.legendTitle?.trim()).find((t) => t)) ?? "";
  // The first region's own colour is labelled with its colour label, else its name (when some of its parts use that colour).
  const baseLabel = (typeof first.colorLabel === "string" && first.colorLabel.trim()) || (baseUsesOwn && typeof first.name === "string" ? first.name.trim() : "");
  const colorLabel = names?.colorLabel !== undefined ? names.colorLabel.trim().slice(0, LEGEND_LABEL_MAX) : baseLabel.slice(0, LEGEND_LABEL_MAX);
  const feature: RegionFeature = {
    $schema: "../../schema/region.schema.json",
    type: "Feature",
    id: target.id,
    properties: {
      slot: target.base.slot,
      map: target.base.map,
      color: colour,
      ...(colorLabel ? { colorLabel } : {}),
      fillOpacity: first.fillOpacity ?? DEFAULT_FILL_OPACITY,
      label: sources.some((f) => f.properties.label ?? true),
      ...(desc ? { description: desc } : {}),
      ...(legendTitle ? { legendTitle } : {}),
      ...(legend.length ? { legend, partLegend: styles } : {}),
      partLabels: labels,
      ...(occupied.some(Boolean) ? { partOccupied: occupied } : {}),
      ...(hidden.some(Boolean) ? { partLabelHidden: hidden } : {}),
    },
    geometry,
  };
  return { feature, errors, notes };
}

/** Most regions a linked combined region links (one save writes them and the linked region: at most 24 files). */
export const LINKED_MAX = 23;

export interface LinkedResult {
  /** The linked region rebuilt from its regions as they are now, or null (then the stored snapshot stands). */
  feature: RegionFeature | null;
  /** Linked ids with no usable region (deleted, itself linked, or on another slot). */
  missing: string[];
  errors: string[];
}

/**
 * The settings a linked combined region keeps of its own, not taken from the regions it links: its pins' legend
 * words, layer and border settings, and its place on the timeline (from / to / eraOf). Its layers (under,
 * underTitle, layerGroups), names and save stamps are handled by the callers.
 */
export function linkedOwnProps(p: RegionProperties): Partial<RegionProperties> {
  return {
    ...(p.pinLegend ? { pinLegend: p.pinLegend } : {}),
    ...(p.underClip === false ? { underClip: false } : {}),
    ...(p.ownToggle ? { ownToggle: true } : {}),
    ...(typeof p.layerFill === "number" ? { layerFill: p.layerFill } : {}),
    ...(p.layerLabel ? { layerLabel: p.layerLabel } : {}),
    ...(p.provinceBorders?.length ? { provinceBorders: p.provinceBorders } : {}),
    ...(p.nationalBorders ? { nationalBorders: true } : {}),
    ...(p.internalBorders ? { internalBorders: true } : {}),
    ...(p.colorStripe ? { colorStripe: p.colorStripe } : {}),
    ...(p.basemapStyle ? { basemapStyle: p.basemapStyle } : {}),
    ...(typeof p.basemapBrightness === "number" ? { basemapBrightness: p.basemapBrightness } : {}),
    ...(p.fillBlend ? { fillBlend: p.fillBlend } : {}),
    ...(p.frame ? { frame: p.frame } : {}),
    ...(p.legendPosition ? { legendPosition: p.legendPosition } : {}),
    ...(p.legendUnified ? { legendUnified: true } : {}),
    ...(p.annotations?.length ? { annotations: p.annotations } : {}),
    ...(p.pinStyle ? { pinStyle: p.pinStyle } : {}),
    ...(typeof p.from === "number" ? { from: p.from } : {}),
    ...(typeof p.to === "number" ? { to: p.to } : {}),
    ...(p.eraOf ? { eraOf: p.eraOf } : {}),
  };
}

/**
 * A linked combined region (`properties.linked`) rebuilt from the regions it links, as they are now: their
 * parts, labels and colours combined (combineRegions), under the linked region's own id, slot and map,
 * keeping its link list and who made it. Linked regions aren't followed (no chains).
 */
export function resolveLinked(f: RegionFeature, lookup: (id: string) => RegionFeature | undefined): LinkedResult {
  const ids = f.properties.linked ?? [];
  const sources: RegionFeature[] = [];
  const missing: string[] = [];
  for (const id of ids) {
    const s = id === f.id ? undefined : lookup(id);
    if (s && !s.properties.linked && s.properties.slot === f.properties.slot) sources.push(s);
    else missing.push(id);
  }
  if (!sources.length) return { feature: null, missing, errors: [] };
  const names = f.properties.linkedNames;
  const r = combineRegions(sources, { id: f.id, base: { slot: f.properties.slot, map: f.properties.map } }, 1, names);
  if (!r.feature) return { feature: null, missing, errors: r.errors };
  const p = f.properties;
  r.feature.properties = {
    ...(p.name ? { name: p.name } : {}),
    ...r.feature.properties,
    linked: [...ids],
    ...(names ? { linkedNames: names } : {}),
    ...(p.under?.length ? { under: p.under } : {}),
    ...(p.layerGroups?.length ? { layerGroups: p.layerGroups } : {}),
    ...(p.underTitle ? { underTitle: p.underTitle } : {}),
    ...linkedOwnProps(p),
    ...(p.created ? { created: p.created } : {}),
    ...(p.createdBy ? { createdBy: p.createdBy } : {}),
    ...(p.updated ? { updated: p.updated } : {}),
    ...(p.updatedBy ? { updatedBy: p.updatedBy } : {}),
  };
  if (f.$schema) r.feature.$schema = f.$schema;
  return { feature: r.feature, missing, errors: [] };
}

/**
 * Regions shown under a linked combined region are shown under every region it links too (so adding one in the
 * combined view puts it on all its children). A child keeps its own underlays first and never goes under itself.
 * Changes `regions` (the resolved ones) in place.
 */
export function inheritLinkedUnder(regions: Map<string, RegionFeature>): void {
  for (const region of [...regions.values()]) {
    const groups = region.properties.linked && regionGroups(region.properties);
    if (!groups?.length) continue;
    for (const cid of region.properties.linked!) {
      const child = regions.get(cid);
      if (!child || child.properties.linked || child.properties.slot !== region.properties.slot) continue;
      const have = regionGroups(child.properties);
      const taken = new Set(groupRegionIds(have));
      let room = UNDER_MAX - taken.size;
      // Same-named groups merge, so a Religion group on the link and on a child stay one section.
      const merged = have.map((g) => ({ ...g, regions: [...g.regions] }));
      let changed = false;
      for (const g of groups) {
        const extra = g.regions.filter((e) => e.id !== cid && !taken.has(e.id)).slice(0, Math.max(0, room));
        if (!extra.length) continue;
        room -= extra.length;
        extra.forEach((e) => taken.add(e.id));
        changed = true;
        const same = merged.find((m) => m.name === g.name);
        if (same) same.regions.push(...extra);
        else merged.push({ ...g, regions: extra });
      }
      if (!changed) continue;
      const rest = { ...child.properties };
      delete rest.under;
      delete rest.underTitle;
      regions.set(cid, { ...child, properties: { ...rest, layerGroups: merged.slice(0, GROUPS_MAX) } });
    }
  }
}
