import { afterAll, describe, expect, it } from "vitest";
import type { PaneView } from "../src/admin/warp-pane.ts";

/** The Warp dialog's map pane maths (src/admin/warp-pane.ts). dom.ts reads `location` when loaded. */
const g = globalThis as Record<string, unknown>;
const saved = { location: g.location, document: g.document, window: g.window, ResizeObserver: g.ResizeObserver, requestAnimationFrame: g.requestAnimationFrame, cancelAnimationFrame: g.cancelAnimationFrame };
g.location = { href: "http://localhost/admin/", pathname: "/admin/", search: "", hash: "" };
afterAll(() => Object.assign(g, saved));

const { Pane, mapAt, screenOf } = await import("../src/admin/warp-pane.ts");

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

describe("warp pane pointer handling", () => {
  it("ignores right-click, places on primary click, and clears on lostpointercapture", () => {
    class FakeEl extends EventTarget {
      className = "";
      hidden = false;
      tabIndex = 0;
      width = 0;
      height = 0;
      setAttribute() {}
      append() {}
      closest() {
        return null;
      }
      setPointerCapture() {}
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 800, height: 400 };
      }
    }
    g.window = Object.assign(new EventTarget(), { devicePixelRatio: 1 });
    g.document = { createElement: () => new FakeEl(), createTextNode: (t: string) => ({ textContent: t }) };
    g.ResizeObserver = class {
      observe() {}
      disconnect() {}
    };
    g.requestAnimationFrame = () => 1;
    g.cancelAnimationFrame = () => {};

    const placed: [number, number][] = [];
    const pane = new Pane({ label: "From", paint: () => {}, place: (p) => placed.push(p) });
    pane.w = 800;
    pane.hgt = 400;
    pane.s = 400;
    const fire = (type: string, props: Record<string, unknown>) =>
      pane.el.dispatchEvent(Object.assign(new Event(type), { pointerId: 1, button: 0, clientX: 400, clientY: 200, ...props }));

    // Right-click must not place a point.
    fire("pointerdown", { button: 2 });
    fire("pointerup", { button: 2 });
    expect(placed).toEqual([]);

    // Primary click places a point at the map centre.
    fire("pointerdown", { button: 0 });
    fire("pointerup", { button: 0 });
    expect(placed).toEqual([[0, 0]]);

    // lostpointercapture clears the gesture without placing a point.
    fire("pointerdown", { button: 0 });
    fire("lostpointercapture", { button: 0 });
    fire("pointerup", { button: 0 });
    expect(placed).toEqual([[0, 0]]);
    pane.destroy();
  });
});
