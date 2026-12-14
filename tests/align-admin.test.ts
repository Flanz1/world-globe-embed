import { describe, expect, it } from "vitest";
import { ALIGN_SUFFIX, type Placement } from "../src/shared/types.ts";
import { mapPosition } from "../src/shared/align.ts";
import { alignRequest, alignSidecar, cleanPlacement, contentOn, contentWords, describePlacement, flagHref, flagWords, nudgePlacement, parseFlag, placementRect, rectPlacement, samePlacement, scalePlacement, scoreWords } from "../src/admin/align-math.ts";

const WIDEN: Placement = { u0: 0, su: 0.866, v0: 0, sv: 1 };

describe("placement and preview pixels", () => {
  it("converts both ways", () => {
    const r = placementRect(WIDEN, 1000, 500);
    expect(r).toEqual({ x: 0, y: 0, w: 866, h: 500 });
    expect(rectPlacement(r, 1000, 500)).toEqual(WIDEN);
  });
  it("nudges by preview pixels, right and down are positive", () => {
    const p = nudgePlacement(WIDEN, 10, -5, 1000, 500);
    expect(p.u0).toBeCloseTo(0.01);
    expect(p.v0).toBeCloseTo(-0.01);
    expect(p.su).toBe(WIDEN.su);
  });
  it("one preview pixel of nudge moves a position by 0.36 degrees at 1000 px", () => {
    const a = mapPosition(WIDEN, [0, 0]);
    const b = mapPosition(nudgePlacement(WIDEN, 1, 0, 1000, 500), [0, 0]);
    expect(b[0] - a[0]).toBeCloseTo(0.36, 2);
  });
  it("scales about the centre with square pixels", () => {
    const p = scalePlacement(WIDEN, 10, "both", 1000, 500);
    expect(p.su * 1000).toBeCloseTo(876);
    expect(p.sv).toBeCloseTo(876 / 866);
    // the centre stays
    expect(p.u0 + p.su / 2).toBeCloseTo(WIDEN.u0 + WIDEN.su / 2);
    expect(p.v0 + p.sv / 2).toBeCloseTo(WIDEN.v0 + WIDEN.sv / 2);
  });
  it("scales one axis only, and never to nothing", () => {
    const x = scalePlacement(WIDEN, -10, "x", 1000, 500);
    expect(x.sv).toBe(WIDEN.sv);
    expect(x.su * 1000).toBeCloseTo(856);
    const gone = scalePlacement(WIDEN, -5000, "y", 1000, 500);
    expect(gone.sv * 500).toBeCloseTo(1);
  });
  it("compares placements within a tolerance of preview pixels", () => {
    expect(samePlacement(WIDEN, nudgePlacement(WIDEN, 0.001, 0, 1000, 500), 1000, 500)).toBe(true);
    expect(samePlacement(WIDEN, nudgePlacement(WIDEN, 1, 0, 1000, 500), 1000, 500)).toBe(false);
  });
});

describe("the sidecar", () => {
  it("normalises u0 into [0, 1) and rounds", () => {
    expect(cleanPlacement({ u0: -0.25, su: 0.5, v0: 0, sv: 1 }).u0).toBe(0.75);
    expect(cleanPlacement({ u0: 1.25, su: 0.5, v0: 0, sv: 1 }).u0).toBe(0.25);
    expect(cleanPlacement({ u0: 0.999999999, su: 0.5, v0: 0, sv: 1 }).u0).toBe(0);
    expect(cleanPlacement({ u0: 0.1234567891234, su: 0.866025403784, v0: 0, sv: 1 }).su).toBe(0.8660254);
  });
  it("is a placement or keep: true", () => {
    expect(alignRequest("keep")).toEqual({ keep: true });
    expect(alignRequest(WIDEN)).toEqual({ placement: WIDEN });
  });
  it("is named after the image and formatted like the other JSON", () => {
    const f = alignSidecar("content/incoming/globe-map.png", WIDEN);
    expect(f.path).toBe(`content/incoming/globe-map.png${ALIGN_SUFFIX}`);
    expect(f.path).toBe("content/incoming/globe-map.png.align.json");
    expect(f.content).toBe(`${JSON.stringify({ placement: WIDEN }, null, 2)}\n`);
    expect(alignSidecar("content/incoming/globe-map.jpg", "keep").content).toBe('{\n  "keep": true\n}\n');
  });
});

describe("words", () => {
  it("says how strong a match is", () => {
    expect(scoreWords(0.91, true)).toBe("Strong match (91%)");
    expect(scoreWords(0.3, false)).toMatch(/^Weak match — check carefully \(30%\)$/);
    expect(scoreWords(2, true)).toBe("Strong match (100%)");
  });
  it("describes a widened map in pixels", () => {
    const t = describePlacement(WIDEN, 32768, 18923);
    expect(t).toContain("at the west edge");
    expect(t).toContain("full height");
    expect(t).toContain("4,391 px to the east");
    expect(t).toContain("86.6% of the new width");
  });
  it("describes other placements", () => {
    expect(describePlacement({ u0: 0, su: 1, v0: 0, sv: 1 }, 2000, 1000)).toMatch(/exactly/);
    expect(describePlacement({ u0: 0.134, su: 0.866, v0: 0, sv: 1 }, 2000, 1000)).toContain("at the east edge");
    expect(describePlacement({ u0: 0.1, su: 0.8, v0: 0.2, sv: 0.6 }, 2000, 1000)).toContain("200 px from the west edge");
    expect(describePlacement({ u0: 0.5, su: 0.8, v0: 0, sv: 1 }, 2000, 1000)).toContain("east–west edge");
    expect(describePlacement(WIDEN, 0, 0)).toContain("13.4% to the east");
    expect(describePlacement({ u0: 0, su: 1.05, v0: 0, sv: 1 }, 2000, 1000)).toContain("cut off");
  });
  it("counts what moves", () => {
    expect(contentWords({ regions: 1, pins: 2, routes: 0, slots: 0 })).toBe("1 region, 2 pins, 0 routes");
    expect(contentWords({ regions: 3, pins: 1, routes: 4, slots: 2 })).toBe("3 regions, 1 pin, 4 routes and the starting view of 2 slots");
  });
  it("words the reason", () => {
    expect(flagWords("seam")).toBe("crossed the old map's edge");
    expect(flagWords("drift")).toBe("may have drifted");
  });
});

describe("flagged items", () => {
  it("parses kind and id", () => {
    expect(parseFlag("region:inara")).toEqual({ kind: "region", id: "inara" });
    expect(parseFlag("pin:a:b")).toEqual({ kind: "pin", id: "a:b" });
    expect(parseFlag("slot:x")).toBeNull();
  });
  it("links a region to its page, a pin or route to its region's editor, and nothing for a missing one", () => {
    const regionOf = (kind: "pin" | "route", id: string) => (id === "gone" ? null : `reg-${kind}`);
    expect(flagHref({ item: "region:a b", why: "seam" }, regionOf)).toBe("#regions/a%20b");
    expect(flagHref({ item: "pin:p1", why: "drift" }, regionOf)).toBe("#regions/reg-pin/edit");
    expect(flagHref({ item: "route:r1", why: "drift" }, regionOf)).toBe("#regions/reg-route/edit");
    expect(flagHref({ item: "pin:gone", why: "drift" }, regionOf)).toBeNull();
    expect(flagHref({ item: "region:x", why: "seam" }, regionOf, (id) => id !== "x")).toBeNull();
    expect(flagHref({ item: "bogus", why: "drift" }, regionOf)).toBeNull();
  });
});

describe("content on a map", () => {
  const region = (map: string) => ({ properties: { map, color: "#f00" }, geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] } }) as never;
  const pin = (map: string) => ({ properties: { map }, geometry: { type: "Point", coordinates: [1, 2] } }) as never;
  const route = (map: string) => ({ properties: { map, kind: "road" }, geometry: { type: "LineString", coordinates: [[0, 0], [1, 1]] } }) as never;
  it("counts regions, pins, routes and slots of that map only", () => {
    const c = contentOn("m", { regions: [region("m"), region("x"), null], pins: [pin("m"), pin("m")], routes: [route("m"), undefined], slots: { a: { map: "m" }, b: { map: "x" } } });
    expect(c).toMatchObject({ regions: 1, pins: 2, routes: 1, slots: 1 });
    expect(c.shapes.map((s) => s.kind).sort()).toEqual(["pin", "pin", "region", "route"]);
  });
});
