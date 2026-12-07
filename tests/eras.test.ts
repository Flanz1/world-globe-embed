import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkEras, eraAt, eraCopy, eraEnds, eraGroup, eraId, groupEnds, type EraInfo } from "../src/shared/eras.ts";
import { dateOf } from "../src/shared/timeline.ts";
import { generateRegionFiles, regionIndex } from "../scripts/lib/pages.ts";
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
  it("resolves a region id at a date to the map of that date: the latest that has started", () => {
    const g = eraGroup(all, ids, "kingdom-1500");
    expect(eraAt(g, 1000)).toBe("kingdom");
    expect(eraAt(g, 1299)).toBe("kingdom");
    expect(eraAt(g, 1300)).toBe("kingdom-1300");
    expect(eraAt(g, 1499)).toBe("kingdom-1300");
    expect(eraAt(g, 99999)).toBe("kingdom-1500");
    expect(eraAt(g, 999)).toBeNull();
  });
  it("needs no end dates: each map shows until the next one starts", () => {
    const g = [{ id: "a", from: 0 }, { id: "b", from: 10 }, { id: "c", from: dateOf(10, 3, 14) }];
    expect(eraAt(g, 9)).toBe("a");
    expect(eraAt(g, 10)).toBe("b");
    expect(eraAt(g, dateOf(10, 3, 13))).toBe("b");
    expect(eraAt(g, dateOf(10, 3, 14))).toBe("c");
    expect(eraAt(g, 20)).toBe("c");
    expect(eraAt([{ id: "base" }, { id: "later", from: 5 }], -1000)).toBe("base");
    // A map that ended (its own "to") is still the one of that date: its dates hide it, an earlier map doesn't come back.
    expect(eraAt([{ id: "a", from: 0, to: 100 }, { id: "b", from: 10, to: 20 }], 50)).toBe("b");
  });
  it("ends each map where the next starts (or at its own end, when that comes first)", () => {
    const ends = eraEnds([{ id: "c", from: 20, to: 30 }, { id: "a" }, { id: "b", from: 10, to: 15 }, { id: "b2", from: 15, to: 99 }]);
    expect([...ends]).toEqual([["a", 10], ["b", 15], ["b2", 20], ["c", 30]]);
    expect(eraEnds([{ id: "only", from: 5 }]).get("only")).toBeUndefined();
    // Two maps of one date: the later id is the one shown, the other never is.
    expect([...eraEnds([{ id: "x", from: 5 }, { id: "y", from: 5 }])]).toEqual([["x", 5], ["y", undefined]]);
  });
  it("works the ends out for the build: the embed's files say when a map stops, the content files don't", () => {
    const regions = new Map([
      ["kingdom", feature("kingdom", { from: 1000 })],
      ["kingdom-1300", feature("kingdom-1300", { from: 1300, eraOf: "kingdom" })],
      ["kingdom-1500", feature("kingdom-1500", { from: 1500, to: 1600, eraOf: "kingdom" })],
      ["elsewhere", feature("elsewhere", { slot: "t", from: 1100, eraOf: "kingdom" })],
      ["other", feature("other", { from: 1000 })],
    ]);
    expect([...groupEnds(regions)].sort()).toEqual([["kingdom", 1300], ["kingdom-1300", 1500]]);
    const content = { slots: { slots: { s: { map: "m" } } }, regions } as never;
    const index = regionIndex(content, "s");
    expect(index.kingdom).toMatchObject({ f: 1000, t: 1300 });
    expect(index["kingdom-1300"]).toMatchObject({ f: 1300, t: 1500, e: "kingdom" });
    expect(index["kingdom-1500"]).toMatchObject({ f: 1500, t: 1600, e: "kingdom" });
    expect(index.other.t).toBeUndefined();
    const files = new Map(generateRegionFiles(content).map((f) => [f.path, JSON.parse(f.json) as { from?: number; to?: number }]));
    expect(files.get("regions/kingdom.json")).toMatchObject({ from: 1000, to: 1300 });
    expect(files.get("regions/kingdom-1500.json")).toMatchObject({ from: 1500, to: 1600 });
    expect(files.get("regions/other.json")!.to).toBeUndefined();
  });
});

describe("Add this map at another date", () => {
  const cur = feature("duchy", { from: 1000, to: 1400, createdBy: { id: 1, login: "ann" }, created: "2026-01-01T00:00:00Z", linked: ["x"] });
  it("makes a copy tied to the date and changes nothing else", () => {
    const before = structuredClone(cur);
    const r = eraCopy(cur, [], 23123, "duchy-23123", new Set(["duchy"]));
    if (typeof r === "string") throw new Error(r);
    expect(r.id).toBe("duchy-23123");
    expect(r.properties).toMatchObject({ from: 23123, eraOf: "duchy" });
    // The original ended before the copy's date: the copy doesn't inherit an end that is already past.
    expect(r.properties.to).toBeUndefined();
    expect(r.properties.createdBy).toBeUndefined();
    expect(r.properties.created).toBeUndefined();
    expect(r.properties.linked).toBeUndefined();
    expect(r.geometry).toEqual(cur.geometry);
    expect(cur).toEqual(before);
  });
  it("keeps the original's end when it lies after the copy's date", () => {
    const r = eraCopy(cur, [], 1250, "duchy-1250", new Set());
    if (typeof r === "string") throw new Error(r);
    expect(r.properties).toMatchObject({ from: 1250, to: 1400 });
  });
  it("takes any date: before, between or after the group's maps, with a month and day, from any map of the group", () => {
    const group = [{ id: "duchy", from: 1000 }, { id: "duchy-1400", from: 1400 }, { id: "duchy-1600", from: 1600 }];
    const last = feature("duchy-1600", { from: 1600, eraOf: "duchy" });
    for (const [year, id] of [[500, "duchy-500"], [1200, "duchy-1200"], [2000, "duchy-2000"], [dateOf(1400, 3, 14), "duchy-1400-3-14"]] as const) {
      const r = eraCopy(last, group, year, id, new Set());
      if (typeof r === "string") throw new Error(r);
      expect(r.properties).toMatchObject({ from: year, eraOf: "duchy" });
      expect(r.properties.to).toBeUndefined();
    }
    const undated = eraCopy(feature("realm"), [], 1200, "realm-1200", new Set());
    if (typeof undated === "string") throw new Error(undated);
    expect(undated.properties).toMatchObject({ from: 1200, eraOf: "realm" });
  });
  it("refuses a date a map of the group already has (before saying its default id is taken), a bad date or id, or a taken id", () => {
    expect(eraCopy(cur, [], 1000, "x", new Set())).toMatch(/"duchy" is already the map of that date/);
    expect(eraCopy(cur, [{ id: "duchy", from: 1000 }, { id: "duchy-1400", from: 1400 }], 1400, "duchy-1400", new Set(["duchy-1400"]))).toMatch(/"duchy-1400" is already the map of that date/);
    expect(eraCopy(cur, [], 1.5, "x", new Set())).toBeTypeOf("object");
    expect(eraCopy(cur, [], 1.00001, "x", new Set())).toMatch(/Enter a date/);
    expect(eraCopy(cur, [], Number.NaN, "x", new Set())).toMatch(/Enter a date/);
    expect(eraCopy(cur, [], 1200, "Bad Id", new Set())).toMatch(/lowercase/);
    expect(eraCopy(cur, [], 1200, "taken", new Set(["taken"]))).toMatch(/already/);
  });
  it("names the new map <base>-<date>", () => {
    expect(eraId("duchy", 1250)).toBe("duchy-1250");
    expect(eraId("duchy", dateOf(1250, 3, 14))).toBe("duchy-1250-3-14");
    expect(eraId("duchy", -40)).toBe("duchy-minus-40");
    expect(eraId("duchy", dateOf(-40, 2))).toBe("duchy-minus-40-2");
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
    // A timeline from when it was a year slider (start, end) still loads.
    slots({ start: 1000, end: 1500, year: 1100, label: "AR" });
    region(feature("base", { from: 1000 }));
    region(feature("era", { from: 1200.0314, eraOf: "base" }));
    expect(loadContent(paths).errors).toEqual([]);
    slots({ year: 1200.0314, label: "AR", months: [{ name: "Thaw", days: 30 }, { name: "Midsummer" }], formats: { day: "{d} of {month}, {y}" }, dates: [{ at: 1000, name: "The Founding" }, { at: 1200.0314 }] });
    expect(loadContent(paths).errors).toEqual([]);

    region(feature("era", { from: 1200, to: 1200, eraOf: "base" }));
    expect(loadContent(paths).errors.join("\n")).toMatch(/era\.json: "from" \(1200\) must be before "to" \(1200\)/);
    region(feature("era", { from: 1.00001, eraOf: "base" }));
    expect(loadContent(paths).errors.join("\n")).toMatch(/era\.json: "from" must be a date/);
    region(feature("era", { from: 1200, eraOf: "base" }));

    slots({ year: 1100, dates: [{ at: 1000 }, { at: 1000, name: "Again" }] });
    expect(loadContent(paths).errors.join("\n")).toMatch(/timeline has the date 1000 twice/);
    slots({ year: 1100.5 + 0.00001 });
    expect(loadContent(paths).errors.join("\n")).toMatch(/timeline's year \(the date embeds open at\) must be a date/);
    slots({ dates: [{ at: 1000 }] });
    expect(loadContent(paths).errors.join("\n")).toMatch(/timeline.*year/);
  });
});
