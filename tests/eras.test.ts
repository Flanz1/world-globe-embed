import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkEras, eraAt, eraGroup, eraId, insertEra, type EraInfo } from "../src/shared/eras.ts";
import type { RegionFeature } from "../src/shared/region.ts";
import { renameInRegion } from "../src/shared/rename.ts";
import { loadContent } from "../scripts/lib/content.ts";
import { contentPaths } from "../scripts/lib/paths.ts";
import { tempDir } from "./temp.ts";

const feature = (id: string, props: Partial<RegionFeature["properties"]> = {}): RegionFeature => ({
  type: "Feature",
  id,
  properties: { slot: "s", map: "m", color: "#123456", ...props },
  geometry: { type: "Polygon", coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]] },
});

describe("era groups", () => {
  const index: Record<string, EraInfo> = {
    kingdom: { from: 1000, to: 1300 },
    "kingdom-1500": { from: 1500, eraOf: "kingdom" },
    "kingdom-1300": { from: 1300, to: 1500, eraOf: "kingdom" },
    other: { from: 1000 },
    orphan: { eraOf: "gone" },
    chained: { eraOf: "kingdom-1300" },
  };
  const all = (id: string) => index[id];
  const ids = Object.keys(index);
  it("finds the whole group from the base or any era, the base first, then by start year", () => {
    const want = ["kingdom", "kingdom-1300", "kingdom-1500"];
    expect(eraGroup(all, ids, "kingdom").map((e) => e.id)).toEqual(want);
    expect(eraGroup(all, ids, "kingdom-1500").map((e) => e.id)).toEqual(want);
  });
  it("has no group for a region without eras, an era whose base is gone, or a chain", () => {
    expect(eraGroup(all, ids, "other")).toEqual([]);
    expect(eraGroup(all, ids, "orphan")).toEqual([]);
    expect(eraGroup(all, ids, "chained")).toEqual([]);
    expect(eraGroup(all, ids, "missing")).toEqual([]);
  });
  it("resolves a region id at a year to the era of that year", () => {
    const g = eraGroup(all, ids, "kingdom-1500");
    expect(eraAt(g, 1000)).toBe("kingdom");
    expect(eraAt(g, 1299)).toBe("kingdom");
    expect(eraAt(g, 1300)).toBe("kingdom-1300");
    expect(eraAt(g, 1499)).toBe("kingdom-1300");
    expect(eraAt(g, 99999)).toBe("kingdom-1500");
    expect(eraAt(g, 999)).toBeNull();
  });
  it("prefers the later-starting era where two overlap", () => {
    expect(eraAt([{ id: "a", from: 0 }, { id: "b", from: 10 }], 20)).toBe("b");
  });
});

describe("New era from year", () => {
  const cur = feature("duchy", { from: 1000, to: 1400, createdBy: { id: 1, login: "ann" }, created: "2026-01-01T00:00:00Z", linked: ["x"] });
  it("adds a copy after the map's own years: the map now lasts until it, the copy is open-ended", () => {
    const r = insertEra(cur, [], 23123, "duchy-23123", new Set(["duchy"]));
    if (typeof r === "string") throw new Error(r);
    expect(r.prev).toEqual({ id: "duchy", to: 23123 });
    expect(r.next.id).toBe("duchy-23123");
    expect(r.next.properties).toMatchObject({ from: 23123, eraOf: "duchy" });
    expect(r.next.properties.to).toBeUndefined();
    expect(r.next.properties.createdBy).toBeUndefined();
    expect(r.next.properties.linked).toBeUndefined();
    expect(r.next.geometry).toEqual(cur.geometry);
    expect(cur.properties.to).toBe(1400);
  });
  it("adds a copy inside the map's years: the copy keeps the old end", () => {
    const r = insertEra(cur, [], 1250, "duchy-1250", new Set());
    if (typeof r === "string") throw new Error(r);
    expect(r.prev).toEqual({ id: "duchy", to: 1250 });
    expect(r.next.properties).toMatchObject({ from: 1250, to: 1400 });
  });
  it("adds a copy before every era: nothing ends, the copy lasts until the first starts", () => {
    const r = insertEra(cur, [], 500, "duchy-500", new Set());
    if (typeof r === "string") throw new Error(r);
    expect(r.prev).toBeNull();
    expect(r.next.properties).toMatchObject({ from: 500, to: 1000, eraOf: "duchy" });
  });
  it("adds a copy between two eras of a group, from any era of it", () => {
    const group = [
      { id: "duchy", from: 1000, to: 1400 },
      { id: "duchy-1400", from: 1400, to: 1600 },
      { id: "duchy-1600", from: 1600 },
    ];
    const last = feature("duchy-1600", { from: 1600, eraOf: "duchy" });
    const r = insertEra(last, group, 1200, "duchy-1200", new Set());
    if (typeof r === "string") throw new Error(r);
    expect(r.prev).toEqual({ id: "duchy", to: 1200 });
    expect(r.next.properties).toMatchObject({ from: 1200, to: 1400, eraOf: "duchy" });
    const end = insertEra(last, group, 2000, "duchy-2000", new Set());
    if (typeof end === "string") throw new Error(end);
    expect(end.prev).toEqual({ id: "duchy-1600", to: 2000 });
    expect(end.next.properties.to).toBeUndefined();
  });
  it("adds after an undated base, and leaves an era alone that already ends in the year", () => {
    const undated = insertEra(feature("realm"), [], 1200, "realm-1200", new Set());
    if (typeof undated === "string") throw new Error(undated);
    expect(undated.prev).toEqual({ id: "realm", to: 1200 });
    expect(undated.next.properties.to).toBeUndefined();
    const atEnd = insertEra(cur, [], 1400, "duchy-1400", new Set());
    if (typeof atEnd === "string") throw new Error(atEnd);
    expect(atEnd.prev).toBeNull();
    expect(atEnd.next.properties).toMatchObject({ from: 1400 });
  });
  it("refuses a year an era already starts in (before saying its default id is taken), a bad id or one that's taken", () => {
    expect(insertEra(cur, [], 1000, "x", new Set())).toMatch(/already starts in 1000/);
    expect(insertEra(cur, [{ id: "duchy", from: 1000 }, { id: "duchy-1400", from: 1400 }], 1400, "duchy-1400", new Set(["duchy-1400"]))).toMatch(/already starts in 1400/);
    expect(insertEra(cur, [], 1.5, "x", new Set())).toMatch(/whole year/);
    expect(insertEra(cur, [], 1200, "Bad Id", new Set())).toMatch(/lowercase/);
    expect(insertEra(cur, [], 1200, "taken", new Set(["taken"]))).toMatch(/already/);
  });
  it("names the new era <base>-<year>", () => {
    expect(eraId("duchy", 1250)).toBe("duchy-1250");
    expect(eraId("duchy", -40)).toBe("duchy-minus-40");
    expect(eraId("x".repeat(64), 1250)).toHaveLength(64);
  });
  it("follows a renamed base", () => {
    expect(renameInRegion(feature("duchy-1250", { eraOf: "duchy" }), "duchy", "grand-duchy")?.properties.eraOf).toBe("grand-duchy");
  });
});

describe("validation", () => {
  it("checks eraOf across regions", () => {
    const m = new Map([
      ["base", feature("base")],
      ["era", feature("era", { eraOf: "base" })],
      ["chain", feature("chain", { eraOf: "era" })],
      ["far", feature("far", { slot: "t", eraOf: "base" })],
      ["self", feature("self", { eraOf: "self" })],
      ["orphan", feature("orphan", { eraOf: "gone" })],
    ]);
    const r = checkEras(m);
    expect(r.errors.join("\n")).toMatch(/chain\.json: "eraOf" points at "era", which is itself an era of "base"/);
    expect(r.errors.join("\n")).toMatch(/far\.json: "eraOf" points at "base", which is on slot "s", not "t"/);
    expect(r.errors.join("\n")).toMatch(/self\.json: "eraOf" points at the map itself/);
    expect(r.errors).toHaveLength(3);
    expect(r.warnings).toEqual(['content/regions/orphan.json: "eraOf" points at "gone", which doesn\'t exist, so it shows as a map of its own.']);
  });

  it("validates dates, eras and the slot timeline in content/", () => {
    const paths = contentPaths(tempDir("wge-eras-"));
    mkdirSync(paths.mapsDir, { recursive: true });
    mkdirSync(paths.regionsDir, { recursive: true });
    mkdirSync(path.join(paths.publicDir, "maps/m"), { recursive: true });
    writeFileSync(path.join(paths.publicDir, "maps/m/abcdef012345-1024.webp"), "x");
    writeFileSync(
      path.join(paths.mapsDir, "m.json"),
      JSON.stringify({ id: "m", name: "m", uploadedBy: "t", date: "2026-01-01T00:00:00.000Z", aspect: 2, width: 2048, height: 1024, hash: "abcdef012345", sizes: { "1024": "maps/m/abcdef012345-1024.webp" }, lqip: "data:image/webp;base64,UklGRg==" }),
    );
    const slots = (timeline: unknown) => writeFileSync(paths.slotsFile, JSON.stringify({ slots: { s: { map: "m", timeline } } }));
    const region = (f: RegionFeature) => writeFileSync(path.join(paths.regionsDir, `${f.id}.json`), JSON.stringify(f));
    slots({ start: 1000, end: 1500, year: 1100, label: "AR" });
    region(feature("base", { from: 1000, to: 1200 }));
    region(feature("era", { from: 1200, eraOf: "base" }));
    expect(loadContent(paths).errors).toEqual([]);

    region(feature("era", { from: 1200, to: 1200, eraOf: "base" }));
    expect(loadContent(paths).errors.join("\n")).toMatch(/era\.json: "from" \(1200\) must be before "to" \(1200\)/);
    region(feature("era", { from: 1.5, eraOf: "base" }));
    expect(loadContent(paths).errors.join("\n")).toMatch(/era\.json.*from/);
    region(feature("era", { from: 1200, eraOf: "base" }));

    slots({ start: 1500, end: 1000, year: 1100 });
    expect(loadContent(paths).errors.join("\n")).toMatch(/timeline's start \(1500\) must be before its end/);
    slots({ start: 1000, end: 1500 });
    expect(loadContent(paths).errors.join("\n")).toMatch(/timeline.*year/);
  });
});
