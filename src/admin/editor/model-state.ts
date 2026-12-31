/** The editor's state (model.ts): parts, rings and vertex references, the editor state read from a region file and its copies, and the geometry it saves. */
import { holeShift, openRing, polygonsOf, toStoredGeometry, unwrapRing, type Position, type RegionGeometry, type Ring } from "../../shared/geo.ts";
import { migrateGroups, type LayerGroup } from "../../shared/groups.ts";
import { cleanLegend, type PinLegend } from "../../shared/pins.ts";
import {
  DEFAULT_FILL_OPACITY,
  LEGEND_LABEL_MAX,
  LEGEND_MAX,
  LEGEND_TITLE_MAX,
  NAME_MAX,
  REGION_COLOR,
  migrateZoneColours,
  normalizePartLabelHidden,
  normalizePartLabels,
  normalizePartLegend,
  normalizePartLocked,
  normalizePartOccupied,
  parseAnnotations,
  parseFrame,
  parsePartLabelOffsets,
  parsePinStyle,
  type BasemapStyle,
  type FillBlend,
  type LegendEntry,
  type LegendPosition,
  type MapAnnotation,
  type PartLabelOverride,
  type PinStyleDefaults,
  type RegionFeature,
} from "../../shared/region.ts";
import { isYear } from "../../shared/timeline.ts";

/** parts[p][0] is part p's outer ring, parts[p][1..] its holes. */
export type Parts = Ring[][];

/**
 * A colour folder in the editor. When several regions are edited together (live.ts), each entry
 * remembers where it came from: `src` is the region's id, and either `srcIdx` (its legend index there)
 * or `own` (that region's own colour). These tags never reach a saved file.
 */
export interface EditorLegendEntry extends LegendEntry {
  src?: string;
  srcIdx?: number;
  own?: boolean;
}

export interface RegionProps {
  /** The display name as typed (capitals kept); "" for none. The id never follows it. */
  name?: string;
  color: string;
  /** Legend label of the region's own colour ("" until it's given one: then it isn't in the legend). */
  colorLabel: string;
  /** Optional second colour for the region's own dual-colour striped swatch. */
  colorStripe?: string;
  fillOpacity: number;
  label: boolean;
  description: string;
  legendTitle: string;
  legend: EditorLegendEntry[];
  /** Draw national borders where parts share a line (off unless asked). */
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
  /** Standalone labels and callouts placed on the map. */
  annotations?: MapAnnotation[];
  /** Detail map pin presentation defaults. */
  pinStyle?: PinStyleDefaults;
  /** Groups of regions shown under this one in its embed (see RegionProperties.layerGroups), bottom first. */
  layerGroups?: LayerGroup[];
  /** The words the embed's pin legend uses for this map's own pins (RegionProperties.pinLegend). */
  pinLegend?: PinLegend;
  /** false: the underlays aren't cut to this region's outline. */
  underClip?: boolean;
  /** Give the region a toggle of its own in the embed's legend. */
  ownToggle?: boolean;
  layerLabel?: string;
  /** RegionProperties.layerFill: the own fill while a layer is on; missing is automatic. */
  layerFill?: number;
  /** The years it exists (RegionProperties.from / to, shared/timeline.ts). */
  from?: number;
  to?: number;
  /** On a later era: the group's base (kept as it is; the editor never changes it). */
  eraOf?: string;
}

export interface EditorState {
  parts: Parts;
  /** Per part: index into props.legend, or -1 (OWN_COLOUR) for the region's own colour. */
  styles: number[];
  /** Per part: the label the embed shows on it ("" for none). */
  labels: string[];
  /**
   * Per part: -1 for a normal part, OCCUPIED (-2) for a contested (occupied) area. (A value of 0 or more
   * was an old contested zone's parent; older regions load those as occupied areas, so it isn't used.)
   * Every part-reshaping helper carries it along with the parts.
   */
  contested: number[];
  /** Per part: true when its label is switched off in the embed (the text is kept). Missing entries: shown. */
  labelHidden: boolean[];
  /** Per part: optional manual label placement, leader anchor, style, and tier. */
  labelOffsets?: (PartLabelOverride | null)[];
  /** Per part: true when it's locked (can't be moved as a whole; its vertices still edit). */
  locked: boolean[];
  /** Province borders: open lines drawn inside the region (unwrapped, like the rings). Not tied to any part. */
  lines?: Position[][];
  /**
   * Per part, only when several regions are edited together (live.ts): the id of the region the part
   * belongs to (and is saved back to). Every helper that removes or reorders parts carries it along.
   */
  owners?: string[];
  props: RegionProps;
}

/** `contested` value for a contested (occupied) area: saved as partOccupied. */
export const OCCUPIED = -2;

export const isOccupied = (s: Pick<EditorState, "contested">, p: number): boolean => (s.contested[p] ?? -1) !== -1;

/** Marks part p as an occupied area or a normal part again. */
export function setOccupied(s: EditorState, p: number, on: boolean): EditorState {
  const next = cloneState(s);
  next.contested[p] = on ? OCCUPIED : -1;
  return next;
}

/** A vertex: part, ring (0 = outer) and index in the open ring. */
export interface VRef {
  p: number;
  r: number;
  i: number;
}

export const vkey = (v: VRef): string => `${v.p}:${v.r}:${v.i}`;

export const cloneParts = (parts: Parts): Parts => parts.map((rings) => rings.map((ring) => ring.map(([x, y]) => [x, y] as Position)));

/**
 * A deep copy. `share` keeps the given geometry (parts and lines) instead of copying it: the editor never
 * mutates those arrays, it replaces them, so a state that only changed a property can share them (a
 * 30,000-vertex outline would otherwise be copied three times per keystroke).
 */
export const cloneStateOf = (s: EditorState, share?: Pick<EditorState, "parts" | "lines">): EditorState => ({
  parts: share ? share.parts : cloneParts(s.parts),
  styles: [...s.styles],
  labels: [...s.labels],
  labelHidden: [...(s.labelHidden ?? [])],
  ...(s.labelOffsets ? { labelOffsets: s.labelOffsets.map((o) => (o ? { ...o, ...(o.at ? { at: [o.at[0], o.at[1]] as Position } : {}), ...(o.anchor ? { anchor: [o.anchor[0], o.anchor[1]] as Position } : {}) } : null)) } : {}),
  contested: [...(s.contested ?? [])],
  locked: [...(s.locked ?? [])],
  ...(s.owners ? { owners: [...s.owners] } : {}),
  lines: share ? (share.lines ?? []) : (s.lines ?? []).map((l) => l.map(([x, y]) => [x, y] as Position)),
  props: {
    ...s.props,
    legend: s.props.legend.map((e) => ({ ...e })),
    ...(s.props.frame ? { frame: [...s.props.frame] as [number, number, number, number] } : {}),
    ...(s.props.annotations ? { annotations: s.props.annotations.map((a) => ({ ...a, at: [a.at[0], a.at[1]] as Position, ...(a.anchor ? { anchor: [a.anchor[0], a.anchor[1]] as Position } : {}) })) } : {}),
    ...(s.props.pinStyle ? { pinStyle: { ...s.props.pinStyle } } : {}),
  },
});

export const cloneState = (s: EditorState): EditorState => cloneStateOf(s);

const expandHex = (c: string) => (/^#[0-9a-f]{3}$/i.test(c) ? `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}` : c).toLowerCase();

/** Editor state for a saved region (or the empty state for a new one). */
export function stateOf(f: RegionFeature | undefined, fallbackColour = "#c0392b", names?: { region?: (id: string) => string }): EditorState {
  // Older regions list their underlays flat: they become groups (same sections in the embed).
  const fp = f ? migrateGroups(f.properties, names?.region) : undefined;
  const pinLegend = cleanLegend(fp?.pinLegend);
  const legend = (fp?.legend ?? [])
    .slice(0, LEGEND_MAX)
    .map((e) => ({
      label: String(e.label ?? "").slice(0, LEGEND_LABEL_MAX),
      color: REGION_COLOR.test(e.color) ? expandHex(e.color) : "#7f8c8d",
      ...(e.stripeColor && REGION_COLOR.test(e.stripeColor) ? { stripeColor: expandHex(e.stripeColor) } : {}),
    }));
  const parts = f ? partsFromGeometry(f.geometry) : [];
  const labelOffsets = parsePartLabelOffsets(fp?.partLabelOffsets, parts.length);
  const frame = parseFrame(fp?.frame);
  const annotations = parseAnnotations(fp?.annotations);
  const pinStyle = parsePinStyle(fp?.pinStyle);
  return {
    parts,
    // Contested zones (older regions) are plain parts now: a zone without its own colour keeps its parent's.
    styles: migrateZoneColours(normalizePartLegend(fp?.partLegend, parts.length, legend.length), fp?.partContested),
    labels: normalizePartLabels(fp?.partLabels, parts.length),
    labelHidden: normalizePartLabelHidden(fp?.partLabelHidden, parts.length),
    ...(labelOffsets ? { labelOffsets } : {}),
    // Contested zones (older regions) count as occupied areas.
    contested: normalizePartOccupied(fp?.partOccupied, fp?.partContested, parts.length).map((o) => (o ? OCCUPIED : -1)),
    locked: normalizePartLocked(fp?.partLocked, parts.length),
    lines: (fp?.provinceBorders ?? []).filter((l) => l.length >= 2).map((l) => unwrapRing(l.map(([x, y]) => [x, y] as Position))),
    props: {
      name: String(fp?.name ?? "").slice(0, NAME_MAX),
      color: fp && REGION_COLOR.test(fp.color) ? expandHex(fp.color) : fallbackColour,
      colorLabel: String(fp?.colorLabel ?? "").slice(0, LEGEND_LABEL_MAX),
      ...(fp?.colorStripe && REGION_COLOR.test(fp.colorStripe) ? { colorStripe: expandHex(fp.colorStripe) } : {}),
      fillOpacity: fp?.fillOpacity ?? DEFAULT_FILL_OPACITY,
      label: fp?.label ?? true,
      description: fp?.description ?? "",
      legendTitle: (fp?.legendTitle ?? "").slice(0, LEGEND_TITLE_MAX),
      legend,
      nationalBorders: fp?.nationalBorders === true,
      ...(fp?.internalBorders === true ? { internalBorders: true } : {}),
      ...(fp?.basemapStyle && fp.basemapStyle !== "default" ? { basemapStyle: fp.basemapStyle } : {}),
      ...(typeof fp?.basemapBrightness === "number" && Number.isFinite(fp.basemapBrightness) && fp.basemapBrightness !== 1 ? { basemapBrightness: Math.min(1.6, Math.max(0.4, fp.basemapBrightness)) } : {}),
      ...(fp?.fillBlend && fp.fillBlend !== "wash" ? { fillBlend: fp.fillBlend } : {}),
      ...(frame ? { frame } : {}),
      ...(fp?.legendPosition && fp.legendPosition !== "left" ? { legendPosition: fp.legendPosition } : {}),
      ...(fp?.legendUnified === true ? { legendUnified: true } : {}),
      ...(annotations?.length ? { annotations } : {}),
      ...(pinStyle ? { pinStyle } : {}),
      ...(isYear(fp?.from) ? { from: fp!.from } : {}),
      ...(isYear(fp?.to) ? { to: fp!.to } : {}),
      ...(fp?.eraOf ? { eraOf: fp.eraOf } : {}),
      ...(pinLegend ? { pinLegend } : {}),
      ...(fp?.layerGroups?.length ? { layerGroups: structuredClone(fp.layerGroups), underClip: fp.underClip !== false, layerLabel: fp.layerLabel ?? "", ...(fp.ownToggle === true ? { ownToggle: true } : {}), ...(typeof fp.layerFill === "number" && fp.layerFill >= 0 && fp.layerFill <= 1 ? { layerFill: fp.layerFill } : {}) } : {}),
    },
  };
}

export function countVertices(parts: Parts): number {
  let n = 0;
  for (const rings of parts) for (const r of rings) n += r.length;
  return n;
}

/** Shifts a hole by whole turns into the copy of its outer ring (unwrapped) that holds it. */
function nearCopy(ring: Ring, outer: Ring): Ring {
  const k = holeShift(outer, ring[0][0]);
  return k ? ring.map(([x, y]) => [x + k, y]) : ring;
}

/** Stored geometry → editor parts (open, unwrapped; holes placed in the same copy as their outer ring). */
export function partsFromGeometry(g: RegionGeometry): Parts {
  return polygonsOf(g).map((poly) => {
    const rings = poly.map((r) => openRing(unwrapRing(r)));
    return rings.map((r, i) => (i === 0 || !rings[0].length || !r.length ? r : nearCopy(r, rings[0])));
  });
}

export const toGeometry = (parts: Parts): RegionGeometry => toStoredGeometry(parts);
