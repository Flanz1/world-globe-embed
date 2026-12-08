/** Region types and helpers shared by the build, the viewer and the admin page. */
import type { PinLegend, LegendsByMap } from "./pins.ts";
import type { LayerGroup, LegendGroup } from "./groups.ts";
import { BASE_DISTANCE, FOV_DEG, ZOOM_MAX, ZOOM_MIN, clamp } from "./params.ts";
import { largestPart, partPlacement, type LabelPlacement } from "./label-place.ts";
import {
  MAX_VERTICES,
  angleBetween,
  boundingCap,
  geometryBounds,
  imageToGlobe,
  lonBounds,
  toLonLat,
  toVec,
  mapGeometry,
  polygonsOf,
  sphericalCentroid,
  type GlobeFrame,
  type Position,
  type RegionGeometry,
  type Ring,
} from "./geo.ts";
import type { Account } from "./access.ts";
import { isYear } from "./timeline.ts";
import { ID_PATTERN } from "./ids.ts";

export const REGION_ID = ID_PATTERN;
/** #rgb or #rrggbb, nothing else (so it can never break out of a CSS or style context). */
export const REGION_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
export const DEFAULT_FILL_OPACITY = 0.35;
export const NAME_MAX = 80;
/** Most legend entries per region, and the longest legend label. */
export const LEGEND_MAX = 96;
export const LEGEND_LABEL_MAX = 60;
export const LEGEND_TITLE_MAX = 40;
/** What the region's own colour is called until it's given a label of its own. */
export const DEFAULT_COLOUR_NAME = "Default colour";
export const PART_LABEL_MAX = 80;
/** partLegend value for a part drawn in the region's own colour. */
export const OWN_COLOUR = -1;

/** A linked combined region's own legend names: they replace the linked regions' ones in this region only. */
export interface LinkedNames {
  /** Heading of the legend ("" for none). */
  legendTitle?: string;
  /** Label of the first linked region's own colour ("" for none). */
  colorLabel?: string;
  /** Renamed colours: the colour, the label it has in the linked regions, and the label to show here. */
  legend?: { color: string; from: string; label: string }[];
}

/** One legend row: a colour some of the region's parts are drawn in, and what it means. */
export interface LegendEntry {
  label: string;
  color: string;
}

/** A region shown under another one (see RegionProperties.under). */
export interface UnderEntry {
  /** Another region of the same slot. */
  id: string;
  /** Name of its toggle in the embed's legend; the region's name or id when missing. */
  label?: string;
  /** Whether it starts shown. Missing: the first underlay does, the others don't. */
  on?: boolean;
  /** Fill opacity (UNDER_FILL_MIN..1) this underlay is painted with, overriding its own, so one can stand out. Missing: its own. */
  fill?: number;
}

/** Least fill an underlay can be given (it could vanish entirely at 0). */
export const UNDER_FILL_MIN = 0.1;

/** The underlay's fill override if it is a usable number, else undefined. */
export function underFill(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(UNDER_FILL_MIN, v)) : undefined;
}

/** Most regions one region can show under it. */
export const UNDER_MAX = 8;

export interface RegionProperties {
  /**
   * The region's display name as typed (capitals kept). The id is made from it once and never changes, so renaming only changes this.
   * Combined maps use it for the legend; the embed shows it as one label on the region when there are no partLabels.
   */
  name?: string;
  slot: string;
  map: string;
  color: string;
  /** Legend label of the region's own colour (the "Default colour" folder); listed in the legend when set. */
  colorLabel?: string;
  fillOpacity?: number;
  /**
   * The fill opacity of this map's own parts while one of its layers is shown. Missing: automatic (hidden under a
   * layer that has parts, `fillOpacity` under layers of pins or routes only or not cut to the map). See fillUnderLayers.
   */
  layerFill?: number;
  label?: boolean;
  description?: string;
  /** Heading of the embed's legend; "Legend" when empty or missing. */
  legendTitle?: string;
  /** Extra colours, each with a label, shown as a legend in the embed. */
  legend?: LegendEntry[];
  /**
   * One entry per polygon of the geometry (a Polygon counts as one), in order: the index of the legend
   * entry whose colour that part is drawn in, or -1 for the region's own colour. Missing means all -1.
   */
  partLegend?: number[];
  /** One label per part (polygon), in order; "" for a part without one. */
  partLabels?: string[];
  /** One entry per part, in order: true to hide that part's label (its text stays in partLabels). Missing: none hidden. */
  partLabelHidden?: boolean[];
  /**
   * Legacy (no longer written): one entry per part, -1 for a normal part or k for a "contested zone" of
   * part k. Contested zones were replaced by layers (part order: later parts are drawn on top). On load
   * a zone without a colour of its own takes its parent's (see migrateZoneColours); the field is dropped
   * at the next save.
   */
  partContested?: number[];
  /**
   * One entry per part, in order: true for a contested (occupied) area. Like any overlap of different
   * colours, it's striped in every colour there and its own border is dashed in them, but the borders of
   * the parts under it stay solid, as they were. Leave it out when no part is one. A legacy contested zone
   * (partContested) counts as one.
   */
  partOccupied?: boolean[];
  /**
   * One entry per part, in order: true for a part locked in the admin editor (it can't be dragged or
   * nudged as a whole; its vertices still can), false for one left unlocked. Editor-only: the embed
   * ignores it. Locked is the default: a missing list or entry means locked.
   */
  partLocked?: boolean[];
  /**
   * Regions of the same slot shown under this one in its embed (religion, culture, trade goods…), each cut to
   * this region's outline unless underClip is false, with a toggle in the embed's legend. Bottom first.
   */
  under?: UnderEntry[];
  /**
   * Hand-picked groups of regions shown under this one (a "Religion" group of several religion maps): one legend
   * section and one switch per group. Replaces `under` + `underTitle`, which still load as groups.
   */
  layerGroups?: LayerGroup[];
  /** The words the embed's pin legend uses for this region's own pins (pins whose `region` is this region): a title and a label per kind. Own region first when legends are resolved, ahead of its layers'. */
  pinLegend?: PinLegend;
  /** With under: false to show the underlays outside this region's outline too. Missing: cut to the outline. */
  underClip?: boolean;
  /** With under: heading of the toggle list in the embed (default "Layers"). */
  underTitle?: string;
  /** With under: true to give this region a toggle of its own in the legend, so readers can switch it off too. Missing: it's always shown. */
  ownToggle?: boolean;
  /** With ownToggle: its name in the legend (default: its name, else its id). */
  layerLabel?: string;
  /** A linked combined region: the regions it's made of (see shared/combine.ts resolveLinked). */
  linked?: string[];
  /** With linked: this region's own legend names (see shared/combine.ts LinkedNames). */
  linkedNames?: LinkedNames;
  /** Province borders: open lines drawn inside the region (dotted in the embed). They don't change the parts. */
  provinceBorders?: Position[][];
  /**
   * Draw national borders: where two parts share a line exactly, a dark line on a light casing between
   * different legend colours (the line is left off between parts of one colour). Off unless true: parts
   * that touch just touch.
   */
  nationalBorders?: boolean;
  /** The first year the region exists (inclusive). Missing: it always has. See shared/timeline.ts. */
  from?: number;
  /** The first year it no longer exists (exclusive). Missing: it never ends. */
  to?: number;
  /** On an era of a region (other than its first): the id of the group's first region (the base, which has no eraOf). See shared/eras.ts. */
  eraOf?: string;
  updated?: string;
  /** When the region was first saved. */
  created?: string;
  /** Who created it (missing on regions from before owners existed: those belong to the repository owner). */
  createdBy?: Account;
  /** Who saved this version. */
  updatedBy?: Account;
}

/** content/regions/<id>.json */
export interface RegionFeature {
  $schema?: string;
  type: "Feature";
  id: string;
  properties: RegionProperties;
  geometry: RegionGeometry;
}

/** What an embed loads: regions/<id>.json in the built site (and the preview's postMessage payload). */
export interface RegionData {
  id: string;
  slot: string;
  name: string;
  color: string;
  /** Legend label of `color` ("" for none: then it isn't listed in the legend). */
  colorLabel: string;
  fillOpacity: number;
  /** RegionProperties.layerFill, when set. */
  layerFill?: number;
  label: boolean;
  /** Legend heading (may be empty) and rows (may be empty: no legend). */
  legendTitle: string;
  legend: LegendEntry[];
  /** Per polygon: legend index, or -1 for `color`. Same length as the geometry's polygon list. */
  parts: number[];
  /** Per polygon: its label ("" for none). All empty means: show `name` once, at the region's middle. */
  labels: string[];
  /** Per polygon: whether it's a contested (occupied) area (see RegionProperties.partOccupied). Missing: none. */
  occupied?: boolean[];
  /** Per polygon: true when its label is switched off (the text is kept). Missing: none is. */
  labelHidden?: boolean[];
  /** The parts, in drawing order: where parts overlap, a later part covers an earlier one. */
  geometry: RegionGeometry;
  /** Province borders (open lines), drawn dotted where they lie inside the region's parts. Missing: none. */
  provinceBorders?: Position[][];
  /** Draw national borders where parts share a line (see RegionProperties.nationalBorders). Missing: no. */
  nationalBorders?: boolean;
  /** The years it exists (RegionProperties.from / to). Missing: always. */
  from?: number;
  to?: number;
  /**
   * Set only by mergeRegions (an embed with ?regions=a,b,c): the regions this one stacks. Each is painted,
   * labelled and listed in the legend as its own map; `geometry` is all their parts, for framing.
   */
  members?: RegionData[];
  /** With members: every region but the last is cut to the last one's outline (a region shown over its underlays). */
  clip?: boolean;
  /**
   * With members and no `clip`: the earlier members are still the last one's layers, shown whole (underClip: false).
   * Plain stacked regions (?regions=a,b) have neither: each is a map of its own.
   */
  layered?: boolean;
  /**
   * On a member of a stack (?regions=a,b,c): this member is an underlay of the stacked member with this id, drawn
   * just below it and cut to its outline unless underClipped is false.
   */
  underOf?: string;
  underClipped?: boolean;
}

/** Most positions in a region's province borders, all lines together. */
export const PROVINCE_BORDER_MAX = 5000;

/** Inlined per region into its slot page so the poster can face it before anything loads. */
export interface RegionIndexEntry {
  /** Globe-frame [lon, lat] the camera faces. */
  c: [number, number];
  /** Zoom that fits the region. */
  z: number;
  /** Map-image-frame bounds [west, south, east, north] for the flat view (east may exceed 180). */
  b: [number, number, number, number];
  /** The region's underlays (RegionProperties.under), only those that exist on this slot. */
  u?: UnderEntry[];
  /**
   * Ids of regions that have own pins (pins whose `region` is that id) and show with this one: this region's own id (when it has pins),
   * then the members of its layer groups that have pins. Their pins show unless the embed says otherwise (?pins=…); a layer
   * member's pins go with its layer switch. The embed turns the ones in use into `region:<id>` entries of its default ?pins=.
   */
  rp?: string[];
  /** The `pinLegend` of the maps in rp that have one, by map id (this region's own first). */
  pl?: LegendsByMap;
  /** The legend's sections: the layer groups (n = name, ids = member regions, all in u). */
  lg?: LegendGroup[];
  /** underClip, when false. */
  uc?: false;
  /** underTitle and layerLabel, when set. */
  ut?: string;
  ul?: string;
  /** ownToggle, when true. */
  ot?: true;
  /** from and to (the years it exists), when set. */
  f?: number;
  t?: number;
  /** eraOf: the base of its era group, on a later era. */
  e?: string;
}

/** Whether `v` is a usable fill opacity (a number from 0 to 1). */
const isFill = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;

export function regionData(f: RegionFeature): RegionData {
  const p = f.properties;
  const n = polygonsOf(f.geometry).length;
  return {
    id: f.id,
    slot: p.slot,
    name: p.name ?? "",
    color: p.color,
    colorLabel: (p.colorLabel ?? "").slice(0, LEGEND_LABEL_MAX),
    fillOpacity: p.fillOpacity ?? DEFAULT_FILL_OPACITY,
    ...(isFill(p.layerFill) ? { layerFill: p.layerFill } : {}),
    label: p.label ?? true,
    legendTitle: p.legendTitle ?? "",
    legend: (p.legend ?? []).map((e) => ({ label: e.label, color: e.color })),
    parts: migrateZoneColours(normalizePartLegend(p.partLegend, n, p.legend?.length ?? 0), p.partContested),
    labels: normalizePartLabels(p.partLabels, n),
    ...(normalizePartOccupied(p.partOccupied, p.partContested, n).some(Boolean) ? { occupied: normalizePartOccupied(p.partOccupied, p.partContested, n) } : {}),
    ...(p.partLabelHidden?.some((h) => h === true) ? { labelHidden: normalizePartLabelHidden(p.partLabelHidden, n) } : {}),
    geometry: f.geometry,
    ...(p.provinceBorders?.length ? { provinceBorders: p.provinceBorders.map((l) => l.map(([x, y]) => [x, y] as Position)) } : {}),
    ...(p.nationalBorders === true ? { nationalBorders: true } : {}),
    ...(isYear(p.from) ? { from: p.from } : {}),
    ...(isYear(p.to) ? { to: p.to } : {}),
  };
}

/** Province borders from outside the page: lines of at least 2 positions in range, PROVINCE_BORDER_MAX in all; else null. */
export function parseProvinceBorders(v: unknown): Position[][] | null {
  if (!Array.isArray(v) || v.length > 500) return null;
  const budget = { n: PROVINCE_BORDER_MAX };
  const out: Position[][] = [];
  for (const l of v) {
    const line = parseRing(l, budget);
    if (!line || line.length < 2) return null;
    out.push(line);
  }
  return out;
}

/**
 * partContested padded or cut to `n` parts. Anything that isn't a valid zone becomes -1 (normal): out
 * of range, pointing at itself, or pointing at a part that is itself a contested zone.
 */
export function normalizePartContested(v: readonly unknown[] | undefined, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const k = v?.[i];
    out.push(typeof k === "number" && Number.isInteger(k) && k >= 0 && k < n && k !== i ? k : OWN_COLOUR);
  }
  // No chains: a zone must extend a normal part.
  const first = [...out];
  return first.map((k) => (k >= 0 && first[k] !== OWN_COLOUR ? OWN_COLOUR : k));
}

/**
 * Part colours for a region saved before layers replaced contested zones: a zone drawn in its parent's
 * colour (its own partLegend -1) gets the parent's colour for good. `partLegend` is already normalised.
 */
export function migrateZoneColours(partLegend: readonly number[], partContested: readonly unknown[] | undefined): number[] {
  const zones = normalizePartContested(partContested, partLegend.length);
  return partLegend.map((k, i) => (k === OWN_COLOUR && zones[i] >= 0 ? partLegend[zones[i]] : k));
}

/** partOccupied padded or cut to `n` parts; a legacy contested zone (partContested) is occupied too. */
export function normalizePartOccupied(v: readonly unknown[] | undefined, legacy: readonly unknown[] | undefined, n: number): boolean[] {
  const zones = normalizePartContested(legacy, n);
  return Array.from({ length: n }, (_, i) => v?.[i] === true || zones[i] >= 0);
}

/** The embed's legend rows: every colour with a label (the region's own colour first), in order. */
export function legendRows(r: Pick<RegionData, "color" | "colorLabel" | "legend"> & { members?: RegionData[] }): LegendEntry[] {
  if (r.members) {
    // Stacked regions: every region's rows in turn, a row once if two share colour and label.
    const seen = new Set<string>();
    return r.members.flatMap(legendRows).filter((e) => !seen.has(`${e.color}\u0000${e.label}`) && !!seen.add(`${e.color}\u0000${e.label}`));
  }
  return [{ label: r.colorLabel, color: r.color }, ...r.legend].filter((e) => e.label.trim());
}

/** Most regions one embed can stack (?regions=a,b,c). */
export const REGIONS_MAX = 12;

/** The ids of ?regions=a,b,c: valid, without repeats, at most REGIONS_MAX. */
export function parseRegionIds(v: string | null): string[] {
  return [...new Set((v ?? "").split(",").map((s) => s.trim()).filter((s) => REGION_ID.test(s)))].slice(0, REGIONS_MAX);
}

/**
 * Several regions of one slot as one RegionData for the viewers: later regions are drawn over earlier
 * ones, each as its own map (they never mark each other as contested, see region-paint.ts). One region
 * comes back as it is. `clip`: the earlier ones are the last one's layers, cut to its outline; `layered`:
 * they are its layers, shown whole (underClip: false).
 */
export function mergeRegions(list: readonly RegionData[], clip = false, layered = false): RegionData {
  if (list.length === 1) return list[0];
  const first = list[0];
  return {
    id: list.map((r) => r.id).join(","),
    slot: first.slot,
    name: "",
    color: first.color,
    colorLabel: "",
    fillOpacity: first.fillOpacity,
    label: list.some((r) => r.label),
    legendTitle: list.find((r) => r.legendTitle.trim())?.legendTitle ?? "",
    legend: [],
    parts: list.flatMap((r) => r.parts),
    labels: list.flatMap((r) => r.labels),
    // A region over its underlays is framed by itself; plain stacked regions by all of them.
    geometry: clip ? list[list.length - 1].geometry : { type: "MultiPolygon", coordinates: list.flatMap((r) => polygonsOf(r.geometry)) },
    members: [...list],
    ...(clip ? { clip: true } : layered ? { layered: true } : {}),
  };
}

/** partLabelHidden padded or cut to `n` parts. Shown is the default: only an explicit `true` hides a label. */
export function normalizePartLabelHidden(v: readonly unknown[] | undefined, n: number): boolean[] {
  return Array.from({ length: n }, (_, i) => v?.[i] === true);
}

/** partLocked padded or cut to `n` parts. Locked is the default: only an explicit `false` unlocks a part. */
export function normalizePartLocked(v: readonly unknown[] | undefined, n: number): boolean[] {
  return Array.from({ length: n }, (_, i) => v?.[i] !== false);
}

/** Problems with a saved region's province borders and legacy partContested (beyond what the schema checks). */
export function checkParts(p: RegionProperties, g: RegionGeometry, where: string): string[] {
  const errors: string[] = [];
  const pb = p.provinceBorders;
  if (pb !== undefined && parseProvinceBorders(pb) === null) {
    const n = Array.isArray(pb) ? pb.reduce((m: number, l: unknown) => m + (Array.isArray(l) ? l.length : 0), 0) : 0;
    errors.push(
      n > PROVINCE_BORDER_MAX
        ? `${where}: "provinceBorders" has ${n} positions; at most ${PROVINCE_BORDER_MAX} in all`
        : `${where}: "provinceBorders" must be lines of at least 2 [lon, lat] positions within range`,
    );
  }
  const n = polygonsOf(g).length;
  const o = p.partOccupied;
  if (o && o.length !== n)
    errors.push(`${where}: "partOccupied" has ${o.length} entr${o.length === 1 ? "y" : "ies"} but the geometry has ${n} part${n === 1 ? "" : "s"}; it needs one per part (false for a normal part)`);
  const c = p.partContested;
  if (!c) return errors;
  if (c.length !== n)
    errors.push(`${where}: "partContested" has ${c.length} entr${c.length === 1 ? "y" : "ies"} but the geometry has ${n} part${n === 1 ? "" : "s"}; it needs one per part (-1 for a normal part)`);
  c.forEach((k, i) => {
    if (typeof k !== "number" || !Number.isInteger(k)) return void errors.push(`${where}: "partContested" entry ${i} must be a whole number`);
    if (k === OWN_COLOUR) return;
    if (k < 0 || k >= n) errors.push(`${where}: "partContested" entry ${i} is ${k}, but there ${n === 1 ? "is 1 part" : `are ${n} parts`} (use -1 for a normal part, or the index of the part it extends, counted from 0)`);
    else if (k === i) errors.push(`${where}: "partContested" entry ${i} points at itself; a contested zone extends another part`);
    else if (c[k] !== OWN_COLOUR) errors.push(`${where}: "partContested" entry ${i} points at part ${k}, which is itself a contested zone; a zone must extend a normal part`);
  });
  return errors;
}

/** partLabels padded or cut to `n` parts (missing or non-text entries become ""). */
export function normalizePartLabels(v: readonly unknown[] | undefined, n: number): string[] {
  return Array.from({ length: n }, (_, i) => (typeof v?.[i] === "string" ? (v[i] as string).slice(0, PART_LABEL_MAX) : ""));
}

/** partLegend padded or cut to `n` parts, with anything out of range turned into -1. */
export function normalizePartLegend(v: readonly number[] | undefined, n: number, legendLength: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const k = v?.[i];
    out.push(typeof k === "number" && Number.isInteger(k) && k >= 0 && k < legendLength ? k : OWN_COLOUR);
  }
  return out;
}

/** Problems with a saved region's legend and partLegend (beyond what the schema checks). */
export function checkLegend(p: RegionProperties, g: RegionGeometry, where: string): string[] {
  const errors: string[] = [];
  const n = p.legend?.length ?? 0;
  const parts = polygonsOf(g).length;
  if (p.partLegend) {
    if (p.partLegend.length !== parts)
      errors.push(`${where}: "partLegend" has ${p.partLegend.length} entr${p.partLegend.length === 1 ? "y" : "ies"} but the geometry has ${parts} part${parts === 1 ? "" : "s"}; it needs one per part`);
    p.partLegend.forEach((k, i) => {
      if (k !== OWN_COLOUR && (k < 0 || k >= n)) errors.push(`${where}: "partLegend" entry ${i} is ${k}, but the legend has ${n} entr${n === 1 ? "y" : "ies"} (use -1 for the map's own colour)`);
    });
  }
  if (p.partLabelHidden && p.partLabelHidden.length !== parts)
    errors.push(`${where}: "partLabelHidden" has ${p.partLabelHidden.length} entr${p.partLabelHidden.length === 1 ? "y" : "ies"} but the geometry has ${parts} part${parts === 1 ? "" : "s"}; it needs one per part (false to show the label)`);
  if (p.partLabels && p.partLabels.length !== parts)
    errors.push(`${where}: "partLabels" has ${p.partLabels.length} entr${p.partLabels.length === 1 ? "y" : "ies"} but the geometry has ${parts} part${parts === 1 ? "" : "s"}; it needs one per part ("" for no label)`);
  return errors;
}

/**
 * Where the embed puts text: one label per part that has one (at a point inside that part), or, for a
 * region without part labels, its name once at the middle of the region. Map-image frame.
 */
export function regionLabelPoints(
  r: Pick<RegionData, "name" | "labels" | "geometry"> & { labelHidden?: boolean[]; label?: boolean; members?: RegionData[] },
  forced = false,
): LabelPoint[] {
  // Stacked regions: each labels itself, unless it has labels switched off (and label=1 wasn't given).
  if (r.members) return r.members.flatMap((m) => (forced || m.label ? regionLabelPoints(m) : []));
  // Each part is placed only when it has a label to show: most parts of a big map have none.
  if (r.labels.some((t) => t.trim()))
    return r.labels.flatMap((t, i) => {
      if (!t.trim() || r.labelHidden?.[i] === true) return [];
      const at = partPlacement(r.geometry, i);
      return at ? [{ text: t, ...at }] : [];
    });
  if (!r.name.trim() || !polygonsOf(r.geometry).length) return [];
  // The name goes on the largest part, so it sits where most of the region is.
  const big = partPlacement(r.geometry, largestPart(r.geometry));
  return [big ? { text: r.name, ...big } : { text: r.name, at: sphericalCentroid(r.geometry), angle: 0, length: 0, width: 0, tilted: false }];
}

/** A label to draw: its text and where/how it sits (`length`/`width` 0 when unknown: draw at the normal size). */
export type LabelPoint = { text: string } & LabelPlacement;

/** A region as fill layers: its parts grouped by colour, region colour first, then legend order. */
export function regionLayers(r: Pick<RegionData, "color" | "legend" | "parts" | "geometry">): { color: string; geometry: RegionGeometry }[] {
  const polys = polygonsOf(r.geometry);
  const groups = new Map<number, Ring[][]>();
  polys.forEach((poly, i) => {
    const k = r.parts[i] ?? OWN_COLOUR;
    const key = k >= 0 && k < r.legend.length ? k : OWN_COLOUR;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(poly);
  });
  return [...groups.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([k, coordinates]) => ({ color: k === OWN_COLOUR ? r.color : r.legend[k].color, geometry: { type: "MultiPolygon" as const, coordinates } }));
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function parseRing(v: unknown, budget: { n: number }): Ring | null {
  if (!Array.isArray(v) || v.length > MAX_VERTICES + 1 || v.length > budget.n) return null;
  const out: Ring = [];
  for (const p of v) {
    if (!Array.isArray(p) || p.length !== 2) return null;
    const [x, y] = p as unknown[];
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (x < -180 || x > 180 || y < -90 || y > 90) return null;
    if (--budget.n < 0) return null;
    out.push([x, y]);
  }
  return out;
}

function parsePolygon(v: unknown, budget: { n: number }): Ring[] | null {
  if (!Array.isArray(v) || !v.length || v.length > 1000) return null;
  const out: Ring[] = [];
  for (const r of v) {
    const ring = parseRing(r, budget);
    if (!ring) return null;
    out.push(ring);
  }
  return out;
}

/** Geometry from untrusted data: right shape, finite numbers in range, and within the vertex cap. */
export function parseGeometry(v: unknown): RegionGeometry | null {
  if (!isObj(v)) return null;
  // Positions, closing ones included: at most the vertex cap plus one closing position per ring.
  const budget = { n: MAX_VERTICES * 2 };
  if (v.type === "Polygon") {
    const c = parsePolygon(v.coordinates, budget);
    return c ? { type: "Polygon", coordinates: c } : null;
  }
  if (v.type === "MultiPolygon") {
    // An empty MultiPolygon (a map with no parts, only pins) is allowed everywhere: saved files, the editor's preview and the embed.
    if (!Array.isArray(v.coordinates) || v.coordinates.length > 1000) return null;
    const polys: Ring[][] = [];
    for (const p of v.coordinates) {
      const poly = parsePolygon(p, budget);
      if (!poly) return null;
      polys.push(poly);
    }
    return { type: "MultiPolygon", coordinates: polys };
  }
  return null;
}

/**
 * Validates region data from outside the page (a fetched regions/<id>.json, or a postMessage from the
 * admin page). Everything is checked and copied; anything unexpected gives null. Strings are only ever
 * used as text.
 */
export function parseRegionData(v: unknown): RegionData | null {
  if (!isObj(v)) return null;
  const { id, slot, name, color, colorLabel, fillOpacity, layerFill, label, geometry, legend, legendTitle, parts, labels, occupied, provinceBorders, nationalBorders, labelHidden, from, to } = v;
  if (typeof id !== "string" || !REGION_ID.test(id)) return null;
  if (typeof slot !== "string" || !REGION_ID.test(slot)) return null;
  if (typeof name !== "string" || name.length > NAME_MAX) return null;
  if (typeof color !== "string" || !REGION_COLOR.test(color)) return null;
  if (typeof fillOpacity !== "number" || !Number.isFinite(fillOpacity) || fillOpacity < 0 || fillOpacity > 1) return null;
  if (typeof label !== "boolean") return null;
  const g = parseGeometry(geometry);
  if (!g) return null;
  if (colorLabel !== undefined && (typeof colorLabel !== "string" || colorLabel.length > LEGEND_LABEL_MAX)) return null;
  if (legendTitle !== undefined && (typeof legendTitle !== "string" || legendTitle.length > LEGEND_TITLE_MAX)) return null;
  const lg: LegendEntry[] = [];
  if (legend !== undefined) {
    if (!Array.isArray(legend) || legend.length > LEGEND_MAX) return null;
    for (const e of legend) {
      if (!isObj(e) || typeof e.label !== "string" || e.label.length > LEGEND_LABEL_MAX) return null;
      if (typeof e.color !== "string" || !REGION_COLOR.test(e.color)) return null;
      lg.push({ label: e.label, color: e.color });
    }
  }
  const n = polygonsOf(g).length;
  if (parts !== undefined) {
    if (!Array.isArray(parts) || parts.length !== n) return null;
    if (!parts.every((k) => typeof k === "number" && Number.isInteger(k) && k >= OWN_COLOUR && k < lg.length)) return null;
  }
  if (labels !== undefined) {
    if (!Array.isArray(labels) || labels.length !== n) return null;
    if (!labels.every((t) => typeof t === "string" && t.length <= PART_LABEL_MAX)) return null;
  }
  if (occupied !== undefined && (!Array.isArray(occupied) || occupied.length !== n || !occupied.every((b) => typeof b === "boolean"))) return null;
  if (labelHidden !== undefined) {
    if (!Array.isArray(labelHidden) || labelHidden.length !== n || !labelHidden.every((b) => typeof b === "boolean")) return null;
  }
  return {
    id,
    slot,
    name,
    color,
    colorLabel: colorLabel ?? "",
    fillOpacity,
    // Not a fill in range: dropped (automatic).
    ...(isFill(layerFill) ? { layerFill } : {}),
    label,
    legendTitle: legendTitle ?? "",
    legend: lg,
    parts: parts ? [...(parts as number[])] : new Array<number>(n).fill(OWN_COLOUR),
    labels: labels ? [...(labels as string[])] : new Array<string>(n).fill(""),
    ...(occupied && (occupied as boolean[]).some(Boolean) ? { occupied: [...(occupied as boolean[])] } : {}),
    ...(labelHidden && (labelHidden as boolean[]).some(Boolean) ? { labelHidden: [...(labelHidden as boolean[])] } : {}),
    // Fields from older builds are ignored: `contested` (zones, now `occupied` parts) and `clash` (overlaps
    // with other regions: regions are separate maps and never mark each other).
    geometry: g,
    // Malformed province borders are dropped (the region still loads).
    ...(provinceBorders !== undefined && parseProvinceBorders(provinceBorders)?.length ? { provinceBorders: parseProvinceBorders(provinceBorders)! } : {}),
    ...(nationalBorders === true ? { nationalBorders: true } : {}),
    // Dates that aren't dates (shared/timeline.ts isYear) are dropped (the region then always shows).
    ...(isYear(from) ? { from } : {}),
    ...(isYear(to) ? { to } : {}),
  };
}

/* ── Framing ── */

/** Fraction of the view's shorter side the region's bounding cap should fill. */
export const FIT_FRACTION = 0.6;

/** Zoom at which a bounding cap of `radiusDeg` fills FIT_FRACTION of the view. */
export function zoomForCap(radiusDeg: number): number {
  const r = clamp(radiusDeg, 0.05, 180) * (Math.PI / 180);
  if (r >= Math.PI / 2) return ZOOM_MIN;
  // A cap point at angle r from the centre, seen from distance d: tan α = sin r / (d − cos r).
  const d = Math.cos(r) + Math.sin(r) / (FIT_FRACTION * Math.tan(((FOV_DEG / 2) * Math.PI) / 180));
  return clamp(BASE_DISTANCE / d, ZOOM_MIN, ZOOM_MAX);
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/** Where the globe should face, and how far in, to frame the region (globe frame, after padding and shift). A region without parts is framed zoomed all the way out. */
export function regionFit(g: RegionGeometry, frame: GlobeFrame): { lon: number; lat: number; zoom: number; centre: Position; radius: number } {
  if (!polygonsOf(g).length) return { lon: 0, lat: 0, zoom: ZOOM_MIN, centre: [0, 0], radius: 180 };
  const onGlobe = mapGeometry(g, (p) => imageToGlobe(p, frame));
  const { centre, radius } = boundingCap(onGlobe);
  return { lon: r2(centre[0]), lat: r2(centre[1]), zoom: Math.round(zoomForCap(radius) * 1000) / 1000, centre, radius };
}

/** Least angular radius (degrees) a pins-only region is framed at, so one pin (or two close ones) doesn't zoom in to the limit. */
export const PINS_FIT_MIN_RADIUS = 12;
/** Least width and height (degrees of the map image) a pins-only region's flat bounds have, for the same reason. */
export const PINS_FIT_MIN_SPAN = 20;

/**
 * Where the globe should face, and how far in, to frame some pins ([lon, lat] in the map image's frame): the middle of
 * the pins and the cap that holds them, never tighter than PINS_FIT_MIN_RADIUS. No pins: the whole globe.
 */
export function pinsFit(pins: readonly Position[], frame: GlobeFrame): { lon: number; lat: number; zoom: number } {
  if (!pins.length) return { lon: 0, lat: 0, zoom: ZOOM_MIN };
  const vs = pins.map((p) => toVec(imageToGlobe(p, frame)));
  const sum = vs.reduce<[number, number, number]>((a, v) => [a[0] + v[0], a[1] + v[1], a[2] + v[2]], [0, 0, 0]);
  // Pins that cancel out (opposite sides of the globe): face the first one and zoom all the way out.
  const centre = Math.hypot(...sum) > 1e-9 ? toLonLat(sum) : toLonLat(vs[0]);
  // A loop, not Math.max(...): a map framed on its layers' outlines can bring tens of thousands of points.
  let radius = PINS_FIT_MIN_RADIUS;
  for (const v of vs) radius = Math.max(radius, angleBetween(centre, toLonLat(v)));
  return { lon: r2(centre[0]), lat: r2(centre[1]), zoom: Math.round(zoomForCap(radius) * 1000) / 1000 };
}

/** Flat bounds [west, south, east, north] (east may exceed 180) around some pins, at least PINS_FIT_MIN_SPAN wide and high. No pins: the whole map. */
export function pinsBounds(pins: readonly Position[]): [number, number, number, number] {
  if (!pins.length) return [-180, -90, 180, 90];
  let [west, east] = lonBounds(pins.map((p) => p[0]));
  let south = Infinity;
  let north = -Infinity;
  for (const p of pins) {
    south = Math.min(south, p[1]);
    north = Math.max(north, p[1]);
  }
  const padLon = Math.max(0, PINS_FIT_MIN_SPAN - (east - west)) / 2;
  const padLat = Math.max(0, PINS_FIT_MIN_SPAN - (north - south)) / 2;
  west -= padLon;
  east += padLon;
  south = Math.max(-90, south - padLat);
  north = Math.min(90, north + padLat);
  return [r2(west), r2(south), r2(east), r2(north)];
}

/**
 * The inline index entry of a region. A region without parts is framed on `ownPins` ([lon, lat] in the map image's
 * frame: its own pins, and the outlines and pins of its layers when it has some), and with none of those on `whole`
 * (the slot's own view; the whole map when not given).
 */
export function regionIndexEntry(g: RegionGeometry, frame: GlobeFrame, ownPins: readonly Position[] = [], whole?: { lon: number; lat: number; zoom: number }): RegionIndexEntry {
  if (!polygonsOf(g).length) {
    if (!ownPins.length) {
      const w = whole ?? { lon: 0, lat: 0, zoom: ZOOM_MIN };
      return { c: [w.lon, w.lat], z: w.zoom, b: [-180, -90, 180, 90] };
    }
    const fit = pinsFit(ownPins, frame);
    return { c: [fit.lon, fit.lat], z: fit.zoom, b: pinsBounds(ownPins) };
  }
  const fit = regionFit(g, frame);
  const b = geometryBounds(g).map(r2) as [number, number, number, number];
  return { c: [fit.lon, fit.lat], z: fit.zoom, b };
}

/* ── Flat view framing, shared by the boot script's poster and the flat renderer so they line up ── */

export const FLAT_MARGIN = 0.15;
/** Most screen pixels per degree of longitude in the flat view. */
export const FLAT_K_MAX = 60;

export interface FlatView {
  /** Map-image-frame lon/lat at the centre of the screen (lon may leave ±180; the map repeats). */
  cx: number;
  cy: number;
  /** Screen pixels per degree of longitude. Latitude uses k * 2 / aspect, so the image keeps its proportions. */
  k: number;
}

/** Smallest k that still shows the whole map. */
export const flatMinK = (aspect: number, vw: number, vh: number): number => Math.min(vw / 360, vh / (180 * (2 / aspect)));

/** Frames the bounds [west, south, east, north] with FLAT_MARGIN on every side. */
export function flatFit(b: [number, number, number, number], aspect: number, vw: number, vh: number): FlatView {
  const ky = 2 / aspect;
  const bw = Math.max(0.5, b[2] - b[0]) * (1 + 2 * FLAT_MARGIN);
  const bh = Math.max(0.5, b[3] - b[1]) * (1 + 2 * FLAT_MARGIN);
  const k = clamp(Math.min(vw / bw, vh / (bh * ky)), flatMinK(aspect, vw, vh), FLAT_K_MAX);
  return { cx: (b[0] + b[2]) / 2, cy: (b[1] + b[3]) / 2, k };
}

/* ── Ids ── */

export function slugify(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
}

/** A free id for a new region based on `base` (e.g. from its name). */
export function uniqueId(base: string, taken: Set<string>): string {
  const b = slugify(base) || "region";
  if (!taken.has(b)) return b;
  for (let i = 2; ; i++) {
    const suffix = `-${i}`;
    const id = b.slice(0, 64 - suffix.length).replace(/-+$/, "") + suffix;
    if (!taken.has(id)) return id;
  }
}

/** "kindly-lords" → "Kindly lords": the name shown for a region that has no name of its own. */
export const nameFromId = (id: string): string => {
  const t = id.replace(/-+/g, " ").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** What a region is called: its name as typed (capitals kept), else its id made readable. */
export const displayName = (p: { name?: string } | undefined, id: string): string => (typeof p?.name === "string" && p.name.trim()) || nameFromId(id);

const RANDOM_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/** `region-k3x9q2`: an id for a region nobody named, free among `taken`. `rand` is Math.random unless a test passes its own. */
export function randomId(prefix: string, taken: Set<string>, rand: () => number = Math.random): string {
  for (;;) {
    let t = "";
    for (let i = 0; i < 6; i++) t += RANDOM_ALPHABET[Math.floor(rand() * RANDOM_ALPHABET.length)];
    const id = `${prefix}-${t}`;
    if (!taken.has(id)) return id;
  }
}

/**
 * The permanent id for a new item called `name`: the name slugified ("Kindly Lords" → "kindly-lords") and made free
 * with -2, -3, … ; a random one (`region-k3x9q2`) when the name has nothing usable in it.
 */
export function idFromName(name: string, taken: Set<string>, prefix = "region", rand?: () => number): string {
  return slugify(name) ? uniqueId(name, taken) : randomId(prefix, taken, rand);
}

/** `<id>-copy`, `<id>-copy-2`, … */
export function copyId(id: string, taken: Set<string>): string {
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? "-copy" : `-copy-${i}`;
    const c = id.slice(0, 64 - suffix.length).replace(/-+$/, "") + suffix;
    if (!taken.has(c)) return c;
  }
}
