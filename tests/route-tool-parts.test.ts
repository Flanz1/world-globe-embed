import { afterAll, describe, expect, it } from "vitest";
import { displayLine, edgeMid, near } from "../src/admin/editor/route-geometry.ts";
import { createRouteState, prefs } from "../src/admin/editor/route-state.ts";
import type { EditorCtx } from "../src/admin/editor/ctx.ts";
import type { GlobeFrame, Position } from "../src/shared/geo.ts";
import type { RouteFeature } from "../src/shared/routes.ts";
import { recordingCanvas } from "./recording-canvas.ts";

/**
 * Parts of the Route tool (src/admin/editor/route-tool.ts) that run without a canvas: the flat-map geometry, the state
 * object, and the checks the save makes before it commits. route-save.ts reaches the admin DOM helpers, which read
 * location and document as they load: stub them for this file.
 */
const g = globalThis as Record<string, unknown>;
const saved = { window: g.window, location: g.location, document: g.document };
g.window = Object.assign(new EventTarget(), { setTimeout, clearTimeout, matchMedia: () => ({ matches: false }) });
g.location = { href: "http://localhost/admin/", pathname: "/admin/", search: "", hash: "" };
g.document = { querySelector: () => null, addEventListener: () => {}, removeEventListener: () => {} };
afterAll(() => Object.assign(g, saved));

const { createRouteSave } = await import("../src/admin/editor/route-save.ts");
const { createRouteLayer } = await import("../src/admin/editor/route-layer.ts");
const { createRouteForm } = await import("../src/admin/editor/route-form.ts");
const { attachRoutePointer } = await import("../src/admin/editor/route-pointer.ts");

const frame: GlobeFrame = { north: 0, south: 0, shift: 0 };

describe("the Route tool's flat-map geometry", () => {
  it("near picks the copy of a longitude closest to the reference", () => {
    expect(near(170, -170)).toBe(-190);
    expect(near(-170, 170)).toBe(190);
    expect(near(10, 0)).toBe(10);
    expect(near(10, 720)).toBe(730);
  });

  it("edgeMid is the middle of the great circle, not of the straight line", () => {
    const [lon, lat] = edgeMid([0, 0], [90, 0], frame);
    expect(lon).toBeCloseTo(45, 6);
    expect(lat).toBeCloseTo(0, 6);
    // Two points at 60°N, 90° apart: the great circle bends towards the pole.
    expect(edgeMid([0, 60], [90, 60], frame)[1]).toBeGreaterThan(60);
  });

  it("displayLine keeps longitudes continuous across the antimeridian", () => {
    const line = displayLine([[170, 0], [-170, 0]], frame);
    for (let i = 1; i < line.length; i++) expect(Math.abs(line[i][0] - line[i - 1][0])).toBeLessThan(180);
    expect(line[0]).toEqual([170, 0]);
    expect(line[line.length - 1][0]).toBeCloseTo(190, 6);
  });
});

describe("the Route tool's state", () => {
  it("starts closed, with nothing drawn", () => {
    const st = createRouteState();
    expect(st).toMatchObject({ on: false, selected: null, draft: null, lines: [], drawing: null, gesture: null, busy: false });
    expect(st.pts.size).toBe(0);
    expect(st.drawn.size).toBe(0);
  });

  it("each tool gets its own state; the preferences are shared", () => {
    const a = createRouteState();
    const b = createRouteState();
    a.lines.push([[0, 0]]);
    expect(b.lines).toEqual([]);
    expect(prefs.snapPins).toBe(true);
    expect(prefs.lastKind).toBe("road");
  });
});

describe("the Route tool's layer", () => {
  const line = (id: string, at: Position[]) => ({ type: "Feature", id, properties: { slot: "s", region: "a", name: id, kind: "road" }, geometry: { type: "LineString", coordinates: at } }) as unknown as RouteFeature;
  const open = line("r1", [[-40, 10], [0, 30], [35, 5]]);
  /** What a click can hit after painting the routes with the view's centre at (cx, cy). */
  function drawnAt(cx: number, cy: number) {
    const k = 2;
    const [w, h] = [1000, 600];
    const c = { frame, slotName: "s", slotRoutes: () => [open, line("r2", [[60, 0], [170, -20]])], doc: { ownSet: new Set(["a"]) }, pinsLayer: { on: () => false }, cam: { view: { cx, cy, k } }, size: () => ({ w, h, vw: w }), sx: (lon: number) => (lon - cx) * k + w / 2, sy: (lat: number) => h / 2 - (lat - cy) * k, wx: (x: number) => (x - w / 2) / k + cx, lonLat: (x: number, y: number) => [(x - w / 2) / k + cx, cy - (y - h / 2) / k] } as unknown as EditorCtx;
    const st = Object.assign(createRouteState(), { selected: "r1", draft: open, lines: [(open.geometry.coordinates as Position[]).slice()] });
    const layer = createRouteLayer({ c, st, editable: () => true });
    layer.draw(recordingCanvas(w, h).getContext());
    const hits = () => [...st.vertexHandles, ...st.midHandles, ...[...st.drawn.values()].flat(2)].map((q) => [Math.round(q.x * 1e6) / 1e6, Math.round(q.y * 1e6) / 1e6]);
    return { layer, hits };
  }

  it("slid along with the map, its points and lines are where a fresh painting puts them", () => {
    const a = drawnAt(0, 0);
    expect(a.hits().length).toBeGreaterThan(10);
    // The map's centre goes 6° east and 4° north, in two goes: at 2 px a degree the picture goes 12 px left and 8 px down.
    a.layer.slide(-5, 8);
    a.layer.slide(-7, 0);
    expect(a.hits()).toEqual(drawnAt(6, 4).hits());
  });
});

describe("the Route tool's save refuses before it commits", () => {
  const draft = { type: "Feature", id: "", properties: { slot: "s", map: "m", name: "R", kind: "road" }, geometry: { type: "LineString", coordinates: [] } } as unknown as RouteFeature;
  function setup(lines: Position[][], drawing: number | null) {
    const st = createRouteState();
    st.draft = draft;
    st.selected = "new";
    st.lines = lines;
    st.drawing = drawing;
    const save = createRouteSave({ st, c: {} as EditorCtx, state: () => "", render: () => {}, savedOf: () => null, close: () => {} });
    const err = { textContent: "" } as HTMLElement;
    return { save, err, st };
  }

  it("while a line is being drawn", async () => {
    const { save, err, st } = setup([[[0, 0], [1, 1]]], 0);
    await save.commit(err);
    expect(err.textContent).toMatch(/Finish the line first/);
    expect(st.busy).toBe(false);
  });

  it("when no section has two points", async () => {
    const { save, err } = setup([[[0, 0]]], null);
    await save.commit(err);
    expect(err.textContent).toMatch(/Draw the route first/);
  });

  it("does nothing while another save is under way", async () => {
    const { save, err, st } = setup([[[0, 0], [1, 1]]], 0);
    st.busy = true;
    await save.commit(err);
    expect(err.textContent).toBe("");
  });
});

describe("the Route tool's form and pointer cleanup", () => {
  it("expands a saved 3-digit #rgb route colour to #rrggbb for the colour input", () => {
    class FakeEl extends EventTarget {
      tag: string;
      type = "";
      name = "";
      value = "";
      checked = false;
      disabled = false;
      hidden = false;
      className = "";
      textContent = "";
      dataset: Record<string, string> = {};
      style: Record<string, string> = {};
      classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
      children: FakeEl[] = [];
      constructor(tag: string) {
        super();
        this.tag = tag;
      }
      setAttribute() {}
      removeAttribute() {}
      focus() {}
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 200, height: 200 };
      }
      append(...nodes: unknown[]) {
        for (const n of nodes) if (n instanceof FakeEl) this.children.push(n);
      }
      replaceChildren(...nodes: unknown[]) {
        this.children = [];
        this.append(...nodes);
      }
      querySelector() {
        return null;
      }
      querySelectorAll() {
        return [];
      }
      findAll(pred: (e: FakeEl) => boolean): FakeEl[] {
        const out: FakeEl[] = [];
        const walk = (n: FakeEl) => {
          if (pred(n)) out.push(n);
          for (const c of n.children) walk(c);
        };
        walk(this);
        return out;
      }
    }
    const prevDoc = g.document;
    g.document = {
      createElement: (tag: string) => new FakeEl(tag),
      createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
      createTextNode: (t: string) => ({ textContent: t }),
      querySelector: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    try {
      const popover = new FakeEl("div");
      const st = createRouteState();
      st.on = true;
      st.selected = "r1";
      st.lines = [[[0, 0], [10, 0]]];
      st.draft = {
        type: "Feature",
        id: "r1",
        properties: { slot: "s", map: "m", name: "Road", kind: "road", region: "a", color: "#f80" },
        geometry: { type: "LineString", coordinates: [[0, 0], [10, 0]] },
      };
      const form = createRouteForm({
        st,
        c: { slot: {}, frame, draw: () => {}, size: () => ({ w: 800, h: 600, vw: 800 }), sx: () => 0, sy: () => 0, cam: { view: { cx: 0, cy: 0, k: 1 } } } as unknown as EditorCtx,
        popover: popover as unknown as HTMLDivElement,
        dirty: () => false,
        editable: () => true,
        okToLeave: async () => true,
        finish: () => {},
        addSection: () => {},
        embedDialog: () => {},
        commit: async () => {},
        remove: async () => {},
      });
      form.render();
      const colorInput = popover.findAll((el) => el.tag === "input" && el.name === "route-color")[0];
      expect(colorInput.value).toBe("#ff8800");

      // Editing an unrelated field keeps the saved #rgb spelling instead of rewriting to #rrggbb.
      const nameInput = popover.findAll((el) => el.tag === "input" && el.name === "route-name")[0];
      nameInput.value = "King's Road";
      nameInput.dispatchEvent(new Event("input"));
      expect(st.draft.properties.name).toBe("King's Road");
      expect(st.draft.properties.color).toBe("#f80");

      // Picking a genuinely different colour updates p.color.
      colorInput.value = "#123456";
      colorInput.dispatchEvent(new Event("input"));
      expect(st.draft.properties.color).toBe("#123456");
    } finally {
      g.document = prevDoc;
    }
  });

  it("clears st.pts when a pointer is released after the route tool was turned off", () => {
    const prevMM = g.matchMedia;
    g.matchMedia = () => ({ matches: false });
    try {
      const canvas = Object.assign(new EventTarget(), {
        focus() {},
        setPointerCapture() {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
      });
      const st = createRouteState();
      st.on = true;
      attachRoutePointer({
        st,
        c: { canvas, local: () => ({ x: 10, y: 10 }), lonLat: () => [0, 0], draw: () => {}, panBy: () => {}, zoomAt: () => {}, setMsg: () => {}, pinsLayer: { on: () => false }, slotPins: () => [], cam: { view: { cx: 0, cy: 0, k: 1 } }, frame } as unknown as EditorCtx,
        popover: {} as HTMLDivElement,
        editable: () => true,
        savedOf: () => null,
        open: async () => {},
        finish: () => {},
        refreshForm: () => {},
        reposition: () => {},
      });
      canvas.dispatchEvent(Object.assign(new Event("pointerdown"), { pointerId: 7, button: 0, clientX: 10, clientY: 10 }));
      expect(st.pts.has(7)).toBe(true);
      st.on = false;
      canvas.dispatchEvent(Object.assign(new Event("pointerup"), { pointerId: 7, button: 0, clientX: 10, clientY: 10 }));
      expect(st.pts.has(7)).toBe(false);
    } finally {
      g.matchMedia = prevMM;
    }
  });

  it("clears st.pts and st.gesture on lostpointercapture without opening a route", () => {
    const prevMM = g.matchMedia;
    g.matchMedia = () => ({ matches: false });
    try {
      const canvas = Object.assign(new EventTarget(), {
        focus() {},
        setPointerCapture() {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
      });
      const st = createRouteState();
      st.on = true;
      let opened = 0;
      attachRoutePointer({
        st,
        c: { canvas, local: () => ({ x: 10, y: 10 }), lonLat: () => [0, 0], draw: () => {}, panBy: () => {}, zoomAt: () => {}, setMsg: () => {}, pinsLayer: { on: () => false }, slotPins: () => [], cam: { view: { cx: 0, cy: 0, k: 1 } }, frame } as unknown as EditorCtx,
        popover: {} as HTMLDivElement,
        editable: () => true,
        savedOf: () => null,
        open: async () => void opened++,
        finish: () => {},
        refreshForm: () => {},
        reposition: () => {},
      });
      canvas.dispatchEvent(Object.assign(new Event("pointerdown"), { pointerId: 9, button: 0, clientX: 10, clientY: 10 }));
      expect(st.pts.has(9)).toBe(true);
      expect(st.gesture).not.toBeNull();
      canvas.dispatchEvent(Object.assign(new Event("lostpointercapture"), { pointerId: 9, button: 0, clientX: 10, clientY: 10 }));
      expect(st.pts.has(9)).toBe(false);
      expect(st.gesture).toBeNull();
      expect(opened).toBe(0);
    } finally {
      g.matchMedia = prevMM;
    }
  });
});
