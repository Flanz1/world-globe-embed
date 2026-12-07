import { describe, expect, it } from "vitest";
import { angleBetween, imageToGlobe, lonDelta, type Position } from "../src/shared/geo.ts";
import {
  densify,
  flatFootprint,
  globeCentre,
  globeFootprint,
  insetSize,
  insetWanted,
  onLimb,
  orthoInverse,
  orthoProject,
  ringOnDisc,
  viewCentre,
  viewFootprint,
  wholeWorldVisible,
  type InsetView,
} from "../src/shared/inset.ts";
import { BASE_DISTANCE, distanceForZoom, parseInset } from "../src/shared/params.ts";

const DEG = Math.PI / 180;
const NO_FRAME = { north: 0, south: 0, shift: 0 };
/** The globe viewer's own way of facing a place (viewer/globe.ts home()). */
const facing = (lon: number, lat: number) => ({ yaw: -Math.PI / 2 - lon * DEG, pitch: lat * DEG });

describe("?inset", () => {
  it("reads 1/true and 0/false, and nothing else", () => {
    expect(parseInset("?inset=1")).toBe(true);
    expect(parseInset("?region=a&inset=true")).toBe(true);
    expect(parseInset("?inset=0")).toBe(false);
    expect(parseInset("?inset=false")).toBe(false);
    expect(parseInset("?inset=yes")).toBeUndefined();
    expect(parseInset("")).toBeUndefined();
  });
  it("is on for region embeds and off for plain ones, unless the param says otherwise", () => {
    expect(insetWanted(undefined, true)).toBe(true);
    expect(insetWanted(undefined, false)).toBe(false);
    expect(insetWanted(false, true)).toBe(false);
    expect(insetWanted(true, false)).toBe(true);
  });
});

describe("insetSize", () => {
  it("is hidden under 320×240", () => {
    expect(insetSize(319, 600)).toBe(0);
    expect(insetSize(600, 239)).toBe(0);
    expect(insetSize(320, 240)).toBeGreaterThan(0);
  });
  it("is 64 on narrow or short embeds, 80 on medium ones and 96 on roomy ones", () => {
    expect(insetSize(360, 240)).toBe(64);
    expect(insetSize(375, 667)).toBe(64);
    expect(insetSize(600, 400)).toBe(80);
    expect(insetSize(900, 520)).toBe(96);
    expect(insetSize(1600, 900)).toBe(96);
  });
  it("shrinks to the room above the corner buttons, and hides when there is too little", () => {
    expect(insetSize(900, 520, 70)).toBe(70);
    expect(insetSize(900, 520, 200)).toBe(96);
    expect(insetSize(900, 520, 54)).toBe(54);
    expect(insetSize(900, 520, 47)).toBe(0);
    expect(insetSize(900, 520, -10)).toBe(0);
  });
});

describe("orthographic projection", () => {
  it("puts the centre in the middle, facing the viewer", () => {
    const p = orthoProject([30, 20], [30, 20]);
    expect(p.x).toBeCloseTo(0);
    expect(p.y).toBeCloseTo(0);
    expect(p.z).toBeCloseTo(1);
  });
  it("puts east on the right and north up", () => {
    expect(orthoProject([40, 0], [0, 0]).x).toBeGreaterThan(0);
    expect(orthoProject([-40, 0], [0, 0]).x).toBeLessThan(0);
    expect(orthoProject([0, 40], [0, 0]).y).toBeGreaterThan(0);
    expect(orthoProject([0, -40], [0, 0]).y).toBeLessThan(0);
    expect(orthoProject([90, 0], [0, 0]).x).toBeCloseTo(1);
  });
  it("sends the far side behind (z < 0)", () => {
    expect(orthoProject([180, 0], [0, 0]).z).toBeLessThan(0);
    expect(orthoProject([100, 0], [0, 0]).z).toBeLessThan(0);
    expect(orthoProject([80, 0], [0, 0]).z).toBeGreaterThan(0);
  });
  it("inverts: every visible place comes back", () => {
    for (const centre of [[0, 0], [150, 40], [-170, -60], [20, 89]] as Position[])
      for (const p of [[0, 0], [150, 40], [179, -10], [-120, 70], [30, -80]] as Position[]) {
        const o = orthoProject(p, centre);
        if (o.z < 0.05) continue;
        const back = orthoInverse(o.x, o.y, centre)!;
        expect(angleBetween(back, p)).toBeLessThan(1e-6);
      }
  });
  it("has no inverse outside the disc", () => {
    expect(orthoInverse(1, 1, [0, 0])).toBeNull();
    const mid = orthoInverse(0, 0, [12, 34])!;
    expect(mid[0]).toBeCloseTo(12, 9);
    expect(mid[1]).toBeCloseTo(34, 9);
  });
  it("pulls a far-side point to the edge in its own direction", () => {
    const [x, y] = onLimb(-0.3, 0.3);
    expect(Math.hypot(x, y)).toBeCloseTo(1);
    expect(x).toBeLessThan(0);
    expect(y).toBeGreaterThan(0);
    expect(onLimb(0, 0)).toEqual([1, 0]);
  });
});

describe("densify and ringOnDisc", () => {
  it("splits long edges, the short way round the date line", () => {
    const out = densify([[170, 0], [-170, 0]], 5);
    expect(out[0]).toEqual([170, 0]);
    expect(out[out.length - 1]).toEqual([-170, 0]);
    // 20° apart across 180°: four steps of 5°, never a step the long way (340°).
    expect(out).toHaveLength(5);
    for (let i = 1; i < out.length; i++) expect(Math.abs(lonDelta(out[i - 1][0], out[i][0]))).toBeLessThanOrEqual(5.0001);
  });
  it("keeps short edges and a lone position", () => {
    expect(densify([[0, 0], [1, 1]], 3)).toEqual([[0, 0], [1, 1]]);
    expect(densify([[5, 5]])).toEqual([[5, 5]]);
    expect(densify([])).toEqual([]);
  });
  it("draws a ring on the disc, following the map's padding and shift", () => {
    // A box 10° wide at the equator of the image, centred on the disc: with no frame it is centred on the disc.
    const ring: Position[] = [[-5, -5], [5, -5], [5, 5], [-5, 5], [-5, -5]];
    const flat = ringOnDisc(ring, [0, 0], NO_FRAME);
    const xs = flat.map((p) => p[0]);
    expect(Math.min(...xs)).toBeCloseTo(-Math.sin(5 * DEG), 1);
    // The same ring on a map shifted 40° east lands 40° east on the planet.
    const shifted = ringOnDisc(ring, [40, 0], { north: 0, south: 0, shift: 40 });
    flat.forEach((p, i) => {
      expect(shifted[i][0]).toBeCloseTo(p[0], 6);
      expect(shifted[i][1]).toBeCloseTo(p[1], 6);
    });
  });
  it("squeezes into the band between padded poles", () => {
    const top = ringOnDisc([[0, 90], [0, 90]], [0, 0], { north: 20, south: 0, shift: 0 })[0];
    // Image latitude 90 sits 20% of the way down from the pole: 90 - 36 = 54° on the planet.
    expect(top[1]).toBeCloseTo(Math.sin(54 * DEG), 6);
  });
  it("drops points closer than the minimum step but keeps the last", () => {
    const dense: Position[] = Array.from({ length: 200 }, (_, i) => [i * 0.01, 0]);
    const out = ringOnDisc(dense, [0, 0], NO_FRAME, 0.01);
    expect(out.length).toBeLessThan(40);
    expect(out[out.length - 1][0]).toBeCloseTo(Math.sin(1.99 * DEG), 6);
  });
  it("keeps far-side points on the edge of the disc", () => {
    const out = ringOnDisc([[170, 0], [175, 0], [180, 0]], [0, 0], NO_FRAME);
    for (const [x, y] of out) expect(Math.hypot(x, y)).toBeCloseTo(1, 6);
  });
});

describe("what the globe view shows", () => {
  it("faces the place the viewer turned to", () => {
    for (const [lon, lat] of [[0, 0], [150, 40], [-170, -60], [90, 10], [-30, 80]]) {
      const { yaw, pitch } = facing(lon, lat);
      const c = globeCentre(yaw, pitch);
      expect(c[1]).toBeCloseTo(lat, 6);
      expect(angleBetween(c, [lon, lat])).toBeLessThan(1e-6);
    }
  });
  const globe = (lon: number, lat: number, zoom: number, w = 800, h = 500): Extract<InsetView, { kind: "globe" }> => ({ kind: "globe", ...facing(lon, lat), distance: distanceForZoom(zoom), w, h });
  it("is a closed outline around the centre, smaller when zoomed in", () => {
    const wide = globeFootprint(globe(150, 40, 1))[0];
    const near = globeFootprint(globe(150, 40, 2.2))[0];
    expect(wide.closed).toBe(true);
    const radius = (pts: Position[]) => Math.max(...pts.map((p) => angleBetween(p, [150, 40])));
    expect(radius(near.pts)).toBeLessThan(radius(wide.pts));
    // Zoomed in, the outline is the stage's corners cast on the sphere: wider than tall in a landscape stage.
    const lons = near.pts.map((p) => Math.abs(((p[0] - 150 + 540) % 360) - 180));
    const lats = near.pts.map((p) => Math.abs(p[1] - 40));
    expect(Math.max(...lons)).toBeGreaterThan(Math.max(...lats));
  });
  it("is symmetrical about the centre it faces (equator, prime meridian)", () => {
    const pts = globeFootprint(globe(0, 0, 2.2, 600, 600))[0].pts;
    const mean = pts.reduce((a, p) => [a[0] + p[0], a[1] + p[1]], [0, 0]);
    expect(mean[0] / pts.length).toBeCloseTo(0, 1);
    expect(mean[1] / pts.length).toBeCloseTo(0, 1);
  });
  it("follows the horizon when the stage is wider than the globe", () => {
    // Far out (distance 6) in a landscape stage the globe is a disc inside it: every edge point sits on the limb.
    const pts = globeFootprint({ kind: "globe", ...facing(0, 0), distance: 6, w: 900, h: 400 })[0].pts;
    const horizon = Math.acos(1 / 6) / DEG;
    for (const p of pts) expect(angleBetween(p, [0, 0])).toBeLessThan(horizon + 1e-6);
    expect(pts.some((p) => Math.abs(angleBetween(p, [0, 0]) - horizon) < 1e-6)).toBe(true);
  });
  it("sees the whole globe when it fits the stage's shorter side, and not when it is cut off", () => {
    const at = (d: number, w = 800, h = 500): InsetView => ({ kind: "globe", yaw: 0, pitch: 0, distance: d, w, h });
    expect(wholeWorldVisible(at(6))).toBe(true);
    expect(wholeWorldVisible(at(BASE_DISTANCE))).toBe(true); // default zoom: the globe sits inside the stage
    expect(wholeWorldVisible(at(distanceForZoom(1.5)))).toBe(false); // the edge of the stage cuts the globe
    expect(wholeWorldVisible(at(distanceForZoom(1.5), 300, 700))).toBe(false); // portrait: its shorter side is what counts
    expect(wholeWorldVisible(at(distanceForZoom(1.1), 300, 700))).toBe(true);
  });
});

describe("what the flat view shows", () => {
  const flat = (cx: number, cy: number, k: number, w = 800, h = 500, aspect = 2): Extract<InsetView, { kind: "flat" }> => ({ kind: "flat", cx, cy, k, ky: 2 / aspect, w, h });
  it("is the stage's rectangle, moved onto the globe by the map's padding and shift", () => {
    // 40 px per degree on 800×500: 20° × 12.5° around (100, 20), shifted 30° east.
    const line = flatFootprint(flat(100, 20, 40), { north: 0, south: 0, shift: 30 })[0];
    expect(line.closed).toBe(true);
    const lons = line.pts.map((p) => p[0]);
    const lats = line.pts.map((p) => p[1]);
    expect(Math.min(...lons)).toBeCloseTo(100 - 10 + 30);
    expect(Math.max(...lons)).toBeCloseTo(100 + 10 + 30);
    expect(Math.min(...lats)).toBeCloseTo(20 - 6.25);
    expect(Math.max(...lats)).toBeCloseTo(20 + 6.25);
  });
  it("wraps across the date line", () => {
    const line = flatFootprint(flat(179, 0, 40), NO_FRAME)[0];
    expect(line.pts.some((p) => p[0] < -170)).toBe(true);
    expect(line.pts.some((p) => p[0] > 170)).toBe(true);
    const c = viewCentre(flat(179, 0, 40), NO_FRAME);
    expect(c).toEqual([179, 0]);
  });
  it("stops at the poles", () => {
    const line = flatFootprint(flat(0, 85, 20), NO_FRAME)[0];
    expect(Math.max(...line.pts.map((p) => p[1]))).toBeCloseTo(90);
  });
  it("is two open lines when the view spans every longitude", () => {
    const lines = flatFootprint(flat(0, 30, 2.5, 900, 300), NO_FRAME);
    expect(lines).toHaveLength(2);
    expect(lines.every((l) => !l.closed)).toBe(true);
    expect(lines[0].pts[0][0]).toBeCloseTo(-180);
    expect(lines[0].pts[lines[0].pts.length - 1][0]).toBeCloseTo(180);
  });
  it("runs the top and bottom lines all the way round when the view spans every longitude", () => {
    const lines = flatFootprint(flat(0, 30, 2.5, 900, 300), NO_FRAME);
    for (const l of lines) {
      const lons = l.pts.map((p) => p[0]);
      // Not a dot at the date line: points all the way round, none more than a few degrees apart.
      expect(Math.min(...lons)).toBeCloseTo(-180);
      expect(Math.max(...lons)).toBeCloseTo(180);
      for (let i = 1; i < lons.length; i++) expect(lons[i] - lons[i - 1]).toBeGreaterThan(0);
      for (let i = 1; i < lons.length; i++) expect(lons[i] - lons[i - 1]).toBeLessThanOrEqual(3 + 1e-9);
    }
  });
  it("outlines the side of the globe it shows when it is more than half the world wide", () => {
    // 200° × 62.5° around (0, 0): its top edge goes from -100 to 100 by way of 0, not round the back by way of 180.
    const line = flatFootprint(flat(0, 0, 4), NO_FRAME)[0];
    const top = line.pts.filter((p) => p[1] > 31);
    expect(top.some((p) => Math.abs(p[0]) < 3)).toBe(true);
    expect(top.every((p) => Math.abs(p[0]) <= 100 + 1e-9)).toBe(true);
  });
  it("still densifies the short way round by default", () => {
    expect(densify([[170, 0], [-170, 0]], 5).every((p) => p[0] >= 170 || p[0] <= -170)).toBe(true);
    expect(densify([[170, 0], [190, 0]], 5, false).map((p) => p[0])).toEqual([170, 175, 180, 185, 190]);
  });
  it("sees the whole world only when it spans every longitude and latitude", () => {
    const min = 800 / 360; // flatMinK for a 2:1 map in an 800×400 stage
    expect(wholeWorldVisible(flat(0, 0, min, 800, 400))).toBe(true);
    expect(wholeWorldVisible(flat(0, 0, min * 3, 800, 400))).toBe(false);
  });
  it("hands both views to viewFootprint and viewCentre", () => {
    expect(viewFootprint(flat(0, 0, 40), NO_FRAME)[0].closed).toBe(true);
    expect(viewFootprint({ kind: "globe", ...facing(0, 0), distance: 2, w: 500, h: 500 }, NO_FRAME)[0].closed).toBe(true);
    expect(viewCentre({ kind: "globe", ...facing(150, 40), distance: 2, w: 500, h: 500 }, NO_FRAME)[1]).toBeCloseTo(40);
    expect(viewCentre(flat(10, 20, 40), { north: 0, south: 0, shift: 40 })).toEqual(imageToGlobe([10, 20], { north: 0, south: 0, shift: 40 }));
  });
});
