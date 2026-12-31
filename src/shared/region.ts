/** Region types and helpers shared by the build, the viewer and the admin page. */
import type { PinLegend, LegendsByMap } from "./pins.ts";
import type { LayerGroup, LegendGroup } from "./groups.ts";
import { largestPart, partPlacement, type LabelPlacement } from "./label-place.ts";
import {
  polygonsOf,
  sphericalCentroid,
  type Position,
  type RegionGeometry,
  type Ring,
} from "./geo.ts";
import type { Account } from "./access.ts";
import { isYear } from "./timeline.ts";
import { DEFAULT_FILL_OPACITY, LEGEND_LABEL_MAX, OWN_COLOUR, PART_LABEL_MAX, PROVINCE_BORDER_MAX, REGION_COLOR, REGION_ID, isFill } from "./region-limits.ts";
import { parseAnnotations, parseFrame, parsePartLabelOffsets, parsePinStyle, parseProvinceBorders } from "./region-parse.ts";

/* Ids, colours and the size limits (region-limits.ts), and parsing untrusted data (region-parse.ts). */
export { ANNOTATION_TEXT_MAX, ANNOTATIONS_MAX, DEFAULT_COLOUR_NAME, DEFAULT_FILL_OPACITY, LEGEND_LABEL_MAX, LEGEND_MAX, LEGEND_TITLE_MAX, NAME_MAX, OWN_COLOUR, PART_LABEL_MAX, PROVINCE_BORDER_MAX, REGION_COLOR, REGION_ID } from "./region-limits.ts";
export { parseAnnotations, parseFrame, parseGeometry, parsePartLabelOffsets, parsePinStyle, parseProvinceBorders, parseRegionData } from "./region-parse.ts";

/** Flat view basemap styling options. */
export type BasemapStyle = "default" | "muted" | "grayscale";
/** Flat view territory fill blend modes. */
export type FillBlend = "wash" | "tint" | "multiply";
/** Embed legend card placement. */
export type LegendPosition = "left" | "top-left" | "top-right" | "bottom-left" | "bottom-right";
/** Label pill visual variant. */
export type LabelStyleVariant = "dark" | "light" | "plain";
/** Label size / zoom-fade importance tier. */
export type LabelTier = "major" | "medium" | "minor";

/** Optional per-part label placement, leader line, style, and tier. */
export interface PartLabelOverride {
  at?: Position;
  anchor?: Position;
  leader?: boolean;
  style?: LabelStyleVariant;
  tier?: LabelTier;
}

/** Standalone label or callout placed on the map (with optional leader line anchor). */
export interface MapAnnotation {
  id: string;
  text: string;
  at: Position;
  anchor?: Position;
  leader?: boolean;
  style?: LabelStyleVariant;
  tier?: LabelTier;
}

/** Detail map pin presentation defaults. */
export interface PinStyleDefaults {
  badge?: "classic" | "contrast";
  dynamic?: boolean;
  scale?: number;
  showLabels?: boolean;
  cluster?: boolean;
}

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
  /** Optional second colour for a dual-colour diagonal stripe swatch. */
  stripeColor?: string;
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
  /** Optional second colour for the region's own colour swatch (dual-colour diagonal stripes). */
  colorStripe?: string;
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
  /** Draw thin solid ink borders between parts of the same legend colour that share an edge (paired with nationalBorders). */
  internalBorders?: boolean;
  /** Flat view basemap treatment (default: full colour). */
  basemapStyle?: BasemapStyle;
  /** Flat view basemap brightness multiplier (0.4..1.6, default 1). */
  basemapBrightness?: number;
  /** Flat view territory fill blend mode (default: wash). */
  fillBlend?: FillBlend;
  /** Custom flat view crop bounds [west, south, east, north] in map-image frame. */
  frame?: [number, number, number, number];
  /** Where the embed places the legend card (default: left). */
  legendPosition?: LegendPosition;
  /** Show colour swatches and active pin symbol kinds in one unified legend card. */
  legendUnified?: boolean;
  /** Optional per-part manual label placement, style, tier, and leader line. */
  partLabelOffsets?: (PartLabelOverride | null)[];
  /** Standalone labels and callouts placed on the map. */
  annotations?: MapAnnotation[];
  /** Detail map pin presentation defaults. */
  pinStyle?: PinStyleDefaults;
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
  /** Optional second colour for the region's own colour swatch (dual-colour diagonal stripes). */
  colorStripe?: string;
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
  /** Draw thin solid ink borders between same-colour parts that share an edge. */
  internalBorders?: boolean;
  /** Flat view basemap style, brightness, and fill blend mode. */
  basemapStyle?: BasemapStyle;
  basemapBrightness?: number;
  fillBlend?: FillBlend;
  /** Custom flat view crop bounds [west, south, east, north]. */
  frame?: [number, number, number, number];
  /** Legend card placement and unified swatch+pin layout. */
  legendPosition?: LegendPosition;
  legendUnified?: boolean;
  /** Optional per-part manual label offsets and styling. */
  partLabelOffsets?: (PartLabelOverride | null)[];
  /** Standalone labels and callouts placed on the map. */
  annotations?: MapAnnotation[];
  /** Detail map pin presentation defaults. */
  pinStyle?: PinStyleDefaults;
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

export function regionData(f: RegionFeature): RegionData {
  const p = f.properties;
  const n = polygonsOf(f.geometry).length;
  const frame = parseFrame(p.frame);
  const partLabelOffsets = parsePartLabelOffsets(p.partLabelOffsets, n);
  const annotations = parseAnnotations(p.annotations);
  const pinStyle = parsePinStyle(p.pinStyle);
  return {
    id: f.id,
    slot: p.slot,
    name: p.name ?? "",
    color: p.color,
    colorLabel: (p.colorLabel ?? "").slice(0, LEGEND_LABEL_MAX),
    ...(p.colorStripe && REGION_COLOR.test(p.colorStripe) ? { colorStripe: p.colorStripe } : {}),
    fillOpacity: p.fillOpacity ?? DEFAULT_FILL_OPACITY,
    ...(isFill(p.layerFill) ? { layerFill: p.layerFill } : {}),
    label: p.label ?? true,
    legendTitle: p.legendTitle ?? "",
    legend: (p.legend ?? []).map((e) => ({ label: e.label, color: e.color, ...(e.stripeColor && REGION_COLOR.test(e.stripeColor) ? { stripeColor: e.stripeColor } : {}) })),
    parts: migrateZoneColours(normalizePartLegend(p.partLegend, n, p.legend?.length ?? 0), p.partContested),
    labels: normalizePartLabels(p.partLabels, n),
    ...(normalizePartOccupied(p.partOccupied, p.partContested, n).some(Boolean) ? { occupied: normalizePartOccupied(p.partOccupied, p.partContested, n) } : {}),
    ...(p.partLabelHidden?.some((h) => h === true) ? { labelHidden: normalizePartLabelHidden(p.partLabelHidden, n) } : {}),
    geometry: f.geometry,
    ...(p.provinceBorders?.length ? { provinceBorders: p.provinceBorders.map((l) => l.map(([x, y]) => [x, y] as Position)) } : {}),
    ...(p.nationalBorders === true ? { nationalBorders: true } : {}),
    ...(p.internalBorders === true ? { internalBorders: true } : {}),
    ...(p.basemapStyle && p.basemapStyle !== "default" ? { basemapStyle: p.basemapStyle } : {}),
    ...(typeof p.basemapBrightness === "number" && Number.isFinite(p.basemapBrightness) && p.basemapBrightness !== 1 ? { basemapBrightness: Math.min(1.6, Math.max(0.4, p.basemapBrightness)) } : {}),
    ...(p.fillBlend && p.fillBlend !== "wash" ? { fillBlend: p.fillBlend } : {}),
    ...(frame ? { frame } : {}),
    ...(p.legendPosition && p.legendPosition !== "left" ? { legendPosition: p.legendPosition } : {}),
    ...(p.legendUnified === true ? { legendUnified: true } : {}),
    ...(partLabelOffsets ? { partLabelOffsets } : {}),
    ...(annotations?.length ? { annotations } : {}),
    ...(pinStyle ? { pinStyle } : {}),
    ...(isYear(p.from) ? { from: p.from } : {}),
    ...(isYear(p.to) ? { to: p.to } : {}),
  };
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
export function legendRows(r: Pick<RegionData, "color" | "colorLabel" | "legend"> & { colorStripe?: string; members?: RegionData[] }): LegendEntry[] {
  if (r.members) {
    // Stacked regions: every region's rows in turn, a row once if two share colour and label.
    const seen = new Set<string>();
    return r.members.flatMap(legendRows).filter((e) => !seen.has(`${e.color}\u0000${e.stripeColor ?? ""}\u0000${e.label}`) && !!seen.add(`${e.color}\u0000${e.stripeColor ?? ""}\u0000${e.label}`));
  }
  const own: LegendEntry = { label: r.colorLabel, color: r.color, ...(r.colorStripe ? { stripeColor: r.colorStripe } : {}) };
  return [own, ...r.legend].filter((e) => e.label.trim());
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
  if (p.frame !== undefined && parseFrame(p.frame) === null)
    errors.push(`${where}: "frame" must be [west, south, east, north] with west < east and south < north`);
  if (p.partLabelOffsets && p.partLabelOffsets.length !== n)
    errors.push(`${where}: "partLabelOffsets" has ${p.partLabelOffsets.length} entr${p.partLabelOffsets.length === 1 ? "y" : "ies"} but the geometry has ${n} part${n === 1 ? "" : "s"}; it needs one per part (null for automatic)`);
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
 * Where the embed puts text: one label per part that has one (at a point inside that part, or at its manual offset),
 * plus any standalone map annotations, or, for a region without part labels, its name once at the middle of the region.
 * Map-image frame.
 */
export function regionLabelPoints(
  r: Pick<RegionData, "name" | "labels" | "geometry"> & {
    labelHidden?: boolean[];
    label?: boolean;
    members?: RegionData[];
    partLabelOffsets?: (PartLabelOverride | null)[];
    annotations?: MapAnnotation[];
  },
  forced = false,
): LabelPoint[] {
  // Stacked regions: each labels itself, unless it has labels switched off (and label=1 wasn't given).
  if (r.members) return r.members.flatMap((m) => (forced || m.label ? regionLabelPoints(m) : []));
  const out: LabelPoint[] = [];
  // Each part is placed only when it has a label to show: most parts of a big map have none.
  if (r.labels.some((t) => t.trim())) {
    r.labels.forEach((t, i) => {
      if (!t.trim() || r.labelHidden?.[i] === true) return;
      const auto = partPlacement(r.geometry, i);
      const ov = r.partLabelOffsets?.[i] ?? null;
      const at = ov?.at ?? auto?.at;
      if (!at) return;
      const base = auto ?? { at, angle: 0, length: 0, width: 0, tilted: false };
      out.push({
        text: t,
        at,
        angle: ov?.at ? 0 : base.angle,
        length: ov?.at ? 0 : base.length,
        width: ov?.at ? 0 : base.width,
        tilted: ov?.at ? false : base.tilted,
        ...(ov?.anchor ? { anchor: ov.anchor } : ov?.leader && auto ? { anchor: auto.at } : {}),
        ...(ov?.leader ? { leader: true } : {}),
        ...(ov?.style ? { style: ov.style } : {}),
        ...(ov?.tier ? { tier: ov.tier } : {}),
        ...(ov?.at ? { manual: true } : {}),
        partIndex: i,
      });
    });
  } else if (r.name.trim() && polygonsOf(r.geometry).length) {
    // The name goes on the largest part, so it sits where most of the region is.
    const big = partPlacement(r.geometry, largestPart(r.geometry));
    out.push(big ? { text: r.name, ...big } : { text: r.name, at: sphericalCentroid(r.geometry), angle: 0, length: 0, width: 0, tilted: false });
  }
  for (const a of r.annotations ?? []) {
    if (!a.text.trim()) continue;
    out.push({
      text: a.text,
      at: a.at,
      angle: 0,
      length: 0,
      width: 0,
      tilted: false,
      ...(a.anchor ? { anchor: a.anchor } : {}),
      ...(a.leader && a.anchor ? { leader: true } : {}),
      ...(a.style ? { style: a.style } : {}),
      ...(a.tier ? { tier: a.tier } : {}),
      manual: true,
      annotationId: a.id,
    });
  }
  return out;
}

/** A label to draw: its text and where/how it sits (`length`/`width` 0 when unknown: draw at the normal size). */
export type LabelPoint = {
  text: string;
  anchor?: Position;
  leader?: boolean;
  style?: LabelStyleVariant;
  tier?: LabelTier;
  manual?: boolean;
  partIndex?: number;
  annotationId?: string;
} & LabelPlacement;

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

/* ── Framing and ids live in their own modules ── */

export * from "./region-frame.ts";
export * from "./region-id.ts";
