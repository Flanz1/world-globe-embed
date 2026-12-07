import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadContent } from "../scripts/lib/content.ts";
import { generateRouteFiles, generateSlotPages } from "../scripts/lib/pages.ts";
import { contentPaths } from "../scripts/lib/paths.ts";
import { tempDir } from "./temp.ts";
import { checkChange, pathKind, type Actor, type Permission } from "../src/shared/access.ts";
import { routeSelection, routeShown, routesWanted } from "../src/shared/params.ts";
import {
  MAX_ROUTE_VERTICES,
  MAX_ROUTES_PER_SLOT,
  arrowMarks,
  checkRoute,
  globePath,
  lineStyle,
  linesOf,
  midpoint,
  parseRoutesFile,
  routeColor,
  routeGeometry,
  routeLengthKm,
  routeShapeProblem,
  routeSummary,
  routesJson,
  unwrapLine,
  wrapCopies,
  type RouteFeature,
} from "../src/shared/routes.ts";
import { trashItems } from "../src/shared/trash.ts";
import type { Position } from "../src/shared/geo.ts";
import { validateRoute } from "../worker/src/generated/validators.js";

const ME = { id: 5002, login: "ann" };
const OTHER = { id: 5003, login: "bo" };
const FLAT = { north: 0, south: 0, shift: 0 };
const route = (id = "kings-road", over: Partial<RouteFeature["properties"]> = {}, coords: Position[] | Position[][] = [[0, 0], [10, 0], [10, 10]]): RouteFeature => ({
  type: "Feature",
  id,
  properties: { slot: "inara", map: "terra", name: "The King's Road", kind: "road", region: "home", createdBy: ME, updatedBy: ME, ...over } as RouteFeature["properties"],
  geometry: Array.isArray(coords[0][0]) ? { type: "MultiLineString", coordinates: coords as Position[][] } : { type: "LineString", coordinates: coords as Position[] },
});

describe("route files: schema and checks", () => {
  it("the schema (the Worker's validator) and checkRoute agree on a good route", () => {
    for (const f of [route(), route("b", { kind: "march", color: "#aa3300", description: "North.", link: "https://example.org/x", region: "battles" }), route("c", {}, [[[0, 0], [1, 1]], [[5, 5], [6, 6]]])]) {
      expect(validateRoute(f)).toBe(true);
      expect(checkRoute(f)).toEqual([]);
    }
  });
  it("rejects bad kinds, names, colours, links, descriptions and maps; a route always belongs to a map", () => {
    expect(validateRoute(route("a", { kind: "canal" as never }))).toBe(false);
    expect(validateRoute(route("a", { name: "" }))).toBe(false);
    expect(validateRoute(route("a", { name: "x".repeat(81) }))).toBe(false);
    expect(validateRoute(route("a", { color: "red" }))).toBe(false);
    expect(validateRoute(route("a", { link: "http://example.org" }))).toBe(false);
    expect(validateRoute(route("a", { description: "x".repeat(301) }))).toBe(false);
    expect(validateRoute(route("a", { region: "Bad Id" }))).toBe(false);
    const noMap: Record<string, unknown> = { ...route("a").properties };
    delete noMap.region;
    expect(validateRoute({ ...route("a"), properties: noMap })).toBe(false);
    expect(checkRoute({ ...route("a"), properties: noMap as RouteFeature["properties"] })).not.toEqual([]);
    // The old pin map field is gone from the schema.
    expect(validateRoute({ ...route("a"), properties: { ...route("a").properties, pinMap: "battles" } })).toBe(false);
    expect(validateRoute(route("Bad Id"))).toBe(false);
    expect(checkRoute(route("a", { link: "javascript:alert(1)" }))).toHaveLength(1);
    expect(checkRoute(route("a", { name: "  " }))).toHaveLength(1);
  });
  it("geometry: lines of 2+ points, in range, no half-world edges, at most 2000 points", () => {
    expect(validateRoute(route("a", {}, [[0, 0]]))).toBe(false);
    expect(routeShapeProblem({ type: "LineString", coordinates: [[0, 0]] })).toMatch(/at least 2/);
    expect(validateRoute(route("a", {}, [[0, 0], [181, 0]]))).toBe(false);
    expect(routeShapeProblem({ type: "LineString", coordinates: [[0, 0], [0, 91]] })).toMatch(/outside/);
    expect(routeShapeProblem({ type: "LineString", coordinates: [[-90, 0], [90, 0]] })).toMatch(/half the world/);
    expect(routeShapeProblem({ type: "Point", coordinates: [0, 0] })).toMatch(/LineString/);
    expect(routeShapeProblem({ type: "MultiLineString", coordinates: [] })).toMatch(/sections/);
    // Crossing ±180 the short way is fine.
    expect(routeShapeProblem({ type: "LineString", coordinates: [[170, 0], [-170, 0]] })).toBeNull();
    const many = (n: number): Position[] => Array.from({ length: n }, (_, i) => [-170 + (i % 340), (i % 2) * 0.5]);
    expect(validateRoute(route("a", {}, many(MAX_ROUTE_VERTICES)))).toBe(true);
    expect(validateRoute(route("a", {}, many(MAX_ROUTE_VERTICES + 1)))).toBe(false);
    // The schema can't count across sections; routeShapeProblem (run by the Worker too) does.
    const split: Position[][] = [many(1500), many(1500)];
    expect(validateRoute(route("a", {}, split))).toBe(true);
    expect(routeShapeProblem({ type: "MultiLineString", coordinates: split })).toMatch(/at most 2000/);
  });
  it("one section is a LineString, more a MultiLineString", () => {
    expect(routeGeometry([[[0, 0], [1, 1]]]).type).toBe("LineString");
    const g = routeGeometry([[[0, 0], [1, 1]], [[2, 2], [3, 3]]]);
    expect(g.type).toBe("MultiLineString");
    expect(linesOf(g)).toHaveLength(2);
  });
  it("every kind has its own line style and a colour that can be overridden", () => {
    const keys = new Set(["road", "trade", "river", "sea", "march", "pilgrimage"].map((k) => JSON.stringify(lineStyle(k as never))));
    expect(keys.size).toBe(6);
    expect(lineStyle("river").width).toBeGreaterThan(lineStyle("road").width);
    expect(lineStyle("march").arrows).toBe(true);
    expect(lineStyle("road").dash).toEqual([]);
    expect(routeColor({ kind: "river" })).toMatch(/^#/);
    expect(routeColor({ kind: "river", color: "#123456" })).toBe("#123456");
    expect(routeColor({ kind: "river", color: "url(x)" })).toBe(routeColor({ kind: "river" }));
  });
});

describe("the embed's routes file", () => {
  it("keeps what an embed needs, nothing about people, and the names of the maps the routes belong to", () => {
    const names: Record<string, string> = { trade: "Trade", unused: "Unused" };
    const j = JSON.parse(routesJson([route("b", { region: "trade" }), route("a")], (id) => names[id]));
    expect(j.routes.map((r: { id: string }) => r.id)).toEqual(["a", "b"]);
    expect(j.routes.map((r: { region: string }) => r.region)).toEqual(["home", "trade"]);
    expect(JSON.stringify(j)).not.toMatch(/createdBy|updatedBy|ann/);
    // A map without a name (or not found) is left out of the names; unused maps never get in.
    expect(j.regions).toEqual([{ id: "trade", name: "Trade" }]);
    expect(j.routes[0].lines).toEqual([[[0, 0], [10, 0], [10, 10]]]);
  });
  it("refuses more routes than an embed draws", () => {
    const lots = Array.from({ length: MAX_ROUTES_PER_SLOT + 1 }, (_, i) => route(`r${i}`));
    expect(() => routesJson(lots)).toThrow(/at most/);
  });
  it("fetched data is re-checked: bad entries are dropped, never trusted", () => {
    const good = JSON.parse(routesJson([route("a", { link: "https://x.org/a", color: "#ffcc00" })]));
    const bad = [
      { ...good.routes[0], id: "Bad Id" },
      { ...good.routes[0], id: "k", kind: "canal" },
      { ...good.routes[0], id: "l", lines: [[[0, 0]]] },
      { ...good.routes[0], id: "m", lines: [[[0, 0], [500, 0]]] },
      { ...good.routes[0], id: "n", name: "" },
    ];
    const f = parseRoutesFile({ routes: [...good.routes, ...bad, { ...good.routes[0], id: "o", link: "javascript:x", color: "nope", region: "X Y" }], regions: [{ id: "ok", name: "Ok" }, { id: "Bad", name: "x" }] })!;
    expect(f.routes.map((r) => r.id)).toEqual(["a", "o"]);
    expect(f.routes[0].link).toBe("https://x.org/a");
    expect(f.routes[1]).not.toHaveProperty("link");
    expect(f.routes[1]).not.toHaveProperty("color");
    expect(f.routes[1]).not.toHaveProperty("region");
    expect(f.routes[0].region).toBe("home");
    expect(f.regions).toEqual([{ id: "ok", name: "Ok" }]);
    expect(parseRoutesFile({ nope: 1 })).toBeNull();
    expect(parseRoutesFile(null)).toBeNull();
  });
  it("the page's summary lists the kinds and the maps with routes", () => {
    expect(routeSummary([])).toBeUndefined();
    expect(routeSummary([route("a", { kind: "sea", region: "b" }), route("b", { kind: "road", region: "b" }), route("c", { kind: "sea", region: "a" })])).toEqual({ k: ["road", "sea"], m: ["a", "b"] });
  });
});

describe("route dates", () => {
  it("are checked like pins: real dates, from before to", () => {
    expect(checkRoute(route("a", { from: 1200, to: 1300 }))).toEqual([]);
    expect(checkRoute(route("a", { from: 1300, to: 1200 }))).not.toEqual([]);
    expect(validateRoute(route("a", { from: -40 }))).toBe(true);
    // A date may carry a month and day in its decimals; the schema takes any number in range, the check wants a real date.
    expect(validateRoute(route("a", { from: 1200.0314 }))).toBe(true);
    expect(checkRoute(route("a", { from: 1200.0314, to: 1200.0315 }))).toEqual([]);
    expect(checkRoute(route("a", { from: 1200.00001 })).join("\n")).toMatch(/"from" must be a date/);
    expect(validateRoute({ ...route("a"), properties: { ...route("a").properties, from: "1200" } })).toBe(false);
    expect(validateRoute({ ...route("a"), properties: { ...route("a").properties, from: 2e6 } })).toBe(false);
    // The schema's range is isYear's: the last date is the last day of the year 1,000,000.
    expect(validateRoute(route("a", { from: 1000000.9999 }))).toBe(true);
    expect(validateRoute({ ...route("a"), properties: { ...route("a").properties, from: 1000001 } })).toBe(false);
  });
  it("travel to the embed and survive its re-check", () => {
    const j = JSON.parse(routesJson([route("a", { from: 1200, to: 1300 }), route("b")]));
    expect(j.routes[0]).toMatchObject({ from: 1200, to: 1300 });
    expect(j.routes[1].from).toBeUndefined();
    const back = parseRoutesFile(j)!;
    expect(back.routes[0]).toMatchObject({ from: 1200, to: 1300 });
    expect(parseRoutesFile({ routes: [{ ...j.routes[1], from: "1200" }] })!.routes[0].from).toBeUndefined();
  });
});

describe("?routes= and ?pins=", () => {
  const sum = { k: ["road", "river"], m: ["holy-sites"] };
  it("routes=1 shows all, routes=0 (or nothing) none", () => {
    expect(routeSelection("")).toBeNull();
    expect(routeSelection("?routes=0")).toBeNull();
    expect(routeSelection("?routes=0&pins=holy-sites")).toBeNull();
    const all = routeSelection("?routes=1")!;
    expect(all.all).toBe(true);
    expect(routeShown(all, { kind: "sea" })).toBe(true);
    expect(routeSelection("?routes=all")!.all).toBe(true);
  });
  it("routes=<kind>,<kind> picks kinds", () => {
    const s = routeSelection("?routes=river, Sea")!;
    expect(routeShown(s, { kind: "river" })).toBe(true);
    expect(routeShown(s, { kind: "sea" })).toBe(true);
    expect(routeShown(s, { kind: "road" })).toBe(false);
  });
  it("pins=<map> and pins=region:<map> also show that map's routes; pins=1 doesn't turn routes on", () => {
    for (const q of ["?pins=holy-sites", "?pins=region:holy-sites", "?pins=region:holy-sites,region:other"]) {
      const s = routeSelection(q)!;
      expect(routeShown(s, { kind: "road", region: "holy-sites" })).toBe(true);
      expect(routeShown(s, { kind: "road" })).toBe(false);
      expect(routeShown(s, { kind: "road", region: "battles" })).toBe(false);
    }
    expect(routeSelection("?pins=1")).toBeNull();
    expect(routeSelection("?pins=0")).toBeNull();
  });
  it("a map's embed shows its own routes and its layers' (as region:<id>), unless the URL says otherwise", () => {
    const s = routeSelection("", "region:holy-sites,region:battles")!;
    expect(routeShown(s, { kind: "road", region: "holy-sites" })).toBe(true);
    expect(routeShown(s, { kind: "road", region: "battles" })).toBe(true);
    expect(routeShown(s, { kind: "road", region: "misc" })).toBe(false);
    expect(routeSelection("?pins=0", "region:holy-sites")).toBeNull();
    expect(routeSelection("?routes=0", "region:holy-sites")).toBeNull();
    // ?pins= in the URL replaces the map's own; ?routes= adds kinds to it.
    expect(routeShown(routeSelection("?pins=battles", "region:holy-sites")!, { kind: "road", region: "holy-sites" })).toBe(false);
    const both = routeSelection("?routes=sea", "region:holy-sites")!;
    expect(routeShown(both, { kind: "sea", region: "misc" })).toBe(true);
    expect(routeShown(both, { kind: "road", region: "holy-sites" })).toBe(true);
  });
  it("routes are fetched only when the slot has some the selection shows", () => {
    expect(routesWanted(routeSelection("?routes=1"), sum)).toBe(true);
    expect(routesWanted(routeSelection("?routes=1"), undefined)).toBe(false);
    expect(routesWanted(routeSelection("?routes=sea"), sum)).toBe(false);
    expect(routesWanted(routeSelection("?routes=river"), sum)).toBe(true);
    expect(routesWanted(routeSelection("?pins=holy-sites"), sum)).toBe(true);
    expect(routesWanted(routeSelection("?pins=battles"), sum)).toBe(false);
    expect(routesWanted(routeSelection("", "region:holy-sites"), sum)).toBe(true);
    expect(routesWanted(routeSelection("", "region:battles"), sum)).toBe(false);
    expect(routesWanted(null, sum)).toBe(false);
  });
});

describe("route geometry", () => {
  it("length follows great circles at the slot's world radius", () => {
    const quarter = (Math.PI / 2) * 6371;
    expect(routeLengthKm([[[0, 0], [90, 0]]], FLAT, 6371)).toBeCloseTo(quarter, 0);
    // Two sections add up; a longer route through a corner is longer.
    expect(routeLengthKm([[[0, 0], [45, 0]], [[45, 0], [90, 0]]], FLAT, 6371)).toBeCloseTo(quarter, 0);
    expect(routeLengthKm([[[0, 0], [0, 45], [90, 0]]], FLAT, 6371)).toBeGreaterThan(quarter);
    // Across the date line the short way: 20°, not 340°.
    expect(routeLengthKm([[[170, 0], [-170, 0]]], FLAT, 6371)).toBeCloseTo((20 / 360) * 2 * Math.PI * 6371, 0);
  });
  it("great circles bend towards the pole on the flat map, and stay put along the equator", () => {
    const p = globePath([[-60, 45], [60, 45]], FLAT);
    expect(p.length).toBeGreaterThan(10);
    expect(Math.max(...p.map((x) => x[1]))).toBeGreaterThan(55);
    expect(globePath([[0, 0], [30, 0]], FLAT).every((x) => Math.abs(x[1]) < 1e-9)).toBe(true);
  });
  it("the midpoint is halfway along, also across the date line", () => {
    expect(midpoint([[[0, 0], [10, 0]]])).toEqual([5, 0]);
    const m = midpoint([[[170, 0], [-170, 0]]])!;
    expect(Math.abs(Math.abs(m[0]) - 180)).toBeLessThan(1e-9);
    expect(midpoint([[[3, 4]]])).toEqual([3, 4]);
  });
  it("lines crossing ±180 are made continuous for drawing, and copies cover a wrapped view", () => {
    expect(unwrapLine([[170, 0], [-170, 0], [-160, 5]])).toEqual([[170, 0], [190, 0], [200, 5]]);
    expect(unwrapLine([[-170, 0], [170, 0]])).toEqual([[-170, 0], [-190, 0]]);
    // A line 0…100 px on a view 300 px wide that repeats every 120 px: copies at 0, 120 and 240.
    expect(wrapCopies(0, 100, 120, 300)).toEqual([0, 120, 240]);
    // A line past the right edge (that would show again from the left) comes back one span to the left.
    expect(wrapCopies(310, 400, 360, 300)).toEqual([-360]);
    expect(wrapCopies(0, 10, 0, 300)).toEqual([0]);
  });
  it("march arrowheads are spaced along the line and point its way, with one at the end", () => {
    const marks = arrowMarks([{ x: 0, y: 0 }, { x: 200, y: 0 }], 90);
    expect(marks.map((m) => m.x)).toEqual([45, 135, 200]);
    expect(marks.every((m) => m.angle === 0)).toBe(true);
    const up = arrowMarks([{ x: 0, y: 0 }, { x: 0, y: -10 }], 90);
    expect(up.at(-1)!.angle).toBeCloseTo(-Math.PI / 2);
    expect(arrowMarks([{ x: 0, y: 0 }], 90)).toEqual([]);
  });
});

describe("routes in content", () => {
  const LQIP = "data:image/webp;base64,UklGRg==";
  /** The map "home" (no parts) on slot inara, and "far" on slot empty. */
  const homeMap = (id: string, slot: string) => ({ type: "Feature", id, properties: { slot, map: "terra", name: id === "home" ? "Home" : id, color: "#336699", createdBy: ME, updatedBy: ME }, geometry: { type: "MultiPolygon", coordinates: [] } });
  const project = (routes: Record<string, unknown>) => {
    const paths = contentPaths(tempDir("wge-rt-"));
    mkdirSync(paths.mapsDir, { recursive: true });
    mkdirSync(paths.regionsDir, { recursive: true });
    mkdirSync(paths.routesDir!, { recursive: true });
    writeFileSync(path.join(paths.regionsDir, "home.json"), JSON.stringify(homeMap("home", "inara")));
    writeFileSync(path.join(paths.regionsDir, "far.json"), JSON.stringify(homeMap("far", "empty")));
    mkdirSync(path.join(paths.publicDir, "maps/terra"), { recursive: true });
    writeFileSync(path.join(paths.publicDir, "maps/terra/abcdef012345-1024.webp"), "x");
    writeFileSync(paths.slotsFile, JSON.stringify({ slots: { inara: { map: "terra" }, empty: { map: "terra" } } }));
    writeFileSync(path.join(paths.mapsDir, "terra.json"), JSON.stringify({ id: "terra", name: "t", uploadedBy: "t", date: "2026-01-01T00:00:00.000Z", aspect: 2, width: 2048, height: 1024, hash: "abcdef012345", sizes: { "1024": "maps/terra/abcdef012345-1024.webp" }, lqip: LQIP }));
    for (const [file, data] of Object.entries(routes)) writeFileSync(path.join(paths.routesDir!, file), typeof data === "string" ? data : JSON.stringify(data));
    return paths;
  };
  it("loads routes and bundles them per slot; the slot page says what it has", () => {
    const r = loadContent(project({ "kings-road.json": route(), "b.json": route("b", { kind: "sea" }) }));
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.content!.routes!.size).toBe(2);
    const files = generateRouteFiles(r.content!);
    expect(files.map((f) => f.path)).toEqual(["routes/inara.json"]);
    expect(JSON.parse(files[0].json).routes).toHaveLength(2);
    expect(JSON.parse(files[0].json).regions).toEqual([{ id: "home", name: "Home" }]);
    const pages = generateSlotPages(r.content!, "", "g.js");
    const inara = pages.find((p) => p.path === "v/inara/index.html")!.html;
    const empty = pages.find((p) => p.path === "v/empty/index.html")!.html;
    expect(inara).toContain('"routes":{"k":["road","sea"],"m":["home"]}');
    expect(empty).not.toContain('"routes"');
  });
  it("rejects a route on an unknown slot, a mismatched id, an http link, too many points and broken JSON", () => {
    const many: Position[][] = [Array.from({ length: 1500 }, (_, i) => [i / 10, 0] as Position), Array.from({ length: 1500 }, (_, i) => [i / 10, 1] as Position)];
    const r = loadContent(project({ "a.json": route("a", { slot: "inra" }), "b.json": route("not-b"), "c.json": route("c", { link: "http://x.org" }), "d.json": "{ nope", "e.json": route("e", {}, many) }));
    expect(r.content).toBeNull();
    const all = r.errors.join("\n");
    expect(all).toMatch(/a\.json: slot "inra" doesn't exist/);
    expect(all).toMatch(/b\.json: "id" is "not-b"/);
    expect(all).toMatch(/c\.json/);
    expect(all).toMatch(/d\.json: is not valid JSON/);
    expect(all).toMatch(/e\.json.*at most 2000/);
  });
  it("too many routes on one slot is an error", () => {
    const files = Object.fromEntries(Array.from({ length: MAX_ROUTES_PER_SLOT + 1 }, (_, i) => [`r${i}.json`, route(`r${i}`)]));
    expect(loadContent(project(files)).errors.join("\n")).toMatch(/has 501 routes/);
  });
  it("a route whose map is gone or on another slot is a warning; one that belongs to no map is an error", () => {
    const r = loadContent(project({ "a.json": route("a"), "b.json": route("b", { region: "gone" }), "c.json": route("c", { region: "far" }) }));
    expect(r.errors).toEqual([]);
    expect(r.warnings.join("\n")).toMatch(/b\.json: the map "gone" doesn't exist/);
    expect(r.warnings.join("\n")).toMatch(/c\.json: the route is on slot "inara" but its map "far" is on slot "empty"/);
    const none = route("d");
    delete (none.properties as { region?: string }).region;
    expect(loadContent(project({ "d.json": none })).errors.join("\n")).toMatch(/d\.json/);
  });
  it("a map with routes but no pins shows them on its embed (rp), and a map without parts is framed on its routes", () => {
    const r = loadContent(project({ "a.json": route("a", {}, [[40, 10], [60, 20]]) }));
    expect(r.errors).toEqual([]);
    const html = generateSlotPages(r.content!, "", "g.js").find((p) => p.path === "v/inara/index.html")!.html;
    expect(html).toMatch(/"home":\{[^}]*"rp":\["home"\]/);
    const c = html.match(/"home":\{"c":\[([-\d.]+),([-\d.]+)\]/);
    expect(c).not.toBeNull();
    expect(Number(c![1])).toBeGreaterThan(40);
    expect(Number(c![1])).toBeLessThan(60);
  });
  it("a slot with no routes gets no file", () => {
    expect(generateRouteFiles(loadContent(project({})).content!)).toEqual([]);
  });
});

describe("who may change routes", () => {
  const actor = (id: number, login: string, permissions: Permission[], owner = false): Actor => ({ id, login, owner, permissions: new Set(permissions) });
  const file = "content/routes/kings-road.json";
  const text = (r: RouteFeature) => JSON.stringify(r);
  const ann = actor(ME.id, ME.login, ["regions"]);
  const bo = actor(OTHER.id, OTHER.login, ["regions", "editOthers"]);
  const cy = actor(7, "cy", ["regions", "editOthers", "deleteOthers"]);
  const OWNER = 45669787;

  it("is its own kind of file", () => {
    expect(pathKind(file)).toBe("route");
    expect(pathKind("content/routes/Bad Name.json")).toBe("content");
  });
  it("anyone who can create regions draws routes, as themselves", () => {
    expect(checkChange({ path: file, before: null, after: text(route()) }, ann, OWNER)).toBeNull();
    expect(checkChange({ path: file, before: null, after: text(route("kings-road", { createdBy: OTHER })) }, ann, OWNER)).toMatch(/createdBy/);
    expect(checkChange({ path: file, before: null, after: text(route("kings-road", { createdBy: { id: 9, login: "x" }, updatedBy: { id: 9, login: "x" } })) }, actor(9, "x", []), OWNER)).toMatch(/permission/);
  });
  it("only the drawer (or editors) change a route; only the drawer (or deleters) delete it", () => {
    const mine = route();
    const theirs = route("kings-road", { createdBy: OTHER, updatedBy: OTHER });
    expect(checkChange({ path: file, before: text(mine), after: text({ ...mine, properties: { ...mine.properties, name: "New" } }) }, ann, OWNER)).toBeNull();
    expect(checkChange({ path: file, before: text(theirs), after: text({ ...theirs, properties: { ...theirs.properties, name: "New", updatedBy: ME } }) }, ann, OWNER)).toMatch(/someone else/);
    expect(checkChange({ path: file, before: text(theirs), after: null }, ann, OWNER)).toMatch(/someone else/);
    expect(checkChange({ path: file, before: text(mine), after: text({ ...mine, properties: { ...mine.properties, updatedBy: OTHER, name: "x" } }) }, bo, OWNER)).toBeNull();
    expect(checkChange({ path: file, before: text(mine), after: null }, bo, OWNER)).toMatch(/someone else/);
    expect(checkChange({ path: file, before: text(mine), after: null }, cy, OWNER)).toBeNull();
  });
  it("the messages talk about routes, and the shape rules the schema can't express are enforced", () => {
    const theirs = route("kings-road", { createdBy: OTHER, updatedBy: OTHER });
    expect(checkChange({ path: file, before: text(theirs), after: null }, ann, OWNER)).toMatch(/route/i);
    const big: Position[][] = [Array.from({ length: 1500 }, (_, i) => [i / 10, 0] as Position), Array.from({ length: 1500 }, (_, i) => [i / 10, 1] as Position)];
    expect(checkChange({ path: file, before: null, after: text(route("kings-road", {}, big)) }, ann, OWNER)).toMatch(/at most 2000/);
    expect(checkChange({ path: file, before: null, after: text(route("other")) }, ann, OWNER)).toMatch(/must have the id/);
  });
});

describe("deleted routes in the trash", () => {
  it("a removed route file is a route in the trash", () => {
    const items = trashItems([{ sha: "c1", parent: "p1", date: new Date().toISOString(), author: { login: "ann" }, message: "Delete route", files: [{ path: "content/routes/kings-road.json", status: "removed" }] } as never], Date.now());
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "route", id: "kings-road" });
  });
});
