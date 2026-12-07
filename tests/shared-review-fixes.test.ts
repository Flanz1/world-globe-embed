/** Medium and Low review findings in src/shared/: parsers, categories, trash, health gaps, geometry and paint helpers. */
import { describe, expect, it } from "vitest";
import { checkChange, type Actor } from "../src/shared/access.ts";
import { dayGroup } from "../src/shared/activity.ts";
import { regionBorders } from "../src/shared/borders.ts";
import { assignRegions, checkCategories, moveCategory, type CategoriesFile } from "../src/shared/categories.ts";
import { decodeCoast, encodeCoast } from "../src/shared/coast.ts";
import { contrastRatio, parseColour } from "../src/shared/embed-theme.ts";
import { parseFacts } from "../src/shared/facts.ts";
import { flatTiles } from "../src/shared/flat-tiles.ts";
import { checkGeometry, type Ring } from "../src/shared/geo.ts";
import { timeSlices } from "../src/shared/health-gaps.ts";
import type { HistoryEntry } from "../src/shared/history.ts";
import { placePart } from "../src/shared/label-place.ts";
import { waitingFrom } from "../src/shared/live.ts";
import { ringSphereFraction } from "../src/shared/measure.ts";
import { inkFor } from "../src/shared/pin-icons.ts";
import { parsePinsFile, selectionIds } from "../src/shared/pins.ts";
import { contestedCells } from "../src/shared/region-paint.ts";
import { parseRoutesFile } from "../src/shared/routes.ts";
import { trashItems } from "../src/shared/trash.ts";
import { brokenEmbeds, parseUsage, type UsageFile } from "../src/shared/usage.ts";

describe("parsers", () => {
  it("parseColour rejects rgb() with no digits instead of returning #NaNNaNNaN", () => {
    expect(parseColour("rgb(.,.,.)")).toBeUndefined();
    expect(parseColour("rgb(1.2.3, 0, 0)")).toBeUndefined();
    expect(parseColour("rgb(255, 128.5, .5)")).toBe("#ff8101");
    expect(parseColour("rgba(0, 0, 0, 0.5)")).toBe("#000000");
  });

  it("route, pin and fact ids must be strings (a missing id isn't the id \"undefined\")", () => {
    const line = [
      [0, 0],
      [1, 1],
    ];
    expect(parseRoutesFile({ routes: [{ kind: "road", name: "A", lines: [line] }] })?.routes).toEqual([]);
    expect(parsePinsFile({ pins: [{ kind: "city", name: "A", at: [0, 0] }, { id: 12, kind: "city", name: "B", at: [0, 0] }] })?.pins).toEqual([]);
    const facts = parseFacts({ v: 1, t: 0, p: [{ a: 0.5, n: [0] }], r: [{ name: "No id" }], i: [] }, 1);
    expect(facts?.p[0].n).toBeUndefined();
  });

  it("selectionIds trims and lowercases like parsePinsParam", () => {
    expect(selectionIds(" Region:Holy-Sites , City")).toEqual(["holy-sites", "city"]);
  });

  it("parseUsage drops embed fields of the wrong type, so indexing never throws", () => {
    const f = parseUsage({
      version: 1,
      generated: "2026-12-01T00:00:00Z",
      notes: [{ path: "a.md", url: "u", embeds: [{ slot: "s", url: "x", pins: [1, "city"], regions: "nope", region: 5, view: "3d", params: { a: "1", b: 2 }, legacy: "yes" }] }],
    });
    expect(f?.notes[0].embeds).toEqual([{ slot: "s", url: "x", pins: ["city"], params: { a: "1" } }]);
  });

  it("brokenEmbeds: a region:<id> pin name is a map only, never excused by a pin kind of that name", () => {
    const usage: UsageFile = { version: 1, generated: "", site: "", scanned: 1, notes: [{ path: "a.md", title: "A", url: "u", embeds: [{ slot: "s", url: "x", pins: ["region:city", "town"] }] }] };
    const broken = brokenEmbeds(usage, { slots: new Set(["s"]), regions: new Set(), pinKinds: new Set(["city", "town"]) });
    expect(broken.map((b) => b.id)).toEqual(["city"]);
  });

  it("decodeCoast refuses a point count the file can't hold instead of allocating it", () => {
    const bytes = encodeCoast(4, 4, [{ xy: Int32Array.from([1, 1, 2, 2, 3, 3]), closed: false }]);
    // Point count varint (first byte after the 16-byte header) set to 2^20: refused up front, before any allocation or reading.
    const bad = new Uint8Array([...bytes.slice(0, 16), 0x80, 0x80, 0x40, ...bytes.slice(17)]);
    expect(() => decodeCoast(bad)).toThrow(/more points than it holds/);
    expect(decodeCoast(bytes)?.lines[0].pts.length).toBe(6);
  });
});

describe("access.json changes", () => {
  const admin: Actor = { id: 5010, login: "admin-al", owner: false, permissions: new Set(["users", "regions"]) };
  const after = JSON.stringify({ users: [{ id: 5010, login: "admin-al", permissions: ["users", "regions"] }] });
  it("refuses (doesn't throw) when the stored file is damaged", () => {
    for (const before of ['{"users": 3}', '{"users":[{"id":5010,"login":"admin-al","permissions":["nope"]}]}', "null", "{oops"])
      expect(checkChange({ path: "content/access.json", before, after }, admin, 1)).toMatch(/damaged/);
  });
});

describe("categories", () => {
  const file = (): CategoriesFile => ({
    categories: [
      { id: "a", name: "Nations", regions: [] },
      { id: "b", name: "Old", regions: [] },
      { id: "c", name: "Nations", regions: [], parent: "b" },
      { id: "d", name: "Faiths", regions: ["x", "y"], pinned: ["y"] },
    ],
  });

  it("moveCategory renames a folder whose name is already taken where it lands", () => {
    const moved = moveCategory(file(), "c", null);
    expect(moved.categories.find((k) => k.id === "c")?.name).toBe("Nations (2)");
    expect(checkCategories(moved)).toEqual([]);
  });

  it("assignRegions keeps the pins of regions already in the target folder", () => {
    const out = assignRegions(file(), ["y", "z"], "d");
    const d = out.categories.find((k) => k.id === "d")!;
    expect(d.regions).toEqual(["x", "y", "z"]);
    expect(d.pinned).toEqual(["y"]);
  });

  it("checkCategories reports a map listed twice in one folder and non-string ids", () => {
    expect(checkCategories({ categories: [{ id: "a", name: "A", regions: ["x", "x"] }] })).toEqual([expect.stringMatching(/"x" is listed twice/)]);
    expect(checkCategories({ categories: [{ id: "a", name: "A", regions: [7] }] })).toEqual([expect.stringMatching(/isn't a map id/)]);
  });
});

describe("save log helpers", () => {
  const entry = (files: NonNullable<HistoryEntry["files"]>): HistoryEntry => ({ sha: "s1", parent: "s0", date: "2026-12-05T12:00:00Z", message: "m", author: { login: "ann" }, files }) as HistoryEntry;

  it("trashItems keeps a deleted region when the same save only modifies another region", () => {
    const e = entry([
      { path: "content/regions/gone.json", status: "removed" },
      { path: "content/regions/other.json", status: "modified" },
    ]);
    expect(trashItems([e], Date.parse("2026-12-05T13:00:00Z")).map((i) => i.id)).toEqual(["gone"]);
    // A rename still isn't a delete.
    const r = entry([
      { path: "content/regions/old.json", status: "removed" },
      { path: "content/regions/new.json", status: "added" },
    ]);
    expect(trashItems([r], Date.parse("2026-12-05T13:00:00Z"))).toEqual([]);
  });

  it("waitingFrom collects routes", () => {
    expect([...waitingFrom([entry([{ path: "content/routes/silk-road.json", status: "modified" }])]).routes]).toEqual(["silk-road"]);
  });

  it("dayGroup's yesterday starts at local midnight, also across a clock change", () => {
    // Berlin's clocks went forward on 29 March 2026, so that day was 23 hours long.
    const zone = process.env.TZ;
    process.env.TZ = "Europe/Berlin";
    try {
      const now = new Date(2026, 2, 30, 12, 0);
      const yMidnight = new Date(2026, 2, 29, 0, 0);
      expect(dayGroup(new Date(yMidnight.getTime() + 60_000).toISOString(), now)).toBe("Yesterday");
      expect(dayGroup(new Date(yMidnight.getTime() - 60_000).toISOString(), now)).toBe("Earlier");
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});

describe("health gaps over time", () => {
  const g = { type: "Polygon" as const, coordinates: [] };
  it("compares only regions that exist together, and one era of a group at a time", () => {
    const slices = timeSlices([
      { id: "a", geometry: g, era: "a", to: 1500 },
      { id: "a-1500", geometry: g, era: "a", from: 1500 },
      { id: "b", geometry: g, era: "b" },
      { id: "c", geometry: g, era: "c", from: 1600 },
    ]);
    expect(slices.map((s) => s.map((r) => r.id))).toEqual([
      ["a", "b"],
      ["a-1500", "b"],
      ["a-1500", "b", "c"],
    ]);
    expect(timeSlices([{ id: "x", geometry: g, era: "x" }, { id: "y", geometry: g, era: "y" }])).toHaveLength(1);
  });
});

describe("geometry", () => {
  it("checkGeometry refuses a 3-corner hole with no area", () => {
    const outer: Ring = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
    const hole: Ring = [[2, 2], [4, 4], [6, 6], [2, 2]];
    expect(checkGeometry({ type: "Polygon", coordinates: [outer, hole] })).toEqual([expect.stringMatching(/hole 1 has no area/)]);
  });

  it("ringSphereFraction stays in range for a ring that winds round more than once", () => {
    // The equator three times over: its signed area is 6π, more than the whole sphere.
    const once: [number, number][] = [[0, 0], [90, 0], [180, 0], [-90, 0]];
    expect(ringSphereFraction([...once, ...once, ...once])).toBeCloseTo(0.5, 9);
  });

  it("regionBorders' quick check finds a shared point that posKey matches across a rounding boundary", () => {
    // Two polygons sharing one edge, its ends given as 0.000050001 and 0.0000499996: the same posKey (50 at 1e-6),
    // but on either side of a 1e-4 rounding boundary. No other position is shared.
    const p = 0.000050001;
    const q = 0.0000499996;
    const a: Ring = [[p, 0], [p, 1], [-1, 0.5], [p, 0]];
    const b: Ring = [[q, 1], [q, 0], [1, 0.5], [q, 1]];
    const out = regionBorders([[a], [b]], () => 0);
    expect(out.hide.map((poly) => poly.map((s) => [...s]))).toEqual([[[0]], [[0]]]);
  });

  it("placePart stays quick on a very thin part", () => {
    const t = performance.now();
    const p = placePart([[[0, 0], [100, 0], [100, 0.0001], [0, 0.0001]]]);
    expect(performance.now() - t).toBeLessThan(2000);
    expect(p).not.toBeNull();
  });
});

describe("paint helpers", () => {
  it("contestedCells stays bounded when many parts of one colour all overlap", () => {
    const n = 40;
    const overlaps = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => j).filter((j) => j !== i));
    const t = performance.now();
    contestedCells(Array<string>(n).fill("#ff0000"), overlaps);
    expect(performance.now() - t).toBeLessThan(5000);
    // A small mixed set still gets every cell.
    expect(contestedCells(["#f00", "#0f0", "#00f"], [[1, 2], [0, 2], [0, 1]]).map((c) => c.parts)).toEqual([[0, 1], [0, 1, 2], [0, 2], [1, 2]]);
  });

  it("inkFor picks the ink with the higher contrast", () => {
    for (const bg of ["#808080", "#767676", "#9e9e9e", "#3366cc", "#ffcc00"]) {
      const ink = inkFor(bg);
      const other = ink === "#ffffff" ? "#1b1812" : "#ffffff";
      expect(contrastRatio(bg, ink)).toBeGreaterThanOrEqual(contrastRatio(bg, other));
    }
  });
});

describe("flat tiles", () => {
  it("disposes a tile that arrives after its owner is gone", async () => {
    let alive = true;
    const disposed: object[] = [];
    const img = {} as ImageBitmap;
    const level = { w: 16384, h: 8192, size: 512, cols: 32, rows: 16, url: "t" };
    const tiles = flatTiles<ImageBitmap>({
      levels: [level],
      load: () => Promise.resolve(img),
      want: () => level,
      stateEl: { dataset: {} } as HTMLElement,
      repaint: () => {},
      alive: () => alive,
      dispose: (i) => disposed.push(i),
    });
    tiles.update({ cx: 0, cy: 0, k: 10 }, 1, () => ({ w: 100, h: 100 }));
    alive = false;
    await Promise.resolve();
    await Promise.resolve();
    expect(disposed.length).toBeGreaterThan(0);
    expect(disposed.every((d) => d === img)).toBe(true);
  });
});
