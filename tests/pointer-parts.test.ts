import { afterAll, describe, expect, it } from "vitest";
import type { GestureState } from "../src/admin/editor/gesture-state.ts";
import type { PointerMenuOptions } from "../src/admin/editor/pointer-menu.ts";
import type { ToolState } from "../src/admin/editor/tool-state.ts";
import type { Position } from "../src/shared/geo.ts";

/**
 * The right-click menu part of the editor's pointer input (src/admin/editor/pointer.ts), on a stand-in canvas: while
 * drawing, right-click and undoDrawPoint take points back. pointer-menu.ts reaches the admin DOM helpers, which read
 * location as they load: stub it for this file.
 */
const g = globalThis as Record<string, unknown>;
const saved = { location: g.location };
g.location = { href: "http://localhost/admin/", pathname: "/admin/", search: "", hash: "" };
afterAll(() => Object.assign(g, saved));

const { attachPointerMenu } = await import("../src/admin/editor/pointer-menu.ts");

const setup = (tool: string, drawing: Position[] | null, strokeAt: number[] = []) => {
  const canvas = Object.assign(new EventTarget(), { getBoundingClientRect: () => ({ left: 0, top: 0 }) }) as unknown as HTMLCanvasElement;
  const ctxMenu = { hidden: false } as HTMLDivElement;
  const gest = { drawing, drawSnaps: drawing ? drawing.map(() => null) : [], strokeAt } as unknown as GestureState;
  let draws = 0;
  const menu = attachPointerMenu({
    ctxMenu,
    gest,
    tsel: { tool } as ToolState,
    draw: () => void draws++,
    canvas,
    local: () => ({ x: 0, y: 0 }),
  } as Partial<PointerMenuOptions> as PointerMenuOptions);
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
