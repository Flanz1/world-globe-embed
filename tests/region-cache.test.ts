import { describe, expect, it } from "vitest";
import { layerBlit, makeRegionLayer, sameLayer, type LayerKey } from "../src/viewer/region-cache.ts";

/** Where map-image (lon, lat) lands on the flat canvas, in device px (as flat.ts's sx/sy, times d). */
const screen = (v: { cx: number; cy: number; k: number }, lon: number, lat: number, w: number, h: number, d: number, ky: number) => ({
  x: d * ((lon - v.cx) * v.k + w / 2),
  y: d * ((v.cy - lat) * v.k * ky + h / 2),
});

describe("layerBlit", () => {
  it("moves a point painted for one view to where the new view shows it (zoom and pan, any dpr)", () => {
    const [w, h, d, ky] = [900, 500, 2, 1.25];
    const from = { cx: 10, cy: -5, k: 3 };
    for (const to of [{ cx: 12, cy: -4, k: 4.5 }, { cx: 0, cy: 20, k: 1.2 }, from]) {
      const { s, tx, ty } = layerBlit(from, to, w, h, d, ky);
      for (const [lon, lat] of [[10, -5], [40, 30], [-100, -60]]) {
        const a = screen(from, lon, lat, w, h, d, ky);
        const b = screen(to, lon, lat, w, h, d, ky);
        expect(s * a.x + tx).toBeCloseTo(b.x, 6);
        expect(s * a.y + ty).toBeCloseTo(b.y, 6);
      }
    }
  });
});

type Op = { op: string; args: unknown[] };
function fakeCtx() {
  const ops: Op[] = [];
  const rec = (op: string) => (...args: unknown[]) => void ops.push({ op, args });
  return { ops, setTransform: rec("setTransform"), clearRect: rec("clearRect"), drawImage: rec("drawImage") } as unknown as CanvasRenderingContext2D & { ops: Op[] };
}

describe("makeRegionLayer", () => {
  const key = (over: Partial<LayerKey> = {}): LayerKey => ({ spec: SPEC, dim: false, cx: 0, cy: 0, k: 2, w: 800, h: 400, d: 1, ...over });
  const SPEC = [{}];
  const setup = () => {
    const layerCtx = fakeCtx();
    let restore = () => {};
    const canvas = { width: 0, height: 0, getContext: () => layerCtx, addEventListener: (_: string, l: () => void) => void (restore = l) };
    let created = 0;
    let asked = 0;
    const layer = makeRegionLayer(() => asked++, () => (created++, canvas));
    let paints = 0;
    const paint = () => void paints++;
    return { layer, canvas, layerCtx, paint, paints: () => paints, created: () => created, restore: () => restore(), asked: () => asked };
  };

  it("paints once, then copies the cached layer while nothing it depends on changes", () => {
    const t = setup();
    const g = fakeCtx();
    expect(t.layer.draw(g, key(), t.paint)).toBe(true);
    expect(t.layer.draw(g, key(), t.paint)).toBe(false);
    expect(t.layer.draw(g, key(), t.paint)).toBe(false);
    expect(t.paints()).toBe(1);
    expect(t.created()).toBe(1);
    expect(g.ops.filter((o) => o.op === "drawImage")).toHaveLength(3);
    expect(t.canvas).toMatchObject({ width: 800, height: 400 });
  });

  it("repaints when the region, the view, the look or the canvas size changes", () => {
    const t = setup();
    const g = fakeCtx();
    t.layer.draw(g, key(), t.paint);
    for (const k of [key({ spec: [{}] }), key({ cx: 1 }), key({ cx: 1, k: 3 }), key({ cx: 1, k: 3, dim: true }), key({ cx: 1, k: 3, dim: true, w: 801 })]) t.layer.draw(g, k, t.paint);
    expect(t.paints()).toBe(6);
    t.layer.clear();
    t.layer.draw(g, key({ cx: 1, k: 3, dim: true, w: 801 }), t.paint);
    expect(t.paints()).toBe(7);
  });

  it("paints the layer in CSS px on a cleared canvas", () => {
    const t = setup();
    t.layer.draw(fakeCtx(), key({ d: 2, w: 1600, h: 800 }), t.paint);
    expect(t.layerCtx.ops.map((o) => o.op)).toEqual(["setTransform", "clearRect", "setTransform"]);
    expect(t.layerCtx.ops[2].args).toEqual([2, 0, 0, 2, 0, 0]);
  });

  it("while zooming, scales the cached layer instead of repainting; refuses when it doesn't match", () => {
    const t = setup();
    const g = fakeCtx();
    expect(t.layer.blit(g, { cx: 0, cy: 0, k: 3 }, SPEC, false, 800, 400, 1, 1)).toBe(false); // nothing cached yet
    t.layer.draw(g, key(), t.paint);
    g.ops.length = 0;
    expect(t.layer.blit(g, { cx: 0, cy: 0, k: 3 }, SPEC, false, 800, 400, 1, 1)).toBe(true);
    expect(g.ops[0]).toEqual({ op: "setTransform", args: [1.5, 0, 0, 1.5, -200, -100] });
    expect(t.paints()).toBe(1);
    expect(t.layer.blit(g, { cx: 0, cy: 0, k: 3 }, [{}], false, 800, 400, 1, 1)).toBe(false); // another region
    expect(t.layer.blit(g, { cx: 0, cy: 0, k: 3 }, SPEC, false, 640, 400, 1, 1)).toBe(false); // resized
    expect(t.layer.blit(g, { cx: 720, cy: 0, k: 3 }, SPEC, false, 800, 400, 1, 1)).toBe(false); // wrapped round
  });

  it("while dragging, moves the cached layer by whole pixels instead of repainting", () => {
    const t = setup();
    const g = fakeCtx();
    t.layer.draw(g, key(), t.paint);
    g.ops.length = 0;
    expect(t.layer.blit(g, { cx: -20.3, cy: 5.1, k: 2 }, SPEC, false, 800, 400, 1, 1)).toBe(true);
    expect(g.ops[0]).toEqual({ op: "setTransform", args: [1, 0, 0, 1, 41, 10] });
    expect(t.paints()).toBe(1);
  });

  it("asks for a new paint when the browser gives the layer's canvas back blank", () => {
    const t = setup();
    t.layer.draw(fakeCtx(), key(), t.paint);
    t.restore();
    expect(t.asked()).toBe(1);
    expect(t.layer.draw(fakeCtx(), key(), t.paint)).toBe(true);
    expect(t.paints()).toBe(2);
  });

  it("sameLayer compares the spec by identity", () => {
    expect(sameLayer(null, key())).toBe(false);
    expect(sameLayer(key(), key())).toBe(true);
    expect(sameLayer(key(), key({ spec: [{}] }))).toBe(false);
  });
});
