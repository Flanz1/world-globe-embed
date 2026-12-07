import { describe, expect, it } from "vitest";
import type { Position } from "../src/shared/geo.ts";
import { fillUnderLayers, hasContestedLayers, legendRowsFor, regionPaintLayers } from "../src/shared/region-paint.ts";
import { legendRows, mergeRegions, parseRegionIds, regionLabelPoints, REGIONS_MAX, type RegionData } from "../src/shared/region.ts";

const square = (x: number, y: number, s = 10): Position[][] => [[[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]]];
function region(id: string, color: string, polys: Position[][][], extra: Partial<RegionData> = {}): RegionData {
  return {
    id,
    slot: "s",
    name: "",
    color,
    colorLabel: id,
    fillOpacity: 0.5,
    label: true,
    legendTitle: "",
    legend: [],
    parts: polys.map(() => -1),
    labels: polys.map(() => ""),
    geometry: { type: "MultiPolygon", coordinates: polys },
    ...extra,
  };
}

describe("parseRegionIds", () => {
  it("keeps valid ids once, in order, up to the limit", () => {
    expect(parseRegionIds("a, b,a,Bad Id,c-1")).toEqual(["a", "b", "c-1"]);
    expect(parseRegionIds(null)).toEqual([]);
    expect(parseRegionIds(Array.from({ length: 30 }, (_, i) => `r${i}`).join(","))).toHaveLength(REGIONS_MAX);
  });
});

describe("mergeRegions", () => {
  const a = region("a", "#ff0000", [square(0, 0)]);
  const b = region("b", "#0000ff", [square(5, 5)]);
  it("returns one region as it is", () => expect(mergeRegions([a])).toBe(a));
  it("stacks regions without marking them contested against each other", () => {
    const m = mergeRegions([a, b]);
    expect(m.members).toEqual([a, b]);
    const layers = regionPaintLayers(m);
    expect(layers).toHaveLength(2);
    expect(hasContestedLayers(layers)).toBe(false);
  });
  it("lists every region's legend rows, a repeated one once", () => {
    const c = region("c", "#ff0000", [square(20, 20)], { colorLabel: "a" });
    expect(legendRows(mergeRegions([a, b, c])).map((e) => e.label)).toEqual(["a", "b"]);
  });
  it("cuts the underlays to the top region only with clip", () => {
    expect(regionPaintLayers(mergeRegions([a, b], true)).map((l) => !!l.clip)).toEqual([true, false]);
    expect(regionPaintLayers(mergeRegions([a, b])).map((l) => !!l.clip)).toEqual([false, false]);
  });
  it("draws the top region border-only over which the others show (with clip)", () => {
    expect(regionPaintLayers(mergeRegions([a, b], true)).map((l) => !!l.noFill)).toEqual([false, true]);
    expect(regionPaintLayers(mergeRegions([a, b])).map((l) => !!l.noFill)).toEqual([false, false]);
  });
  it("lists a layer's colour only if some of it lies inside the region", () => {
    const inside = region("in", "#00ff00", [square(2, 2, 3)], { colorLabel: "inside" });
    const outside = region("out", "#0000ff", [square(50, 50)], { colorLabel: "outside" });
    const top = region("top", "#ff00ff", [square(0, 0)], { colorLabel: "top" });
    expect(legendRowsFor(mergeRegions([inside, outside, top], true)).map((e) => e.label)).toEqual(["inside", "top"]);
    expect(legendRowsFor(mergeRegions([inside, outside, top])).map((e) => e.label)).toEqual(["inside", "outside", "top"]);
  });
  it("labels each region on its own, honouring its label setting unless forced", () => {
    const x = region("x", "#111", [square(0, 0)], { name: "X" });
    const y = region("y", "#222", [square(30, 0)], { name: "Y", label: false });
    const m = mergeRegions([x, y]);
    expect(regionLabelPoints(m).map((p) => p.text)).toEqual(["X"]);
    expect(regionLabelPoints(m, true).map((p) => p.text)).toEqual(["X", "Y"]);
  });
});

describe("underlay fill", () => {
  it("clamps a usable override and ignores junk", async () => {
    const { underFill, UNDER_FILL_MIN } = await import("../src/shared/region.ts");
    expect(underFill(0.8)).toBe(0.8);
    expect(underFill(0)).toBe(UNDER_FILL_MIN);
    expect(underFill(5)).toBe(1);
    expect(underFill("x")).toBeUndefined();
    expect(underFill(undefined)).toBeUndefined();
  });
});

describe("stacked regions with underlays of their own", () => {
  const under = region("u", "#00ff00", [square(0, 0, 30)], { underOf: "h", id: "u@h" });
  const outsideCol = region("o", "#ffff00", [square(100, 100)], { underOf: "h", id: "o@h" });
  const host = region("h", "#ff0000", [square(5, 5)]);
  const other = region("z", "#0000ff", [square(50, 50)]);
  const m = mergeRegions([under, outsideCol, host, other]);
  it("cuts each underlay to its region, which gives up its fill", () => {
    const l = regionPaintLayers(m);
    expect(l.map((x) => !!x.clip)).toEqual([true, true, false, false]);
    expect(l.map((x) => !!x.noFill)).toEqual([false, false, true, false]);
  });
  it("leaves an underlay uncut with underClipped: false", () => {
    const m2 = mergeRegions([{ ...under, underClipped: false }, host]);
    expect(regionPaintLayers(m2).map((x) => !!x.clip)).toEqual([false, false]);
  });
  it("lists only the colours of an underlay that lie inside its region", () => {
    expect(legendRowsFor(m).map((e) => e.label)).toEqual(["u", "h", "z"]);
  });
});

describe("fill under layers", () => {
  it("fillUnderLayers: set wins, else hidden under parts and kept under pins, normal with no layer", () => {
    expect(fillUnderLayers(0.5, 0.2, "parts")).toBe(0.2);
    expect(fillUnderLayers(0.5, 0.2, "pins")).toBe(0.2);
    expect(fillUnderLayers(0.5, 0, "pins")).toBeNull();
    expect(fillUnderLayers(0.5, undefined, "parts")).toBeNull();
    expect(fillUnderLayers(0.5, undefined, "pins")).toBe(0.5);
    expect(fillUnderLayers(0.5, 0.2, "none")).toBe(0.5);
    expect(fillUnderLayers(0.5, undefined, "none")).toBe(0.5);
  });
  const host = region("h", "#ff0000", [square(5, 5)]);
  const withParts = region("p", "#00ff00", [square(0, 0, 30)]);
  const pinsOnly = region("n", "#0000ff", []);
  const top = (m: RegionData[], clip = true) => regionPaintLayers(mergeRegions(m, clip)).slice(-1)[0];
  it("clipped stack: layerFill set paints the top with that opacity", () => {
    const l = top([withParts, { ...host, layerFill: 0.2 }]);
    expect(l.noFill).toBeUndefined();
    expect(l.opacity).toBe(0.2);
    expect(top([withParts, { ...host, layerFill: 0 }]).noFill).toBe(true);
  });
  it("clipped stack: missing layerFill hides the fill under a layer with parts, keeps it under pins only", () => {
    expect(top([withParts, host]).noFill).toBe(true);
    const l = top([pinsOnly, host]);
    expect(l.noFill).toBeUndefined();
    expect(l.opacity).toBe(0.5);
    expect(top([pinsOnly, withParts, host]).noFill).toBe(true);
  });
  it("no layer: the normal fill", () => {
    expect(regionPaintLayers(host)[0].opacity).toBe(0.5);
    expect(regionPaintLayers(mergeRegions([host, withParts])).map((l) => l.noFill)).toEqual([undefined, undefined]);
  });
  it("layers shown whole (underClip: false): the fill stays by default, layerFill still applies", () => {
    const whole = (m: RegionData[]) => regionPaintLayers(mergeRegions(m, false, true)).slice(-1)[0];
    expect(fillUnderLayers(0.5, undefined, "parts", true)).toBe(0.5);
    expect(fillUnderLayers(0.5, 0, "parts", true)).toBeNull();
    expect(whole([withParts, host]).noFill).toBeUndefined();
    expect(whole([withParts, host]).opacity).toBe(0.5);
    expect(whole([withParts, { ...host, layerFill: 0.2 }]).opacity).toBe(0.2);
    expect(whole([withParts, { ...host, layerFill: 0 }]).noFill).toBe(true);
    expect(whole([pinsOnly, { ...host, layerFill: 0.2 }]).opacity).toBe(0.2);
    // Plain stacked maps are not each other's layers.
    expect(regionPaintLayers(mergeRegions([withParts, { ...host, layerFill: 0.2 }])).slice(-1)[0].opacity).toBe(0.5);
    // A stacked host whose underlays are shown whole answers the same way.
    const u = (r: RegionData) => ({ ...r, underOf: "h", underClipped: false });
    expect(regionPaintLayers(mergeRegions([u(withParts), host]))[1].noFill).toBeUndefined();
    expect(regionPaintLayers(mergeRegions([u(withParts), { ...host, layerFill: 0.3 }]))[1].opacity).toBe(0.3);
  });
  it("stacked host decides with its own underlays", () => {
    const u = (r: RegionData) => ({ ...r, underOf: "h" });
    expect(regionPaintLayers(mergeRegions([u(pinsOnly), host])).map((l) => !!l.noFill)).toEqual([false, false]);
    expect(regionPaintLayers(mergeRegions([u(withParts), host])).map((l) => !!l.noFill)).toEqual([false, true]);
    const l = regionPaintLayers(mergeRegions([u(withParts), { ...host, layerFill: 0.3 }, withParts]));
    expect(l[1].opacity).toBe(0.3);
    expect(l[1].noFill).toBeUndefined();
    expect(l[2].noFill).toBeUndefined();
  });
});
