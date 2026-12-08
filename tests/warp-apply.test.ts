import { afterAll, describe, expect, it } from "vitest";
import { fitWarp, type WarpFit } from "../src/shared/warp.ts";
import type { RegionFeature } from "../src/shared/region.ts";
import type { PinFeature } from "../src/shared/pins.ts";
import type { RouteFeature } from "../src/shared/routes.ts";
import type { Item } from "../src/admin/warp.ts";

/**
 * The Warp dialog's Apply step (src/admin/warp-apply.ts): the pure parts that decide what each save writes. The admin
 * modules it imports touch `window`, `location` and `document` when loaded, so bare ones are put in place first
 * (as in tool-saves.test.ts).
 */
const g = globalThis as Record<string, unknown>;
const saved = { window: g.window, location: g.location, document: g.document };
g.window = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
g.location = { href: "http://localhost/admin/", pathname: "/admin/", search: "", hash: "" };
g.document = { querySelector: () => null, addEventListener: () => {}, removeEventListener: () => {} };
afterAll(() => Object.assign(g, saved));

const { commitMessage, dryRun, heldText, rewrite } = await import("../src/admin/warp-apply.ts");
const { setMe } = await import("../src/admin/session.ts");
setMe({ id: 7, login: "ann", owner: false, permissions: ["maps", "editOthers"] } as unknown as Parameters<typeof setMe>[0]);

/** Moves everything 10° east: an exact straight fit from three pairs. */
function east10(): WarpFit {
  const r = fitWarp(
    [
      { from: [0, 0], to: [10, 0] },
      { from: [20, 0], to: [30, 0] },
      { from: [0, 20], to: [10, 20] },
    ],
    { straight: true },
  );
  if (!r.ok) throw new Error(r.why);
  return r.fit;
}

const item = (kind: Item["kind"], id: string, extra: Partial<Item> = {}): Item => ({ kind, id, path: `content/${kind}s/${id}.json`, name: id, why: "", on: true, color: "#c33", ...extra });

const square: [number, number][][] = [
  [
    [0, 0],
    [4, 0],
    [4, 4],
    [0, 4],
    [0, 0],
  ],
];

const region = (map: string): RegionFeature => ({ type: "Feature", id: "r1", properties: { slot: "inara", map, color: "#c0392b", name: "Realm" }, geometry: { type: "Polygon", coordinates: square } }) as RegionFeature;
const pin = (map: string): PinFeature => ({ type: "Feature", id: "p1", properties: { slot: "inara", map, name: "Town" }, geometry: { type: "Point", coordinates: [1.23456789, 2] } }) as unknown as PinFeature;
const route = (map: string): RouteFeature =>
  ({ type: "Feature", id: "t1", properties: { slot: "inara", map, name: "Road" }, geometry: { type: "LineString", coordinates: [[0, 0], [5, 5]] } }) as unknown as RouteFeature;

describe("heldText", () => {
  it("names the pins, and the routes only when there are some", () => {
    expect(heldText([])).toBe("0 pins");
    expect(heldText([item("pin", "a"), item("region", "r")])).toBe("1 pin");
    expect(heldText([item("pin", "a"), item("pin", "b"), item("route", "t")])).toBe("2 pins and 1 route");
  });
});

describe("commitMessage", () => {
  const batch = [item("region", "r1"), item("region", "r2"), item("pin", "p1")];
  it("says what moves, from where onto where, and how many pairs", () => {
    expect(commitMessage(batch, "old", "new", 5, 0, 1)).toBe('Warp 2 maps and 1 pin from base map "old" onto "new" (5 point pairs)');
  });
  it("numbers the parts of a warp saved in several saves", () => {
    expect(commitMessage(batch, "old", "new", 5, 1, 3)).toBe('Warp 2 maps and 1 pin from base map "old" onto "new" (5 point pairs, part 2 of 3)');
  });
});

describe("rewrite", () => {
  const f = east10();

  it("moves a region onto the new map and stamps who saved it", () => {
    const r = rewrite(item("region", "r1"), JSON.stringify(region("old")), f, "old", "new");
    expect(r && "content" in r).toBe(true);
    const next = JSON.parse((r as { content: string }).content) as RegionFeature;
    expect(next.properties.map).toBe("new");
    expect(next.properties.name).toBe("Realm");
    expect(next.properties.updatedBy).toEqual({ id: 7, login: "ann" });
    expect(next.properties.updated).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    const ring = (next.geometry as { coordinates: number[][][] }).coordinates[0];
    for (const [lon] of ring) expect(lon).toBeGreaterThanOrEqual(10 - 1e-6);
    expect(Math.min(...ring.map((p) => p[0]))).toBeCloseTo(10, 6);
    expect(Math.max(...ring.map((p) => p[0]))).toBeCloseTo(14, 6);
  });

  it("does nothing for a file that is no longer on the From map (moved already)", () => {
    expect(rewrite(item("region", "r1"), JSON.stringify(region("new")), f, "old", "new")).toBeNull();
    expect(rewrite(item("pin", "p1"), JSON.stringify(pin("other")), f, "old", "new")).toBeNull();
    expect(rewrite(item("route", "t1"), JSON.stringify(route("other")), f, "old", "new")).toBeNull();
  });

  it("moves a pin, rounding its spot, as one compact line", () => {
    const r = rewrite(item("pin", "p1"), JSON.stringify(pin("old")), f, "old", "new") as { content: string };
    expect(r.content.endsWith("}\n")).toBe(true);
    const next = JSON.parse(r.content) as PinFeature;
    expect(next.properties.map).toBe("new");
    expect(next.properties.updatedBy).toEqual({ id: 7, login: "ann" });
    const [lon, lat] = next.geometry.coordinates;
    expect(lon).toBeCloseTo(11.23456789, 4);
    expect(lat).toBeCloseTo(2, 6);
    expect(String(lon).split(".")[1]?.length ?? 0).toBeLessThanOrEqual(6);
  });

  it("moves a route's sections", () => {
    const r = rewrite(item("route", "t1"), JSON.stringify(route("old")), f, "old", "new") as { content: string };
    const next = JSON.parse(r.content) as RouteFeature;
    expect(next.properties.map).toBe("new");
    const line = (next.geometry as { coordinates: number[][] }).coordinates;
    expect(line[0][0]).toBeCloseTo(10, 6);
    expect(line[line.length - 1][0]).toBeCloseTo(15, 6);
  });

  it("refuses a route whose warped shape is not a valid route", () => {
    const empty = { ...route("old"), geometry: { type: "MultiLineString", coordinates: [] } };
    expect(rewrite(item("route", "t1"), JSON.stringify(empty), f, "old", "new")).toEqual({ problem: expect.any(String) });
  });
});

describe("dryRun", () => {
  it("checks only the ticked regions", () => {
    const f = east10();
    const ok = item("region", "ok", { geometry: { type: "Polygon", coordinates: square } });
    const off = item("region", "off", { on: false, geometry: { type: "Polygon", coordinates: [[[0, 0]]] } });
    const p = item("pin", "p", { at: [0, 0] });
    expect(dryRun([ok, off, p], f)).toEqual([]);
  });
});
