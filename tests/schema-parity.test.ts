/**
 * The JSON schemas (schema/*.schema.json) and the hand-written TypeScript that mirrors them (src/shared) must say the
 * same thing. The types are read with the TypeScript checker (inheritance, Partial<> and mapped keys resolved), so
 * this compares each object's keys and required keys, each enum with its constant or literal union, and the length
 * and count limits that have a named constant. A schema change without the matching TS change (or the reverse) fails.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { PERMISSIONS } from "../src/shared/access.ts";
import { CATEGORY_NAME_MAX } from "../src/shared/categories.ts";
import { GROUP_NAME_MAX, GROUP_REGIONS_MAX, GROUPS_MAX } from "../src/shared/groups.ts";
import { MAX_TRAVEL_LABEL, MAX_TRAVEL_SPEEDS } from "../src/shared/measure.ts";
import { LEGEND_LABEL_MAX as PIN_LEGEND_LABEL_MAX, LEGEND_TITLE_MAX as PIN_LEGEND_TITLE_MAX, PIN_DESCRIPTION_MAX, PIN_KINDS, PIN_LINK_MAX, PIN_NAME_MAX } from "../src/shared/pins.ts";
import { LEGEND_LABEL_MAX, LEGEND_MAX, LEGEND_TITLE_MAX, NAME_MAX, PART_LABEL_MAX, PROVINCE_BORDER_MAX, UNDER_MAX } from "../src/shared/region.ts";
import { MAX_ROUTE_LINES, ROUTE_DESCRIPTION_MAX, ROUTE_KINDS, ROUTE_NAME_MAX } from "../src/shared/routes.ts";
import { DATE_FORMAT_MAX, DATE_NAME_MAX, DATE_PART_MAX, MONTH_NAME_MAX, MONTHS_MAX, TIMELINE_DATES_MAX, TIMELINE_LABEL_MAX } from "../src/shared/timeline.ts";
import { TILE_LEVELS } from "../src/shared/tiles.ts";
import { ALIGNMENT_HISTORY, TEXTURE_WIDTHS } from "../src/shared/types.ts";

const ROOT = path.resolve(import.meta.dirname, "..");

type Json = { [k: string]: unknown };
const schemas = new Map<string, Json>();
function schema(name: string): Json {
  if (!schemas.has(name)) schemas.set(name, JSON.parse(readFileSync(path.join(ROOT, "schema", `${name}.schema.json`), "utf8")) as Json);
  return schemas.get(name)!;
}

/** The node at a JSON pointer ("region#/properties/properties"), following local $refs on the way and at the end. */
function at(ref: string): Json {
  const [name, pointer = ""] = ref.split("#");
  const doc = schema(name);
  const follow = (n: Json): Json => (typeof n.$ref === "string" ? follow(walk(n.$ref.slice(1))) : n);
  const walk = (p: string): Json =>
    p
      .split("/")
      .filter(Boolean)
      .reduce<Json>((n, key) => {
        const next = follow(n)[key] as Json | undefined;
        if (!next) throw new Error(`${ref}: no "${key}"`);
        return next;
      }, doc);
  return follow(walk(pointer));
}

/* ── The TypeScript side: one probe file whose aliases name the types to compare ── */

/** Name → type expression over the imports below (the probe declares each as P_<name>). */
const TYPES: Record<string, string> = {
  RegionFeature: "RegionFeature",
  RegionProperties: "RegionProperties",
  LegendEntry: "LegendEntry",
  LinkedNames: "LinkedNames",
  LinkedLegendEntry: "NonNullable<LinkedNames['legend']>[number]",
  UnderEntry: "UnderEntry",
  LayerGroup: "LayerGroup",
  LayerGroupRegion: "LayerGroup['regions'][number]",
  PinLegend: "PinLegend",
  PinKind: "PinKind",
  Account: "Account",
  RegionGeometryType: "RegionGeometry['type']",
  PinFeature: "PinFeature",
  PinProperties: "PinFeature['properties']",
  RouteFeature: "RouteFeature",
  RouteProperties: "RouteFeature['properties']",
  RouteKind: "RouteKind",
  SlotsFile: "SlotsFile",
  Slot: "Slot",
  ViewMode: "ViewMode",
  SlotTimeline: "SlotTimeline",
  CalendarMonth: "CalendarMonth",
  DateFormats: "DateFormats",
  TimelineDate: "TimelineDate",
  TravelSpeed: "TravelSpeed",
  MapMeta: "MapMeta",
  MapSizes: "MapMeta['sizes']",
  MapTiles: "NonNullable<MapMeta['tiles']>",
  TileLevel: "TileLevel",
  MapAlignment: "MapAlignment",
  AlignMoved: "MapAlignment['moved']",
  AlignFlagged: "MapAlignment['flagged'][number]",
  AlignWhy: "MapAlignment['flagged'][number]['why']",
  Placement: "Placement",
  PlacementSource: "PlacementSource",
  AlignRequest: "AlignRequest",
  CategoriesFile: "CategoriesFile",
  Category: "Category",
  AccessFile: "AccessFile",
  AccessUser: "AccessUser",
  Permission: "Permission",
  Prefs: "Prefs",
  Mode: "Mode",
};

const PROBE_IMPORTS = `
import type { RegionFeature, RegionProperties, LegendEntry, LinkedNames, UnderEntry } from "./src/shared/region.ts";
import type { LayerGroup } from "./src/shared/groups.ts";
import type { PinLegend, PinKind, PinFeature } from "./src/shared/pins.ts";
import type { Account, AccessFile, AccessUser, Permission } from "./src/shared/access.ts";
import type { RegionGeometry } from "./src/shared/geo.ts";
import type { RouteFeature, RouteKind } from "./src/shared/routes.ts";
import type { SlotsFile, Slot, ViewMode, TravelSpeed, MapMeta, MapAlignment, Placement, PlacementSource, AlignRequest } from "./src/shared/types.ts";
import type { SlotTimeline, CalendarMonth, DateFormats, TimelineDate } from "./src/shared/timeline.ts";
import type { TileLevel } from "./src/shared/tiles.ts";
import type { CategoriesFile, Category } from "./src/shared/categories.ts";
import type { Prefs, Mode } from "./src/shared/theme-prefs.ts";
`;

const PROBE = path.join(ROOT, "schema-parity-probe.ts").replace(/\\/g, "/");
const probeText = PROBE_IMPORTS + Object.entries(TYPES).map(([k, v]) => `export type P_${k} = ${v};`).join("\n");

const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  allowImportingTsExtensions: true,
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  types: [],
  lib: ["lib.es2023.d.ts", "lib.dom.d.ts"],
};
const host = ts.createCompilerHost(options);
const readFile = host.readFile.bind(host);
const fileExists = host.fileExists.bind(host);
const getSourceFile = host.getSourceFile.bind(host);
host.readFile = (f) => (f.replace(/\\/g, "/") === PROBE ? probeText : readFile(f));
host.fileExists = (f) => f.replace(/\\/g, "/") === PROBE || fileExists(f);
host.getSourceFile = (f, lang, ...rest) => (f.replace(/\\/g, "/") === PROBE ? ts.createSourceFile(f, probeText, lang) : getSourceFile(f, lang, ...rest));
const program = ts.createProgram([PROBE], options, host);
const checker = program.getTypeChecker();
const probe = program.getSourceFile(PROBE)!;

function tsType(alias: string): ts.Type {
  const decl = probe.statements.find((s): s is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(s) && s.name.text === `P_${alias}`);
  if (!decl) throw new Error(`no alias ${alias}`);
  return checker.getTypeAtLocation(decl.name);
}

/** Property names of an object type, and those that are not optional. */
function tsKeys(alias: string): { keys: string[]; required: string[] } {
  const props = checker.getPropertiesOfType(tsType(alias));
  return {
    keys: props.map((p) => p.name).sort(),
    required: props.filter((p) => !(p.flags & ts.SymbolFlags.Optional)).map((p) => p.name).sort(),
  };
}

/** The values of a literal type or union of literals. */
function tsLiterals(alias: string): (string | number)[] {
  const t = tsType(alias);
  const parts = t.isUnion() ? t.types : [t];
  return parts.map((p) => {
    if (!p.isLiteral()) throw new Error(`${alias}: ${checker.typeToString(p)} is not a literal`);
    return p.value as string | number;
  });
}

const schemaKeys = (ref: string) => {
  const n = at(ref);
  return { keys: Object.keys(n.properties as Json).sort(), required: ((n.required as string[] | undefined) ?? []).slice().sort() };
};

/* ── What is compared ── */

/** Schema object (JSON pointer) → the TS type with the same keys and the same required keys. */
const OBJECTS: [string, string][] = [
  ["region", "RegionFeature"],
  ["region#/properties/properties", "RegionProperties"],
  ["region#/properties/properties/properties/legend/items", "LegendEntry"],
  ["region#/properties/properties/properties/linkedNames", "LinkedNames"],
  ["region#/properties/properties/properties/linkedNames/properties/legend/items", "LinkedLegendEntry"],
  ["region#/properties/properties/properties/under/items", "UnderEntry"],
  ["region#/properties/properties/properties/layerGroups/items", "LayerGroup"],
  ["region#/properties/properties/properties/layerGroups/items/properties/regions/items", "LayerGroupRegion"],
  ["region#/$defs/pinLegend", "PinLegend"],
  ["region#/$defs/account", "Account"],
  ["pin", "PinFeature"],
  ["pin#/properties/properties", "PinProperties"],
  ["pin#/$defs/account", "Account"],
  ["route", "RouteFeature"],
  ["route#/properties/properties", "RouteProperties"],
  ["route#/$defs/account", "Account"],
  ["slots", "SlotsFile"],
  ["slots#/$defs/slot", "Slot"],
  ["slots#/$defs/slot/properties/timeline", "SlotTimeline"],
  ["slots#/$defs/slot/properties/timeline/properties/months/items", "CalendarMonth"],
  ["slots#/$defs/slot/properties/timeline/properties/formats", "DateFormats"],
  ["slots#/$defs/slot/properties/timeline/properties/dates/items", "TimelineDate"],
  ["slots#/$defs/slot/properties/travel/items", "TravelSpeed"],
  ["map", "MapMeta"],
  ["map#/$defs/tiles", "TileLevel"],
  ["map#/$defs/alignment", "MapAlignment"],
  ["map#/$defs/alignment/properties/moved", "AlignMoved"],
  ["map#/$defs/alignment/properties/flagged/items", "AlignFlagged"],
  ["map#/$defs/placement", "Placement"],
  ["align", "AlignRequest"],
  ["align#/$defs/placement", "Placement"],
  ["categories", "CategoriesFile"],
  ["categories#/properties/categories/items", "Category"],
  ["categories#/properties/categories/items/properties/createdBy", "Account"],
  ["access", "AccessFile"],
  ["access#/properties/users/items", "AccessUser"],
  ["prefs", "Prefs"],
];

/** Keys that differ on purpose, as "<pointer> <key>" → why. They are left out of both the key and the required comparison. */
const KNOWN_DIFF: Record<string, string> = {
  "region#/properties/properties/properties/layerGroups/items/properties/regions/items on":
    "LayerGroup reuses UnderEntry for its members; a member never stores `on` (the group's own `on` is its switch)",
};

/** Schema enum (or the keys of an object that lists one entry per value) → the TS constant or literal union, in order. */
const ENUMS: [string, readonly (string | number)[] | string, "enum" | "keys"][] = [
  ["pin#/properties/properties/properties/kind", PIN_KINDS.map((k) => k.id), "enum"],
  ["pin#/properties/properties/properties/kind", "PinKind", "enum"],
  ["region#/$defs/pinLegend/properties/kinds", PIN_KINDS.map((k) => k.id), "keys"],
  ["route#/properties/properties/properties/kind", ROUTE_KINDS.map((k) => k.id), "enum"],
  ["route#/properties/properties/properties/kind", "RouteKind", "enum"],
  ["access#/properties/users/items/properties/permissions/items", PERMISSIONS, "enum"],
  ["access#/properties/users/items/properties/permissions/items", "Permission", "enum"],
  ["prefs#/properties/mode", "Mode", "enum"],
  ["slots#/$defs/slot/properties/view", "ViewMode", "enum"],
  ["region#/properties/geometry/properties/type", "RegionGeometryType", "enum"],
  ["map#/properties/sizes", TEXTURE_WIDTHS.map(String), "keys"],
  ["map#/properties/sizes", "MapSizes", "keys"],
  ["map#/properties/tiles", TILE_LEVELS.map(String), "keys"],
  ["map#/properties/tiles", "MapTiles", "keys"],
  ["map#/$defs/tiles/properties/w", TILE_LEVELS, "enum"],
  ["map#/$defs/alignment/properties/source", "PlacementSource", "enum"],
  ["map#/$defs/alignment/properties/flagged/items/properties/why", "AlignWhy", "enum"],
];

/** Schema limit (pointer and keyword) → the constant the code checks against. */
const LIMITS: [string, "maxLength" | "maxItems" | "maximum", number][] = [
  ["region#/properties/properties/properties/name", "maxLength", NAME_MAX],
  ["region#/properties/properties/properties/legendTitle", "maxLength", LEGEND_TITLE_MAX],
  ["region#/properties/properties/properties/legend", "maxItems", LEGEND_MAX],
  ["region#/properties/properties/properties/legend/items/properties/label", "maxLength", LEGEND_LABEL_MAX],
  ["region#/properties/properties/properties/partLabels/items", "maxLength", PART_LABEL_MAX],
  ["region#/properties/properties/properties/under", "maxItems", UNDER_MAX],
  ["region#/properties/properties/properties/layerGroups", "maxItems", GROUPS_MAX],
  ["region#/properties/properties/properties/layerGroups/items/properties/name", "maxLength", GROUP_NAME_MAX],
  ["region#/properties/properties/properties/layerGroups/items/properties/regions", "maxItems", GROUP_REGIONS_MAX],
  ["region#/properties/properties/properties/provinceBorders/items", "maxItems", PROVINCE_BORDER_MAX],
  ["region#/$defs/pinLegend/properties/title", "maxLength", PIN_LEGEND_TITLE_MAX],
  ["region#/$defs/pinLegend/properties/kinds/properties/city", "maxLength", PIN_LEGEND_LABEL_MAX],
  ["pin#/properties/properties/properties/name", "maxLength", PIN_NAME_MAX],
  ["pin#/properties/properties/properties/description", "maxLength", PIN_DESCRIPTION_MAX],
  ["pin#/properties/properties/properties/link", "maxLength", PIN_LINK_MAX],
  ["route#/properties/properties/properties/name", "maxLength", ROUTE_NAME_MAX],
  ["route#/properties/properties/properties/description", "maxLength", ROUTE_DESCRIPTION_MAX],
  ["route#/properties/geometry/oneOf/1/properties/coordinates", "maxItems", MAX_ROUTE_LINES],
  ["slots#/$defs/slot/properties/timeline/properties/label", "maxLength", TIMELINE_LABEL_MAX],
  ["slots#/$defs/slot/properties/timeline/properties/months", "maxItems", MONTHS_MAX],
  ["slots#/$defs/slot/properties/timeline/properties/months/items/properties/name", "maxLength", MONTH_NAME_MAX],
  ["slots#/$defs/slot/properties/timeline/properties/months/items/properties/days", "maximum", DATE_PART_MAX],
  ["slots#/$defs/slot/properties/timeline/properties/formats/properties/day", "maxLength", DATE_FORMAT_MAX],
  ["slots#/$defs/slot/properties/timeline/properties/dates", "maxItems", TIMELINE_DATES_MAX],
  ["slots#/$defs/slot/properties/timeline/properties/dates/items/properties/name", "maxLength", DATE_NAME_MAX],
  ["slots#/$defs/slot/properties/travel", "maxItems", MAX_TRAVEL_SPEEDS],
  ["slots#/$defs/slot/properties/travel/items/properties/label", "maxLength", MAX_TRAVEL_LABEL],
  ["categories#/properties/categories/items/properties/name", "maxLength", CATEGORY_NAME_MAX],
  ["map#/properties/alignments", "maxItems", ALIGNMENT_HISTORY],
];

describe("the schemas and the TypeScript types say the same thing", { timeout: 60_000 }, () => {
  it("reads the types", () => {
    // A sanity check on the probe: it compiles, and a known type resolves through inheritance and Partial<>.
    const errors = ts.getPreEmitDiagnostics(program, probe).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
    expect(errors).toEqual([]);
    expect(tsKeys("Slot").keys).toContain("zoom");
    expect(tsKeys("Slot").required).toEqual(["map"]);
  });

  it.each(OBJECTS)("%s has the keys of %s", (ref, alias) => {
    const s = schemaKeys(ref);
    const t = tsKeys(alias);
    const known = (keys: string[]) => keys.filter((k) => !KNOWN_DIFF[`${ref} ${k}`]);
    expect(known(t.keys), `keys of ${alias} vs ${ref}`).toEqual(known(s.keys));
    expect(known(t.required), `required keys of ${alias} vs ${ref}`).toEqual(known(s.required));
  });

  it.each(ENUMS.map(([ref, want, kind]) => [ref, typeof want === "string" ? want : "constant", kind, want] as const))("%s matches %s (%s)", (ref, _name, kind, want) => {
    const n = at(ref);
    const got = kind === "keys" ? Object.keys(n.properties as Json) : (n.enum as (string | number)[]);
    if (typeof want === "string") expect(kind === "keys" ? tsKeys(want).keys : [...tsLiterals(want)].sort(), `${want} vs ${ref}`).toEqual([...got].sort());
    else expect(got, ref).toEqual([...want]);
  });

  it("every known difference still exists (remove it from KNOWN_DIFF when the two agree)", () => {
    const stale = Object.keys(KNOWN_DIFF).filter((k) => {
      const [ref, key] = k.split(" ");
      const alias = OBJECTS.find(([r]) => r === ref)?.[1];
      if (!alias) return true;
      const s = schemaKeys(ref);
      const t = tsKeys(alias);
      // Stale only when the two agree on both: whether the key exists and whether it is required.
      return s.keys.includes(key) === t.keys.includes(key) && s.required.includes(key) === t.required.includes(key);
    });
    expect(stale).toEqual([]);
  });

  it("the map file and the alignment sidecar define a placement the same way", () => {
    const strip = (n: Json) => Object.fromEntries(Object.entries(n).filter(([k]) => k !== "description"));
    expect(strip(at("align#/$defs/placement"))).toEqual(strip(at("map#/$defs/placement")));
  });

  it.each(LIMITS)("%s %s is the constant", (ref, keyword, value) => {
    expect(at(ref)[keyword]).toBe(value);
  });
});
