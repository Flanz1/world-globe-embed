import { Euler, Group, PerspectiveCamera, SphereGeometry, Vector3, type Mesh, type MeshPhongMaterial } from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RegionData } from "../src/shared/region.ts";
import type { Position } from "../src/shared/geo.ts";
import { hasContestedLayers, regionPaintLayers } from "../src/shared/region-paint.ts";
import { createGlobeOverlay, globeSegments, type GlobeOverlayOptions } from "../src/viewer/globe-overlay.ts";
import { FOV_DEG, MIN_DISTANCE } from "../src/shared/params.ts";
import * as patches from "../src/viewer/overlay-patch.ts";
import { samplingCanvas } from "./sampling-canvas.ts";

type Msg = { id: number; W: number; area: { x: number; y: number; w: number; h: number }; layers?: unknown[]; lineWidth: number; dim: boolean };

/** The paint worker: keeps the messages; reply() answers the last with a bitmap of the size asked for. */
class FakeWorker {
  static last: FakeWorker;
  sent: Msg[] = [];
  onmessage: (e: { data: unknown }) => void = () => {};
  onerror: () => void = () => {};
  constructor() {
    FakeWorker.last = this;
  }
  postMessage(m: Msg) {
    this.sent.push(m);
  }
  terminate() {}
  reply() {
    const { id, area } = this.sent[this.sent.length - 1];
    this.onmessage({ data: { id, bitmap: { width: area.w, height: area.h, close() {} } } });
  }
}

const square = (lon: number, lat: number, r = 1): Position[] => [[lon - r, lat - r], [lon + r, lat - r], [lon + r, lat + r], [lon - r, lat + r], [lon - r, lat - r]];
const region = (lon: number, lat: number, r = 1) =>
  ({ id: "x", name: "x", color: "#a00", fillOpacity: 0.3, legend: [], parts: [-1], geometry: { type: "Polygon", coordinates: [square(lon, lat, r)] } }) as unknown as RegionData;

function setup({ dim = false, workers = true, reg = region(20, 30) } = {}) {
  vi.stubGlobal("WebGL2RenderingContext", class {});
  vi.stubGlobal("OffscreenCanvas", workers ? class {} : undefined);
  vi.stubGlobal("createImageBitmap", () => {});
  vi.stubGlobal("Worker", FakeWorker);
  const canvases: { width: number; height: number }[] = [];
  vi.stubGlobal("document", {
    createElement: () => {
      const c = { width: 0, height: 0, getContext: () => Object.assign(samplingCanvas([]).ctx, { translate() {}, clearRect() {} }) };
      canvases.push(c);
      return c;
    },
  });
  const state = { distance: 1.25, band: { t0: 0, t1: Math.PI }, shift: 0, reg };
  const labels = { set: vi.fn() };
  const world = new Group();
  const kit = {
    ...patches,
    regionPaintLayers,
    hasContestedLayers,
    regionLabelPoints: () => [],
    mainLegendRows: () => [],
    makeVisibility: () => ({ hidden: new Set(), of: (r: RegionData) => r }),
    makeLabels: () => labels,
    makeLegend: () => ({ set() {}, onLayout() {} }),
  };
  const overlay = createGlobeOverlay({
    stage: { clientHeight: 480, querySelector: () => null },
    camera: new PerspectiveCamera(50, 1.5),
    gl: {},
    world,
    kit,
    R: { dim },
    device: { mobile: false },
    dpr: () => 1,
    maxTex: 16384,
    maxAniso: 1,
    wSegs: 128,
    rows: (f: number) => Math.max(2, Math.round(96 * f)),
    setCaps: () => {},
    band: () => state.band,
    shift: () => state.shift,
    texLimit: () => 8192,
    distance: () => state.distance,
    reg: () => state.reg,
    textureWant: () => (state.distance < 1.6 ? 8000 : 4096),
    earlyWorker: { get: () => null, set() {} },
    invalidate: () => {},
  } as unknown as GlobeOverlayOptions);
  overlay.drawRegion();
  const mesh = world.children[0] as Mesh;
  const map = () => (mesh.material as MeshPhongMaterial).map!;
  const segments = () => {
    const p = (mesh.geometry as unknown as { parameters: { widthSegments: number; heightSegments: number } }).parameters;
    return [p.widthSegments, p.heightSegments];
  };
  return { overlay, state, labels, mesh, map, segments, canvases, worker: FakeWorker.last };
}

describe("the globe's region overlay", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => void vi.unstubAllGlobals());

  it("paints and uploads a patch round the region, not the world", () => {
    const { worker, mesh, segments } = setup();
    const { W, area } = worker.sent[0];
    expect(W).toBeGreaterThan(8192); // as sharp as the screen…
    expect(area.w * area.h * 4).toBeLessThan(2 ** 21); // …for under 2 MB, where the whole world takes 128
    expect(mesh.visible).toBe(false);
    worker.reply();
    expect(mesh.visible).toBe(true);
    expect(segments()[0]).toBeLessThanOrEqual(3);
  });

  it("dims the whole world, as wide as before", () => {
    const { worker, segments, map } = setup({ dim: true });
    expect(worker.sent[0]).toMatchObject({ W: 8192, area: { x: 0, y: 0, w: 8192, h: 4096 }, dim: true });
    worker.reply();
    expect(segments()).toEqual([128, 96]);
    expect(map().repeat.y).toBe(1);
  });

  it("moves the mesh only when the new picture is in", () => {
    const { overlay, state, worker, mesh, map } = setup();
    worker.reply();
    const [geometry, image] = [mesh.geometry, map().image];
    state.reg = region(-120, -40, 12);
    overlay.drawRegion();
    expect(mesh.geometry).toBe(geometry);
    expect(map().image).toBe(image);
    worker.reply();
    expect(mesh.geometry).not.toBe(geometry);
    expect(map().image).not.toBe(image);
  });

  it("goes back to the whole band when the region reaches a pole, and to a patch after", () => {
    const { overlay, state, worker, segments, map } = setup();
    worker.reply();
    state.shift = 30;
    state.reg = region(20, 88);
    overlay.drawRegion();
    worker.reply();
    expect(segments()).toEqual([128, 96]);
    expect(map().offset.x).toBeCloseTo(-30 / 360);
    state.reg = region(20, 30);
    overlay.drawRegion();
    worker.reply();
    expect(segments()[0]).toBeLessThan(5);
    expect(map().offset.x).toBe(0);
  });

  it("follows the map's padding and shift at once, then cuts the patch to the globe's new cells", () => {
    const { overlay, state, worker, mesh } = setup();
    worker.reply();
    const geometry = mesh.geometry;
    state.band = { t0: 0.3, t1: 3 };
    state.shift = 12;
    overlay.buildOverlayGeometry();
    expect(mesh.geometry).not.toBe(geometry);
    expect(worker.sent).toHaveLength(2);
  });

  it("repaints on a zoom only when it needs to, and leaves the labels alone", () => {
    const { overlay, state, worker, labels } = setup();
    worker.reply();
    const calls = labels.set.mock.calls.length;
    overlay.zoomed();
    state.distance = 1.3;
    overlay.zoomed();
    expect(worker.sent).toHaveLength(1);
    state.distance = 2.2; // the borders would show at a quarter of their width
    overlay.zoomed();
    expect(worker.sent).toHaveLength(2);
    expect(worker.sent[1].layers).toBeUndefined();
    expect(labels.set.mock.calls).toHaveLength(calls);
  });

  it("paints the borders at their exact width again once the view is locked, wherever the last zoom left them", () => {
    const { overlay, state, worker } = setup();
    worker.reply();
    state.distance = 1.9;
    overlay.zoomed();
    worker.reply();
    state.distance = 1.75; // close enough while the reader zooms…
    overlay.zoomed();
    expect(worker.sent).toHaveLength(2);
    overlay.zoomed(true); // …but not to rest at
    expect(worker.sent).toHaveLength(3);
    expect(worker.sent[2].lineWidth).toBeLessThan(worker.sent[1].lineWidth);
    worker.reply();
    overlay.zoomed(true);
    expect(worker.sent).toHaveLength(3);
  });

  it("paints the same patch on this thread without workers, or when the worker fails", () => {
    const own = setup({ workers: false });
    expect(own.canvases).toHaveLength(1);
    expect(own.mesh.visible).toBe(true);
    const failed = setup();
    const { w, h } = failed.worker.sent[0].area;
    failed.worker.onerror();
    expect(failed.canvases).toMatchObject([{ width: w, height: h }]);
    expect(own.canvases).toMatchObject([{ width: w, height: h }]);
    expect(own.segments()).toEqual(failed.segments());
  });
});

describe("globeSegments", () => {
  /** The furthest, in pixels, that a facet of the globe shows a map position from where the 16384 tiles show it, zoomed in all the way. */
  function parting([w, h]: [number, number], width: number, height: number): number {
    const camera = new PerspectiveCamera(FOV_DEG, width / height, 0.1, 100);
    camera.position.z = MIN_DISTANCE;
    camera.updateMatrixWorld();
    const turn = new Euler(0.35, -2.06, 0);
    const mesh = new SphereGeometry(1, w, h);
    const { position, uv } = mesh.attributes;
    const index = mesh.index!;
    let worst = 0;
    for (let i = 0; i < index.count; i += 3) {
      const corners = [0, 1, 2].map((k) => index.getX(i + k));
      const mean = (get: (v: number) => number) => corners.reduce((a, v) => a + get(v), 0) / 3;
      const flat = new Vector3(mean((v) => position.getX(v)), mean((v) => position.getY(v)), mean((v) => position.getZ(v)));
      const [phi, theta] = [mean((v) => uv.getX(v)) * 2 * Math.PI, (1 - mean((v) => uv.getY(v))) * Math.PI];
      const tile = new Vector3(-Math.cos(phi) * Math.sin(theta), Math.cos(theta), Math.sin(phi) * Math.sin(theta)).multiplyScalar(1.0004);
      if (tile.applyEuler(turn).z < 1.0004 / MIN_DISTANCE) continue; // beyond the horizon
      const [a, b] = [flat.applyEuler(turn).project(camera), tile.project(camera)];
      if (Math.abs(b.x) > 1 || Math.abs(b.y) > 1) continue;
      worst = Math.max(worst, Math.hypot(((a.x - b.x) * width) / 2, ((a.y - b.y) * height) / 2));
    }
    return worst;
  }
  it("keeps the outline within two pixels of the map's tiles in a small desktop embed", () => {
    expect(parting([64, 48], 720, 480)).toBeGreaterThan(3); // what small embeds used to get
    expect(parting(globeSegments(false), 720, 480)).toBeLessThan(2);
    expect(parting(globeSegments(false), 1200, 480)).toBeLessThan(2.1);
  });
});
