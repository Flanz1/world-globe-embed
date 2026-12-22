import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { EditorCtx } from "../src/admin/editor/ctx.ts";
import { createGestureState } from "../src/admin/editor/gesture-state.ts";
import { History, stateOf } from "../src/admin/editor/model.ts";
import { createToolState } from "../src/admin/editor/tool-state.ts";
import type { Position } from "../src/shared/geo.ts";
import type { RegionFeature } from "../src/shared/region.ts";

/** What Cut and Split do when the geometry library gives up (src/admin/editor/draw-tools.ts): it throws on a few lines in a hundred thousand. */
const lib = vi.hoisted(() => ({ fails: false }));
vi.mock("polygon-clipping", async (real) => {
  // A CommonJS package: its functions are on the default export here, while the editor reads them as named ones.
  const { default: clip } = await real<{ default: typeof import("polygon-clipping") }>();
  const difference: typeof clip.difference = (...a) => {
    if (lib.fails) throw new Error("Unable to complete output ring starting at [1, 2].");
    return clip.difference(...a);
  };
  return { ...clip, difference };
});

const g = globalThis as Record<string, unknown>;
const saved = { location: g.location };
g.location = { href: "http://localhost/admin/", pathname: "/admin/", search: "", hash: "" };
afterAll(() => Object.assign(g, saved));
afterEach(() => vi.restoreAllMocks());

const { createDrawTools } = await import("../src/admin/editor/draw-tools.ts");

const region = { type: "Feature", id: "a", properties: { slot: "s", map: "m", color: "#c0392b", fillOpacity: 0.3 }, geometry: { type: "Polygon", coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]] } } as unknown as RegionFeature;

function setup(target: "cut" | "split") {
  const hist = new History(stateOf(region));
  const [tsel, gest] = [createToolState(), createGestureState()];
  Object.assign(tsel, { tool: "polygon", target });
  const msgs: [string, string][] = [];
  const tools = createDrawTools({ hist, tsel, gest, doc: {}, ky: 1, vertexCap: 1000, canvas: { style: {} }, parts: () => hist.state.parts, setMsg: (text: string, kind: string) => void msgs.push([text, kind]), changed: () => {}, nearest: (x: number) => x } as unknown as EditorCtx);
  return { hist, tsel, gest, tools, msgs };
}

describe("a cut or split the geometry library can't work out", () => {
  const line: Position[] = [[-5, 5], [15, 5]];
  const hole: Position[] = [[3, 3], [6, 3], [6, 6], [3, 6]];

  it("says so, changes nothing and keeps the line to try again", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    lib.fails = true;
    for (const [target, draw] of [["split", (t: ReturnType<typeof setup>) => t.tools.finishLine(line)], ["cut", (t: ReturnType<typeof setup>) => t.tools.finishRing(hole)]] as const) {
      const t = setup(target);
      t.gest.drawing = line;
      const before = t.hist.state;
      expect(draw(t)).toBe(false);
      expect(t.msgs).toEqual([[`Can't ${target} there. Move the line a little and try again.`, "error"]]);
      expect(t.hist.state).toBe(before);
      expect(t.hist.canUndo).toBe(false);
      expect([t.gest.drawing, t.tsel.target]).toEqual([line, target]);
    }
  });

  it("works as ever when it can", () => {
    lib.fails = false;
    const t = setup("split");
    expect(t.tools.finishLine(line)).toBe(true);
    expect(t.hist.state.parts).toHaveLength(2);
    const u = setup("cut");
    expect(u.tools.finishRing(hole)).toBe(true);
    expect(u.hist.state.parts[0]).toHaveLength(2);
  });
});
