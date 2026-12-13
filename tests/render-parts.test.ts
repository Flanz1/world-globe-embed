import { afterAll, describe, expect, it } from "vitest";
import { History, type EditorState, type Parts } from "../src/admin/editor/model.ts";
import type { EditorCtx } from "../src/admin/editor/ctx.ts";
import type { ToolState } from "../src/admin/editor/tool-state.ts";
import type { Position } from "../src/shared/geo.ts";

/**
 * Parts of the editor's painting (src/admin/editor/render.ts) that run without a canvas: the overlaps between parts,
 * worked out once per change, and each part's colour and badge hits. render-clashes.ts reaches the admin DOM helpers,
 * which read location as they load: stub it for this file.
 */
const g = globalThis as Record<string, unknown>;
const saved = { location: g.location };
g.location = { href: "http://localhost/admin/", pathname: "/admin/", search: "", hash: "" };
afterAll(() => Object.assign(g, saved));

const { createRenderBadges } = await import("../src/admin/editor/render-badges.ts");
const { createRenderClashes } = await import("../src/admin/editor/render-clashes.ts");

const square = (x: number, y: number, s = 10): Position[] => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
const props = { color: "#c0392b", fillOpacity: 0.35, label: true, description: "", legendTitle: "", colorLabel: "", legend: [] };
const st = (parts: Parts): EditorState => ({ parts, styles: parts.map(() => -1), labels: parts.map(() => ""), contested: parts.map(() => -1), locked: parts.map(() => false), labelHidden: parts.map(() => false), props: { ...props, legend: [] } });

const clashesOf = (hist: History) => {
  const unused = {} as HTMLElement;
  return createRenderClashes({
    hist,
    parts: () => hist.state.parts,
    partColour: () => props.color,
    ui: { clashList: unused, clashChip: unused as HTMLButtonElement, overlapsBox: unused },
  } as unknown as EditorCtx);
};

describe("the overlaps between the parts (render-clashes.ts)", () => {
  it("finds two overlapping parts and keeps the result until the history changes", () => {
    const hist = new History(st([[square(0, 0)], [square(5, 5)], [square(40, 40)]]));
    const c = clashesOf(hist);
    const a = c.clashState();
    expect(a.clashes.internal).toHaveLength(1);
    expect([...a.clashes.internal[0]].sort()).toEqual([0, 1]);
    expect(c.clashState()).toBe(a);
    hist.apply("Move", { ...hist.state, parts: [[square(0, 0)], [square(20, 20)], [square(40, 40)]] });
    expect(c.clashState().clashes.internal).toEqual([]);
  });

  it("a property change keeps the prepared geometry", () => {
    const hist = new History(st([[square(0, 0)], [square(5, 5)]]));
    const c = clashesOf(hist);
    const a = c.clashState();
    hist.apply("Label", { ...hist.state, labels: ["North", ""] });
    const b = c.clashState();
    expect(b).not.toBe(a);
    expect(b.preps).toBe(a.preps);
    expect(c.partName(0)).toBe("part 1 (North)");
    expect(c.partName(1)).toBe("part 2");
  });

  it("during a drag only the moving parts are prepared again", () => {
    const hist = new History(st([[square(0, 0)], [square(5, 5)], [square(40, 40)]]));
    const c = clashesOf(hist);
    const a = c.clashState();
    c.beginClashDrag([1]);
    hist.begin();
    hist.preview({ ...hist.state, parts: [hist.state.parts[0], [square(41, 41)], hist.state.parts[2]] });
    const b = c.clashState();
    expect(b.preps[0]).toBe(a.preps[0]);
    expect(b.preps[2]).toBe(a.preps[2]);
    expect(b.preps[1]).not.toBe(a.preps[1]);
    expect(b.clashes.internal.map((p) => [...p].sort())).toEqual([[1, 2]]);
    hist.commit("Move");
    c.endClashDrag();
  });
});

describe("part colours and badges (render-badges.ts)", () => {
  const badgesOf = (hist: History, preview: Parts | null = null) =>
    createRenderBadges({
      hist,
      simp: { preview },
      wx: (x: number) => x,
      sx: (lon: number) => lon,
      nearest: (lon: number) => lon,
      sy: (lat: number) => lat,
      mainCtx: {} as CanvasRenderingContext2D,
      parts: () => hist.state.parts,
      size: () => ({ w: 100, h: 100, vw: 100 }),
      tsel: { hoverPart: -1, selPart: -1 } as ToolState,
    } as Partial<EditorCtx> as EditorCtx);

  it("each part is drawn in the map's colour until it has a style of its own", () => {
    const hist = new History(st([[square(0, 0)], [square(20, 20)]]));
    const b = badgesOf(hist);
    expect(b.partColour(0)).toBe(props.color);
    expect(b.partColour(1)).toBe(props.color);
    hist.apply("Colour", { ...hist.state, props: { ...hist.state.props, color: "#2e86de" } });
    expect(b.partColour(1)).toBe("#2e86de");
  });

  it("no badge is hit before badges are drawn, nor while Simplify previews", () => {
    const hist = new History(st([[square(0, 0)], [square(20, 20)]]));
    expect(badgesOf(hist).hitBadge(5, 5)).toBe(-1);
    expect(badgesOf(hist, hist.state.parts).hitBadge(5, 5)).toBe(-1);
  });
});
