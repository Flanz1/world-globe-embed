import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditorCtx } from "../src/admin/editor/ctx.ts";
import { createGestureState } from "../src/admin/editor/gesture-state.ts";
import { History, insertVertex, moveVertices, setLocked, stateOf, translate, vkey, type Parts, type VRef } from "../src/admin/editor/model.ts";
import { createSnapPrefs } from "../src/admin/editor/snap-prefs.ts";
import { createToolState } from "../src/admin/editor/tool-state.ts";
import { createViewState } from "../src/admin/editor/view-state.ts";
import type { Position } from "../src/shared/geo.ts";
import type { RegionFeature } from "../src/shared/region.ts";
import { countCalls, recordingCanvas, type RecordingCanvas } from "./recording-canvas.ts";

/**
 * What a frame of the editor's map costs, in canvas calls and not in time (src/admin/editor/render.ts), and that the
 * pictures it keeps between frames never show anything else than painting everything would.
 */
const g = globalThis as Record<string, unknown>;
const saved = { location: g.location, window: g.window, document: g.document, requestAnimationFrame: g.requestAnimationFrame, cancelAnimationFrame: g.cancelAnimationFrame };
g.location = { href: "http://localhost/admin/", pathname: "/admin/", search: "", hash: "" };
/** An element nobody looks at. */
const el = () => ({ dataset: {}, style: {}, classList: { toggle: () => {} }, setAttribute: () => {}, replaceChildren: () => {}, append: () => {}, querySelectorAll: () => [] }) as unknown as HTMLElement;
let frames: (() => void)[] = [];
let timers: (() => void)[] = [];
Object.assign(g, {
  window: { devicePixelRatio: 1, setTimeout: (f: () => void) => timers.push(f), clearTimeout: (id: number) => id && (timers[id - 1] = () => {}) },
  document: { createElement: (tag: string) => (tag === "canvas" ? recordingCanvas() : el()) },
  requestAnimationFrame: (f: () => void) => frames.push(f),
  cancelAnimationFrame: () => (frames = []),
});
afterAll(() => Object.assign(g, saved));

const { createRender } = await import("../src/admin/editor/render.ts");
const { createSnapTargets } = await import("../src/admin/editor/snap-targets.ts");
const { createHitTest } = await import("../src/admin/editor/hit-test.ts");
const { attachPointerDown } = await import("../src/admin/editor/pointer-down.ts");
const { attachPointerMove } = await import("../src/admin/editor/pointer-move.ts");
const { attachPointerUp } = await import("../src/admin/editor/pointer-up.ts");
const { snapRing } = await import("../src/admin/editor/snap.ts");

const W = 1200;
const H = 700;

/** `cols` × `rows` parts of 24 vertices each, with sea between them (every tenth pair shares a border point). */
const islands = (cols: number, rows: number): RegionFeature =>
  ({
    type: "Feature",
    id: "test",
    properties: { slot: "globe", map: "m", color: "#c0392b", fillOpacity: 0.35, partLocked: Array.from({ length: cols * rows }, () => false), legend: [{ label: "A", color: "#2e86de" }] },
    geometry: {
      type: "MultiPolygon",
      coordinates: Array.from({ length: cols * rows }, (_, p) => {
        const [x, y] = [(p % cols) * 5 - (cols * 5) / 2, Math.floor(p / cols) * 5 - (rows * 5) / 2];
        const side = (ax: number, ay: number, bx: number, by: number) => Array.from({ length: 6 }, (_, i) => [x + ax + ((bx - ax) * i) / 6, y + ay + ((by - ay) * i) / 6]);
        const ring = [...side(0, 0, 4, 0), ...side(4, 0, 4, 4), ...side(4, 4, 0, 4), ...side(0, 4, 0, 0)];
        if (p % 10 === 0) ring[6] = [x + 5, y];
        return [[...ring, ring[0]]];
      }),
    },
  }) as unknown as RegionFeature;
const neighbour = { ...islands(2, 1), id: "under", properties: { ...islands(2, 1).properties, color: "#27ae60" } } as RegionFeature;

function open(f: RegionFeature, k = 8) {
  const canvas = Object.assign(new EventTarget(), recordingCanvas(W, H), { style: {}, getBoundingClientRect: () => ({ left: 0, top: 0 }) });
  // (Object.assign copied the sizes as plain values: the render code only sets them when the window changes.)
  const picture = recordingCanvas(W, H);
  Object.defineProperties(canvas, { ops: { get: () => picture.ops }, width: { get: () => picture.width, set: (v: number) => (picture.width = v) }, height: { get: () => picture.height, set: (v: number) => (picture.height = v) } });
  const hist = new History(stateOf(f));
  const cam = createViewState();
  cam.view = { cx: 0, cy: 0, k };
  const [tsel, gest, prefs] = [createToolState(), createGestureState(), createSnapPrefs()];
  const at: string[] = [];
  let hidden = false;
  const tool = { active: () => false, reposition: () => {}, draw: () => {}, slide: () => {} };
  const base = {
    hist, cam, tsel, gest, prefs, ky: 1, spot: null, spotBar: null, neighbours: [neighbour], live: null, doc: { isNew: false }, slot: {}, frame: { up: 0, right: 0, down: 0, left: 0 }, aspect: 2,
    canvas, mainCtx: picture.getContext(), pointers: new Map(), baseMap: { img: null, imgW: 0, upgrading: false, tileVersion: 0 }, simp: { preview: null as Parts | null },
    size: () => ({ w: W, h: H, vw: W }),
    sx: (lon: number) => W / 2 + (lon - cam.view.cx) * cam.view.k,
    sy: (lat: number) => H / 2 - (lat - cam.view.cy) * cam.view.k,
    wx: (x: number) => cam.view.cx + (x - W / 2) / cam.view.k,
    wy: (y: number) => cam.view.cy - (y - H / 2) / cam.view.k,
    nearest: (lon: number, near: number) => lon + 360 * Math.round((near - lon) / 360),
    local: (e: { clientX: number; clientY: number }) => ({ x: e.clientX, y: e.clientY }),
    parts: () => hist.state.parts, pickedNow: () => [], groupsNow: () => hist.state.props.layerGroups ?? [], coastActive: () => false,
    setHoverPart: (p: number) => {
      if (p === tsel.hoverPart) return;
      tsel.hoverPart = p;
      c.draw();
    },
    setMsg: () => {}, changed: () => c.draw(), syncLayerBar: () => {}, histTitles: () => {}, selectPart: () => {},
    pinsLayer: { draw: () => {}, hover: () => {} }, overlays: { visible: () => !hidden }, toolFacts: {},
    hint: { set: () => {}, at: (t: string) => void at.push(t) }, zoomCtl: { setPercent: () => {} }, palette: { sync: () => {} }, side: { badge: () => {} },
    ui: new Proxy({}, { get: el }), dlg: { isConnected: true, querySelectorAll: () => [] }, tiles: { update: () => {}, draw: () => {} },
    pinTool: tool, routeTool: tool, commentTool: tool, combineTool: { state: null }, lineTarget: () => false,
  };
  const c = base as unknown as EditorCtx;
  Object.assign(c, createRender(c), createSnapTargets(c), createHitTest(c));
  /** Runs the frame that was asked for: false when none was. */
  const frame = (): boolean => {
    const due = frames;
    frames = [];
    due.forEach((f) => f());
    return due.length > 0;
  };
  const move = (lon: number, lat: number) => canvas.dispatchEvent(Object.assign(new Event("pointermove"), { clientX: c.sx(lon), clientY: c.sy(lat), pointerId: 1, ctrlKey: false, metaKey: false }));
  /** The same state painted by an editor that has kept nothing. */
  const afresh = (): string[] => {
    const blank = recordingCanvas(W, H);
    const c2 = { ...c, canvas: blank, mainCtx: blank.getContext(), prefs: { ...createSnapPrefs(), snapOn: prefs.snapOn, gridOn: prefs.gridOn } } as unknown as EditorCtx;
    Object.assign(c2, createSnapTargets(c2), createRender(c2));
    c2.draw();
    frame();
    return blank.ops;
  };
  return { c, base, canvas: canvas as unknown as RecordingCanvas & EventTarget, frame, move, at, afresh, hideOthers: (v: boolean) => (hidden = v) };
}

beforeEach(() => {
  frames = [];
  timers = [];
});

describe("a pointer moving over a map of 200 parts", () => {
  const setup = (k?: number) => {
    const e = open(islands(20, 10), k);
    attachPointerMove(e.c);
    attachPointerUp(e.c);
    e.c.draw();
    e.frame();
    return e;
  };

  it("paints nothing while the part under it stays the same, and says where it is", () => {
    const e = setup();
    e.move(2, 2);
    expect(e.frame()).toBe(true);
    const n = e.at.length;
    for (const x of [2.1, 2.2, 2.3]) e.move(x, 2);
    expect(e.frame()).toBe(false);
    expect(e.at.slice(n)).toEqual(["lon 2.1, lat 2", "lon 2.2, lat 2", "lon 2.3, lat 2"]);
    // Out to sea and along: one frame to take the outline away, none after.
    e.move(4.5, 4.5);
    expect(e.frame()).toBe(true);
    e.move(4.6, 4.6);
    expect(e.frame()).toBe(false);
    // Off the map: the readout goes, and nothing was painted that has to.
    e.canvas.dispatchEvent(new Event("pointerleave"));
    expect(e.frame()).toBe(false);
    expect(e.at.at(-1)).toBe("");
  });

  it("repaints one outline and the badges when it gets to another part, not the parts and handles", () => {
    const e = setup();
    const first = countCalls(() => (e.base.baseMap.tileVersion++, e.c.draw(), e.frame()));
    expect(first.lineTo).toBeGreaterThan(200 * 23);
    e.move(2, 2);
    const hover = countCalls(() => e.frame());
    expect(hover.lineTo).toBeLessThan(200);
    expect(hover.fillRect ?? 0).toBeLessThan(10);
    expect(hover.strokeRect ?? 0).toBe(0);
    expect(hover.drawImage).toBeLessThanOrEqual(2);
  });

  it("a drawing tool paints only for the snap ring and the outline being drawn", () => {
    const e = setup(40);
    e.c.tsel.tool = "polygon";
    e.move(4.5, 4.5);
    expect(e.frame()).toBe(false);
    // Near a corner: the ring shows, and stays the same picture while the pointer stays near it.
    e.move(0.1, 0.1);
    expect(e.frame()).toBe(true);
    e.move(0.2, 0.1);
    expect(e.frame()).toBe(false);
    e.move(4.5, 4.5);
    expect(e.frame()).toBe(true);
    // With an outline under way the line to the pointer follows it, over parts that aren't painted again.
    e.c.gest.drawing = [[4.5, 4.5], [4.5, 9.5]];
    e.c.gest.drawSnaps = [null, null];
    for (const x of [4.6, 4.7]) {
      e.move(x, 9.5);
      expect(countCalls(() => expect(e.frame()).toBe(true)).lineTo).toBeLessThan(200);
    }
  });
});

describe("a map of 200 parts", () => {
  it("draws few handles zoomed out, all of them close up, and the selected ones always", () => {
    const e = open(islands(20, 10), 2);
    const squares = () => e.canvas.ops.filter((o) => o.startsWith("strokeRect")).length;
    const n = 200 * 24;
    e.c.draw();
    e.frame();
    expect(squares()).toBeLessThan(n / 3);
    const chosen: VRef[] = Array.from({ length: 24 }, (_, i) => ({ p: 7, r: 0, i }));
    chosen.forEach((v) => e.c.tsel.selection.set(vkey(v), v));
    e.c.draw();
    e.frame();
    expect(e.canvas.ops.filter((o) => o.startsWith("strokeRect -") || o.startsWith("strokeRect ")).filter((o) => / *,7,7 /.test(o)).length).toBe(24);
    // Every vertex can still be grabbed.
    for (const v of [{ p: 0, r: 0, i: 3 }, { p: 123, r: 0, i: 11 }]) {
      const at = e.c.parts()[v.p][v.r][v.i];
      expect(e.c.hitVertex(e.c.sx(at[0]), e.c.sy(at[1]))).toEqual(v);
    }
    // Close up few rings are on screen: nothing is left out, edge midpoints included.
    e.c.cam.view = { cx: 2, cy: 2, k: 60 };
    e.c.draw();
    e.frame();
    const onScreen = e.c.parts().flat(2).filter(([x, y]) => Math.abs(e.c.sx(x) - W / 2) < W / 2 && Math.abs(e.c.sy(y) - H / 2) < H / 2).length;
    expect(squares() + e.canvas.ops.filter((o) => o.startsWith("fill nonzero #4dd0e1")).length).toBeGreaterThanOrEqual(onScreen);
    expect(e.canvas.ops.filter((o) => o.startsWith("fill nonzero rgba(255,255,255,.55)")).length).toBeGreaterThanOrEqual(onScreen - 20);
  });

  it("a colour or a lock keeps the snap targets, the attached points and the handles as they are", () => {
    const e = open(islands(20, 10));
    e.c.draw();
    e.frame();
    const [rings, glue] = [e.c.snapRings(), e.c.glue()];
    const s = () => e.c.hist.state;
    e.c.hist.apply("Colour", { ...s(), props: { ...s().props, color: "#123456" } });
    e.c.hist.apply("Lock", setLocked(s(), 3, true));
    e.c.draw();
    const n = countCalls(() => e.frame());
    expect(n.strokeRect ?? 0).toBe(0);
    expect(e.c.snapRings()).toBe(rings);
    expect(e.c.glue()).toBe(glue);
    // A moved vertex makes them again.
    e.c.hist.apply("Move", { ...s(), parts: moveVertices(s().parts, [{ p: 0, r: 0, i: 0 }], 0.5, 0) });
    expect(e.c.snapRings()).not.toBe(rings);
    expect(e.c.glue()).not.toBe(glue);
    // So does a province border (a snap target too), but not who is attached.
    const [rings2, glue2] = [e.c.snapRings(), e.c.glue()];
    e.c.hist.apply("Add border", { ...s(), lines: [[[0, 0], [4, 4]]] });
    expect(e.c.snapRings().length).toBe(rings2.length + 1);
    expect(e.c.glue()).toBe(glue2);
  });

  it("a point pulled out of a shared border is attached from the first frame, and the ones after it keep their marks", () => {
    const f = islands(1, 1);
    // Two squares side by side: the border between them is x = 0, from y = 0 to y = 8.
    f.geometry = { type: "MultiPolygon", coordinates: [[[[-8, 0], [0, 0], [0, 8], [-8, 8], [-8, 0]]], [[[0, 0], [8, 0], [8, 8], [0, 8], [0, 0]]]] };
    f.properties.partLocked = [false, false];
    const e = open(f);
    const attached = () => [...e.c.glue().glued].map((k) => k.split(/\D+/).map(Number)).map(([p, r, i]) => String(e.c.parts()[p][r][i])).sort();
    expect(attached()).toEqual(["0,0", "0,0", "0,8", "0,8"]);
    Object.assign(e.c, { hideMenu: () => {}, vertexCap: 20000, dragSnap: () => ({}), lineBase: () => ({}), togglePick: () => {}, moveSet: () => ({}) });
    Object.assign(e.canvas, { focus: () => {}, setPointerCapture: () => {} });
    attachPointerDown(e.c);
    e.canvas.dispatchEvent(Object.assign(new Event("pointerdown"), { clientX: e.c.sx(0), clientY: e.c.sy(4), pointerId: 1, button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false }));
    expect(e.c.hist.dragging).toBe(true);
    expect(e.c.parts().flat().map((r) => r.length)).toEqual([5, 5]);
    expect(attached()).toEqual(["0,0", "0,0", "0,4", "0,4", "0,8", "0,8"]);
    // While it is dragged they stay as they are: worked out once.
    const glue = e.c.glue();
    e.c.hist.preview({ ...e.c.hist.state, parts: moveVertices(e.c.parts(), [{ p: 0, r: 0, i: 2 }], 1, 0) });
    expect(e.c.glue()).toBe(glue);
  });

  it("a tool's own pan slides the last frame along and paints once it rests", () => {
    const e = open(islands(20, 10));
    e.c.draw();
    e.frame();
    const slid = vi.fn();
    e.c.routeTool.slide = slid;
    for (let i = 1; i <= 5; i++) {
      e.c.cam.view = { ...e.c.cam.view, cx: -i, cy: i / 2 };
      e.c.slide();
      const n = countCalls(() => e.frame());
      expect([n.drawImage, n.lineTo ?? 0, n.arc ?? 0]).toEqual([i === 1 ? 2 : 1, 0, 0]);
    }
    // What the Route tool can be clicked on moved along: 5° east and 2.5° north at 8 px a degree.
    expect(slid.mock.calls.reduce(([x, y], [dx, dy]) => [x + dx, y + dy], [0, 0])).toEqual([40, 20]);
    timers.splice(0).forEach((f) => f());
    expect(e.frame()).toBe(true);
    expect(e.canvas.ops).toEqual(e.afresh());
  });

  it("a repaint asked for during such a pan isn't put off", () => {
    const e = open(islands(20, 10));
    e.c.draw();
    e.frame();
    e.c.cam.view = { ...e.c.cam.view, cx: 3 };
    e.c.slide();
    e.c.tsel.selPart = 5;
    e.c.draw();
    e.frame();
    expect(e.canvas.ops).toEqual(e.afresh());
  });
});

describe("the pictures kept between frames", () => {
  it("always show what painting everything shows, whatever changed", () => {
    let seed = 20;
    const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const e = open(islands(4, 3), 14);
    const { c, base } = e;
    const s = () => c.hist.state;
    const same = () => e.canvas.ops.join("\n") === e.afresh().join("\n");
    const any = () => Math.floor(r() * s().parts.length);
    const vertex = (): VRef => ({ p: any(), r: 0, i: Math.floor(r() * 20) });
    const does: Record<string, () => void> = {
      hover: () => (c.tsel.hoverPart = r() < 0.2 ? -1 : any()),
      "select a part": () => (c.tsel.selPart = r() < 0.2 ? -1 : any()),
      "select a vertex": () => {
        const v = vertex();
        c.tsel.selection.set(vkey(v), v);
      },
      "swap the selected vertex": () => {
        const v = vertex();
        c.tsel.selection.clear();
        c.tsel.selection.set(vkey(v), v);
      },
      "clear the selection": () => c.tsel.selection.clear(),
      "move a vertex": () => c.hist.apply("Move", { ...s(), parts: moveVertices(s().parts, [vertex()], r() * 4 - 2, r() * 4 - 2) }),
      "move a part": () => c.hist.apply("Move", { ...s(), parts: translate(s().parts, [any()], r() * 6 - 3, 1) }),
      "add a vertex": () => c.hist.apply("Insert", { ...s(), parts: insertVertex(s().parts, any(), 0, 3, [r() * 20, r() * 10]).parts }),
      "drag a vertex": () => {
        c.hist.begin();
        for (let i = 0; i < 3; i++) {
          c.hist.preview({ ...s(), parts: moveVertices(s().parts, [{ p: 1, r: 0, i: 1 }], 0.3, 0.1) });
          c.draw();
          e.frame();
          expect(same()).toBe(true);
        }
        if (r() < 0.5) c.hist.commit("Drag");
        else c.hist.cancel();
      },
      undo: () => c.hist.undo(),
      redo: () => c.hist.redo(),
      colour: () => c.hist.apply("Colour", { ...s(), props: { ...s().props, color: r() < 0.5 ? "#123456" : "#c0392b" } }),
      "own fill": () => c.hist.apply("Fill", { ...s(), props: { ...s().props, fillOpacity: r() } }),
      "part colour": () => c.hist.apply("Style", { ...s(), styles: s().styles.map((x) => (r() < 0.1 ? 0 : x)) }),
      lock: () => c.hist.apply("Lock", setLocked(s(), any(), r() < 0.5)),
      "a border": () => c.hist.apply("Border", { ...s(), lines: [[[-10, 0], [r() * 10, 5]]] }),
      "a layer under it": () => c.hist.apply("Layers", { ...s(), props: { ...s().props, underClip: r() < 0.5, layerGroups: r() < 0.3 ? [] : [{ name: "Under", regions: [{ id: "under", on: true }] }] } }),
      "the other maps": () => void e.hideOthers(r() < 0.5),
      "a tile": () => base.baseMap.tileVersion++,
      grid: () => (c.prefs.gridOn = !c.prefs.gridOn),
      zoom: () => (c.cam.view = { ...c.cam.view, k: 8 + r() * 20 }),
      pan: () => (c.cam.view = { ...c.cam.view, cx: r() * 400 - 200, cy: r() * 20 - 10 }),
      "back home": () => (c.cam.view = { cx: 0, cy: 0, k: 14 }),
      tool: () => (c.tsel.tool = r() < 0.5 ? "polygon" : "select"),
      simplify: () => (base.simp.preview = r() < 0.6 ? null : translate(s().parts, null, 0.2, 0)),
      "a problem": () => (c.tsel.problem = r() < 0.7 ? null : { p: 0, r: 0, edges: [0, 2], message: "" }),
      drawing: () => {
        c.gest.drawing = r() < 0.5 ? null : [[0, 0], [5, 5], [8, 2] as Position];
        c.gest.drawSnaps = [null, null, null];
        c.gest.cursor = [r() * 10, r() * 10];
      },
      "a snap": () => {
        const rings = [snapRing(s().parts[0][0], { kind: "part", p: 0, r: 0 })];
        c.gest.snapHint = r() < 0.5 ? null : { snap: { pos: [r() * 9, 3], ring: 0, at: 1, kind: "vertex" }, rings };
      },
    };
    // Everything in a random order, several times over: each change comes after different ones.
    const steps = Array.from({ length: 6 }, () => Object.keys(does).map((name) => ({ name, at: r() })).sort((a, b) => a.at - b.at)).flat();
    steps.forEach(({ name }, n) => {
      does[name]();
      c.draw();
      e.frame();
      expect(same(), `after ${steps.slice(Math.max(0, n - 4), n + 1).map((q) => q.name).join(", ")}`).toBe(true);
    });
  }, 30_000);
});
