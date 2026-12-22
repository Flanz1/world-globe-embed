import { afterAll, describe, expect, it, vi } from "vitest";
import type { EditorCtx } from "../src/admin/editor/ctx.ts";
import { createGestureState } from "../src/admin/editor/gesture-state.ts";
import { History, moveVertices, reorderPart, setLocked, stateOf, translate, vkey } from "../src/admin/editor/model.ts";
import { createToolState } from "../src/admin/editor/tool-state.ts";
import type { RegionFeature } from "../src/shared/region.ts";

/** The editor's keys while something is held by the pointer (src/admin/editor/keys.ts), on a stand-in dialog. */
const g = globalThis as Record<string, unknown>;
const saved = { location: g.location };
g.location = { href: "http://localhost/admin/", pathname: "/admin/", search: "", hash: "" };
afterAll(() => Object.assign(g, saved));

const { attachKeys } = await import("../src/admin/editor/keys.ts");

const box = (x: number) => [[[x, 0], [x + 4, 0], [x + 4, 4], [x, 4], [x, 0]]];
const region = { type: "Feature", id: "a", properties: { slot: "s", map: "m", color: "#c0392b", fillOpacity: 0.3, partLocked: [false, false, false] }, geometry: { type: "MultiPolygon", coordinates: [box(0), box(10), box(20)] } } as unknown as RegionFeature;

function setup() {
  const hist = new History(stateOf(region));
  const [tsel, gest] = [createToolState(), createGestureState()];
  tsel.selPart = 1;
  const dlg = Object.assign(new EventTarget(), { tagName: "DIALOG", closest: () => null });
  const none = { active: () => false, escape: () => false, key: () => false };
  const askDeletePart = vi.fn();
  attachKeys({
    hist, tsel, gest, dlg, canvas: { style: {} }, ui: { ctxMenu: { hidden: true } }, parts: () => hist.state.parts,
    pinTool: none, routeTool: none, commentTool: none, combineTool: { state: null }, lineTarget: () => false, setMsg: () => {}, changed: () => {},
    undo: () => hist.undo(), redo: () => hist.redo(), askDeletePart,
    deleteRefs: () => hist.apply("Delete", { ...hist.state, parts: hist.state.parts.slice(1) }),
    nudge: (dx: number) => hist.apply("Nudge", { ...hist.state, parts: translate(hist.state.parts, [1], dx, 0) }),
    togglePartLock: (p: number) => hist.apply("Lock", setLocked(hist.state, p, !hist.state.locked[p])),
    moveLayer: (p: number, by: number) => hist.apply("Layer", reorderPart(hist.state, p, p + by) ?? hist.state),
  } as unknown as EditorCtx);
  const key = (k: string, more = {}) => {
    const e = Object.assign(new Event("keydown", { cancelable: true }), { key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...more });
    dlg.dispatchEvent(e);
    return e;
  };
  const hold = () => {
    hist.begin();
    gest.drag = { kind: "vertex" } as never;
    hist.preview({ ...hist.state, parts: moveVertices(hist.state.parts, [{ p: 1, r: 0, i: 0 }], 1, 1) });
  };
  return { hist, tsel, gest, dlg, key, hold, askDeletePart };
}

describe("editing keys while a vertex or part is held", () => {
  it("do nothing, so the move stays one undo step that undoes to exactly what was there", () => {
    for (const k of ["Delete", "Backspace", "ArrowLeft", "ArrowUp", "[", "]", "l", "L"]) {
      const s = setup();
      s.tsel.selection.set(vkey({ p: 1, r: 0, i: 0 }), { p: 1, r: 0, i: 0 });
      const before = JSON.stringify(s.hist.state);
      s.hold();
      const held = JSON.stringify(s.hist.state);
      expect(s.key(k).defaultPrevented).toBe(true);
      expect([k, JSON.stringify(s.hist.state)]).toEqual([k, held]);
      s.hist.commit("Move vertex");
      expect([k, s.hist.depth]).toEqual([k, 1]);
      s.hist.undo();
      expect([k, JSON.stringify(s.hist.state)]).toEqual([k, before]);
    }
  });

  it("don't ask about deleting the part either", () => {
    const s = setup();
    s.hold();
    s.key("Delete");
    expect(s.askDeletePart).not.toHaveBeenCalled();
    s.hist.commit("Move part");
    s.gest.drag = null;
    s.key("Delete");
    expect(s.askDeletePart).toHaveBeenCalledWith(1);
  });

  it("work again once it is let go", () => {
    for (const k of ["ArrowLeft", "]", "l"]) {
      const s = setup();
      s.hold();
      s.hist.commit("Move vertex");
      s.gest.drag = null;
      s.key(k);
      expect([k, s.hist.depth]).toEqual([k, 2]);
    }
  });

  it("Esc still puts it back", () => {
    const s = setup();
    const before = JSON.stringify(s.hist.state);
    s.hold();
    s.dlg.dispatchEvent(new Event("cancel", { cancelable: true }));
    expect(JSON.stringify(s.hist.state)).toBe(before);
    expect(s.hist.dragging).toBe(false);
    expect(s.gest.drag).toBeNull();
  });
});
