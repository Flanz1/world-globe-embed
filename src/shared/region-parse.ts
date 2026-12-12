/** Region data from outside the page (a fetched file, a postMessage): checked and copied, or null. Pure (no DOM). */
import { MAX_VERTICES, polygonsOf, type Position, type RegionGeometry, type Ring } from "./geo.ts";
import { isYear } from "./timeline.ts";
import { LEGEND_LABEL_MAX, LEGEND_MAX, LEGEND_TITLE_MAX, NAME_MAX, OWN_COLOUR, PART_LABEL_MAX, PROVINCE_BORDER_MAX, REGION_COLOR, REGION_ID, isFill } from "./region-limits.ts";
import type { LegendEntry, RegionData } from "./region.ts";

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
