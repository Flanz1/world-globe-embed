/**
 * src/shared/params.ts, directly: colour and padding parsing, the boolean and number URL forms, and the camera framing
 * the poster shares with the 3D globe. (applyParams' slot overrides, parseBg and ?view= are in pages.test.ts; routes in
 * routes.test.ts; ?inset= in inset.test.ts.)
 */
import { describe, expect, it } from "vitest";
import { BASE_DISTANCE, MAX_DISTANCE, MAX_PAD, MIN_DISTANCE, ZOOM_MAX, ZOOM_MIN, applyParams, clamp, clampPadding, diameterFraction, distanceForZoom, dragRadPerPx, parseHex, parseView, posterVars } from "../src/shared/params.ts";
import { DEFAULT_VIEW } from "../src/shared/types.ts";

describe("colours", () => {
  it("parseHex takes #rgb, #rgba, #rrggbb and #rrggbbaa (with or without #), nothing else", () => {
    expect(parseHex("abc")).toBe("#abc");
    expect(parseHex(" #A1B2C3D4 ")).toBe("#A1B2C3D4");
    expect(parseHex("transparent")).toBeUndefined();
    expect(parseHex("#abcde")).toBeUndefined();
    expect(parseHex("red")).toBeUndefined();
    expect(parseHex(null)).toBeUndefined();
  });
});

describe("clamp and clampPadding", () => {
  it("clamp keeps a number in range", () => {
    expect(clamp(5, 0, 3)).toBe(3);
    expect(clamp(-1, 0, 3)).toBe(0);
    expect(clamp(2, 0, 3)).toBe(2);
  });

  it("clampPadding keeps each band between 0 and MAX_PAD, so some map always shows", () => {
    expect(clampPadding(80, -5)).toEqual({ north: MAX_PAD, south: 0 });
    expect(clampPadding(10, 20)).toEqual({ north: 10, south: 20 });
  });
});

describe("parseView", () => {
  it("is globe or flat", () => {
    expect(parseView("globe")).toBe("globe");
    expect(parseView("flat")).toBe("flat");
    expect(parseView("Flat")).toBeUndefined();
    expect(parseView(undefined)).toBeUndefined();
  });
});

describe("applyParams: the URL forms", () => {
  it("reads booleans as 1/true and 0/false, and ignores anything else", () => {
    expect(applyParams({ ...DEFAULT_VIEW, grid: false, controls: true }, "?grid=true&controls=false&legend=yes")).toMatchObject({ grid: true, controls: false, legend: DEFAULT_VIEW.legend });
  });

  it("clamps numbers to their range and ignores blanks and junk", () => {
    const out = applyParams(DEFAULT_VIEW, `?lon=-500&zoom=99&north=-3&shift=%20&pole=%23123456&lat=`);
    expect(out).toMatchObject({ lon: -180, zoom: ZOOM_MAX, north: 0, shift: DEFAULT_VIEW.shift, pole: "#123456", lat: DEFAULT_VIEW.lat });
    expect(applyParams(DEFAULT_VIEW, "?zoom=0").zoom).toBe(ZOOM_MIN);
  });

  it("returns a copy and leaves the slot's defaults alone", () => {
    const base = { ...DEFAULT_VIEW };
    const out = applyParams(base, "?grid=1");
    expect(out).not.toBe(base);
    expect(base).toEqual(DEFAULT_VIEW);
  });
});

describe("camera framing", () => {
  it("distanceForZoom is BASE_DISTANCE at zoom 1, within the camera's limits", () => {
    expect(distanceForZoom(1)).toBe(BASE_DISTANCE);
    expect(distanceForZoom(ZOOM_MAX)).toBeCloseTo(MIN_DISTANCE);
    expect(distanceForZoom(100)).toBe(MIN_DISTANCE);
    expect(distanceForZoom(0.01)).toBe(MAX_DISTANCE);
  });

  it("diameterFraction is the globe's share of the shorter side, bigger when nearer", () => {
    // At distance d a unit sphere's angular radius is asin(1/d); the 50° field of view spans the shorter side.
    expect(diameterFraction(2)).toBeCloseTo(Math.tan(Math.PI / 6) / Math.tan((25 * Math.PI) / 180));
    expect(diameterFraction(MIN_DISTANCE)).toBeGreaterThan(diameterFraction(BASE_DISTANCE));
    expect(diameterFraction(BASE_DISTANCE)).toBeGreaterThan(diameterFraction(MAX_DISTANCE));
  });

  it("posterVars centres the poster on the longitude and fits it in the padded band", () => {
    expect(posterVars({ lon: 0, north: 0, south: 0 })).toEqual({ "--px": "50.00%", "--ph": "100.00%", "--py": "50%" });
    expect(posterVars({ lon: -90, north: 0, south: 0 })["--px"]).toBe("0.00%");
    // A shift east moves the map the other way under the same view.
    expect(posterVars({ lon: 0, north: 0, south: 0, shift: 90 })["--px"]).toBe("0.00%");
    expect(posterVars({ lon: 0, north: 10, south: 30 })).toMatchObject({ "--ph": "60.00%", "--py": "25.00%" });
    // Padding past MAX_PAD is clamped as in the viewer.
    expect(posterVars({ lon: 0, north: 90, south: 0 })["--ph"]).toBe(`${(100 - MAX_PAD).toFixed(2)}%`);
  });

  it("dragRadPerPx keeps the point under the pointer on it", () => {
    for (const distance of [MIN_DISTANCE, BASE_DISTANCE, MAX_DISTANCE]) {
      const [height, fov] = [900, 50];
      const a = 10 * dragRadPerPx(distance, height, fov);
      // Where the surface point that faced the camera lands after turning by `a`, in pixels from the centre.
      const px = ((height / 2 / Math.tan((fov / 2) * (Math.PI / 180))) * Math.sin(a)) / (distance - Math.cos(a));
      expect(px).toBeCloseTo(10, 1);
    }
  });
});
