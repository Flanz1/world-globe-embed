import { afterAll, describe, expect, it } from "vitest";
import type { PaneView } from "../src/admin/warp-pane.ts";

/** The Warp dialog's map pane maths (src/admin/warp-pane.ts). dom.ts reads `location` when loaded. */
const g = globalThis as Record<string, unknown>;
const saved = { location: g.location };
g.location = { href: "http://localhost/admin/", pathname: "/admin/", search: "", hash: "" };
afterAll(() => Object.assign(g, saved));

const { mapAt, screenOf } = await import("../src/admin/warp-pane.ts");

/** A 800×400 pane showing a 2:1 map whole: 400 px per image height, centred. */
const whole: PaneView = { cu: 0.5, cv: 0.5, s: 400, aspect: 2, w: 800, hgt: 400 };

describe("warp pane maths", () => {
  it("puts the map's centre and corners where a whole-map view shows them", () => {
    expect(screenOf(whole, [0, 0])).toEqual([400, 200]);
    expect(screenOf(whole, [-90, 45])).toEqual([200, 100]);
    expect(screenOf(whole, [90, -45])).toEqual([600, 300]);
  });

  it("round-trips screen px and map spots", () => {
    const zoomed: PaneView = { cu: 0.8, cv: 0.3, s: 1200, aspect: 1.5, w: 640, hgt: 480 };
    for (const p of [
      [10, 20],
      [-170, -60],
      [179, 80],
    ] as [number, number][]) {
      for (const v of [whole, zoomed]) {
        const [x, y] = screenOf(v, p);
        const back = mapAt(v, x, y);
        expect(back[0]).toBeCloseTo(p[0], 9);
        expect(back[1]).toBeCloseTo(p[1], 9);
      }
    }
  });

  it("draws a spot at its copy nearest the view centre (the map repeats east and west)", () => {
    const nearDateLine: PaneView = { ...whole, cu: 0.99 };
    const [x] = screenOf(nearDateLine, [-179, 0]);
    // Just east of the centre, not a whole map's width away to the west.
    expect(x).toBeGreaterThan(400);
    expect(x).toBeLessThan(420);
  });

  it("wraps longitude into [-180, 180) and holds latitude to ±90", () => {
    expect(mapAt(whole, 800, 200)[0]).toBe(-180);
    expect(mapAt(whole, 900, 200)[0]).toBeCloseTo(-135, 9);
    expect(mapAt(whole, 400, -100)[1]).toBe(90);
    expect(mapAt(whole, 400, 1000)[1]).toBe(-90);
  });
});
