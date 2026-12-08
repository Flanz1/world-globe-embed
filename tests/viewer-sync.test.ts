import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RegionData } from "../src/shared/region.ts";
import type { ViewerConfig } from "../src/shared/types.ts";
import type { RegionContext } from "../src/viewer/contract.ts";

// timeline.ts keeps the year in module state: a fresh copy per test. No DOM: the slider stays off (?timeline=0).
const fresh = async () => {
  vi.resetModules();
  const tl = await import("../src/viewer/timeline.ts");
  const ui = await import("../src/viewer/region-ui.ts");
  return { tl, ui };
};
const stage = { addEventListener() {} } as unknown as HTMLElement;
const start = (tl: typeof import("../src/viewer/timeline.ts"), year: number, R: RegionContext | null = null) =>
  tl.initTimeline(stage, { year } as ViewerConfig, R, "?timeline=0");
const frame = () => new Promise((r) => setTimeout(r, 5));

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => setTimeout(cb, 0));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const member = (id: string, from?: number, to?: number) => ({ id, name: id, ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}) }) as unknown as RegionData;
const fakeLegend = () => {
  let toggle: (ids: string[], show: boolean) => void = () => {};
  let builds = 0;
  return {
    legend: {
      layers(_s: unknown, _h: unknown, onToggle: (ids: string[], show: boolean) => void) {
        builds++;
        toggle = onToggle;
      },
    } as unknown as Parameters<typeof import("../src/viewer/region-ui.ts").setupLayers>[0],
    toggle: (ids: string[], show: boolean) => toggle(ids, show),
    builds: () => builds,
  };
};

describe("setupLayers", () => {
  it("won't hide the last region that exists in the embed's year, though another (gone that year) is still on", async () => {
    const { tl, ui } = await fresh();
    start(tl, 1250);
    const r = { id: "s", name: "s", members: [member("a", 1000, 1100), member("b", 1200, 1300)] } as unknown as RegionData;
    const visible = ui.makeVisibility();
    const l = fakeLegend();
    let redraws = 0;
    ui.setupLayers(l.legend, r, visible, () => redraws++, { names: {}, title: "", hidden: [] });
    l.toggle(["b"], false);
    expect(visible.hidden.has("b")).toBe(false);
    expect(redraws).toBe(0);
    expect(l.builds()).toBe(2); // the switch snaps back
  });

  it("clears the hidden ids of an earlier stack when the region has no layers", async () => {
    const { ui } = await fresh();
    const visible = ui.makeVisibility();
    visible.hidden.add("old-underlay");
    ui.setupLayers(fakeLegend().legend, { id: "x", name: "x" } as unknown as RegionData, visible, () => {});
    expect(visible.hidden.size).toBe(0);
  });
});

describe("era swaps (initTimeline)", () => {
  const eras = [
    { id: "base", to: 1200 },
    { id: "late", from: 1200 },
  ];
  it("asks again for an era whose load failed, the next time the year moves within it", async () => {
    const { tl } = await fresh();
    const shown: string[] = [];
    let fail = true;
    const load = vi.fn(async (id: string) => (fail ? null : member(id)));
    const R = { eras: { list: eras, shown: "base", load, show: (id: string) => shown.push(id) } } as unknown as RegionContext;
    start(tl, 1100, R);
    tl.setYear(1300);
    await frame();
    expect(load).toHaveBeenCalledTimes(1);
    expect(shown).toEqual([]);
    fail = false;
    tl.setYear(1310);
    await frame();
    expect(load).toHaveBeenCalledTimes(2);
    expect(shown).toEqual(["late"]);
  });

  it("doesn't swap back to the era on screen when the slider returns before the other loaded", async () => {
    const { tl } = await fresh();
    const shown: string[] = [];
    let release: (r: RegionData) => void = () => {};
    const load = vi.fn((id: string) => (id === "late" ? new Promise<RegionData | null>((r) => (release = r)) : Promise.resolve(member(id))));
    const R = { eras: { list: eras, shown: "base", load, show: (id: string) => shown.push(id) } } as unknown as RegionContext;
    start(tl, 1100, R);
    tl.setYear(1300);
    await frame();
    tl.setYear(1100);
    await frame();
    release(member("late"));
    await frame();
    expect(shown).toEqual([]);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
