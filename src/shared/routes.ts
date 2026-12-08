/**
 * Routes: lines on a slot's map (roads, trade routes, rivers, sea lanes, army marches, pilgrim paths). One file per
 * route in content/routes/<id>.json, a GeoJSON LineString or MultiLineString Feature in the map image's own lon/lat
 * frame, like pins and regions. Each edge takes the shorter way round (so a line can cross the ±180° edge) and is
 * drawn as a great circle on the globe. Every route belongs to one map (a region file, `region`), like a pin: that map's
 * embed shows it, and so do the embeds that have the map in a layer group. The build bundles each slot's routes into
 * routes/<slot>.json, which embeds fetch only when they show some (a map's own, ?pins=<map id>, ?routes=1, ?routes=river).
 *
 * No DOM here: the admin API checks a route's size with `routeShapeProblem` (via access.ts), the build bundles them,
 * and the embed and the admin page both draw them with `lineStyle`.
 */
import type { Account } from "./access.ts";
import { checkDates, isYear } from "./timeline.ts";
import { imageToGlobe, lonDelta, round, type GlobeFrame, type Position } from "./geo.ts";
import { geodesic, pathKm } from "./measure.ts";
import { PIN_COLOR, PIN_ID, safeLink } from "./pins.ts";

export const ROUTE_ID = PIN_ID;
export const ROUTE_NAME_MAX = 80;
export const ROUTE_DESCRIPTION_MAX = 300;
/** Most routes one slot's embed will draw (keeps routes/<slot>.json and the page light). */
export const MAX_ROUTES_PER_SLOT = 500;
/** Most positions in one route, all its sections together. */
export const MAX_ROUTE_VERTICES = 2000;
/** Most separate sections (lines) in one route. */
export const MAX_ROUTE_LINES = 50;

/** Kinds, in legend order. `style` decides how the line is drawn (see lineStyle). */
export const ROUTE_KINDS = [
  { id: "road", label: "Road", color: "#d6b46a", style: "solid" },
  { id: "trade", label: "Trade route", color: "#e8a33a", style: "dashed" },
  { id: "river", label: "River", color: "#4a9be0", style: "river" },
  { id: "sea", label: "Sea lane", color: "#7fd3ee", style: "dotted" },
  { id: "march", label: "Army march", color: "#e0483e", style: "arrows" },
  { id: "pilgrimage", label: "Pilgrim path", color: "#c08ae6", style: "dashdot" },
  { id: "other", label: "Other", color: "#b8bcc2", style: "solid" },
] as const;
export type RouteKind = (typeof ROUTE_KINDS)[number]["id"];

const KIND_IDS: readonly string[] = ROUTE_KINDS.map((k) => k.id);
export const isRouteKind = (v: unknown): v is RouteKind => typeof v === "string" && KIND_IDS.includes(v);
export const routeKindInfo = (k: RouteKind) => ROUTE_KINDS.find((x) => x.id === k)!;
/** The colour a route is drawn in: its own, or its kind's. */
export const routeColor = (r: { kind: RouteKind; color?: string }): string => (r.color && PIN_COLOR.test(r.color) ? r.color : routeKindInfo(r.kind).color);

/** How a kind's line is stroked, in CSS pixels for a line of base width `w`. */
export interface LineStyle {
  width: number;
  /** Canvas setLineDash pattern (and SVG stroke-dasharray); empty for a solid line. */
  dash: number[];
  cap: "round" | "butt";
  /** Arrowheads along the line, pointing the way it was drawn. */
  arrows: boolean;
}

export function lineStyle(kind: RouteKind, w = 2.5): LineStyle {
  switch (routeKindInfo(kind).style) {
    case "dashed":
      return { width: w, dash: [w * 3.2, w * 2], cap: "butt", arrows: false };
    case "river":
      return { width: w * 1.45, dash: [], cap: "round", arrows: false };
    case "dotted":
      // A near-zero dash with round caps draws a row of dots.
      return { width: w * 1.15, dash: [0.01, w * 2.4], cap: "round", arrows: false };
    case "arrows":
      return { width: w, dash: [], cap: "round", arrows: true };
    case "dashdot":
      return { width: w, dash: [w * 3.4, w * 1.6, 0.01, w * 1.6], cap: "round", arrows: false };
    default:
      return { width: w, dash: [], cap: "round", arrows: false };
  }
}

export type RouteGeometry = { type: "LineString"; coordinates: Position[] } | { type: "MultiLineString"; coordinates: Position[][] };

/** content/routes/<id>.json */
export interface RouteFeature {
  $schema?: string;
  type: "Feature";
  id: string;
  properties: {
    slot: string;
    map: string;
    name: string;
    kind: RouteKind;
    /** The map (a region file, content/regions/<id>.json, which may have no parts) this route belongs to: that map's embed shows it by default. Every route has one. */
    region: string;
    color?: string;
    description?: string;
    link?: string;
    /** The years the route exists: `from` inclusive, `to` exclusive (shared/timeline.ts). Missing: always. */
    from?: number;
    to?: number;
    createdBy?: Account;
    created?: string;
    updatedBy?: Account;
    updated?: string;
  };
  geometry: RouteGeometry;
}

export const routePath = (id: string) => `content/routes/${id}.json`;
/** A route's sections, whatever its geometry type. */
export const linesOf = (g: RouteGeometry): Position[][] => (g.type === "LineString" ? [g.coordinates] : g.coordinates);
/** One section is a LineString, more are a MultiLineString. */
export const routeGeometry = (lines: Position[][]): RouteGeometry => (lines.length === 1 ? { type: "LineString", coordinates: lines[0] } : { type: "MultiLineString", coordinates: lines });
export const routeVertexCount = (lines: readonly Position[][]): number => lines.reduce((n, l) => n + l.length, 0);

const isPos = (p: unknown): p is Position =>
  Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === "number" && Number.isFinite(n)) && Math.abs(p[0] as number) <= 180 && Math.abs(p[1] as number) <= 90;

/**
 * What the JSON schema can't say about a route's geometry: at most MAX_ROUTE_VERTICES positions in all, no edge that
 * spans exactly half the world (which way round would be a guess), and every section at least two positions. The admin
 * API runs this on every save (access.ts), so nothing it accepts can fail the build. Null when fine.
 */
export function routeShapeProblem(geometry: unknown): string | null {
  const g = geometry as { type?: unknown; coordinates?: unknown } | null;
  if (!g || typeof g !== "object" || (g.type !== "LineString" && g.type !== "MultiLineString") || !Array.isArray(g.coordinates)) return "it must be a LineString or MultiLineString";
  const lines = (g.type === "LineString" ? [g.coordinates] : g.coordinates) as unknown[];
  if (!lines.length || lines.length > MAX_ROUTE_LINES) return `it must have 1–${MAX_ROUTE_LINES} sections`;
  let n = 0;
  for (const line of lines) {
    if (!Array.isArray(line) || line.length < 2) return "every section needs at least 2 points";
    if (!line.every(isPos)) return "a point is outside the map";
    n += line.length;
    for (let i = 1; i < line.length; i++) if (Math.abs(lonDelta(line[i - 1][0], line[i][0])) >= 180) return "an edge can't span half the world (add a point in between)";
  }
  return n > MAX_ROUTE_VERTICES ? `it has ${n} points; a route may have at most ${MAX_ROUTE_VERTICES}` : null;
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max && !CONTROL.test(v);

/** Problems with a route beyond what the JSON schema checks. */
export function checkRoute(f: RouteFeature, where = `route "${f.id}"`): string[] {
  const out: string[] = [];
  const p = f.properties;
  if (!text(p.name, ROUTE_NAME_MAX) || !p.name.trim()) out.push(`${where}: the name must be 1–${ROUTE_NAME_MAX} characters of plain text`);
  if (typeof p.region !== "string" || !ROUTE_ID.test(p.region)) out.push(`${where}: the route must belong to a map (\`region\`: an id of lowercase letters, digits and dashes)`);
  if (p.description !== undefined && !(typeof p.description === "string" && p.description.length <= ROUTE_DESCRIPTION_MAX)) out.push(`${where}: the description is too long`);
  if (p.link !== undefined && safeLink(p.link) === null) out.push(`${where}: the link must be a full https:// address`);
  out.push(...checkDates(p, where));
  const shape = routeShapeProblem(f.geometry);
  if (shape) out.push(`${where}: ${shape}`);
  return out;
}

/** What an embed needs of one route (routes/<slot>.json). */
export interface RouteData {
  id: string;
  name: string;
  kind: RouteKind;
  /** Its sections, [lon, lat] in the map image's frame. */
  lines: Position[][];
  /** The map it belongs to. */
  region?: string;
  color?: string;
  description?: string;
  link?: string;
  from?: number;
  to?: number;
}

export function routeData(f: RouteFeature): RouteData {
  const p = f.properties;
  return {
    id: f.id,
    name: p.name,
    kind: p.kind,
    lines: linesOf(f.geometry).map((l) => l.map(([x, y]) => [round(x), round(y)] as Position)),
    ...(p.region ? { region: p.region } : {}),
    ...(p.color ? { color: p.color } : {}),
    ...(p.description ? { description: p.description } : {}),
    ...(p.link ? { link: p.link } : {}),
    ...(isYear(p.from) ? { from: p.from } : {}),
    ...(isYear(p.to) ? { to: p.to } : {}),
  };
}

/** What an embed reads from routes/<slot>.json: the routes and the names of the maps they belong to. */
export interface RoutesFile {
  routes: RouteData[];
  regions: { id: string; name: string }[];
}

/** The body of routes/<slot>.json, minified and without who drew what. Stable order (by id). `names`: a map's name, for the cards. */
export function routesJson(routes: readonly RouteFeature[], names: (id: string) => string | undefined = () => undefined): string {
  const sorted = [...routes].sort((a, b) => a.id.localeCompare(b.id));
  if (sorted.length > MAX_ROUTES_PER_SLOT) throw new Error(`a slot can show at most ${MAX_ROUTES_PER_SLOT} routes`);
  const used = [...new Set(sorted.map((r) => r.properties.region).filter((x): x is string => !!x))].sort();
  const regions = used.flatMap((id) => {
    const name = names(id)?.trim().slice(0, 60);
    return name ? [{ id, name }] : [];
  });
  return JSON.stringify({ routes: sorted.map(routeData), regions });
}

/** What the slot page inlines about its routes, so an embed knows whether ?routes= / ?pins= could show any before fetching. */
export interface RouteSummary {
  /** Kinds present. */
  k: string[];
  /** Maps (region ids) that have routes. */
  m: string[];
}
export function routeSummary(routes: readonly RouteFeature[]): RouteSummary | undefined {
  if (!routes.length) return undefined;
  const k = KIND_IDS.filter((id) => routes.some((r) => r.properties.kind === id));
  const m = [...new Set(routes.map((r) => r.properties.region).filter((x): x is string => !!x))].sort();
  return { k, m };
}

/** Validates a fetched routes file; anything that doesn't fit is dropped. Null if it isn't a routes file at all. */
export function parseRoutesFile(j: unknown): RoutesFile | null {
  const list = (j as { routes?: unknown } | null)?.routes;
  if (!Array.isArray(list)) return null;
  const out: RouteData[] = [];
  for (const raw of list.slice(0, MAX_ROUTES_PER_SLOT)) {
    const r = raw as Partial<RouteData> | null;
    if (!r || typeof r !== "object") continue;
    if (typeof r.id !== "string" || !ROUTE_ID.test(r.id) || !isRouteKind(r.kind) || !text(r.name, ROUTE_NAME_MAX) || !r.name.trim()) continue;
    if (routeShapeProblem({ type: "MultiLineString", coordinates: r.lines })) continue;
    const link = r.link === undefined ? undefined : safeLink(r.link);
    out.push({
      id: r.id,
      name: r.name,
      kind: r.kind,
      lines: (r.lines as Position[][]).map((l) => l.map(([x, y]) => [x, y] as Position)),
      ...(typeof r.region === "string" && ROUTE_ID.test(r.region) ? { region: r.region } : {}),
      ...(typeof r.color === "string" && PIN_COLOR.test(r.color) ? { color: r.color } : {}),
      ...(typeof r.description === "string" && r.description.length <= ROUTE_DESCRIPTION_MAX ? { description: r.description } : {}),
      ...(link ? { link } : {}),
      ...(isYear(r.from) ? { from: r.from } : {}),
      ...(isYear(r.to) ? { to: r.to } : {}),
    });
  }
  const rawMaps = (j as { regions?: unknown }).regions;
  const regions = (Array.isArray(rawMaps) ? rawMaps : [])
    .map((m) => m as { id?: unknown; name?: unknown })
    .filter((m): m is { id: string; name: string } => !!m && typeof m.id === "string" && ROUTE_ID.test(m.id) && text(m.name, 60) && !!(m.name as string).trim());
  return { routes: out, regions };
}

/* ── Geometry for drawing and measuring ── */

/**
 * A section as the globe sees it: every edge as a great circle (points at most `stepDeg` apart), in the globe's frame
 * (after pole padding and prime meridian shift), so it bends the way a real route does on the globe and on the flat map.
 */
export function globePath(line: readonly Position[], frame: GlobeFrame, stepDeg = 1.5): Position[] {
  const g = line.map((p) => imageToGlobe(p, frame));
  const out: Position[] = g.length ? [g[0]] : [];
  for (let i = 1; i < g.length; i++) out.push(...geodesic(g[i - 1], g[i], stepDeg).slice(1));
  return out;
}

/** A route's length in km along the globe (great circles through its points), all sections together. */
export const routeLengthKm = (lines: readonly Position[][], frame: GlobeFrame, radiusKm: number): number =>
  lines.reduce((sum, l) => sum + pathKm(l.map((p) => imageToGlobe(p, frame)), radiusKm), 0);

/** The point halfway along a route (by length on the globe, in the globe's frame): where its keyboard handle sits. */
export function midpoint(paths: readonly Position[][]): Position | null {
  const legs: { a: Position; b: Position; len: number }[] = [];
  let total = 0;
  for (const p of paths)
    for (let i = 1; i < p.length; i++) {
      const len = Math.hypot(lonDelta(p[i - 1][0], p[i][0]) * Math.cos(((p[i - 1][1] + p[i][1]) / 2) * (Math.PI / 180)), p[i][1] - p[i - 1][1]);
      legs.push({ a: p[i - 1], b: p[i], len });
      total += len;
    }
  if (!legs.length) return paths[0]?.[0] ?? null;
  let left = total / 2;
  for (const l of legs) {
    if (left <= l.len || l === legs[legs.length - 1]) {
      const t = l.len ? Math.min(1, left / l.len) : 0;
      return [l.a[0] + lonDelta(l.a[0], l.b[0]) * t, l.a[1] + (l.b[1] - l.a[1]) * t];
    }
    left -= l.len;
  }
  return null;
}

/** Longitudes made continuous along the line (each step the shorter way round), for drawing on a flat map that doesn't repeat. */
export function unwrapLine(line: readonly Position[]): Position[] {
  const out: Position[] = [];
  for (const [x, y] of line) {
    const prev = out.length ? out[out.length - 1][0] : x;
    out.push([x + 360 * Math.round((prev - x) / 360), y]);
  }
  return out;
}

/** The sideways shifts (multiples of `span`) that put copies of something spanning minX…maxX onto a view 0…width wide. */
export function wrapCopies(minX: number, maxX: number, span: number, width: number): number[] {
  if (!(span > 0) || !Number.isFinite(minX) || !Number.isFinite(maxX)) return [0];
  const out: number[] = [];
  for (let n = Math.ceil(-maxX / span); n <= Math.floor((width - minX) / span); n++) out.push(n * span + 0); // + 0: never -0
  return out;
}

/** Where arrowheads go along a screen polyline: every `every` px (half a step in from the start), plus the end, each with its direction. */
export function arrowMarks(pts: readonly { x: number; y: number }[], every: number): { x: number; y: number; angle: number }[] {
  const out: { x: number; y: number; angle: number }[] = [];
  if (pts.length < 2 || !(every > 0)) return out;
  let next = every / 2;
  let run = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (!len) continue;
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    while (next <= run + len) {
      const t = (next - run) / len;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, angle });
      next += every;
    }
    run += len;
  }
  // The end gets one too, unless the last mark is right next to it.
  const last = pts[pts.length - 1];
  let prev: { x: number; y: number } | undefined;
  for (let i = pts.length - 2; i >= 0 && !prev; i--) if (pts[i].x !== last.x || pts[i].y !== last.y) prev = pts[i];
  if (prev && (!out.length || Math.hypot(out[out.length - 1].x - last.x, out[out.length - 1].y - last.y) > every / 3)) out.push({ x: last.x, y: last.y, angle: Math.atan2(last.y - prev.y, last.x - prev.x) });
  return out;
}
