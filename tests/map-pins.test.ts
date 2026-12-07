/**
 * Maps that hold pins and can be empty: a pin may belong to a region (`properties.region`), a region may have no parts
 * (`{"type":"MultiPolygon","coordinates":[]}`) and carries `pinLegend`; the embed shows a region's own pins by default.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadContent, type Content } from "../scripts/lib/content.ts";
import { generateFactsFiles } from "../scripts/lib/facts.ts";
import { outlinePath } from "../src/shared/outline.ts";
import { generatePinFiles, generateRegionFiles, generateSlotPages, regionIndex } from "../scripts/lib/pages.ts";
import { contentPaths } from "../scripts/lib/paths.ts";
import { ZOOM_MAX, ZOOM_MIN } from "../src/shared/params.ts";
import { computeFacts, parseFacts } from "../src/shared/facts.ts";
import { checkHealth, type HealthInput } from "../src/shared/health.ts";
import { checkPin, parsePinsFile, parsePinsParam, pinShown, pinsJson, resolveLegend, selectionIds, type PinFeature } from "../src/shared/pins.ts";
import { regionPaintLayers } from "../src/shared/region-paint.ts";
import { PINS_FIT_MIN_SPAN, parseRegionData, regionData, regionFit, regionLabelPoints, regionLayers, type RegionFeature } from "../src/shared/region.ts";
import { checkGeometry, type Position } from "../src/shared/geo.ts";
import { validatePin, validateRegion } from "../worker/src/generated/validators.js";
import { tempDir } from "./temp.ts";

const ME = { id: 5002, login: "ann" };
const EMPTY: RegionFeature["geometry"] = { type: "MultiPolygon", coordinates: [] };
const square = (x: number, y: number, s = 10): Position[][] => [[[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]]];

const pin = (id: string, over: Partial<PinFeature["properties"]> = {}, at: [number, number] = [10, 20]): PinFeature => ({
  type: "Feature",
  id,
  properties: { slot: "inara", map: "terra", name: id, kind: "port", region: "north", createdBy: ME, updatedBy: ME, ...over },
  geometry: { type: "Point", coordinates: at },
});
const region = (id: string, over: Partial<RegionFeature["properties"]> = {}, geometry: RegionFeature["geometry"] = { type: "Polygon", coordinates: square(0, 0) }): RegionFeature => ({
  type: "Feature",
  id,
  properties: { slot: "inara", map: "terra", color: "#336699", createdBy: ME, updatedBy: ME, ...over },
  geometry,
});

describe("a pin that belongs to a region", () => {
  it("is checked and valid for the schema (and so for the Worker)", () => {
    expect(checkPin(pin("a", { region: "north" }))).toEqual([]);
    expect(validatePin(pin("a", { region: "north" }))).toBe(true);
    expect(checkPin(pin("a", { region: "North Kingdom" })).length).toBe(1);
    expect(validatePin(pin("a", { region: "North Kingdom" }))).toBe(false);
    expect(validatePin(pin("a", { region: "" }))).toBe(false);
  });
  it("travels in the slot's pin bundle with its map's name, and survives parsing", () => {
    const d = JSON.parse(pinsJson([pin("a", { region: "north" }), pin("b", { region: "south" })], (id) => (id === "north" ? "The North" : undefined))) as { pins: { id: string; region?: string }[]; regions: unknown[] };
    expect(d.pins.map((p) => p.region)).toEqual(["north", "south"]);
    // The card names the map a pin is on: the names go along (a map without a name has no row).
    expect(d.regions).toEqual([{ id: "north", name: "The North" }]);
    const f = parsePinsFile(d)!;
    expect(f.pins[0].region).toBe("north");
    expect(f.regions).toEqual([{ id: "north", name: "The North" }]);
    expect(parsePinsFile({ pins: [{ ...d.pins[0], region: "Bad Id" }] })!.pins[0].region).toBeUndefined();
    expect(parsePinsFile({ pins: [{ ...d.pins[0], region: 5 }] })!.pins[0].region).toBeUndefined();
  });
});

describe("?pins= and regions", () => {
  it("a region's id selects the pins of that region, next to kinds", () => {
    const sel = parsePinsParam("north, holy-sites,battle")!;
    expect(pinShown(sel, { kind: "city", region: "north" })).toBe(true);
    expect(pinShown(sel, { kind: "city", region: "south" })).toBe(false);
    expect(pinShown(sel, { kind: "temple", region: "holy-sites" })).toBe(true);
    expect(pinShown(sel, { kind: "battle", region: "south" })).toBe(true);
    expect(pinShown(sel, { kind: "city" })).toBe(false);
    expect(pinShown("all", { kind: "city", region: "south" })).toBe(true);
  });
  it("region:<id> names a region only, so a region called like a kind doesn't select that kind", () => {
    const sel = parsePinsParam("region:city,holy-sites")!;
    expect(pinShown(sel, { kind: "port", region: "city" })).toBe(true);
    expect(pinShown(sel, { kind: "city" })).toBe(false);
    expect(pinShown(sel, { kind: "city", region: "elsewhere" })).toBe(false);
    expect(parsePinsParam("region:Bad Id")).toBeNull();
    expect(selectionIds("region:north,holy-sites")).toEqual(["north", "holy-sites"]);
    expect(selectionIds(undefined)).toEqual([]);
  });
});

describe("pin legend words of a region", () => {
  const pins = [
    { kind: "city" as const, region: "north" },
    { kind: "port" as const, region: "harbours" },
    { kind: "ruin" as const, region: "layer" },
  ];
  const legends = { north: { title: "Our places", kinds: { city: "Hold" } }, harbours: { title: "Harbours", kinds: { city: "Harbour town", port: "Dock" } } };
  it("takes part next to the other shown maps' legends, the first in order winning", () => {
    expect(resolveLegend(pins, legends, ["north", "harbours"])).toEqual({ title: "Our places", kinds: { city: "Hold", port: "Dock" } });
    expect(resolveLegend(pins, legends, ["harbours", "north"])).toEqual({ title: "Harbours", kinds: { city: "Hold", port: "Dock" } });
  });
  it("only counts words of a region whose pins are shown", () => {
    expect(resolveLegend([{ kind: "port", region: "harbours" }], legends, ["north", "harbours"])).toEqual({ title: "Harbours", kinds: { port: "Dock" } });
    expect(resolveLegend([{ kind: "ruin", region: "layer" }], legends, ["north"])).toBeUndefined();
  });
  it("labels only kinds the region's own pins have", () => {
    expect(resolveLegend([{ kind: "port", region: "north" }], legends, ["north"])).toEqual({ title: "Our places" });
  });
});

function contentOf(regions: RegionFeature[], pins: PinFeature[], slot: Record<string, unknown> = {}): Content {
  return {
    slots: { slots: { inara: { map: "terra", ...slot }, other: { map: "terra" } } },
    maps: new Map(),
    regions: new Map(regions.map((r) => [r.id, r])),
    pins: new Map(pins.map((p) => [p.id, p])),
  };
}

describe("a region's index entry (the inline index of its slot page)", () => {
  it("lists the region itself when it has own pins, and carries its pin legend under its own id", () => {
    const c = contentOf([region("north", { pinLegend: { title: "Our places", kinds: { city: "Hold" } } }), region("south")], [pin("a", { region: "north" }), pin("b", { region: "north" }), pin("c", { region: "elsewhere" })]);
    const idx = regionIndex(c, "inara");
    expect(idx.north.rp).toEqual(["north"]);
    expect(idx.north.pl).toEqual({ north: { title: "Our places", kinds: { city: "Hold" } } });
    expect(idx.south.rp).toBeUndefined();
    expect(idx.south.pl).toBeUndefined();
  });
  it("leaves out pins of another slot, and the legend of a region that has no pins", () => {
    const c = contentOf([region("north", { pinLegend: { title: "Our places" } })], [pin("a", { region: "north", slot: "other" })]);
    const e = regionIndex(c, "inara").north;
    expect(e.rp).toBeUndefined();
    expect(e.pl).toBeUndefined();
  });
  it("adds the regions of its layer groups that have pins: their pins come with the layers", () => {
    const c = contentOf(
      [
        region("north", { layerGroups: [{ name: "Religion", regions: [{ id: "faith" }, { id: "bare" }] }, { name: "Trade", regions: [{ id: "roads" }] }], pinLegend: { title: "Own" } }),
        region("faith"),
        region("bare"),
        region("roads", {}, EMPTY),
      ],
      [pin("a", { region: "north" }), pin("f", { region: "faith" }), pin("r", { region: "roads" })],
    );
    const e = regionIndex(c, "inara").north;
    expect(e.rp).toEqual(["north", "faith", "roads"]);
    expect(e.lg).toEqual([{ n: "Religion", ids: ["faith", "bare"] }, { n: "Trade", ids: ["roads"] }]);
    // The older `under` list brings them too.
    const old = contentOf([region("north", { under: [{ id: "faith" }] }), region("faith")], [pin("f", { region: "faith" })]);
    expect(regionIndex(old, "inara").north.rp).toEqual(["faith"]);
  });
  it("carries the legend words of its layers' maps, each under its own id", () => {
    const c = contentOf([region("north", { layerGroups: [{ name: "Holy", regions: [{ id: "holy-sites" }] }] }), region("holy-sites", { pinLegend: { title: "Holy" } }, EMPTY)], [pin("a", { region: "holy-sites" })]);
    const e = regionIndex(c, "inara").north;
    expect(e.rp).toEqual(["holy-sites"]);
    expect(e.pl).toEqual({ "holy-sites": { title: "Holy" } });
  });
  it("frames a map with no parts but layers on its layers: their outlines and their pins, not the whole slot", () => {
    const c = contentOf(
      [region("gather", { layerGroups: [{ name: "L", regions: [{ id: "west" }, { id: "dots" }] }] }, EMPTY), region("west", {}, { type: "Polygon", coordinates: square(-60, 10, 20) }), region("dots", {}, EMPTY)],
      [pin("p", { region: "dots" }, [-20, 50])],
      { lat: 0, lon: 120, zoom: 1 },
    );
    const e = regionIndex(c, "inara").gather;
    expect(e.b).toEqual([-60, 10, -20, 50]);
    expect(e.c[0]).toBeLessThan(-20);
    expect(e.c[0]).toBeGreaterThan(-60);
    expect(e.c[1]).toBeGreaterThan(10);
    // Its own pins count too; with nothing in its layers it still falls back to the slot's view.
    const bare = contentOf([region("gather", { layerGroups: [{ name: "L", regions: [{ id: "dots" }] }] }, EMPTY), region("dots", {}, EMPTY)], [], { lat: 0, lon: 120, zoom: 1 });
    expect(regionIndex(bare, "inara").gather).toMatchObject({ c: [120, 0], z: 1 });
  });
  it("frames a region with no parts on its own pins, never closer than the minimum", () => {
    const c = contentOf([region("empty", {}, EMPTY)], [pin("only", { region: "empty" }, [100, 40])]);
    const e = regionIndex(c, "inara").empty;
    expect(e.c[0]).toBeCloseTo(100, 0);
    expect(e.c[1]).toBeCloseTo(40, 0);
    expect(e.z).toBeLessThan(ZOOM_MAX * 0.85); // one pin is not a zoom to the limit
    expect(e.z).toBeGreaterThan(ZOOM_MIN);
    const [w, s, ea, n] = e.b;
    expect(ea - w).toBeGreaterThanOrEqual(PINS_FIT_MIN_SPAN - 0.01);
    expect(n - s).toBeGreaterThanOrEqual(PINS_FIT_MIN_SPAN - 0.01);
    expect([(w + ea) / 2, (s + n) / 2]).toEqual([100, 40]);
  });
  it("frames several pins, across the date line too", () => {
    const c = contentOf([region("empty", {}, EMPTY)], [pin("a", { region: "empty" }, [170, 0]), pin("b", { region: "empty" }, [-170, 10]), pin("c", { region: "empty" }, [175, -5])]);
    const e = regionIndex(c, "inara").empty;
    expect(e.b[0]).toBeCloseTo(170, 0);
    expect(e.b[2]).toBeGreaterThan(180);
    expect(Math.abs(e.c[0])).toBeGreaterThan(170);
    const wide = contentOf([region("empty", {}, EMPTY)], [pin("a", { region: "empty" }, [-120, 0]), pin("b", { region: "empty" }, [120, 0])]);
    const w = regionIndex(wide, "inara").empty;
    expect(w.z).toBeGreaterThanOrEqual(ZOOM_MIN);
    expect(Number.isFinite(w.c[0]) && Number.isFinite(w.c[1]) && Number.isFinite(w.z)).toBe(true);
  });
  it("frames opposite pins without a NaN", () => {
    const c = contentOf([region("empty", {}, EMPTY)], [pin("a", { region: "empty" }, [0, 0]), pin("b", { region: "empty" }, [180, 0])]);
    const e = regionIndex(c, "inara").empty;
    expect([...e.c, e.z, ...e.b].every(Number.isFinite)).toBe(true);
    expect(e.z).toBeCloseTo(ZOOM_MIN, 2);
  });
  it("frames the whole slot when there are no parts and no pins: the slot's own view", () => {
    const c = contentOf([region("empty", {}, EMPTY)], [], { lat: 30, lon: 45, zoom: 1.5 });
    const e = regionIndex(c, "inara").empty;
    expect(e).toMatchObject({ c: [45, 30], z: 1.5, b: [-180, -90, 180, 90] });
  });
  it("shows layers of a map with no parts whole, not cut to an outline it doesn't have", () => {
    const c = contentOf([region("empty", { layerGroups: [{ name: "L", regions: [{ id: "faith" }] }] }, EMPTY), region("faith")], []);
    expect(regionIndex(c, "inara").empty.uc).toBe(false);
    expect(regionIndex(contentOf([region("north", { layerGroups: [{ name: "L", regions: [{ id: "faith" }] }] }), region("faith")], []), "inara").north.uc).toBeUndefined();
  });
  it("goes into the slot page, checked", () => {
    const c = contentOf([region("north", { layerGroups: [{ name: "L", regions: [{ id: "faith" }] }], pinLegend: { title: "Own" } }), region("faith"), region("empty", {}, EMPTY)], [pin("a", { region: "north" }), pin("f", { region: "faith" })]);
    c.maps = new Map([["terra", { id: "terra", name: "T", uploadedBy: "t", date: "2026-01-01T00:00:00.000Z", aspect: 2, width: 4096, height: 2048, hash: "abcdef012345", sizes: { "1024": "maps/terra/abcdef012345-1024.webp" }, lqip: "data:image/webp;base64,AAAA" }]]);
    const html = generateSlotPages(c, "/*boot*/", "assets/globe.js")[0].html;
    const data = JSON.parse(/<script type="application\/json" id="wge-data">(.*?)<\/script>/s.exec(html)![1]);
    expect(data.regions.north.rp).toEqual(["north", "faith"]);
    expect(data.regions.north.pl).toEqual({ north: { title: "Own" } });
    expect(data.regions.empty.b).toEqual([-180, -90, 180, 90]);
    expect(generatePinFiles(c).map((f) => f.path)).toEqual(["pins/inara.json"]);
  });
});

describe("a region with no parts", () => {
  const empty = region("empty", { name: "Only pins", pinLegend: { title: "Places" } }, EMPTY);

  it("is valid for the schema and the Worker; an empty Polygon is not", () => {
    expect(validateRegion(empty)).toBe(true);
    expect(validateRegion({ ...empty, geometry: { type: "Polygon", coordinates: [] } })).toBe(false);
    expect(validateRegion({ ...empty, geometry: { type: "MultiPolygon", coordinates: [[]] } })).toBe(false);
  });
  it("accepts a pinLegend: known kinds, short words", () => {
    expect(validateRegion(region("a", { pinLegend: { title: "T", kinds: { city: "Hold" } } }))).toBe(true);
    expect(validateRegion(region("a", { pinLegend: { kinds: { nonsense: "x" } } as never }))).toBe(false);
    expect(validateRegion(region("a", { pinLegend: { title: "x".repeat(31) } }))).toBe(false);
  });
  it("passes the geometry checks, the embed's own parse and the region file build", () => {
    expect(checkGeometry(empty.geometry)).toEqual([]);
    const d = regionData(empty);
    expect(d.parts).toEqual([]);
    expect(parseRegionData(d)?.geometry).toEqual(EMPTY);
    const files = generateRegionFiles(contentOf([empty], []));
    const out = JSON.parse(files[0].json);
    expect(out.geometry).toEqual(EMPTY);
    expect(parseRegionData(out)).not.toBeNull();
  });
  it("has no label, no layers and paints nothing, without throwing", () => {
    const d = regionData(empty);
    expect(regionLabelPoints(d)).toEqual([]);
    expect(regionLabelPoints(d, true)).toEqual([]);
    expect(regionLayers(d)).toEqual([]);
    expect(() => regionPaintLayers(d)).not.toThrow();
    const fit = regionFit(empty.geometry, { north: 5, south: 5, shift: 20 });
    expect(fit).toMatchObject({ zoom: ZOOM_MIN });
    expect(Number.isFinite(fit.lon) && Number.isFinite(fit.lat)).toBe(true);
  });
  it("has an empty outline on the atlas page", () => {
    expect(outlinePath(empty)).toBe("");
    expect(outlinePath(region("a"))).toMatch(/^M/);
  });
  it("has no facts, and neither breaks the facts of the regions next to it", () => {
    const parts = [
      { id: "empty", name: "Empty", geometry: EMPTY, group: "" },
      { id: "a", name: "A", geometry: { type: "Polygon" as const, coordinates: square(0, 0) }, group: "" },
    ];
    const f = computeFacts(parts, [{ name: "P", kind: "city", region: "empty", at: [5, 5] }], { north: 0, south: 0, shift: 0 });
    expect(f.has("empty")).toBe(false);
    const a = f.get("a")!;
    expect(a.p).toHaveLength(1);
    // Pins inside a part keep the region they belong to, so the card shows them only when the embed selects them.
    expect(a.i).toEqual([{ name: "P", kind: "city", reg: "empty" }]);
    expect(parseFacts(JSON.parse(JSON.stringify(a)), 1)!.i[0].reg).toBe("empty");
    const files = generateFactsFiles(contentOf([empty, region("a")], [pin("p", { region: "empty" }, [5, 5])]));
    expect(files.map((x) => x.path)).toEqual(["facts/a.json"]);
  });
});

describe("content with maps that hold pins", () => {
  const LQIP = "data:image/webp;base64,UklGRg==";
  function project(regions: Record<string, unknown>, pins: Record<string, unknown>) {
    const paths = contentPaths(tempDir("wge-mp-"));
    for (const d of [paths.mapsDir, paths.pinsDir, paths.regionsDir, path.join(paths.publicDir, "maps/terra")]) mkdirSync(d, { recursive: true });
    writeFileSync(path.join(paths.publicDir, "maps/terra/abcdef012345-1024.webp"), "x");
    writeFileSync(paths.slotsFile, JSON.stringify({ slots: { inara: { map: "terra" }, other: { map: "terra" } } }));
    writeFileSync(path.join(paths.mapsDir, "terra.json"), JSON.stringify({ id: "terra", name: "t", uploadedBy: "t", date: "2026-01-01T00:00:00.000Z", aspect: 2, width: 2048, height: 1024, hash: "abcdef012345", sizes: { "1024": "maps/terra/abcdef012345-1024.webp" }, lqip: LQIP }));
    for (const [file, data] of Object.entries(regions)) writeFileSync(path.join(paths.regionsDir, file), JSON.stringify(data));
    for (const [file, data] of Object.entries(pins)) writeFileSync(path.join(paths.pinsDir, file), JSON.stringify(data));
    return paths;
  }
  it("validates and builds a pins-only region with its pin", () => {
    const r = loadContent(project({ "empty.json": region("empty", {}, EMPTY) }, { "a.json": pin("a", { region: "empty" }) }));
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.content?.regions?.get("empty")?.geometry).toEqual(EMPTY);
    expect(generateRegionFiles(r.content!).map((f) => f.path)).toEqual(["regions/empty.json"]);
  });
  it("warns about a pin whose map is gone or on another slot, and refuses one that belongs to no map", () => {
    const none = pin("b");
    delete (none.properties as { region?: string }).region;
    const r = loadContent(project({ "empty.json": region("empty", {}, EMPTY), "far.json": region("far", { slot: "other" }) }, { "a.json": pin("a", { region: "gone" }), "b.json": none, "c.json": pin("c", { region: "far" }) }));
    expect(r.warnings.join("\n")).toMatch(/content\/pins\/a\.json: the map "gone" doesn't exist/);
    expect(r.warnings.join("\n")).toMatch(/content\/pins\/c\.json: the pin is on slot "inara" but its map "far" is on slot "other"/);
    expect(r.errors.join("\n")).toMatch(/content\/pins\/b\.json/);
    expect(r.content).toBeNull();
  });
  it("still refuses a Polygon with no ring", () => {
    const r = loadContent(project({ "bad.json": region("bad", {}, { type: "Polygon", coordinates: [] }) }, {}));
    expect(r.errors.join("\n")).toMatch(/content\/regions\/bad\.json/);
  });
});

describe("health of pins that belong to a region", () => {
  const base = (): HealthInput => ({
    regions: [{ id: "north", feature: region("north") }, { id: "empty", feature: region("empty", {}, EMPTY) }, { id: "far", feature: region("far", { slot: "other" }) }],
    pins: [],
    categories: null,
    slots: { slots: { inara: { map: "terra" }, other: { map: "terra" } } },
  });
  const codes = (i: HealthInput) => checkHealth(i).map((x) => `${x.code}:${x.subject.id}`);
  it("is quiet for pins in a region, with parts or without", () => {
    const i = base();
    i.pins = [{ id: "a", feature: pin("a", { region: "north" }, [50, 50]) }, { id: "b", feature: pin("b", { region: "empty" }) }];
    expect(codes(i)).toEqual([]);
  });
  it("flags a pin whose region doesn't exist or is on another slot", () => {
    const i = base();
    i.pins = [{ id: "a", feature: pin("a", { region: "gone" }) }, { id: "b", feature: pin("b", { region: "far" }) }];
    expect(codes(i)).toEqual(["missing-region:a", "missing-region:b"]);
    expect(checkHealth(i)[0]).toMatchObject({ severity: "problem", subject: { kind: "pin" } });
    expect(checkHealth(i)[0].message).toMatch(/"gone".*doesn't exist/);
    expect(checkHealth(i)[1].message).toMatch(/another slot/);
  });
});

describe("the pin map that became a map (the real content)", () => {
  const real = loadContent();
  it("loads cleanly, with no pin maps file left", () => {
    expect(real.errors).toEqual([]);
    expect(Object.keys(contentPaths())).not.toContain("pinMaps");
  });
  it("is a region with no parts on the same slot, holding the five pins, and shows as a layer of zuhurism", () => {
    const c = real.content as Required<Content>;
    const m = c.regions.get("zuhurist-holy-sites")!;
    expect(m.properties).toMatchObject({ name: "Zuhurist holy sites", slot: "inara" });
    expect(m.geometry).toEqual({ type: "MultiPolygon", coordinates: [] });
    expect(validateRegion(m)).toBe(true);
    const own = [...c.pins.values()].filter((p) => p.properties.region === "zuhurist-holy-sites");
    expect(own).toHaveLength(5);
    for (const p of c.pins.values()) expect(p.properties.region).toBeTruthy();
    expect(c.regions.get("zuhurism")!.properties.layerGroups).toContainEqual({ name: "Zuhurist holy sites", regions: [{ id: "zuhurist-holy-sites" }], on: true });
    expect(regionIndex(c, "inara").zuhurism.rp).toEqual(["zuhurist-holy-sites"]);
  });
});
