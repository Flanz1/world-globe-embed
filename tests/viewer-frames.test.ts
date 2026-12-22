import { afterEach, describe, expect, it, vi } from "vitest";
import { BASE_DISTANCE, FOV_DEG, MIN_DISTANCE, dragRadPerPx, spinFrameMs } from "../src/shared/params.ts";
import { onDensityChange } from "../src/viewer/common.ts";

describe("spinFrameMs", () => {
  const SPIN = 0.055;
  /** Frames drawn in 10 s of spinning on a screen of `hz`, and how far the globe turned (as globe.ts's frame() does it). */
  const spin = (hz: number, distance: number, height: number) => {
    const wait = spinFrameMs(SPIN, dragRadPerPx(distance, height, FOV_DEG));
    let [last, draws, turned] = [0, 0, 0];
    for (let i = 0; i <= 10 * hz; i++) {
      const t = 1000 + (i * 1000) / hz;
      if (last && t - last < wait) continue;
      if (last) turned += (SPIN * (t - last)) / 1000;
      last = t;
      draws++;
    }
    return { fps: draws / 10, turned };
  };
  it("draws the resting spin at about 30 frames a second on any screen, at the same speed", () => {
    for (const hz of [60, 75, 120, 144, 240]) {
      const { fps, turned } = spin(hz, BASE_DISTANCE, 480);
      expect(fps).toBeGreaterThan(29);
      expect(fps).toBeLessThan(38);
      expect(turned).toBeCloseTo(SPIN * 10, 2);
    }
  });
  it("keeps every frame where the surface moves fast enough to show", () => {
    expect(spin(60, MIN_DISTANCE, 480).fps).toBeGreaterThan(59);
    expect(spin(60, BASE_DISTANCE, 1400).fps).toBeGreaterThan(59);
  });
});

describe("onDensityChange", () => {
  afterEach(() => void vi.unstubAllGlobals());
  it("reports every change of the pixel density, not just the first", () => {
    const queries: { media: string; fire: () => void }[] = [];
    vi.stubGlobal("window", { devicePixelRatio: 1 });
    vi.stubGlobal("matchMedia", (media: string) => ({ addEventListener: (_: string, l: () => void) => void queries.push({ media, fire: l }) }));
    const seen: number[] = [];
    onDensityChange(() => seen.push(window.devicePixelRatio));
    for (const d of [1.5, 2]) {
      Object.assign(window, { devicePixelRatio: d });
      queries[queries.length - 1].fire();
    }
    expect(seen).toEqual([1.5, 2]);
    expect(queries.map((q) => q.media)).toEqual(["(resolution: 1dppx)", "(resolution: 1.5dppx)", "(resolution: 2dppx)"]);
  });
});
