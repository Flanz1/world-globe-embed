import { createHash } from "node:crypto";
import { buildViewerConfig, previewMaps, renderSlotPage } from "../../src/shared/page.ts";
import { DEFAULT_VIEW } from "../../src/shared/types.ts";
import { checkGeometry, mapGeometry, polygonsOf, round, vertexCount } from "../../src/shared/geo.ts";
import {
  checkParts,
  parseRegionData,
  regionData,
  regionIndexEntry,
  type RegionData,
  type RegionFeature,
  type RegionIndexEntry,
} from "../../src/shared/region.ts";
import { flatUnder, groupPinMapIds, groupRegionIds, pinGroups, regionGroups } from "../../src/shared/groups.ts";
import { cleanLegends, pinsJson, type PinFeature } from "../../src/shared/pins.ts";
import { routeSummary, routesJson, type RouteFeature } from "../../src/shared/routes.ts";
import { isYear } from "../../src/shared/timeline.ts";
import type { Content } from "./content.ts";

export interface GeneratedPage {
  path: string;
  html: string;
}

/** Module URLs (from the site root) for the two viewers. */
export interface ViewerModules {
  globe: string;
  globePreloads?: string[];
  flat?: string;
  flatPreloads?: string[];
}

const modules = (m: string | ViewerModules, preloads: string[] = []): ViewerModules =>
  typeof m === "string" ? { globe: m, globePreloads: preloads } : m;

/** The layer and pin groups of a region for the inline index: only regions and pin maps that exist on its slot (and aren't itself). */
function underIndex(
  r: RegionFeature,
  all: ReadonlyMap<string, RegionFeature> | undefined,
  pinMaps?: ReadonlyMap<string, { slot: string; name?: string }>,
  /** Region id → how many own pins it has (on this slot). */
  ownPins: ReadonlyMap<string, number> = new Map(),
): Pick<RegionIndexEntry, "u" | "uc" | "ut" | "ul" | "pm" | "pl" | "pg" | "rp" | "lg" | "ot"> {
  const p = r.properties;
  const regionName = (id: string) => all?.get(id)?.properties.name?.trim() || id;
  const groups = regionGroups(p, regionName)
    .map((g) => ({ ...g, regions: g.regions.filter((e) => e.id !== r.id && all?.get(e.id)?.properties.slot === p.slot) }))
    .filter((g) => g.regions.length);
  const pg = pinGroups(p, (id) => pinMaps?.get(id)?.name || id)
    .map((g) => ({ ...g, pinMaps: g.pinMaps.filter((id) => pinMaps?.get(id)?.slot === p.slot) }))
    .filter((g) => g.pinMaps.length);
  const pm = groupPinMapIds(pg);
  const hasOwn = (ownPins.get(r.id) ?? 0) > 0;
  // The pins that show with this region: its own, then those of the regions in its layer groups.
  const rp = [...(hasOwn ? [r.id] : []), ...groupRegionIds(groups).filter((id) => (ownPins.get(id) ?? 0) > 0)];
  const pl = cleanLegends({ ...Object.fromEntries(Object.entries(p.pinLegends ?? {}).filter(([id]) => pm.includes(id))), ...(hasOwn && p.pinLegend ? { [r.id]: p.pinLegend } : {}) });
  const pins = {
    ...(pm.length ? { pm } : {}),
    ...(rp.length ? { rp } : {}),
    ...(pl ? { pl } : {}),
    ...(pg.length ? { pg: pg.map((g) => ({ n: g.name, ids: g.pinMaps, ...(g.on === false ? { off: true as const } : {}) })) } : {}),
  };
  const u = flatUnder(groups);
  if (!u.length) return pins;
  return {
    ...pins,
    u,
    lg: groups.map((g) => ({ n: g.name, ids: g.regions.map((e) => e.id) })),
    // Layers are cut to the region's outline, and a map with no parts has none: its layers are shown whole.
    ...(p.underClip === false || !polygonsOf(r.geometry).length ? { uc: false as const } : {}),
    ...(p.ownToggle === true ? { ot: true as const } : {}),
    ...(p.layerLabel?.trim() ? { ul: p.layerLabel.trim() } : {}),
  };
}

/** A region's years and era group for the inline index (the boot script picks the era to load from them). */
function datesIndex(r: RegionFeature, all: ReadonlyMap<string, RegionFeature> | undefined): Pick<RegionIndexEntry, "f" | "t" | "e"> {
  const p = r.properties;
  const base = p.eraOf ? all?.get(p.eraOf) : undefined;
  return {
    ...(isYear(p.from) ? { f: p.from } : {}),
    ...(isYear(p.to) ? { t: p.to } : {}),
    // Only a base that exists on the same slot (and isn't an era itself) makes a group.
    ...(base && base.properties.slot === p.slot && !base.properties.eraOf ? { e: p.eraOf } : {}),
  };
}

/** Each slot's regions as the inline index (where to face, how far to zoom, flat bounds). */
export function regionIndex(content: Content, slug: string): Record<string, RegionIndexEntry> {
  const slot = content.slots.slots[slug];
  const out: Record<string, RegionIndexEntry> = {};
  if (!slot) return out;
  const frame = { north: slot.north ?? DEFAULT_VIEW.north, south: slot.south ?? DEFAULT_VIEW.south, shift: slot.shift ?? DEFAULT_VIEW.shift };
  const pinMaps = new Map((content.pinMaps?.maps ?? []).map((m) => [m.id, m]));
  // Own pins: the pins of this slot that belong to a region (map), by region.
  const own = new Map<string, [number, number][]>();
  for (const pin of content.pins?.values() ?? []) {
    const rid = pin.properties.region;
    if (rid && pin.properties.slot === slug) own.set(rid, [...(own.get(rid) ?? []), pin.geometry.coordinates]);
  }
  const counts = new Map([...own].map(([id, pts]) => [id, pts.length]));
  const whole = { lon: slot.lon ?? DEFAULT_VIEW.lon, lat: slot.lat ?? DEFAULT_VIEW.lat, zoom: slot.zoom ?? DEFAULT_VIEW.zoom };
  for (const [id, r] of content.regions ?? []) if (r.properties.slot === slug) out[id] = { ...regionIndexEntry(r.geometry, frame, own.get(id), whole), ...underIndex(r, content.regions, pinMaps, counts), ...datesIndex(r, content.regions) };
  return out;
}

/** base64 SHA-256, as a CSP script hash wants it. */
const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("base64");

/** One page per slot at v/<slug>/index.html. Module paths are from the site root. */
export function generateSlotPages(
  content: Content,
  bootJs: string,
  globeFromRoot: string | ViewerModules,
  preloadsFromRoot: string[] = [],
): GeneratedPage[] {
  const mods = modules(globeFromRoot, preloadsFromRoot);
  const toRoot = "../../";
  const rel = (p: string) => (/^(\/|https?:)/.test(p) ? p : toRoot + p);
  return Object.entries(content.slots.slots).map(([slug, slot]) => {
    const map = content.maps.get(slot.map)!;
    const cfg = buildViewerConfig(slug, slot, map, toRoot);
    // What routes the slot has (kinds and pin maps), so an embed only fetches routes/<slot>.json when ?routes= or ?pins= can show some.
    const routes = routeSummary(slotRoutes(content, slug));
    if (routes) cfg.routes = routes;
    return {
      path: `v/${slug}/index.html`,
      html: renderSlotPage({
        cfg,
        lqip: map.lqip,
        bootJs,
        bootHash: sha256(bootJs),
        globeUrl: rel(mods.globe),
        modulePreloads: (mods.globePreloads ?? []).map(rel),
        flatUrl: mods.flat ? rel(mods.flat) : undefined,
        flatPreloads: (mods.flatPreloads ?? []).map(rel),
        toRoot,
        regions: regionIndex(content, slug),
      }),
    };
  });
}

/**
 * The data an embed loads for ?region=<id>: regions/<id>.json, minified, coordinates rounded to 4 decimals.
 * Re-checked here (the page generator never trusts the schema alone). Other regions on the slot are
 * separate maps, so nothing about them goes in here: overlaps are only ever marked between a region's
 * own parts.
 */
export function regionJson(f: RegionFeature): string {
  const problems = checkGeometry(f.geometry, `region "${f.id}"`);
  if (problems.length) throw new Error(problems.join("\n"));
  const partProblems = checkParts(f.properties, f.geometry, `region "${f.id}"`);
  if (partProblems.length) throw new Error(partProblems.join("\n"));
  const pb = f.properties.provinceBorders?.map((l) => l.map(([x, y]) => [round(x), round(y)] as [number, number]));
  const d: RegionData = { ...regionData({ ...f, geometry: mapGeometry(f.geometry, ([x, y]) => [round(x), round(y)]), properties: { ...f.properties, ...(pb ? { provinceBorders: pb } : {}) } }) };
  const checked = parseRegionData(d);
  if (!checked || vertexCount(checked.geometry) !== vertexCount(f.geometry) || (checked.provinceBorders?.length ?? 0) !== (pb?.length ?? 0))
    throw new Error(`region "${f.id}": data didn't pass the embed's own checks`);
  // Without a legend (or part labels), those fields are left out (the embed fills in the defaults), so plain regions stay small.
  const { colorLabel, legend, legendTitle, parts, labels, occupied, provinceBorders, nationalBorders, ...rest } = checked;
  const out: Partial<RegionData> = {
    ...rest,
    ...(colorLabel ? { colorLabel } : {}),
    ...(legend.length || colorLabel ? { legendTitle } : {}),
    ...(legend.length ? { legend, parts } : {}),
    ...(labels.some((t) => t) ? { labels } : {}),
    ...(occupied?.some(Boolean) ? { occupied } : {}),
    ...(provinceBorders?.length ? { provinceBorders } : {}),
    ...(nationalBorders ? { nationalBorders: true } : {}),
  };
  return JSON.stringify(out);
}

export function generateRegionFiles(content: Content): { path: string; json: string }[] {
  const regions = [...(content.regions ?? new Map<string, RegionFeature>()).values()];
  return regions.map((r) => ({ path: `regions/${r.id}.json`, json: regionJson(r) }));
}

/** pins/<slot>.json for every slot that has pins: the places an embed draws with ?pins=… (minified, re-checked on the way out). */
export function generatePinFiles(content: Content): { path: string; json: string }[] {
  const bySlot = new Map<string, PinFeature[]>();
  for (const pin of content.pins?.values() ?? []) bySlot.set(pin.properties.slot, [...(bySlot.get(pin.properties.slot) ?? []), pin]);
  return [...bySlot].sort(([a], [b]) => a.localeCompare(b)).map(([slot, pins]) => ({ path: `pins/${slot}.json`, json: pinsJson(pins, (content.pinMaps?.maps ?? []).filter((m) => m.slot === slot)) }));
}

const slotRoutes = (content: Content, slot: string): RouteFeature[] => [...(content.routes?.values() ?? [])].filter((r) => r.properties.slot === slot);

/** routes/<slot>.json for every slot that has routes: the lines an embed draws with ?routes=… (minified, without who drew them). */
export function generateRouteFiles(content: Content): { path: string; json: string }[] {
  const slots = [...new Set([...(content.routes?.values() ?? [])].map((r) => r.properties.slot))].sort();
  return slots.map((slot) => ({ path: `routes/${slot}.json`, json: routesJson(slotRoutes(content, slot), (content.pinMaps?.maps ?? []).filter((m) => m.slot === slot)) }));
}

/**
 * preview/index.html: the viewer with every map inlined, chosen with ?map=<id>.
 * The admin page shows it in an iframe and adjusts padding (and the region being edited) live with postMessage.
 */
export function generatePreviewPage(
  content: Content,
  bootJs: string,
  globeFromRoot: string | ViewerModules,
  preloadsFromRoot: string[] = [],
): GeneratedPage {
  const mods = modules(globeFromRoot, preloadsFromRoot);
  const toRoot = "../";
  const rel = (p: string) => (/^(\/|https?:)/.test(p) ? p : toRoot + p);
  const cfg = { ...DEFAULT_VIEW, slug: "preview", title: "Map preview", textures: [] };
  return {
    path: "preview/index.html",
    html: renderSlotPage({
      cfg,
      lqip: "",
      bootJs,
      bootHash: sha256(bootJs),
      globeUrl: rel(mods.globe),
      modulePreloads: (mods.globePreloads ?? []).map(rel),
      flatUrl: mods.flat ? rel(mods.flat) : undefined,
      flatPreloads: (mods.flatPreloads ?? []).map(rel),
      toRoot,
      maps: previewMaps(content.maps.values(), toRoot),
      noindex: true,
    }),
  };
}
