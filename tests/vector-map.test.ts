// The vector globe (src/viewer/vector-map.ts): its d3 projection must put every point on the pixel the WebGL globe's
// camera puts it (so regions, pins and the grid line up with the SVG map), and whole-map areas must stay filled over the
// ±180° edge at any zoom.
import { geoPath } from "d3-geo";
import sharp from "sharp";
import { Euler, PerspectiveCamera, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { convertSvg } from "../scripts/lib/svg-map.ts";
import { MIN_DISTANCE } from "../src/shared/params.ts";
import { globeProjection, partsOnGlobe, type GlobeView } from "../src/viewer/vector-map.ts";

const DEG = Math.PI / 180;
/** The view facing (lon, lat), as globe.ts's home() sets it. */
const facing = (lon: number, lat: number, distance: number, w = 1000, h = 700): GlobeView => ({ yaw: -Math.PI / 2 - lon * DEG, pitch: lat * DEG, distance, fov: 50, w, h });

/** Where globe.ts's camera puts (lon, lat): the same lat/lon → xyz convention, rotation and projection. */
function threeScreen(v: GlobeView, lon: number, lat: number): [number, number] {
  const camera = new PerspectiveCamera(v.fov, v.w / v.h, 0.1, 100);
  camera.position.set(0, 0, v.distance);
  camera.updateMatrixWorld();
  const c = Math.cos(lat * DEG);
  const p = new Vector3(c * Math.cos(lon * DEG), Math.sin(lat * DEG), -c * Math.sin(lon * DEG));
  p.applyEuler(new Euler(v.pitch, v.yaw, 0, "XYZ"));
  p.project(camera);
  return [((p.x + 1) / 2) * v.w, ((1 - p.y) / 2) * v.h];
}

describe("globeProjection", () => {
  it("matches the WebGL camera pixel for pixel", () => {
    const { projection, fit } = globeProjection();
    for (const v of [facing(0, 15, 2.8), facing(-150, 40, MIN_DISTANCE), facing(170, -60, 1.6, 400, 900)]) {
      fit(v);
      for (const [lon, lat] of [[0, 15], [-150, 40], [170, -60], [20, 10], [-140, 50], [175, -55]]) {
        const d3 = projection([lon, lat]);
        const g = threeScreen(v, lon, lat);
        // Only points on the camera's side of the horizon (d3 may still return the others).
        const near = new Vector3();
        const c = Math.cos(lat * DEG);
        near.set(c * Math.cos(lon * DEG), Math.sin(lat * DEG), -c * Math.sin(lon * DEG)).applyEuler(new Euler(v.pitch, v.yaw, 0, "XYZ"));
        if (near.z <= 1 / v.distance) continue;
        expect(d3![0]).toBeCloseTo(g[0], 4);
        expect(d3![1]).toBeCloseTo(g[1], 4);
      }
    }
  });

  it("knows how much of the sphere is on screen", () => {
    const { fit } = globeProjection();
    const far = fit(facing(0, 0, 2.8));
    expect(far.cap).toBeCloseTo(far.horizon, 6); // the whole visible hemisphere fits
    const near = fit(facing(0, 0, MIN_DISTANCE));
    expect(near.cap).toBeLessThan(near.horizon);
  });
});

describe("whole-map areas over the ±180° edge", () => {
  // An ocean over the whole artboard and a land square, as a map would have them.
  const { map } = convertSvg(`<svg viewBox="0 0 3600 1800"><rect width="3600" height="1800" fill="#224466"/><rect x="1700" y="800" width="200" height="200" fill="#ccaa77"/></svg>`);
  const paths = (proj: ReturnType<typeof globeProjection>["projection"]) =>
    map.layers[0].items
      .map((it) => {
        const coords = partsOnGlobe(it.p, it.k, map.q, 0, 1, { north: 0, south: 0, shift: 0 });
        return `<path fill="${map.styles[it.s].f}" d="${geoPath(proj)({ type: "MultiPolygon", coordinates: coords })}"/>`;
      })
      .join("");

  it.each([
    [-150, 12, 1.6],
    [180, 0, MIN_DISTANCE],
    [178, 5, 1.6],
    [-179, -40, 2.2],
    [0, 40, 1.6],
    [30, -89, MIN_DISTANCE],
    [90, 70, 2.8],
  ])("stay filled facing %s°, %s° from %s radii", async (lon, lat, d) => {
    const { projection, fit } = globeProjection();
    const v = facing(lon, lat, d, 200, 140);
    fit(v);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="140"><rect width="200" height="140" fill="#ffffff"/>${paths(projection)}</svg>`;
    const { data, info } = await sharp(Buffer.from(svg)).raw().toBuffer({ resolveWithObject: true });
    // The middle of the view is ocean (none of these face the land square, at lon −10..10, lat −10..10).
    const i = (70 * 200 + 100) * info.channels;
    expect([data[i], data[i + 1], data[i + 2]]).toEqual([0x22, 0x44, 0x66]);
  });
});
