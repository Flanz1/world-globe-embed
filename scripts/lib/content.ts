/** Loads and validates content/slots.json, content/maps/*.json, content/regions/*.json, pins, routes, the admin files and the alignment sidecars in content/incoming/. */
import { tileUrl } from "../../src/shared/tiles.ts";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import { ALIGN_SUFFIX, type AlignRequest, type MapMeta, type SlotsFile } from "../../src/shared/types.ts";
import type { RegionFeature } from "../../src/shared/region.ts";
import { MAX_PINS_PER_SLOT, type PinFeature } from "../../src/shared/pins.ts";
import { MAX_ROUTES_PER_SLOT, type RouteFeature } from "../../src/shared/routes.ts";
import { checkAccess } from "../../src/shared/access.ts";
import { checkCategories, type CategoriesFile } from "../../src/shared/categories.ts";
import { regionGroups } from "../../src/shared/groups.ts";
import { inheritLinkedUnder, resolveLinked } from "../../src/shared/combine.ts";
import { checkTimeline } from "../../src/shared/timeline.ts";
import { fileProblems } from "../../src/shared/content-rules.ts";
import { checkEras } from "../../src/shared/eras.ts";
import { describeSchemaErrors } from "../../src/shared/schema-errors.ts";
import { ROOT, contentPaths, type ContentPaths } from "./paths.ts";
import { SCHEMAS } from "./schemas.ts";

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));

function compile(file: string) {
  const ajv = new Ajv2020({ allErrors: true, strict: true, validateFormats: false });
  return ajv.compile(readJson(path.join(ROOT, "schema", file)) as object);
}
const validateSlots = compile(SCHEMAS.slots);
const validateMap = compile(SCHEMAS.map);
const validateRegion = compile(SCHEMAS.region);
const validateAccess = compile(SCHEMAS.access);
const validateCategories = compile(SCHEMAS.categories);
const validatePin = compile(SCHEMAS.pin);
const validateRoute = compile(SCHEMAS.route);
const validateAlign = compile(SCHEMAS.align);

/** Small edit distance, for "did you mean" hints. */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

export interface Content {
  slots: SlotsFile;
  maps: Map<string, MapMeta>;
  /** Region id → region. Optional so older callers (and tests) that build Content by hand still work. */
  regions?: Map<string, RegionFeature>;
  /** content/categories.json, when present (the atlas page groups by it). */
  categories?: CategoriesFile;
  /** Pin id → pin (content/pins/). Optional like regions. */
  pins?: Map<string, PinFeature>;
  /** Route id → route (content/routes/). Optional like pins. */
  routes?: Map<string, RouteFeature>;
}

export interface ValidationResult {
  content: Content | null;
  errors: string[];
  /** Problems that don't fail the build (e.g. a region drawn on a different map than its slot shows now). */
  warnings: string[];
}

const hintFor = (want: string, known: string[]): string => {
  const near = known.filter((k) => distance(k, want) <= 2);
  return near.length ? ` Did you mean "${near[0]}"?` : "";
};

/** What the loaders report into, in the order they find it: problems that fail the build, and ones that don't. */
interface Report {
  errors: string[];
  warnings: string[];
}

const jsonFiles = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : []);

/**
 * The files of a content folder that parse and match their schema, one at a time (`content/<folder>/<file>`, the file
 * name without .json, the data). A file that doesn't is reported and skipped.
 */
function* validFiles<T>(dir: string, files: string[], folder: string, validate: ValidateFunction, r: Report): Generator<{ rel: string; stem: string; data: T }> {
  for (const f of files) {
    const rel = `content/${folder}/${f}`;
    let data: unknown;
    try {
      data = readJson(path.join(dir, f));
    } catch (e) {
      r.errors.push(`${rel}: is not valid JSON (${(e as Error).message})`);
      continue;
    }
    if (!validate(data)) {
      r.errors.push(...describeSchemaErrors(rel, validate.errors));
      continue;
    }
    yield { rel, stem: f.slice(0, -5), data: data as T };
  }
}

/** content/maps/*.json, with the textures, coast file and tiles each one names. */
function loadMaps(paths: ContentPaths, r: Report): Map<string, MapMeta> {
  const maps = new Map<string, MapMeta>();
  for (const { rel, stem, data: meta } of validFiles<MapMeta>(paths.mapsDir, jsonFiles(paths.mapsDir), "maps", validateMap, r)) {
    if (meta.id !== stem) r.errors.push(`${rel}: "id" is "${meta.id}" but the file is named "${stem}.json"`);
    for (const [w, p] of Object.entries(meta.sizes)) {
      if (!existsSync(path.join(paths.publicDir, p)))
        r.errors.push(`${rel}: the ${w}px texture "public/${p}" is missing; re-upload the map so it gets processed again`);
    }
    // The previous image kept for review and undo: losing it only loses that, so it is a warning.
    for (const a of meta.alignments ?? [])
      if (a.reference && !existsSync(path.join(paths.publicDir, a.reference)))
        r.warnings.push(`${rel}: the previous image "public/${a.reference}" kept for the re-upload of ${a.date} is missing; reviewing or undoing that re-upload needs it`);
    if (meta.coast && !existsSync(path.join(paths.publicDir, meta.coast)))
      r.errors.push(`${rel}: the coastline file "public/${meta.coast}" is missing; run "npm run coast" for this map or re-upload it`);
    if (meta.vector && !existsSync(path.join(paths.publicDir, meta.vector)))
      r.errors.push(`${rel}: the vector map "public/${meta.vector}" is missing; re-upload the SVG so it gets processed again`);
    for (const [w, l] of Object.entries(meta.tiles ?? {})) {
      const missing: string[] = [];
      for (let row = 0; row < l.rows; row++) for (let c = 0; c < l.cols; c++) if (!existsSync(path.join(paths.publicDir, tileUrl(l, c, row)))) missing.push(`${c}-${row}`);
      if (missing.length) r.errors.push(`${rel}: ${missing.length} of the ${w}px tiles are missing (e.g. ${missing[0]}); re-upload the map so it gets processed again`);
    }
    maps.set(meta.id, meta);
  }
  return maps;
}

/** content/slots.json, and each slot's timeline and map; null when it is missing or doesn't match its schema. */
function loadSlots(paths: ContentPaths, maps: Map<string, MapMeta>, r: Report): SlotsFile | null {
  let slots: SlotsFile | null = null;
  if (!existsSync(paths.slotsFile)) {
    r.errors.push("content/slots.json: file is missing");
  } else {
    let data: unknown;
    try {
      data = readJson(paths.slotsFile);
    } catch (e) {
      r.errors.push(`content/slots.json: is not valid JSON (${(e as Error).message}). Check for a missing comma or quote.`);
    }
    if (data !== undefined) {
      if (!validateSlots(data)) r.errors.push(...describeSchemaErrors("content/slots.json", validateSlots.errors));
      else slots = data as SlotsFile;
    }
  }

  if (slots) {
    const known = [...maps.keys()].sort();
    for (const [slug, slot] of Object.entries(slots.slots)) {
      if (slot.timeline) r.errors.push(...checkTimeline(slot.timeline, `content/slots.json: slot "${slug}"`));
      if (maps.has(slot.map)) continue;
      const hint = hintFor(slot.map, known);
      const list = known.length ? ` Known maps: ${known.join(", ")}.` : " There are no processed maps yet.";
      r.errors.push(`content/slots.json: slot "${slug}" points at map "${slot.map}", which doesn't exist.${hint}${list}`);
    }
    if (!Object.keys(slots.slots).length) r.errors.push("content/slots.json: there are no slots");
  }
  return slots;
}

/** A file's slot isn't in content/slots.json: the error, with the known slots. */
const unknownSlot = (rel: string, slotName: string, slots: SlotsFile) => {
  const known = Object.keys(slots.slots).sort();
  return `${rel}: slot "${slotName}" doesn't exist in content/slots.json.${hintFor(slotName, known)} Known slots: ${known.join(", ")}.`;
};

/**
 * content/regions/*.json (the good ones, by id), then what spans regions: eras, linked combined regions (rebuilt from
 * the regions they link) and the regions shown under others. `files` is every region file name, good or not.
 */
function loadRegions(paths: ContentPaths, slots: SlotsFile | null, maps: Map<string, MapMeta>, r: Report): { regions: Map<string, RegionFeature>; files: string[] } {
  const regions = new Map<string, RegionFeature>();
  const files = jsonFiles(paths.regionsDir).sort();
  for (const { rel, stem, data: region } of validFiles<RegionFeature>(paths.regionsDir, files, "regions", validateRegion, r)) {
    let ok = true;
    if (region.id !== stem) {
      r.errors.push(`${rel}: "id" is "${region.id}" but the file is named "${stem}.json". The id is permanent (embeds use it), so rename the file, not the id`);
      ok = false;
    }
    const bad = fileProblems("region", rel, region);
    if (bad.length) {
      r.errors.push(...bad);
      ok = false;
    }
    const { slot: slotName, map } = region.properties;
    if (slots) {
      const slot = slots.slots[slotName];
      if (!slot) {
        r.errors.push(unknownSlot(rel, slotName, slots));
        ok = false;
      } else if (slot.map !== map) {
        r.warnings.push(
          `${rel}: region "${region.id}" was drawn on map "${map}", but slot "${slotName}" now shows map "${slot.map}". Check that it still lines up, then re-save it in the admin page.`,
        );
      }
    }
    if (!maps.has(map)) r.warnings.push(`${rel}: the map it was drawn on ("${map}") no longer exists.`);
    if (ok) regions.set(region.id, region);
  }

  // Eras: eraOf must name the group's base on the same slot (a missing base is only a warning, so deleting one never breaks a deploy).
  {
    const e = checkEras(regions);
    r.errors.push(...e.errors);
    r.warnings.push(...e.warnings);
  }

  // Linked combined regions are rebuilt from the regions they link, so every page and embed shows them as those regions are now.
  for (const [id, region] of regions) {
    if (!region.properties.linked) continue;
    const l = resolveLinked(region, (x) => regions.get(x));
    const rel = `content/regions/${id}.json`;
    if (l.missing.length) r.warnings.push(`${rel}: linked region${l.missing.length > 1 ? "s" : ""} ${l.missing.join(", ")} ${l.missing.length > 1 ? "don't" : "doesn't"} exist (or can't be linked); the rest are combined.`);
    if (l.errors.length) r.warnings.push(`${rel}: can't combine its linked regions (${l.errors[0]}); the saved snapshot is shown instead.`);
    if (l.feature) regions.set(id, l.feature);
  }

  // Regions shown under a linked combined region are shown under every region it links too.
  inheritLinkedUnder(regions);

  // Underlays are looked up by id when the embed loads; one that's gone just isn't shown.
  for (const [id, region] of regions) {
    for (const e of regionGroups(region.properties).flatMap((g) => g.regions)) {
      const other = regions.get(e.id);
      if (e.id === id || !other || other.properties.slot !== region.properties.slot)
        r.warnings.push(`content/regions/${id}.json: the region shown under it ("${e.id}") doesn't exist on slot "${region.properties.slot}", so it isn't shown.`);
    }
  }
  return { regions, files };
}

/** How pins and routes differ in their folder, their checks and their words; the loading is the same. */
interface OnMapKind {
  kind: "pin" | "route";
  folder: "pins" | "routes";
  validate: ValidateFunction;
  /** "placed" (a pin) or "drawn" (a route). */
  made: string;
  maxPerSlot: number;
}
const PIN_KIND: OnMapKind = { kind: "pin", folder: "pins", validate: validatePin, made: "placed", maxPerSlot: MAX_PINS_PER_SLOT };
const ROUTE_KIND: OnMapKind = { kind: "route", folder: "routes", validate: validateRoute, made: "drawn", maxPerSlot: MAX_ROUTES_PER_SLOT };

/** Map pins or routes (optional): a bad one is a build error, like a bad region, so a typo never silently drops a place or a road. */
function loadOnMap<T extends PinFeature | RouteFeature>(dir: string, k: OnMapKind, slots: SlotsFile | null, r: Report): Map<string, T> {
  const out = new Map<string, T>();
  const perSlot = new Map<string, number>();
  for (const { rel, stem, data: item } of validFiles<T>(dir, jsonFiles(dir).sort(), k.folder, k.validate, r)) {
    let ok = true;
    if (item.id !== stem) {
      r.errors.push(`${rel}: "id" is "${item.id}" but the file is named "${stem}.json". The id is permanent, so rename the file, not the id`);
      ok = false;
    }
    const bad = fileProblems(k.kind, rel, item);
    if (bad.length) {
      r.errors.push(...bad);
      ok = false;
    }
    if (slots && !slots.slots[item.properties.slot]) {
      r.errors.push(unknownSlot(rel, item.properties.slot, slots));
      ok = false;
    }
    if (slots && ok && slots.slots[item.properties.slot]?.map !== item.properties.map)
      r.warnings.push(`${rel}: ${k.kind} "${item.id}" was ${k.made} on map "${item.properties.map}", but slot "${item.properties.slot}" now shows map "${slots.slots[item.properties.slot]?.map}". Check that it still lines up.`);
    if (ok) {
      out.set(item.id, item);
      perSlot.set(item.properties.slot, (perSlot.get(item.properties.slot) ?? 0) + 1);
    }
  }
  for (const [slot, n] of perSlot) if (n > k.maxPerSlot) r.errors.push(`content/${k.folder}/: slot "${slot}" has ${n} ${k.folder}; at most ${k.maxPerSlot} are allowed.`);
  return out;
}

/** A pin or route that belongs to a map (region) names one that is gone or on another slot: only a warning (deleting a region leaves such ids behind). */
function checkOnMapRegions(items: Iterable<PinFeature | RouteFeature>, k: OnMapKind, regions: Map<string, RegionFeature>, r: Report): void {
  for (const item of items) {
    const id = item.properties.region;
    const region = regions.get(id);
    if (!region) r.warnings.push(`content/${k.folder}/${item.id}.json: the map "${id}" doesn't exist, so the ${k.kind} isn't in one.`);
    else if (region.properties.slot !== item.properties.slot) r.warnings.push(`content/${k.folder}/${item.id}.json: the ${k.kind} is on slot "${item.properties.slot}" but its map "${id}" is on slot "${region.properties.slot}".`);
  }
}

/** Who may use the admin page (optional: without it only the repository owner can sign in). */
function checkAccessFile(paths: ContentPaths, r: Report): void {
  const accessFile = path.join(paths.content, "access.json");
  if (!existsSync(accessFile)) return;
  try {
    const data = readJson(accessFile);
    if (!validateAccess(data)) r.errors.push(...describeSchemaErrors("content/access.json", validateAccess.errors));
    else r.errors.push(...checkAccess(data).map((e) => `content/access.json: ${e}`));
  } catch (e) {
    r.errors.push(`content/access.json: is not valid JSON (${(e as Error).message})`);
  }
}

/**
 * Region categories (optional). A region id that no longer exists is only a warning: deleting a region leaves its id
 * behind until the next category change tidies it up. `regionFiles` is every region file name.
 */
function loadCategories(paths: ContentPaths, regionFiles: string[], r: Report): CategoriesFile | undefined {
  const categoriesFile = path.join(paths.content, "categories.json");
  if (!existsSync(categoriesFile)) return undefined;
  let categories: CategoriesFile | undefined;
  try {
    const data = readJson(categoriesFile);
    if (!validateCategories(data)) r.errors.push(...describeSchemaErrors("content/categories.json", validateCategories.errors));
    else {
      r.errors.push(...checkCategories(data).map((e) => `content/categories.json: ${e}`));
      categories = data as CategoriesFile;
      for (const k of (data as CategoriesFile).categories)
        for (const id of k.regions)
          if (!regionFiles.includes(`${id}.json`)) r.warnings.push(`content/categories.json: category "${k.name}" lists the region "${id}", which doesn't exist (it was probably deleted).`);
    }
  } catch (e) {
    r.errors.push(`content/categories.json: is not valid JSON (${(e as Error).message})`);
  }
  return categories;
}

/**
 * An alignment sidecar (content/incoming/<image file name>.align.json, schema/align.schema.json): the request, or null
 * with why not. `rel` names the file in the errors. process-maps reads sidecars with this too.
 */
export function readAlignRequest(file: string, rel = path.relative(ROOT, file).replace(/\\/g, "/")): { request: AlignRequest | null; errors: string[] } {
  let data: unknown;
  try {
    data = readJson(file);
  } catch (e) {
    return { request: null, errors: [`${rel}: is not valid JSON (${(e as Error).message})`] };
  }
  if (!validateAlign(data)) return { request: null, errors: describeSchemaErrors(rel, validateAlign.errors) };
  return { request: data as AlignRequest, errors: [] };
}

/**
 * The alignment sidecars waiting in content/incoming/ with a replacement image (process-maps uses and removes them; until
 * then Deploy waits). Each must match its schema and sit next to its image, whole or in parts (`<image>.parts.json`):
 * one without would never be used and would hold up every deploy.
 */
function checkIncoming(paths: ContentPaths, r: Report): void {
  if (!existsSync(paths.incomingDir)) return;
  const all = readdirSync(paths.incomingDir);
  for (const f of all.filter((x) => x.endsWith(ALIGN_SUFFIX)).sort()) {
    const rel = `content/incoming/${f}`;
    r.errors.push(...readAlignRequest(path.join(paths.incomingDir, f), rel).errors);
    const image = f.slice(0, -ALIGN_SUFFIX.length);
    if (!image || (!all.includes(image) && !all.includes(`${image}.parts.json`)))
      r.errors.push(`${rel}: there is no image "${image}" (or its parts) next to it in content/incoming/; upload the image again with it, or delete it`);
  }
}

/** Everything in content/, checked: the content when there is no error, every error and every warning. */
export function loadContent(paths: ContentPaths = contentPaths()): ValidationResult {
  const r: Report = { errors: [], warnings: [] };
  const maps = loadMaps(paths, r);
  const slots = loadSlots(paths, maps, r);
  const { regions, files: regionFiles } = loadRegions(paths, slots, maps, r);
  const pins = loadOnMap<PinFeature>(paths.pinsDir, PIN_KIND, slots, r);
  const routes = loadOnMap<RouteFeature>(paths.routesDir ?? path.join(paths.content, "routes"), ROUTE_KIND, slots, r);
  checkOnMapRegions(pins.values(), PIN_KIND, regions, r);
  checkOnMapRegions(routes.values(), ROUTE_KIND, regions, r);
  checkAccessFile(paths, r);
  checkIncoming(paths, r);
  const categories = loadCategories(paths, regionFiles, r);
  const { errors, warnings } = r;
  return { content: errors.length || !slots ? null : { slots, maps, regions, pins, categories, routes }, errors, warnings };
}
