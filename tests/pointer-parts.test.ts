import { afterAll, describe, expect, it } from "vitest";
import type { GestureState } from "../src/admin/editor/gesture-state.ts";
import type { EditorCtx } from "../src/admin/editor/ctx.ts";
import type { ToolState } from "../src/admin/editor/tool-state.ts";
import type { Position } from "../src/shared/geo.ts";

/**
 * The right-click menu part of the editor's pointer input (src/admin/editor/pointer.ts), on a stand-in canvas: while
 * drawing, right-click and undoDrawPoint take points back. pointer-menu.ts reaches the admin DOM helpers, which read
 * location as they load: stub it for this file.
 */
const g = globalThis as Record<string, unknown>;
const saved = { location: g.location, window: g.window, document: g.document };
g.location = { href: "http://localhost/admin/", pathname: "/admin/", search: "", hash: "" };
g.window = Object.assign(new EventTarget(), { setTimeout, clearTimeout, matchMedia: () => ({ matches: false }) });
g.document = { querySelector: () => null, addEventListener: () => {}, removeEventListener: () => {}, activeElement: null };
afterAll(() => Object.assign(g, saved));

const { attachPointerMenu } = await import("../src/admin/editor/pointer-menu.ts");
const { attachPointerDown } = await import("../src/admin/editor/pointer-down.ts");
const { attachPointerUp } = await import("../src/admin/editor/pointer-up.ts");
const { createPinTool } = await import("../src/admin/editor/pin-tool.ts");

const setup = (tool: string, drawing: Position[] | null, strokeAt: number[] = []) => {
  const canvas = Object.assign(new EventTarget(), { getBoundingClientRect: () => ({ left: 0, top: 0 }) }) as unknown as HTMLCanvasElement;
  const ctxMenu = { hidden: false } as HTMLDivElement;
  const gest = { drawing, drawSnaps: drawing ? drawing.map(() => null) : [], strokeAt } as unknown as GestureState;
  let draws = 0;
  const menu = attachPointerMenu({
    ui: { ctxMenu },
    gest,
    tsel: { tool } as ToolState,
    draw: () => void draws++,
    canvas,
    local: () => ({ x: 0, y: 0 }),
  } as unknown as EditorCtx);
  return { canvas, ctxMenu, gest, menu, draws: () => draws };
};

describe("the editor's right-click menu (pointer-menu.ts)", () => {
  it("while drawing an outline, right-click takes the last point back and hides the menu", () => {
    const s = setup("polygon", [[0, 0], [1, 0], [1, 1]]);
    const e = new Event("contextmenu", { cancelable: true });
    s.canvas.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(s.ctxMenu.hidden).toBe(true);
    expect(s.gest.drawing).toEqual([[0, 0], [1, 0]]);
    expect(s.gest.drawSnaps).toHaveLength(2);
    expect(s.draws()).toBe(1);
  });

  it("a freehand line loses its last stroke, and the last point leaves nothing drawn", () => {
    const s = setup("freehand", [[0, 0], [1, 0], [2, 0], [3, 0]], [0, 2]);
    s.menu.undoDrawPoint();
    expect(s.gest.drawing).toEqual([[0, 0], [1, 0]]);
    s.menu.undoDrawPoint();
    expect(s.gest.drawing).toBeNull();
  });

  it("hideMenu hides it", () => {
    const s = setup("select", null);
    s.menu.hideMenu();
    expect(s.ctxMenu.hidden).toBe(true);
  });
});

describe("editor pointer capture and cancel handling (pointer-down.ts, pointer-up.ts, pin-tool.ts)", () => {
  it("right-click on pointerdown returns before tracking the pointer or capturing it", () => {
    let captured = 0;
    let hidden = 0;
    const canvas = Object.assign(new EventTarget(), {
      focus() {},
      setPointerCapture() {
        captured++;
      },
      style: { cursor: "default" },
    }) as unknown as HTMLCanvasElement;
    const pointers = new Map<number, { x: number; y: number }>();
    attachPointerDown({
      canvas,
      local: () => ({ x: 10, y: 10 }),
      pointers,
      gest: { drag: null, pinch: null, spaceHeld: false, drawing: null },
      hist: { dragging: false, state: { contested: [] }, cancel() {} },
      tsel: { tool: "select", problem: null },
      cam: { view: { cx: 0, cy: 0, k: 1 } },
      wx: (x: number) => x,
      wy: (y: number) => y,
      hideMenu: () => void hidden++,
      draw: () => {},
    } as unknown as EditorCtx);

    canvas.dispatchEvent(Object.assign(new Event("pointerdown"), { pointerId: 42, button: 2, clientX: 10, clientY: 10 }));
    expect(hidden).toBe(1);
    expect(pointers.size).toBe(0);
    expect(captured).toBe(0);
  });

  it("lostpointercapture cancels active drags instead of committing them", () => {
    const mk = () => {
      const canvas = Object.assign(new EventTarget(), { style: { cursor: "grabbing" } }) as unknown as HTMLCanvasElement;
      const pointers = new Map<number, { x: number; y: number }>([[1, { x: 0, y: 0 }]]);
      const commits: string[] = [];
      let cancels = 0;
      let draws = 0;
      let changes = 0;
      let finishedRings = 0;
      let picked = 0;
      let selectedPart = 0;
      const selection = new Map([["0:0:0", { p: 0, r: 0, i: 0 }]]);
      const gest = { drag: null as unknown, pinch: null, snapHint: { x: 0, y: 0 }, edgePick: { kind: "edge" }, spaceHeld: false, drawing: null, cursor: null } as unknown as GestureState;
      const tsel = { selection, problem: { message: "bad" }, selLine: -1 } as unknown as ToolState;
      attachPointerUp({
        canvas,
        pointers,
        gest,
        tsel,
        hist: { commit: (l: string) => commits.push(l), cancel: () => void cancels++ },
        changed: () => void changes++,
        draw: () => void draws++,
        finishRing: () => (finishedRings++, true),
        pickRing: () => void picked++,
        selectPart: (i: number) => void (selectedPart = i),
        setHoverPart: () => {},
        setMsg: () => {},
        updateReadout: () => {},
        parts: () => [],
      } as unknown as EditorCtx);
      return { canvas, pointers, gest, tsel, commits, cancels: () => cancels, draws: () => draws, changes: () => changes, finishedRings: () => finishedRings, picked: () => picked, selectedPart: () => selectedPart };
    };

    // vertex drag interrupted by lostpointercapture -> cancelled, never committed
    const v = mk();
    v.gest.drag = { kind: "vertex", moved: true, label: "Move vertex", grab: { p: 0, r: 0, i: 0 }, toggle: false } as unknown as GestureState["drag"];
    v.canvas.dispatchEvent(Object.assign(new Event("lostpointercapture"), { pointerId: 1 }));
    expect(v.pointers.size).toBe(0);
    expect(v.gest.drag).toBeNull();
    expect(v.commits).toEqual([]);
    expect(v.cancels()).toBe(1);
    expect(v.tsel.problem).toBeNull();

    // lvertex drag interrupted by lostpointercapture -> cancelled
    const lv = mk();
    lv.gest.drag = { kind: "lvertex", moved: true } as unknown as GestureState["drag"];
    lv.canvas.dispatchEvent(Object.assign(new Event("lostpointercapture"), { pointerId: 1 }));
    expect(lv.commits).toEqual([]);
    expect(lv.cancels()).toBe(1);

    // shape drag interrupted by lostpointercapture -> cancelled and edgePick cleared without picking
    const sh = mk();
    sh.gest.drag = { kind: "shape", moved: true, part: [0] } as unknown as GestureState["drag"];
    sh.canvas.dispatchEvent(Object.assign(new Event("lostpointercapture"), { pointerId: 1 }));
    expect(sh.commits).toEqual([]);
    expect(sh.cancels()).toBe(1);
    expect(sh.picked()).toBe(0);
    expect(sh.gest.edgePick).toBeNull();

    // box drag interrupted by lostpointercapture -> does not clear selection or selectPart
    const bx = mk();
    bx.gest.drag = { kind: "box", x0: 0, y0: 0, x1: 0, y1: 0, add: false } as unknown as GestureState["drag"];
    bx.canvas.dispatchEvent(Object.assign(new Event("lostpointercapture"), { pointerId: 1 }));
    expect(bx.tsel.selection.size).toBe(1);
    expect(bx.selectedPart()).toBe(0);
    expect(bx.gest.edgePick).toBeNull();

    // free drag interrupted by lostpointercapture -> does not finish ring
    const fr = mk();
    fr.gest.drag = { kind: "free", pts: [[0, 0], [10, 0], [10, 10]] } as unknown as GestureState["drag"];
    fr.canvas.dispatchEvent(Object.assign(new Event("lostpointercapture"), { pointerId: 1 }));
    expect(fr.finishedRings()).toBe(0);
    expect(fr.draws()).toBe(1);

    // Normal pointerup followed by lostpointercapture commits once and ignores the trailing lostpointercapture
    const ok = mk();
    ok.tsel.problem = null;
    ok.gest.drag = { kind: "vertex", moved: true, label: "Move vertex", grab: { p: 0, r: 0, i: 0 }, toggle: false } as unknown as GestureState["drag"];
    ok.canvas.dispatchEvent(Object.assign(new Event("pointerup"), { pointerId: 1 }));
    ok.canvas.dispatchEvent(Object.assign(new Event("lostpointercapture"), { pointerId: 1 }));
    expect(ok.commits).toEqual(["Move vertex"]);
    expect(ok.cancels()).toBe(0);
  });

  it("pin-tool cleans up pointer state on lostpointercapture without opening a pin", async () => {
    class FakeEl extends EventTarget {
      tag: string;
      type = "";
      className = "";
      textContent = "";
      title = "";
      hidden = false;
      role = "";
      dataset: Record<string, string> = {};
      style: Record<string, string> = {};
      attrs: Record<string, string> = {};
      constructor(tag: string) {
        super();
        this.tag = tag;
      }
      setAttribute(k: string, v: string) {
        this.attrs[k] = v;
      }
      removeAttribute(k: string) {
        delete this.attrs[k];
      }
      contains() {
        return false;
      }
      replaceChildren() {}
      append() {}
    }
    const prevDoc = g.document;
    g.document = {
      createElement: (tag: string) => new FakeEl(tag),
      createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
      createTextNode: (t: string) => ({ textContent: t }),
      querySelector: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
      activeElement: null,
    };
    try {
      let zooms = 0;
      let pans = 0;
      const canvas = Object.assign(new EventTarget(), {
        focus() {},
        setPointerCapture() {},
        style: { cursor: "" },
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
      }) as unknown as HTMLCanvasElement;
      const tool = createPinTool({
        canvas,
        local: (e: { clientX: number; clientY: number }) => ({ x: e.clientX, y: e.clientY }),
        lonLat: () => [0, 0],
        panBy: () => void pans++,
        zoomAt: () => void zooms++,
        setMsg: () => {},
        otherToolsOff: async () => true,
        placeToolToggled: () => {},
        toolHome: () => ({ why: "should not open" }),
        offsets: () => [0],
        pinsLayer: { force() {}, setDraft() {}, pinAt: () => null },
        size: () => ({ w: 800, h: 600, vw: 800 }),
        slot: {},
      } as unknown as EditorCtx);

      await tool.toggle(true);
      // Pointer 1 presses and loses capture (never receives pointerup).
      canvas.dispatchEvent(Object.assign(new Event("pointerdown"), { pointerId: 1, button: 0, clientX: 100, clientY: 100 }));
      canvas.dispatchEvent(Object.assign(new Event("lostpointercapture"), { pointerId: 1, button: 0, clientX: 100, clientY: 100 }));
      expect(tool.popover.hidden).toBe(true);

      // A subsequent single pointer drag must pan (not pinch-zoom, which would happen if pointer 1 leaked in pts).
      canvas.dispatchEvent(Object.assign(new Event("pointerdown"), { pointerId: 2, button: 0, clientX: 200, clientY: 200 }));
      canvas.dispatchEvent(Object.assign(new Event("pointermove"), { pointerId: 2, button: 0, clientX: 240, clientY: 200 }));
      expect(zooms).toBe(0);
      expect(pans).toBe(1);
    } finally {
      g.document = prevDoc;
    }
  });
});
