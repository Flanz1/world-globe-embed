/**
 * Layer groups: hand-picked sets of regions (a "Religion" group holding several religion maps, a "Holy sites" map
 * holding pins) that the embed's legend shows as one section with one switch; a member's pins go with the switch.
 * They replace the older flat `under` list + `underTitle`; that still loads (see regionGroups) and the editor saves
 * the new form.
 */
import type { UnderEntry } from "./region.ts";

export const GROUPS_MAX = 8;
export const GROUP_NAME_MAX = 40;
/** Most regions in all of a region's groups together. */
export const GROUP_REGIONS_MAX = 16;

/** A group of regions shown under the main one: one switch, one fill, its members in order (bottom first). */
export interface LayerGroup {
  name: string;
  regions: UnderEntry[];
  /** Whether it starts shown. Missing: the first group does, the others don't. */
  on?: boolean;
  /** Fill opacity every member is painted with (a member's own `fill` wins). Missing: each region's own. */
  fill?: number;
}

interface GroupSource {
  layerGroups?: LayerGroup[];
  under?: UnderEntry[];
  underTitle?: string;
}

/**
 * The region's layer groups. Without `layerGroups`, the old `under` list: one underlay becomes a group of one
 * named after the old heading (else its own name); several become one group each, so every old toggle stays.
 * `nameOf` gives a region's display name (the id when missing). Members in two groups stay in the first.
 */
export function regionGroups(p: GroupSource, nameOf: (id: string) => string = (id) => id): LayerGroup[] {
  const seen = new Set<string>();
  const clean = (gs: LayerGroup[]): LayerGroup[] =>
    gs
      .map((g) => ({ ...g, regions: g.regions.filter((e) => !seen.has(e.id) && !!seen.add(e.id)) }))
      .filter((g) => g.regions.length)
      .slice(0, GROUPS_MAX);
  if (p.layerGroups) return clean(p.layerGroups);
  const under = p.under ?? [];
  if (!under.length) return [];
  const heading = p.underTitle?.trim();
  if (under.length === 1) {
    const { on, ...e } = under[0];
    return clean([{ name: heading || e.label?.trim() || nameOf(e.id), regions: [{ id: e.id }], on: on ?? true, ...(e.fill !== undefined ? { fill: e.fill } : {}) }]);
  }
  return clean(under.map((e, i) => ({ name: e.label?.trim() || nameOf(e.id), regions: [{ id: e.id }], on: e.on ?? i === 0, ...(e.fill !== undefined ? { fill: e.fill } : {}) })));
}

/** Every region id in the groups, in order (bottom first). */
export const groupRegionIds = (gs: readonly LayerGroup[]): string[] => gs.flatMap((g) => g.regions.map((e) => e.id));

/**
 * The groups as the flat underlay list the embed's stacking works with: every member with its group's fill
 * (its own wins) and the group's start state. A group of one keeps the member's own label out of the way.
 */
export function flatUnder(gs: readonly LayerGroup[]): UnderEntry[] {
  return gs.flatMap((g, gi) => g.regions.map((e) => ({ id: e.id, ...(e.label?.trim() ? { label: e.label.trim() } : {}), on: g.on ?? gi === 0, ...((e.fill ?? g.fill) !== undefined ? { fill: (e.fill ?? g.fill)! } : {}) })));
}

/** One legend section of the embed: the group's name and the ids of its members. */
export interface LegendGroup {
  /** The group's name. */
  n: string;
  /** Member region ids. */
  ids: string[];
}

/** Whether a name is a usable group name (a trimmed, non-empty string). */
export const cleanName = (v: unknown): string => (typeof v === "string" ? v.trim().slice(0, GROUP_NAME_MAX) : "");

/**
 * The properties with the older `under` + `underTitle` turned into layerGroups (the same sections the embed already
 * shows), the older fields dropped. Nothing changes for a region that has neither.
 */
export function migrateGroups<P extends GroupSource>(p: P, regionName?: (id: string) => string): P {
  const { under } = p;
  const next: P = { ...p };
  delete next.under;
  delete next.underTitle;
  if (under?.length && !p.layerGroups) next.layerGroups = regionGroups(p, regionName);
  else if (p.layerGroups) next.layerGroups = p.layerGroups;
  if (!next.layerGroups?.length) delete next.layerGroups;
  return next;
}
