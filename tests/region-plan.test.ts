/** The boot script's region planner (src/viewer/region-plan.ts): which region, era, stacked regions and underlays an embed fetches. */
import { describe, expect, it } from "vitest";
import { indexLookup, planRegion, underLayers, underlaysOf, type RegionPlanInput } from "../src/viewer/region-plan.ts";
import type { RegionIndexEntry } from "../src/shared/region.ts";

const at = (c: [number, number], b: [number, number, number, number], more: Partial<RegionIndexEntry> = {}): RegionIndexEntry => ({ c, z: 2, b, ...more });

const INDEX: Record<string, RegionIndexEntry> = {
  inara: at([10, 20], [0, 10, 20, 30], {
    u: [{ id: "coast", label: "Coast", fill: 0.05 }, { id: "gone" }, { id: "hills", on: true }, { id: "inara" }],
    rp: ["inara", "coast", "elsewhere"],
    pl: { inara: { title: "Towns" }, coast: { title: "Ports" } },
    lg: [{ n: "Land", ids: ["coast", "hills"] }],
    ul: "Inara",
    ot: true,
  }),
  coast: at([0, 0], [-5, -5, 5, 5]),
  hills: at([1, 1], [-1, -1, 1, 1]),
  north: at([0, 60], [-10, 50, 10, 70], { rp: ["north"], pl: { north: { title: "North pins" } }, u: [{ id: "hills" }], lg: [{ n: "High ground", ids: ["hills"] }], uc: false, ul: "The North" }),
  south: at([0, -60], [-20, -70, 30, -50]),
  // An era group: "old" is the base, "mid" and "new" its later maps.
  old: at([5, 5], [0, 0, 10, 10]),
  mid: at([5, 5], [0, 0, 10, 10], { f: 100, e: "old" }),
  new: at([5, 5], [0, 0, 10, 10], { f: 200, e: "old" }),
};

const plan = (search: string, input: Partial<RegionPlanInput> = {}) => planRegion({ regions: INDEX, preview: false, year: null, ...input }, new URLSearchParams(search));

describe("planRegion: ?region=", () => {
  it("plans nothing without a region", () => {
    expect(plan("")).toBeNull();
    expect(plan("?lat=3&pins=city")).toBeNull();
  });

  it("plans one region of the index, framed from it", () => {
    const p = plan("?region=south")!;
    expect(p).toMatchObject({ regionId: "south", stacked: null, under: [], eras: [] });
    expect(p.pins).toBeUndefined();
    expect(p.found).toEqual({
      ids: ["south"],
      stack: [],
      label: null,
      key: true,
      dim: false,
      toggle: true,
      lock: true,
      explicit: { lat: false, lon: false, zoom: false },
      fitted: true,
      bounds: [-20, -70, 30, -50],
    });
  });

  it("finds nothing for an id that isn't in the index, or isn't an id", () => {
    expect(plan("?region=atlantis")).toMatchObject({ regionId: "atlantis", found: null });
    expect(plan("?region=Bad!")).toMatchObject({ regionId: "Bad!", found: null });
    expect(plan("?region=")).toMatchObject({ regionId: "", found: null });
    // An inherited key of the index object is not a region.
    expect(plan("?region=constructor")!.found).toBeNull();
  });

  it("reads the display switches and which of lat, lon and zoom the URL gives", () => {
    const f = plan("?region=south&label=0&key=0&dim=1&toggle=0&lock=0&lat=12.5&lon=%20&zoom=far")!.found!;
    expect(f).toMatchObject({ label: false, key: false, dim: true, toggle: false, lock: false, explicit: { lat: true, lon: false, zoom: false } });
    expect(plan("?region=south&label=1")!.found!.label).toBe(true);
    expect(plan("?region=south&label=maybe")!.found!.label).toBeNull();
  });

  it("puts the region's underlays that exist below it, with the legend's layers", () => {
    const p = plan("?region=inara")!;
    expect(p.under.map((u) => u.id)).toEqual(["coast", "hills"]);
    expect(p.found!.ids).toEqual(["coast", "hills", "inara"]);
    expect(p.found!.layers).toEqual({
      names: { coast: "Coast", hills: "", inara: "Inara" },
      title: "",
      groups: [{ n: "Land", ids: ["coast", "hills"] }],
      own: true,
      // The first underlay starts shown unless it says otherwise; "hills" says on.
      hidden: [],
    });
    // A region with underlays is framed by itself, from the index.
    expect(p.found).toMatchObject({ fitted: true, bounds: [0, 10, 20, 30] });
  });

  it("leaves the underlays out with under=0", () => {
    const p = plan("?region=inara&under=0")!;
    expect(p.under).toEqual([]);
    expect(p.found!.ids).toEqual(["inara"]);
    expect(p.found!.layers).toBeUndefined();
  });

  it("shows the pins of the region and of its layers, with their legend words, unless ?pins= says otherwise", () => {
    expect(plan("?region=inara")!.pins).toEqual({ sel: "region:inara,region:coast", words: { inara: { title: "Towns" }, coast: { title: "Ports" } } });
    // Without its underlays, only the region's own.
    expect(plan("?region=inara&under=0")!.pins).toEqual({ sel: "region:inara", words: { inara: { title: "Towns" } } });
    expect(plan("?region=inara&pins=0")!.pins).toBeUndefined();
    expect(plan("?region=inara&pins=city")!.pins).toBeUndefined();
  });

  it("picks the era of the group at the start year, and leaves eras alone without a year", () => {
    const ids = (p: ReturnType<typeof plan>) => p!.eras.map((e) => e.id);
    expect(ids(plan("?region=old"))).toEqual(["old", "mid", "new"]);
    expect(plan("?region=old")!.regionId).toBe("old");
    expect(plan("?region=old", { year: 150 })!.regionId).toBe("mid");
    expect(plan("?region=mid", { year: 250 })!.regionId).toBe("new");
    expect(plan("?region=new", { year: 50 })!.regionId).toBe("old");
    expect(plan("?region=new", { year: 250 })!.found!.ids).toEqual(["new"]);
    // A region without eras.
    expect(plan("?region=south", { year: 150 })!.eras).toEqual([]);
  });
});

describe("planRegion: ?regions= (stacked)", () => {
  it("stacks the regions of the index in order, framed by their union once loaded", () => {
    const p = plan("?regions=south,atlantis,coast,south")!;
    expect(p).toMatchObject({ regionId: "south", stacked: ["south", "atlantis", "coast"], under: [], eras: [] });
    expect(p.found).toMatchObject({
      ids: ["south", "coast"],
      stack: [{ id: "south" }, { id: "coast" }],
      layers: { names: {}, title: "", own: true, hidden: [] },
      fitted: false,
      bounds: [-20, -70, 30, 5],
    });
  });

  it("takes ?regions= over ?region=, and has no eras", () => {
    expect(plan("?regions=old&region=south")).toMatchObject({ regionId: "old", stacked: ["old"], eras: [] });
  });

  it("finds nothing when none of them is in the index", () => {
    expect(plan("?regions=atlantis,lemuria")).toMatchObject({ regionId: "atlantis", found: null });
    expect(plan("?regions=")).toMatchObject({ regionId: "", stacked: [], found: null });
  });

  it("brings each region's underlays just below it, named after a group of one", () => {
    const p = plan("?regions=south,north")!;
    expect(p.found!.stack).toEqual([{ id: "south" }, { id: "hills", host: "north", label: "High ground", on: true, clip: false, fill: undefined }, { id: "north" }]);
    expect(p.found!.layers).toEqual({ names: { north: "The North", "hills@north": "High ground" }, title: "", own: true, hidden: [] });
    expect(plan("?regions=south,north&under=0")!.found!.stack).toEqual([{ id: "south" }, { id: "north" }]);
  });

  it("shows each stacked region's own pins", () => {
    expect(plan("?regions=north,inara,south")!.pins).toEqual({ sel: "region:north,region:inara", words: { north: { title: "North pins" }, inara: { title: "Towns" } } });
  });
});

describe("planRegion: the admin preview", () => {
  it("shows one region by message: no index needed, no stacking, underlays, eras or pins", () => {
    const p = planRegion({ preview: true }, new URLSearchParams("?region=draft"))!;
    expect(p).toMatchObject({ regionId: "draft", stacked: null, under: [], eras: [] });
    expect(p.pins).toBeUndefined();
    expect(p.found).toMatchObject({ ids: ["draft"], stack: [], fitted: false, bounds: undefined });
    expect(p.found!.layers).toBeUndefined();
    const q = planRegion({ regions: INDEX, preview: true, year: 150 }, new URLSearchParams("?regions=south&region=old"))!;
    expect(q).toMatchObject({ regionId: "old", stacked: null, eras: [] });
    expect(planRegion({ preview: true }, new URLSearchParams("?region=Bad!"))!.found).toBeNull();
  });
});

describe("region index helpers", () => {
  it("indexLookup ignores inherited keys and a missing index", () => {
    expect(indexLookup(INDEX)("south")).toBe(INDEX.south);
    expect(indexLookup(INDEX)("toString")).toBeUndefined();
    expect(indexLookup(undefined)("south")).toBeUndefined();
  });

  it("underlaysOf keeps the underlays in the index, not the region itself", () => {
    const inIndex = indexLookup(INDEX);
    expect(underlaysOf(inIndex, "inara", new URLSearchParams()).map((u) => u.id)).toEqual(["coast", "hills"]);
    expect(underlaysOf(inIndex, "inara", new URLSearchParams("under=0"))).toEqual([]);
    expect(underlaysOf(inIndex, "south", new URLSearchParams())).toEqual([]);
  });

  it("underLayers names the toggles and starts all but the first underlay hidden unless they say", () => {
    expect(underLayers("r", undefined, [{ id: "a" }, { id: "b" }, { id: "c", on: true }, { id: "d", on: false }])).toEqual({
      names: { a: "", b: "", c: "", d: "", r: "" },
      title: "",
      own: false,
      hidden: ["b", "d"],
    });
  });
});
