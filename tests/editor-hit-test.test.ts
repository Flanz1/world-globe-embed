import { describe, expect, it } from "vitest";
import { createHitTest } from "../src/admin/editor/hit-test.ts";
import { createToolState } from "../src/admin/editor/tool-state.ts";
import type { EditorCtx } from "../src/admin/editor/ctx.ts";
import type { History, Parts } from "../src/admin/editor/model.ts";
import type { Position } from "../src/shared/geo.ts";

// A flat map at 10 px per degree, (0, 0) at the screen's top left, latitude up.
const K = 10;
const square: Parts = [[[[0, 0], [10, 0], [10, 10], [0, 10]]]] as Parts;
const border: Position[] = [[0, -5], [10, -5]];

function setup(parts: Parts = square, lines: Position[][] = [border]) {
  const msgs: string[] = [];
  const tsel = createToolState();
  const hit = createHitTest({
    hist: { state: { parts, lines } } as unknown as History,
    tsel,
    wx: (x: number) => x / K,
    sx: (lon: number) => lon * K,
    sy: (lat: number) => -lat * K,
    nearest: (lon: number, near: number) => lon + 360 * Math.round((near - lon) / 360),
    parts: () => parts,
    setMsg: (text: string) => void msgs.push(text),
  } as Partial<EditorCtx> as EditorCtx);
  return { hit, tsel, msgs };
}

describe("editor hit testing", () => {
  it("finds the vertex under the pointer within 8 px, and nothing further away", () => {
    const { hit } = setup();
    expect(hit.hitVertex(100 + 3, -100 - 3)).toEqual({ p: 0, r: 0, i: 2 });
    expect(hit.hitVertex(100 + 9, -100)).toBeNull();
  });

  it("finds a vertex at its nearest copy round the globe", () => {
    const { hit } = setup();
    expect(hit.hitVertex((10 + 360) * K, -100)).toEqual({ p: 0, r: 0, i: 2 });
  });

  it("finds an edge's midpoint (within 7 px), and the edge itself (within 6 px)", () => {
    const { hit } = setup();
    expect(hit.hitMidpoint(50, 0)).toEqual({ p: 0, r: 0, i: 0, pos: [5, 0] });
    expect(hit.hitMidpoint(50, 8)).toBeNull();
    expect(hit.hitEdge(30, 5)).toEqual({ p: 0, r: 0 });
    expect(hit.hitEdge(30, 7)).toBeNull();
  });

  it("finds a province border, and the selected border's points before its midpoints", () => {
    const { hit, tsel } = setup();
    expect(hit.hitBorder(40, 52)).toBe(0);
    expect(hit.hitBorder(40, 60)).toBe(-1);
    expect(hit.hitLinePoint(0, 50)).toBeNull();
    tsel.selLine = 0;
    expect(hit.hitLinePoint(2, 50)).toEqual({ k: 0, pos: [0, -5], mid: false });
    expect(hit.hitLinePoint(50, 50)).toEqual({ k: 0, pos: [5, -5], mid: true });
  });

  it("picks every vertex of a ring, adding to the selection only with Shift", () => {
    const { hit, tsel, msgs } = setup();
    tsel.selection.set("x", { p: 9, r: 0, i: 0 });
    hit.pickRing({ p: 0, r: 0 }, true);
    expect(tsel.selection.size).toBe(5);
    hit.pickRing({ p: 0, r: 0 }, false);
    expect([...tsel.selection.values()]).toEqual([0, 1, 2, 3].map((i) => ({ p: 0, r: 0, i })));
    expect(msgs.at(-1)).toMatch(/^Outline of part 1 selected/);
  });
});
