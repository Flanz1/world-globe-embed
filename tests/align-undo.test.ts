// `npm run align -- undo` and the items created or saved since the re-upload it undoes. No images: undo and apply only read the metadata.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../scripts/lib/align-cli.ts";
import { contentPaths } from "../scripts/lib/paths.ts";
import { mapPosition } from "../src/shared/align.ts";
import { serialize } from "../src/shared/json.ts";
import type { MapAlignment, MapMeta, Placement } from "../src/shared/types.ts";
import { tempDir } from "./temp.ts";

/** Where the re-upload put the old image: the content on disk is already moved with it. */
const UPLOAD: Placement = { u0: 0, su: 0.8, v0: 0, sv: 1 };
const UPLOADED = "2026-02-01T00:00:00.000Z";
const BEFORE = "2026-01-15T10:00:00Z";
const SINCE = "2026-02-01T00:05:00Z";
type At = [number, number];
const OLD: At = [-100, 10];
const MOVED = mapPosition(UPLOAD, OLD) as At;

type Dates = { created?: string; updated?: string };
const region = (id: string, [lon, lat]: At, dates: Dates = {}) => ({
  type: "Feature",
  id,
  properties: { name: id, slot: "atlas", map: "world", ...dates },
  geometry: { type: "Polygon", coordinates: [[[lon, lat], [lon + 16, lat], [lon + 16, lat + 20], [lon, lat]]] },
});
const pin = (id: string, at: At, dates: Dates = {}, map = "world") => ({ type: "Feature", id, properties: { slot: "atlas", map, name: id, kind: "temple", ...dates }, geometry: { type: "Point", coordinates: at } });
const route = (id: string, [lon, lat]: At, dates: Dates = {}) => ({ type: "Feature", id, properties: { slot: "atlas", map: "world", name: id, kind: "road", ...dates }, geometry: { type: "LineString", coordinates: [[lon, lat], [lon + 8, lat + 8]] } });

type Items = { regions?: { id: string }[]; pins?: { id: string }[]; routes?: { id: string }[] };

function project(items: Items, lon = 0) {
  const paths = contentPaths(tempDir("wge-u-"));
  const upload: MapAlignment = { from: "a".repeat(12), to: "b".repeat(12), date: UPLOADED, by: "t", placement: UPLOAD, source: "auto", score: 0.9, moved: { regions: 1, pins: 1, routes: 1, slots: 1 }, flagged: [] };
  const dirs = { regions: paths.regionsDir, pins: paths.pinsDir, routes: paths.routesDir! };
  for (const d of [paths.mapsDir, ...Object.values(dirs)]) mkdirSync(d, { recursive: true });
  for (const [kind, list] of Object.entries(items)) for (const f of list) writeFileSync(path.join(dirs[kind as keyof Items], `${f.id}.json`), serialize(f));
  const metaFile = path.join(paths.mapsDir, "world.json");
  writeFileSync(metaFile, JSON.stringify({ id: "world", hash: "b".repeat(12), width: 2000, height: 1000, alignments: [upload] }));
  writeFileSync(paths.slotsFile, JSON.stringify({ slots: { atlas: { map: "world", lat: 20, lon } } }, null, 2) + "\n");
  const out: string[] = [];
  const io = { log: (s: string) => out.push(s), error: (s: string) => out.push(`error: ${s}`) };
  return {
    text: (kind: keyof Items, id: string) => readFileSync(path.join(dirs[kind], `${id}.json`), "utf8"),
    slots: () => readFileSync(paths.slotsFile, "utf8"),
    history: () => (JSON.parse(readFileSync(metaFile, "utf8")) as MapMeta).alignments!,
    /** Runs the command; its exit code and what it printed. */
    align: async (...argv: string[]) => {
      out.length = 0;
      const code = await run(argv, paths, io);
      return { code, printed: out.join("\n") };
    },
  };
}

/** The items printed under the line that matches `title`. */
const listed = (printed: string, title: RegExp): string[] => {
  const lines = printed.split("\n");
  const at = lines.findIndex((l) => title.test(l));
  if (at < 0) return [];
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((l) => !l.startsWith("    - "));
  return rest.slice(0, end < 0 ? undefined : end).map((l) => l.slice(6));
};
const NOT_MOVED = /not moved: created after/;
const CHECK = /moved but saved after/;

describe("undo", () => {
  it("right after an upload takes everything back exactly, with or without dates", async () => {
    const dates = { created: BEFORE, updated: BEFORE };
    const p = project({ regions: [region("dated", MOVED, dates), region("undated", MOVED)], pins: [pin("tower", MOVED, dates)], routes: [route("road", MOVED)] }, -24);
    const { code, printed } = await p.align("undo", "world");
    expect(code).toBe(0);
    expect(JSON.parse(p.text("regions", "dated"))).toEqual({ ...region("dated", OLD, dates), geometry: { type: "Polygon", coordinates: [[[-100, 10], [-80, 10], [-80, 30], [-100, 10]]] } });
    expect(p.text("pins", "tower")).toBe(serialize(pin("tower", OLD, dates)));
    expect(JSON.parse(p.text("routes", "road"))).toEqual({ ...route("road", OLD), geometry: { type: "LineString", coordinates: [[-100, 10], [-90, 18]] } });
    expect(p.history()[0]).toMatchObject({ source: "manual", moved: { regions: 2, pins: 1, routes: 1, slots: 1 } });
    expect(printed).not.toMatch(NOT_MOVED);
    expect(printed).not.toMatch(CHECK);
  });

  it("leaves items created since where they are, and lists them and the ones saved since", async () => {
    const p = project({
      regions: [region("old", MOVED, { created: BEFORE }), region("new", [30, 10], { created: SINCE, updated: SINCE }), region("redrawn", MOVED, { created: BEFORE, updated: SINCE })],
      pins: [pin("new-pin", [30, 10], { created: SINCE }), pin("elsewhere", [30, 10], { created: SINCE }, "other")],
      routes: [route("new-route", [30, 10], { created: SINCE }), route("saved-route", MOVED, { updated: SINCE })],
    });
    const before = { region: p.text("regions", "new"), pin: p.text("pins", "new-pin"), route: p.text("routes", "new-route"), old: p.text("regions", "old") };
    const dry = await p.align("undo", "world", "--dry-run");
    expect(p.text("regions", "old")).toBe(before.old);
    const real = await p.align("undo", "world");
    for (const { code, printed } of [dry, real]) {
      expect(code).toBe(0);
      expect(listed(printed, NOT_MOVED)).toEqual(["region:new", "pin:new-pin", "route:new-route"]);
      expect(listed(printed, CHECK)).toEqual(["region:redrawn", "route:saved-route"]);
    }
    expect(p.text("regions", "new")).toBe(before.region);
    expect(p.text("pins", "new-pin")).toBe(before.pin);
    expect(p.text("routes", "new-route")).toBe(before.route);
    expect((JSON.parse(p.text("regions", "old")) as ReturnType<typeof region>).geometry.coordinates[0][0]).toEqual(OLD);
    expect((JSON.parse(p.text("regions", "redrawn")) as ReturnType<typeof region>).geometry.coordinates[0][0]).toEqual(OLD);
    expect(p.history()[0].moved).toEqual({ regions: 2, pins: 0, routes: 1, slots: 1 });
  });

  it("keeps leaving them alone in a better placement applied after it, and in the undo of that one", async () => {
    const p = project({ regions: [region("old", MOVED)], pins: [pin("new-pin", [30, 10], { created: SINCE })] });
    const drawn = p.text("pins", "new-pin");
    const first = p.text("regions", "old");
    await p.align("undo", "world");
    const undone = p.text("regions", "old");
    const applied = await p.align("apply", "world", "--placement", "0.1,0.8,0,1");
    expect(listed(applied.printed, NOT_MOVED)).toEqual(["pin:new-pin"]);
    expect(p.text("regions", "old")).not.toBe(undone);
    expect(p.text("pins", "new-pin")).toBe(drawn);
    const again = await p.align("undo", "world");
    expect(listed(again.printed, NOT_MOVED)).toEqual(["pin:new-pin"]);
    expect(p.text("regions", "old")).toBe(undone);
    await p.align("apply", "world", "--placement", "0,0.8,0,1");
    expect(p.text("regions", "old")).toBe(first);
    expect(p.text("pins", "new-pin")).toBe(drawn);
  });

  it("apply on its own still moves everything on the map", async () => {
    const p = project({ pins: [pin("new-pin", [30, 10], { created: SINCE }), pin("elsewhere", [30, 10], {}, "other")] });
    const other = p.text("pins", "elsewhere");
    const { printed } = await p.align("apply", "world", "--placement", "0,0.8,0,1");
    expect(printed).not.toMatch(NOT_MOVED);
    expect(p.text("pins", "new-pin")).toBe(serialize(pin("new-pin", mapPosition(UPLOAD, [30, 10]) as At, { created: SINCE })));
    expect(p.text("pins", "elsewhere")).toBe(other);
  });

  it("undoes the newer of two placements by its own date", async () => {
    const p = project({ pins: [pin("tower", MOVED, { created: SINCE })] });
    await p.align("apply", "world", "--placement", "0.1,0.8,0,1");
    const { printed } = await p.align("undo", "world");
    // The tower was there when the newest placement moved it, so it goes back with it.
    expect(printed).not.toMatch(NOT_MOVED);
    expect(p.text("pins", "tower")).toBe(serialize(pin("tower", MOVED, { created: SINCE })));
  });
});
