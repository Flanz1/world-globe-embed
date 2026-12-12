/**
 * src/shared/hct.ts, directly: the sRGB, L* and contrast helpers and the edges of HCT → sRGB. (Round trips through HCT
 * and the generated schemes' contrast are in theme.test.ts.)
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_SCHEME, DEFAULT_SEED, contrast, hctFromHex, hexFromHct, hexFromRgb, lstarFromRgb, lstarFromY, rgbFromHct, rgbFromHex, schemeFromSeed, yFromLstar } from "../src/shared/hct.ts";

describe("sRGB and L*", () => {
  it("parses #rrggbb with or without the #, and refuses anything else", () => {
    expect(rgbFromHex("#ff8000")).toEqual([255, 128, 0]);
    expect(rgbFromHex(" 0A0b0C ")).toEqual([10, 11, 12]);
    expect(() => rgbFromHex("#abc")).toThrow(/#rrggbb/);
    expect(() => rgbFromHex("red")).toThrow();
  });

  it("writes two lower-case hex digits per channel", () => {
    expect(hexFromRgb([0, 10, 255])).toBe("#000aff");
    expect(hexFromRgb(rgbFromHex("#D06C67"))).toBe("#d06c67");
  });

  it("L* runs from 0 (black) to 100 (white), with mid grey at 18.4% luminance", () => {
    expect(lstarFromY(0)).toBeCloseTo(0);
    expect(lstarFromY(100)).toBeCloseTo(100);
    expect(lstarFromY(18.42)).toBeCloseTo(50, 1);
    for (const l of [0, 5, 8, 30, 50, 77, 100]) expect(lstarFromY(yFromLstar(l))).toBeCloseTo(l, 6);
    expect(lstarFromRgb([0, 0, 0])).toBeCloseTo(0);
    expect(lstarFromRgb([255, 255, 255])).toBeCloseTo(100);
  });

  it("contrast is the WCAG ratio, the same either way round", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21);
    expect(contrast("#777777", "#777777")).toBe(1);
    expect(contrast("#d06c67", "#191724")).toBeCloseTo(contrast("#191724", "#d06c67"));
  });
});

describe("HCT to sRGB", () => {
  it("gives greys for no chroma and black or white at the ends of tone", () => {
    expect(hexFromHct(120, 0, 50)).toBe("#777777");
    expect(hexFromHct(120, 40, 0)).toBe("#000000");
    expect(hexFromHct(120, 40, 100)).toBe("#ffffff");
  });

  it("wraps the hue", () => {
    expect(rgbFromHct(-30, 30, 60)).toEqual(rgbFromHct(330, 30, 60));
    expect(rgbFromHct(390, 30, 60)).toEqual(rgbFromHct(30, 30, 60));
  });

  it("keeps the asked tone (L*)", () => {
    for (const tone of [10, 40, 90]) expect(lstarFromRgb(rgbFromHct(200, 30, tone))).toBeCloseTo(tone, 0);
  });
});

describe("schemeFromSeed", () => {
  it("gives a copy of the default scheme for the default seed", () => {
    const light = schemeFromSeed(DEFAULT_SEED, false);
    expect(light).toEqual(DEFAULT_SCHEME.light);
    expect(light).not.toBe(DEFAULT_SCHEME.light);
    expect(schemeFromSeed(DEFAULT_SEED, true)).toEqual(DEFAULT_SCHEME.dark);
  });

  it("keeps the seed's hue in the primary colour, light at tone 40 and dark at 80", () => {
    const seed = "#2e7d32";
    const { hue } = hctFromHex(seed);
    const light = hctFromHex(schemeFromSeed(seed, false).primary);
    const dark = hctFromHex(schemeFromSeed(seed, true).primary);
    expect(Math.abs(light.hue - hue)).toBeLessThan(5);
    expect(light.tone).toBeCloseTo(40, 0);
    expect(dark.tone).toBeCloseTo(80, 0);
  });
});
