import type { ViewDefaults } from "./types.ts";
import { ID_PATTERN } from "./ids.ts";

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Normalises a bg value; anything that isn't "transparent" or a hex colour is rejected. */
export function parseBg(v: string | null | undefined): string | undefined {
  if (v == null) return undefined;
  const s = v.trim();
  if (s === "transparent") return s;
  const hex = s.startsWith("#") ? s : `#${s}`;
  return HEX.test(hex) ? hex : undefined;
}

/** A #hex colour, or undefined. */
export function parseHex(v: string | null | undefined): string | undefined {
  const b = parseBg(v);
  return b && b !== "transparent" ? b : undefined;
}

export const MAX_PAD = 49;

/** Keeps north + south padding below 98% so some of the map is always visible. */
export function clampPadding(north: number, south: number): { north: number; south: number } {
  const n = clamp(north, 0, MAX_PAD);
  const s = clamp(south, 0, MAX_PAD);
  return { north: n, south: s };
}

function bool(v: string | null): boolean | undefined {
  if (v === "1" || v === "true") return true;
  if (v === "0" || v === "false") return false;
  return undefined;
}

function num(v: string | null, lo: number, hi: number): number | undefined {
  if (v == null || v.trim() === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? clamp(n, lo, hi) : undefined;
}

/** "globe" or "flat", or undefined for anything else. */
export function parseView(v: string | null | undefined): ViewDefaults["view"] | undefined {
  return v === "globe" || v === "flat" ? v : undefined;
}

/**
 * ?inset=1 shows the locator inset (a small globe in a corner of the embed) on any embed, ?inset=0 hides it, nothing
 * leaves it to the embed: region embeds have one, plain slot embeds don't. Not part of the slot's defaults.
 */
export function parseInset(search: string): boolean | undefined {
  return bool(new URLSearchParams(search).get("inset"));
}

/** Applies query-string overrides (view, grid, rotate, bg, lat, lon, zoom, controls, legend, north, south, pole, shift). */
export function applyParams<T extends ViewDefaults>(base: T, search: string): T {
  const q = new URLSearchParams(search);
  const out = { ...base };
  const set = <K extends keyof ViewDefaults>(k: K, v: ViewDefaults[K] | undefined) => {
    if (v !== undefined) out[k] = v as T[K];
  };
  set("view", parseView(q.get("view")));
  set("grid", bool(q.get("grid")));
  set("rotate", bool(q.get("rotate")));
  set("controls", bool(q.get("controls")));
  set("legend", bool(q.get("legend")));
  set("bg", parseBg(q.get("bg")));
  set("lat", num(q.get("lat"), -90, 90));
  set("lon", num(q.get("lon"), -180, 180));
  set("zoom", num(q.get("zoom"), ZOOM_MIN, ZOOM_MAX));
  set("north", num(q.get("north"), 0, MAX_PAD));
  set("south", num(q.get("south"), 0, MAX_PAD));
  set("pole", parseHex(q.get("pole")));
  set("shift", num(q.get("shift"), -180, 180));
  return out;
}

/* ── Routes (?routes=, and the maps ?pins= names) ── */

/** What routes an embed shows: every one (`all`), or those of the kinds or maps in `names` (?routes=) or of the maps in `maps` (?pins=, or a map's own and its layers'). */
export interface RouteSelection {
  all: boolean;
  names: Set<string>;
  maps: Set<string>;
}

const ROUTE_NAME = ID_PATTERN;
const OFF = ["0", "false", "no"];
const ALL = ["1", "true", "all"];
// `region:<id>` names a map the same way a bare id does (see shared/pins.ts selectionIds).
const names = (v: string): string[] => v.split(",").map((x) => x.trim().replace(/^region:/, "")).filter((x) => ROUTE_NAME.test(x));

/**
 * ?routes=1 shows every route of the slot, ?routes=road,river those kinds (or maps), ?routes=0 none. ?pins=<map id> (or
 * `region:<id>`; on a region embed with no ?pins=, `regionPins`: the maps whose own pins show, that is the region's own
 * and its layers') also shows the routes of those maps; ?pins=1 doesn't. Null when the embed shows no routes.
 */
export function routeSelection(search: string, regionPins?: string): RouteSelection | null {
  const q = new URLSearchParams(search);
  const r = q.get("routes")?.trim().toLowerCase() ?? "";
  if (OFF.includes(r)) return null;
  const all = ALL.includes(r);
  const sel: RouteSelection = { all, names: new Set(all ? [] : names(r)), maps: new Set() };
  const p = (q.get("pins") ?? regionPins ?? "").trim().toLowerCase();
  if (!OFF.includes(p) && !ALL.includes(p)) for (const n of names(p)) sel.maps.add(n);
  return sel.all || sel.names.size || sel.maps.size ? sel : null;
}

/** Whether a route is in the selection. */
export const routeShown = (sel: RouteSelection, r: { kind: string; region?: string }): boolean =>
  sel.all || sel.names.has(r.kind) || (!!r.region && (sel.names.has(r.region) || sel.maps.has(r.region)));

/** Whether the slot's routes (its page's summary: kinds `k`, maps with routes `m`) include any the selection shows; false when it has none. */
export const routesWanted = (sel: RouteSelection | null, summary: { k: string[]; m: string[] } | undefined): boolean =>
  !!sel && !!summary && (sel.all || summary.k.some((k) => sel.names.has(k)) || summary.m.some((m) => sel.names.has(m) || sel.maps.has(m)));

/* ── Camera framing, shared by the poster (pre-WebGL) and the 3D scene so they line up exactly ── */

export const FOV_DEG = 50;
/** Camera distance at zoom 1, same as the desktop visualizer. */
export const BASE_DISTANCE = 2.8;
export const MIN_DISTANCE = 1.25;
export const MAX_DISTANCE = 6;
export const ZOOM_MIN = BASE_DISTANCE / MAX_DISTANCE;
export const ZOOM_MAX = BASE_DISTANCE / MIN_DISTANCE;

export const distanceForZoom = (zoom: number): number =>
  clamp(BASE_DISTANCE / zoom, MIN_DISTANCE, MAX_DISTANCE);

/**
 * On-screen globe diameter as a fraction of min(viewport width, height).
 * The camera keeps a 50° field of view across the viewport's shorter side,
 * so a unit sphere at distance d has angular radius asin(1/d).
 */
export const diameterFraction = (distance: number): number =>
  Math.tan(Math.asin(1 / distance)) / Math.tan((FOV_DEG / 2) * (Math.PI / 180));

/**
 * Globe radians per CSS pixel of drag that keep the surface at the centre of the view under the pointer,
 * for a viewport `height` pixels tall with a vertical field of view of `fov` degrees.
 */
export const dragRadPerPx = (distance: number, height: number, fov: number): number =>
  ((distance - 1) * 2 * Math.tan((fov / 2) * (Math.PI / 180))) / Math.max(1, height);

/**
 * Milliseconds between frames of the auto-spin: until the surface has moved half a CSS pixel, 26 at most (every second
 * frame of a 60 Hz screen, every fourth of a 120 Hz one). `radPerPx`: see dragRadPerPx.
 */
export const spinFrameMs = (radPerS: number, radPerPx: number): number => Math.min(26, (500 * radPerPx) / radPerS);

/** CSS values that place the LQIP poster inside the padded band, matching the 3D globe. */
export function posterVars(v: { lon: number; north: number; south: number; shift?: number }): Record<string, string> {
  const { north, south } = clampPadding(v.north, v.south);
  const band = 100 - north - south;
  // The poster shows half the map centred on `lon`; a positive shift (degrees) moves the map east.
  const f = (v.lon + 180) / 360 - (v.shift ?? 0) / 360;
  return {
    "--px": `${((f - 0.25) * 200).toFixed(2)}%`,
    "--ph": `${band.toFixed(2)}%`,
    "--py": `${north + south > 0 ? ((north / (north + south)) * 100).toFixed(2) : 50}%`,
  };
}
