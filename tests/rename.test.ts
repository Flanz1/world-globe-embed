import { describe, expect, it } from "vitest";
import { renameInCategories, renameInPin, renameInRegion, renameInRoute, newIdProblem } from "../src/shared/rename.ts";
import type { RouteFeature } from "../src/shared/routes.ts";
import type { PinFeature } from "../src/shared/pins.ts";
import { REGION_ID, type RegionFeature } from "../src/shared/region.ts";

const feat = (props: object): RegionFeature => ({ type: "Feature", id: "x", properties: { slot: "s", map: "m", color: "#fff", ...props }, geometry: { type: "Polygon", coordinates: [] } } as unknown as RegionFeature);

describe("renameInRegion", () => {
  it("swaps linked and underlay ids and keeps the rest", () => {
    const f = feat({ linked: ["a", "old"], under: [{ id: "old", label: "L", on: true }, { id: "b" }] });
    const r = renameInRegion(f, "old", "new")!;
    expect(r.properties.linked).toEqual(["a", "new"]);
    expect(r.properties.under).toEqual([{ id: "new", label: "L", on: true }, { id: "b" }]);
    expect(f.properties.linked).toEqual(["a", "old"]);
  });
  it("returns null when nothing refers to the id", () => {
    expect(renameInRegion(feat({ linked: ["a"] }), "old", "new")).toBeNull();
    expect(renameInRegion(feat({}), "old", "new")).toBeNull();
  });
});

describe("renameInPin", () => {
  const pin = (props: object): PinFeature => ({ type: "Feature", id: "p", properties: { slot: "s", map: "m", name: "P", kind: "city", ...props }, geometry: { type: "Point", coordinates: [0, 0] } }) as PinFeature;
  it("moves a pin of the renamed map to the new id and leaves the original alone", () => {
    const f = pin({ region: "old" });
    expect(renameInPin(f, "old", "new")?.properties.region).toBe("new");
    expect(f.properties.region).toBe("old");
  });
  it("returns null for pins of other maps", () => {
    expect(renameInPin(pin({ region: "other" }), "old", "new")).toBeNull();
  });
});

describe("renameInCategories", () => {
  it("swaps in lists and pinned lists", () => {
    const c = { categories: [{ id: "k", name: "K", regions: ["a", "old"], pinned: ["old"] }, { id: "j", name: "J", regions: ["b"] }] };
    const r = renameInCategories(c, "old", "new")!;
    expect(r.categories[0].regions).toEqual(["a", "new"]);
    expect(r.categories[0].pinned).toEqual(["new"]);
    expect(renameInCategories(c, "zzz", "new")).toBeNull();
  });
});

describe("newIdProblem", () => {
  const taken = new Set(["a", "old"]);
  it("flags empty, unchanged, invalid and taken ids", () => {
    expect(newIdProblem("", "old", taken, REGION_ID)).toBeTruthy();
    expect(newIdProblem("old", "old", taken, REGION_ID)).toBeTruthy();
    expect(newIdProblem("Bad Id", "old", taken, REGION_ID)).toBeTruthy();
    expect(newIdProblem("a", "old", taken, REGION_ID)).toMatch(/taken/);
    expect(newIdProblem("fresh-id", "old", taken, REGION_ID)).toBeNull();
  });
});

describe("renameInRoute", () => {
  const route = (region: string): RouteFeature => ({ type: "Feature", id: "r", properties: { slot: "s", map: "m", name: "R", kind: "road", region }, geometry: { type: "LineString", coordinates: [[0, 0], [1, 1]] } });
  it("moves a route of the renamed map to the new id, and leaves other maps' routes alone", () => {
    const f = route("old");
    expect(renameInRoute(f, "old", "new")!.properties.region).toBe("new");
    expect(f.properties.region).toBe("old");
    expect(renameInRoute(route("other"), "old", "new")).toBeNull();
  });
});
