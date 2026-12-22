import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Coast } from "../src/admin/editor/coast.ts";
import type { CoastData } from "../src/shared/coast.ts";

/** The coastline as the editor draws it while a zoom level's lines are still being made (src/admin/editor/coast.ts). */

/** Many wiggly islands, an open line and one right round the globe. */
const data = (): CoastData => {
  const island = (k: number) => Float64Array.from(Array.from({ length: 120 }, (_, i) => {
    const a = (i / 120) * 2 * Math.PI;
    const r = 2 + Math.sin(i * 7.3 + k) * 0.15 + Math.sin(i * 1.7) * 0.4;
    return [(k % 20) * 9 - 170 + Math.cos(a) * r, Math.floor(k / 20) * 9 - 40 + Math.sin(a) * r];
  }).flat());
  const round = Float64Array.from(Array.from({ length: 721 }, (_, i) => [-180 + i / 2, 80 + (i % 720 ? Math.sin(i) : 0)]).flat());
  return {
    width: 2048,
    height: 1024,
    lines: [...Array.from({ length: 60 }, (_, k) => ({ pts: island(k), closed: true })), { pts: Float64Array.from([0, 0, 5, 0.3, 10, 0]), closed: false }, { pts: round, closed: false }],
  };
};
const shape = (rings: ReturnType<Coast["rings"]>) => rings.map((r) => ({ pts: r.pts, src: r.src, open: r.open, box: r.box }));

let clock = 0;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  // Every look at the clock takes 3 ms: a level can't be made in one go.
  vi.spyOn(performance, "now").mockImplementation(() => (clock += 3));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("drawing the coast before its zoom level is made", () => {
  it("draws what there is at once, then exactly the lines the tools use", () => {
    const coast = new Coast(data(), 1);
    let better = 0;
    expect(coast.ringsToDraw(0.1, () => better++)).toBe(coast.rings());
    vi.advanceTimersByTime(20);
    expect(better).toBe(0);
    vi.advanceTimersByTime(2000);
    expect(better).toBe(1);
    const drawn = coast.ringsToDraw(0.1, () => better++);
    expect(better).toBe(1);
    expect(shape(drawn)).toEqual(shape(new Coast(data(), 1).ringsAt(0.1)));
    expect(drawn).toBe(coast.ringsAt(0.1));
  });

  it("stands in with the nearest level made, and makes only the one wanted last", () => {
    const coast = new Coast(data(), 1);
    const [fine, coarse] = [coast.ringsAt(0.02), coast.ringsAt(1)];
    const calls: string[] = [];
    expect(coast.ringsToDraw(0.05, () => calls.push("0.05"))).toBe(fine);
    expect(coast.ringsToDraw(0.5, () => calls.push("0.5"))).toBe(coarse);
    vi.advanceTimersByTime(3000);
    expect(calls).toEqual(["0.5"]);
    // The first one was left where it was: asking for it now goes on to the same result.
    expect(shape(coast.ringsAt(0.05))).toEqual(shape(new Coast(data(), 1).ringsAt(0.05)));
  });

  it("a tool that needs the level while it is being made gets all of it", () => {
    const coast = new Coast(data(), 1);
    let better = 0;
    coast.ringsToDraw(0.1, () => better++);
    vi.advanceTimersByTime(20);
    const exact = coast.ringsAt(0.1);
    expect(shape(exact)).toEqual(shape(new Coast(data(), 1).ringsAt(0.1)));
    vi.advanceTimersByTime(3000);
    expect(better).toBe(1);
    expect(coast.ringsToDraw(0.1, () => {})).toBe(exact);
  });
});
