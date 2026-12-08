/**
 * The boot script's region planner: from the slot's region index, the start year and the URL (?region=, ?regions=,
 * ?under=, ?pins=, ?label=, …), which region (or which era of it) and which stacked regions and underlays to fetch,
 * the pins they bring, the legend's layers and how the region is framed. Pure: boot.ts does the fetching and touches the DOM.
 * It is bundled into the inline boot script (no chunk or request of its own), so keep it small.
 */
import { REGION_ID, parseRegionIds, underFill, type RegionIndexEntry, type UnderEntry } from "../shared/region.ts";
import { eraAt, eraGroup, type Era } from "../shared/eras.ts";
import type { LegendsByMap } from "../shared/pins.ts";
import type { RegionContext } from "./contract.ts";

/** What the planner reads besides the URL. */
export interface RegionPlanInput {
  /** The slot's region index (BootData.regions). */
  regions?: Record<string, RegionIndexEntry>;
  /** The admin preview page (BootData.maps): it shows one region, which the admin page sends by message. */
  preview: boolean;
  /** The start year (cfg.year, from startYear), or null when dates are ignored. */
  year?: number | null;
}

/** One file of stacked regions (?regions=): a region, or (with `host`) one of its underlays, which goes just below it, cut to it. */
export interface StackItem {
  id: string;
  host?: string;
  label?: string;
  on?: boolean;
  clip?: boolean;
  fill?: number;
}

type Layers = NonNullable<RegionContext["layers"]>;

/** A region that is there: what to fetch and how to show it. */
export interface FoundRegion {
  /** The files in draw order: ?region= its underlays then itself; ?regions= the ones in the index. */
  ids: string[];
  /** ?regions=: each region preceded by its underlays (empty for ?region=). */
  stack: StackItem[];
  /** The legend's layers known from the index (stacked regions or a region with underlays); the preview gets its own by message. */
  layers?: Layers;
  label: RegionContext["label"];
  key: boolean;
  dim: boolean;
  toggle: boolean;
  lock: boolean;
  explicit: RegionContext["explicit"];
  fitted: boolean;
  bounds?: RegionContext["bounds"];
}

/** The plan for an embed that asks for a region. */
export interface RegionPlan {
  /** The region asked for, or the era of its group active at the start year (?regions=: the first one, or ""). */
  regionId: string;
  /** ?regions=: the ids asked for, in order (the last on top); null for ?region=. */
  stacked: string[] | null;
  /** regionId's index entry. */
  entry?: RegionIndexEntry;
  /** ?region=: the region's own underlays that are in the index (none with under=0, stacked or in the preview). */
  under: UnderEntry[];
  /** ?region= of a region with eras: its group (empty otherwise). */
  eras: Era[];
  /** The pins the region shows by itself (cfg.pins, and cfg.pinWords when any): none when the URL has ?pins=. */
  pins?: { sel: string; words?: LegendsByMap };
  /** null when the region isn't there ("Map not found"). */
  found: FoundRegion | null;
}

/** A lookup in the region index that ignores inherited keys. */
export function indexLookup(regions: Record<string, RegionIndexEntry> | undefined): (id: string) => RegionIndexEntry | undefined {
  return (id) => (regions && Object.prototype.hasOwnProperty.call(regions, id) ? regions[id] : undefined);
}

/** A region's underlays that are in the index (not itself), or none with ?under=0. */
export function underlaysOf(inIndex: (id: string) => RegionIndexEntry | undefined, id: string, q: URLSearchParams): UnderEntry[] {
  const e = inIndex(id);
  return q.get("under") !== "0" && e?.u ? e.u.filter((u) => u.id !== id && inIndex(u.id)) : [];
}

/** The legend's layers of region `id` over its underlays `us` (not empty). */
export function underLayers(id: string, e: RegionIndexEntry | undefined, us: UnderEntry[]): Layers {
  return {
    names: { ...Object.fromEntries(us.map((u) => [u.id, u.label ?? ""])), [id]: e?.ul ?? "" },
    title: "",
    ...(e?.lg?.length ? { groups: e.lg } : {}),
    own: e?.ot === true,
    hidden: us.filter((u, i) => (u.on === undefined ? i > 0 : !u.on)).map((u) => u.id),
  };
}

/** The id an underlay of stacked regions is shown under: `<id>@<region>`, as one underlay can serve several regions. */
export const stackId = (s: { id: string; host?: string }): string => `${s.id}@${s.host}`;

/** What the embed's URL asks for in the way of regions, or null when it asks for none. */
export function planRegion(input: RegionPlanInput, q: URLSearchParams): RegionPlan | null {
  const { regions, preview, year } = input;
  const inIndex = indexLookup(regions);
  // ?regions=a,b,c stacks several regions of the slot (the last on top); not in the admin preview, which shows one region.
  const stacked = !preview && q.has("regions") ? parseRegionIds(q.get("regions")) : null;
  const asked = stacked ? (stacked[0] ?? "") : q.get("region");
  // ?region=<id> of a region with eras: the era of its group active at the start year (the slider swaps them later).
  const eras =
    asked && !stacked && !preview && regions
      ? eraGroup((id) => {
          const e = inIndex(id);
          return e && { from: e.f, to: e.t, eraOf: e.e };
        }, Object.keys(regions), asked)
      : [];
  const regionId = asked !== null && eras.length && year != null ? (eraAt(eras, year) ?? asked) : asked;
  if (regionId === null) return null;
  const entry = inIndex(regionId);
  // region=<id>: the region's own underlays go below it (under=0 leaves them out).
  const under = !stacked && !preview ? underlaysOf(inIndex, regionId, q) : [];
  // A region shows its own pins and those of the regions in its layers (they go with their layer switches); stacked regions
  // (?regions=a,b) each show their own. Unless the embed code says otherwise (?pins=0 turns them off).
  // A region's pins are named `region:<id>` so a region called "city" can't select every city.
  const ownPins = preview
    ? []
    : stacked
      ? stacked.filter((id) => inIndex(id)?.rp?.includes(id))
      : (entry?.rp ?? []).filter((id) => id === regionId || under.some((e) => e.id === id));
  let pins: RegionPlan["pins"];
  if (ownPins.length && !q.has("pins")) {
    // The legend words of the maps whose pins show, each from the index entry that lists it.
    const words = Object.fromEntries((stacked ? ownPins.map((id) => [id, inIndex(id)?.pl?.[id]] as const) : ownPins.map((id) => [id, entry?.pl?.[id]] as const)).filter(([, l]) => !!l));
    pins = { sel: ownPins.map((id) => `region:${id}`).join(","), ...(Object.keys(words).length ? { words: words as LegendsByMap } : {}) };
  }
  const plan: RegionPlan = { regionId, stacked, entry, under, eras, ...(pins ? { pins } : {}), found: null };
  const ids = stacked ? stacked.filter(inIndex) : [...under.map((e) => e.id), regionId];
  // Stacked regions bring their own underlays (under=0 leaves them out): each goes just below its region, cut to it.
  const stack: StackItem[] = stacked
    ? ids.flatMap((id) => {
        const e = inIndex(id);
        const us = underlaysOf(inIndex, id, q);
        // A group of one is named after the group; a bigger one has no single name here, so its regions are named by themselves.
        const single = new Map((e?.lg ?? []).flatMap((g) => (g.ids.length === 1 ? [[g.ids[0], g.n] as const] : [])));
        return [...us.map((u, i) => ({ id: u.id, host: id, label: u.label ?? single.get(u.id), on: u.on ?? i === 0, clip: e?.uc !== false, fill: underFill(u.fill) })), { id }];
      })
    : [];
  if (!(stacked ? ids.length > 0 : REGION_ID.test(regionId) && (entry || preview))) return plan;
  const stackUnder = stack.filter((s) => s.host);
  const given = (k: string) => {
    const v = q.get(k);
    return v != null && v.trim() !== "" && Number.isFinite(Number(v));
  };
  const explicit = { lat: given("lat"), lon: given("lon"), zoom: given("zoom") };
  const label = q.get("label");
  const entries = ids.map(inIndex).filter((e) => !!e);
  const layers: Layers | undefined =
    stacked && stackUnder.length
      ? {
          names: {
            ...Object.fromEntries(ids.flatMap((id) => (inIndex(id)?.ul ? [[id, inIndex(id)!.ul!]] : []))),
            ...Object.fromEntries(stackUnder.map((s) => [stackId(s), s.label ?? ""])),
          },
          title: "",
          own: true,
          hidden: stackUnder.filter((s) => !s.on).map(stackId),
        }
      : ids.length > 1
        ? under.length
          ? underLayers(regionId, entry, under)
          : { names: {}, title: "", own: true, hidden: [] }
        : undefined;
  plan.found = {
    ids,
    stack,
    ...(layers ? { layers } : {}),
    label: label === "1" ? true : label === "0" ? false : null,
    key: q.get("key") !== "0",
    dim: q.get("dim") === "1",
    toggle: q.get("toggle") !== "0",
    lock: q.get("lock") !== "0",
    explicit,
    // Stacked regions (?regions=) are framed once they've loaded; until then the poster faces the first (or the union, flat). A region with underlays is framed by itself, from the index.
    fitted: (ids.length === 1 || under.length > 0) && !!entry,
    bounds: entries.length > 1 && !under.length ? [Math.min(...entries.map((e) => e!.b[0])), Math.min(...entries.map((e) => e!.b[1])), Math.max(...entries.map((e) => e!.b[2])), Math.max(...entries.map((e) => e!.b[3]))] : entry?.b,
  };
  return plan;
}
