/** Region data from outside the page (a fetched file, a postMessage): checked and copied, or null. Pure (no DOM). */
import { MAX_VERTICES, polygonsOf, type Position, type RegionGeometry, type Ring } from "./geo.ts";
import { isYear } from "./timeline.ts";
import { ANNOTATION_TEXT_MAX, ANNOTATIONS_MAX, LEGEND_LABEL_MAX, LEGEND_MAX, LEGEND_TITLE_MAX, NAME_MAX, OWN_COLOUR, PART_LABEL_MAX, PROVINCE_BORDER_MAX, REGION_COLOR, REGION_ID, isFill } from "./region-limits.ts";
import type { BasemapStyle, FillBlend, LabelStyleVariant, LabelTier, LegendEntry, LegendPosition, MapAnnotation, PartLabelOverride, PinStyleDefaults, RegionData } from "./region.ts";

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

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isBasemapStyle = (v: unknown): v is BasemapStyle => v === "default" || v === "muted" || v === "grayscale";
const isFillBlend = (v: unknown): v is FillBlend => v === "wash" || v === "tint" || v === "multiply";
const isLegendPos = (v: unknown): v is LegendPosition => v === "left" || v === "top-left" || v === "top-right" || v === "bottom-left" || v === "bottom-right";
const isLabelStyle = (v: unknown): v is LabelStyleVariant => v === "dark" || v === "light" || v === "plain";
const isLabelTier = (v: unknown): v is LabelTier => v === "major" || v === "medium" || v === "minor";
const ANN_ID = /^[a-zA-Z0-9_-]{1,64}$/;

function parsePos(v: unknown): Position | null {
  if (!Array.isArray(v) || v.length !== 2) return null;
  const [x, y] = v as unknown[];
  if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (x < -180 || x > 180 || y < -90 || y > 90) return null;
  return [x, y];
}

/** Custom flat crop frame [west, south, east, north] in map-image coordinates; null if absent or invalid. */
export function parseFrame(v: unknown): [number, number, number, number] | null {
  if (!Array.isArray(v) || v.length !== 4) return null;
  const [w, s, e, n] = v as unknown[];
  if (![w, s, e, n].every((x) => typeof x === "number" && Number.isFinite(x))) return null;
  const [wf, sf, ef, nf] = [w as number, s as number, e as number, n as number];
  if (wf < -180 || wf > 180 || ef < -180 || ef > 360 || sf < -90 || sf > 90 || nf < -90 || nf > 90) return null;
  if (!(ef > wf && nf > sf)) return null;
  return [wf, sf, ef, nf];
}

function parseLabelOverride(v: unknown): PartLabelOverride | null {
  if (!isObj(v)) return null;
  const out: PartLabelOverride = {};
  const at = parsePos(v.at);
  const anchor = parsePos(v.anchor);
  if (at) out.at = at;
  if (anchor) out.anchor = anchor;
  if (v.leader === true) out.leader = true;
  if (isLabelStyle(v.style)) out.style = v.style;
  if (isLabelTier(v.tier)) out.tier = v.tier;
  return Object.keys(out).length ? out : null;
}

/** Per-part manual label overrides, padded/cut to `n` parts; undefined when none are set. */
export function parsePartLabelOffsets(v: unknown, n: number): (PartLabelOverride | null)[] | undefined {
  if (!Array.isArray(v) || v.length !== n) return undefined;
  const out = v.map((item) => (item === null || item === undefined ? null : parseLabelOverride(item)));
  return out.some(Boolean) ? out : undefined;
}

/** Standalone map labels and callouts; undefined when none are valid. */
export function parseAnnotations(v: unknown): MapAnnotation[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: MapAnnotation[] = [];
  for (const item of v.slice(0, ANNOTATIONS_MAX)) {
    if (!isObj(item)) continue;
    if (typeof item.id !== "string" || !ANN_ID.test(item.id)) continue;
    if (typeof item.text !== "string" || !item.text.trim() || item.text.length > ANNOTATION_TEXT_MAX) continue;
    const at = parsePos(item.at);
    if (!at) continue;
    const anchor = parsePos(item.anchor);
    out.push({
      id: item.id,
      text: item.text,
      at,
      ...(anchor ? { anchor } : {}),
      ...(item.leader === true ? { leader: true } : {}),
      ...(isLabelStyle(item.style) ? { style: item.style } : {}),
      ...(isLabelTier(item.tier) ? { tier: item.tier } : {}),
    });
  }
  return out.length ? out : undefined;
}

/** Map-level pin presentation defaults; undefined when empty or invalid. */
export function parsePinStyle(v: unknown): PinStyleDefaults | undefined {
  if (!isObj(v)) return undefined;
  const out: PinStyleDefaults = {};
  if (v.badge === "classic" || v.badge === "contrast") out.badge = v.badge;
  if (typeof v.dynamic === "boolean") out.dynamic = v.dynamic;
  if (typeof v.scale === "number" && Number.isFinite(v.scale) && v.scale >= 0.5 && v.scale <= 2) out.scale = v.scale;
  if (typeof v.showLabels === "boolean") out.showLabels = v.showLabels;
  if (typeof v.cluster === "boolean") out.cluster = v.cluster;
  return Object.keys(out).length ? out : undefined;
}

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
  const {
    id,
    slot,
    name,
    color,
    colorLabel,
    colorStripe,
    fillOpacity,
    layerFill,
    label,
    geometry,
    legend,
    legendTitle,
    parts,
    labels,
    occupied,
    provinceBorders,
    nationalBorders,
    internalBorders,
    basemapStyle,
    basemapBrightness,
    fillBlend,
    frame,
    legendPosition,
    legendUnified,
    partLabelOffsets,
    annotations,
    pinStyle,
    labelHidden,
    from,
    to,
  } = v;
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
      const stripeColor = typeof e.stripeColor === "string" && REGION_COLOR.test(e.stripeColor) ? e.stripeColor : undefined;
      lg.push({ label: e.label, color: e.color, ...(stripeColor ? { stripeColor } : {}) });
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
  const parsedFrame = parseFrame(frame);
  const parsedOffsets = parsePartLabelOffsets(partLabelOffsets, n);
  const parsedAnnotations = parseAnnotations(annotations);
  const parsedPinStyle = parsePinStyle(pinStyle);
  return {
    id,
    slot,
    name,
    color,
    colorLabel: colorLabel ?? "",
    ...(typeof colorStripe === "string" && REGION_COLOR.test(colorStripe) ? { colorStripe } : {}),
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
    ...(internalBorders === true ? { internalBorders: true } : {}),
    ...(isBasemapStyle(basemapStyle) && basemapStyle !== "default" ? { basemapStyle } : {}),
    ...(typeof basemapBrightness === "number" && Number.isFinite(basemapBrightness) && basemapBrightness >= 0.4 && basemapBrightness <= 1.6 && basemapBrightness !== 1 ? { basemapBrightness } : {}),
    ...(isFillBlend(fillBlend) && fillBlend !== "wash" ? { fillBlend } : {}),
    ...(parsedFrame ? { frame: parsedFrame } : {}),
    ...(isLegendPos(legendPosition) && legendPosition !== "left" ? { legendPosition } : {}),
    ...(legendUnified === true ? { legendUnified: true } : {}),
    ...(parsedOffsets ? { partLabelOffsets: parsedOffsets } : {}),
    ...(parsedAnnotations ? { annotations: parsedAnnotations } : {}),
    ...(parsedPinStyle ? { pinStyle: parsedPinStyle } : {}),
    // Dates that aren't dates (shared/timeline.ts isYear) are dropped (the region then always shows).
    ...(isYear(from) ? { from } : {}),
    ...(isYear(to) ? { to } : {}),
  };
}
