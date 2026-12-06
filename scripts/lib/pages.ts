import { createHash } from "node:crypto";
import { buildViewerConfig, previewMaps, renderSlotPage } from "../../src/shared/page.ts";
import { DEFAULT_VIEW } from "../../src/shared/types.ts";
import { checkGeometry, mapGeometry, polygonsOf, round, vertexCount, type Position } from "../../src/shared/geo.ts";
import {
  checkParts,
  parseRegionData,
  regionData,
  regionIndexEntry,
  type RegionData,
  type RegionFeature,
  type RegionIndexEntry,
} from "../../src/shared/region.ts";
import { flatUnder, groupRegionIds, regionGroups } from "../../src/shared/groups.ts";
import { cleanLegends, pinsJson, type PinFeature } from "../../src/shared/pins.ts";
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

/** The layer groups of a region for the inline index: only regions that exist on its slot (and aren't itself), and the maps whose pins show with it. */
function underIndex(
  r: RegionFeature,
  all: ReadonlyMap<string, RegionFeature> | undefined,
  /** Region id → how many own pins it has (on this slot). */
  ownPins: ReadonlyMap<string, number> = new Map(),
): Pick<RegionIndexEntry, "u" | "uc" | "ut" | "ul" | "pl" | "rp" | "lg" | "ot"> {
  const p = r.properties;
  const regionName = (id: string) => all?.get(id)?.properties.name?.trim() || id;
  const groups = layerGroupsOf(r, all, regionName);
  // The pins that show with this region: its own, then those of the regions in its layer groups.
  const rp = [...((ownPins.get(r.id) ?? 0) > 0 ? [r.id] : []), ...groupRegionIds(groups).filter((id) => (ownPins.get(id) ?? 0) > 0)];
  const pl = cleanLegends(Object.fromEntries(rp.flatMap((id) => (id === r.id ? p.pinLegend : all?.get(id)?.properties.pinLegend) ? [[id, id === r.id ? p.pinLegend : all!.get(id)!.properties.pinLegend]] : [])));
  const pins = {
    ...(rp.length ? { rp } : {}),
    ...(pl ? { pl } : {}),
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

/** A region's layer groups with only the members that exist on its slot (and aren't itself). */
function layerGroupsOf(r: RegionFeature, all: ReadonlyMap<string, RegionFeature> | undefined, regionName: (id: string) => string) {
  return regionGroups(r.properties, regionName)
    .map((g) => ({ ...g, regions: g.regions.filter((e) => e.id !== r.id && all?.get(e.id)?.properties.slot === r.properties.slot) }))
    .filter((g) => g.regions.length);
}

/**
 * What a region without parts is framed on: its own pins, and when it has layer groups their outlines (every vertex)
 * and their pins too, so a map that only gathers other maps opens on them rather than on the whole slot.
 */
function framePoints(r: RegionFeature, all: ReadonlyMap<string, RegionFeature> | undefined, own: ReadonlyMap<string, Position[]>): Position[] {
  const pts: Position[] = [...(own.get(r.id) ?? [])];
  if (polygonsOf(r.geometry).length) return pts;
  for (const id of groupRegionIds(layerGroupsOf(r, all, (x) => x))) {
    const layer = all?.get(id);
    if (layer) for (const poly of polygonsOf(layer.geometry)) for (const ring of poly) pts.push(...ring);
    pts.push(...(own.get(id) ?? []));
  }
  return pts;
}

/** Each slot's regions as the inline index (where to face, how far to zoom, flat bounds). */
export function regionIndex(content: Content, slug: string): Record<string, RegionIndexEntry> {
  const slot = content.slots.slots[slug];
  const out: Record<string, RegionIndexEntry> = {};
  if (!slot) return out;
  const frame = { north: slot.north ?? DEFAULT_VIEW.north, south: slot.south ?? DEFAULT_VIEW.south, shift: slot.shift ?? DEFAULT_VIEW.shift };
  // Own pins: the pins of this slot that belong to a region (map), by region.
  const own = new Map<string, Position[]>();
  for (const pin of content.pins?.values() ?? []) {
    const rid = pin.properties.region;
    if (rid && pin.properties.slot === slug) own.set(rid, [...(own.get(rid) ?? []), pin.geometry.coordinates]);
  }
  const counts = new Map([...own].map(([id, pts]) => [id, pts.length]));
  const whole = { lon: slot.lon ?? DEFAULT_VIEW.lon, lat: slot.lat ?? DEFAULT_VIEW.lat, zoom: slot.zoom ?? DEFAULT_VIEW.zoom };
  for (const [id, r] of content.regions ?? [])
    if (r.properties.slot === slug) out[id] = { ...regionIndexEntry(r.geometry, frame, framePoints(r, content.regions, own), whole), ...underIndex(r, content.regions, counts) };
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
  return [...bySlot].sort(([a], [b]) => a.localeCompare(b)).map(([slot, pins]) => ({ path: `pins/${slot}.json`, json: pinsJson(pins, (id) => content.regions?.get(id)?.properties.name) }));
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
