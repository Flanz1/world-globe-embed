import { describe, expect, it } from "vitest";
import { MAX_VERTICES } from "../src/shared/geo.ts";
import { checkHealth, groupIssues, healthMarkdown, type HealthInput } from "../src/shared/health.ts";
import type { PinFeature } from "../src/shared/pins.ts";
import type { RegionFeature } from "../src/shared/region.ts";
import type { RouteFeature } from "../src/shared/routes.ts";

const square = (x: number, y: number, s = 10) => [[[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]]];
const region = (id: string, extra: Partial<RegionFeature["properties"]> = {}, x = 0): { id: string; feature: RegionFeature } => ({
  id,
  feature: { type: "Feature", id, properties: { slot: "inara", map: "m2", color: "#fff", ...extra }, geometry: { type: "Polygon", coordinates: square(x, 0) } } as RegionFeature,
});
const pin = (id: string, at: [number, number], extra: Partial<PinFeature["properties"]> = {}): { id: string; feature: PinFeature } => ({
  id,
  feature: { type: "Feature", id, properties: { slot: "inara", map: "m2", name: id, kind: "city", region: "a", ...extra }, geometry: { type: "Point", coordinates: at } },
});
type Base = Omit<HealthInput, "regions" | "pins"> & { regions: { id: string; feature: RegionFeature }[]; pins: { id: string; feature: PinFeature }[]; categories: { categories: { id: string; name: string; regions: string[] }[] } };
const base = (): Base => ({
  regions: [region("a"), region("b", {}, 20)],
  pins: [],
  categories: { categories: [{ id: "k", name: "K", regions: ["a", "b"] }] },
  slots: { slots: { inara: { map: "m2" } } },
});
const codes = (i: Base) => checkHealth(i).map((x) => `${x.code}:${x.subject.id}`);

describe("content health", () => {
  it("reports nothing for healthy content", () => {
    expect(checkHealth(base())).toEqual([]);
    expect(healthMarkdown([])).toContain("No problems");
  });
  it("handles an empty repository with no regions or pins", () => {
    const empty: Base = { regions: [], pins: [], categories: { categories: [] }, slots: { slots: {} } };
    expect(checkHealth(empty)).toEqual([]);
  });
  it("flags regions and pins drawn on a different map than the slot shows", () => {
    const i = base();
    i.regions.push(region("old", { map: "m1" }, 40));
    i.categories.categories[0].regions.push("old");
    i.pins.push(pin("p", [1, 1], { map: "m1" }));
    expect(codes(i)).toEqual(["older-map:old", "older-map:p"]);
  });
  it("a pin outside its map's outline is fine (maps hold pins anywhere)", () => {
    const i = base();
    i.pins = [pin("in", [5, 5]), pin("out", [50, 50])];
    expect(codes(i)).toEqual([]);
  });
  it("flags a pin that belongs to no map, naming an old pin map when the file still has one", () => {
    const i = base();
    const none = pin("none", [1, 1]);
    delete (none.feature.properties as { region?: string }).region;
    const old = pin("old", [1, 1]);
    delete (old.feature.properties as { region?: string }).region;
    (old.feature.properties as Record<string, unknown>).pinMap = "holy-sites";
    i.pins = [none, old, pin("fine", [1, 1])];
    const found = checkHealth(i);
    expect(found.map((x) => `${x.code}:${x.subject.id}:${x.severity}`)).toEqual(["no-region:none:problem", "no-region:old:problem"]);
    expect(found[1].message).toContain('"holy-sites"');
    expect(healthMarkdown(found)).toContain("Pins and routes in no map");
  });
  it("checks routes like pins: no map, a map that's gone or on another slot, a slot that shows another map", () => {
    const i = base();
    i.regions.push({ ...region("far", { slot: "other" }, 40) });
    i.categories.categories[0].regions.push("far");
    i.slots.slots.other = { map: "m2" };
    const route = (id: string, over: Record<string, unknown>) => ({
      id,
      feature: {
        type: "Feature" as const,
        id,
        properties: { slot: "inara", map: "m2", name: id, kind: "road" as const, region: "a", ...over },
        geometry: { type: "LineString" as const, coordinates: [[0, 0], [5, 5]] as [number, number][] },
      } as RouteFeature,
    });
    const old = route("old", {});
    delete (old.feature.properties as { region?: string }).region;
    (old.feature.properties as Record<string, unknown>).pinMap = "trade";
    i.routes = [route("fine", {}), old, route("gone", { region: "nope" }), route("elsewhere", { region: "far" }), route("moved", { map: "m-old" }), { id: "broken", feature: null, problem: "bad JSON" }];
    const found = checkHealth(i).filter((x) => x.subject.kind === "route");
    expect(found.map((x) => `${x.code}:${x.subject.id}`).sort()).toEqual(["missing-region:elsewhere", "missing-region:gone", "no-region:old", "older-map:moved", "unreadable:broken"]);
    expect(found.find((x) => x.subject.id === "old")!.message).toContain('"trade"');
  });
  it("flags a pin whose map is gone or on another slot", () => {
    const i = base();
    i.regions.push({ ...region("far", { slot: "other" }, 40) });
    i.categories.categories[0].regions.push("far");
    i.slots.slots.other = { map: "m2" };
    i.pins = [pin("gone", [1, 1], { region: "nope" }), pin("elsewhere", [1, 1], { region: "far" })];
    expect(codes(i).sort()).toEqual(["missing-region:elsewhere", "missing-region:gone"]);
  });
  it("flags regions in no folder, only when folders exist", () => {
    const i = base();
    i.regions.push(region("loose", {}, 40));
    expect(codes(i)).toEqual(["no-category:loose"]);
    i.categories = { categories: [] };
    expect(codes(i)).toEqual([]);
  });
  it("flags empty colour folders", () => {
    const i = base();
    const p = i.regions[0].feature.properties;
    p.legend = [{ label: "Used", color: "#111" }, { label: "Empty", color: "#222" }];
    p.partLegend = [0];
    expect(checkHealth(i).map((x) => x.message)).toEqual(['The colour folder "Empty" has no parts.']);
    p.colorLabel = "Home";
    expect(checkHealth(i).some((x) => x.message.includes('"Home"'))).toBe(true);
    delete p.partLegend; // all parts in the default colour: both listed colours are unused
    expect(checkHealth(i)).toHaveLength(2);
  });
  it("flags regions near or over the vertex limit", () => {
    const i = base();
    const ring = (n: number) => Array.from({ length: n }, (_, k) => [k / 1e4, k % 7] as [number, number]);
    i.regions[0].feature.geometry = { type: "Polygon", coordinates: [ring(Math.round(MAX_VERTICES * 0.85))] };
    expect(checkHealth(i)[0]).toMatchObject({ code: "near-cap", severity: "notice" });
    i.regions[0].feature.geometry = { type: "Polygon", coordinates: [ring(MAX_VERTICES + 5)] };
    expect(checkHealth(i)[0]).toMatchObject({ code: "near-cap", severity: "problem" });
  });
  it("reports unreadable files and groups issues in the tab's order", () => {
    const i = base();
    (i.regions as HealthInput["regions"]).push({ id: "bad", feature: null, problem: "broken" });
    i.regions.push(region("old", { map: "m1" }, 40));
    const g = groupIssues(checkHealth(i));
    expect(g.map((x) => x.check.code)).toEqual(["unreadable", "older-map", "no-category"]);
    expect(healthMarkdown(checkHealth(i))).toContain("### Drawn on a different base map (1)");
  });
});
