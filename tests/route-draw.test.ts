/** src/shared/route-draw.ts: route strokes, casing and arrowheads on a (fake) 2D context, and the SVG line sample. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { drawArrows, lineSample, strokeCasing, strokeRuns } from "../src/shared/route-draw.ts";
import { arrowMarks, lineStyle } from "../src/shared/routes.ts";

type Call = [string, ...unknown[]];

/** A 2D context that records the calls and the style each stroke or fill was made with. */
function fakeContext() {
  const calls: Call[] = [];
  const state = { lineWidth: 0, strokeStyle: "", fillStyle: "", lineCap: "", lineJoin: "", dash: [] as number[] };
  const record =
    (name: string) =>
    (...args: unknown[]) =>
      void calls.push([name, ...args]);
  const g = {
    ...state,
    setLineDash(d: number[]) {
      calls.push(["setLineDash", d]);
    },
    beginPath: record("beginPath"),
    moveTo: record("moveTo"),
    lineTo: record("lineTo"),
    closePath: record("closePath"),
    save: record("save"),
    restore: record("restore"),
    translate: record("translate"),
    rotate: record("rotate"),
    stroke() {
      calls.push(["stroke", g.lineWidth, g.strokeStyle, g.lineCap]);
    },
    fill() {
      calls.push(["fill", g.fillStyle]);
    },
  };
  return { g: g as unknown as CanvasRenderingContext2D, calls, names: () => calls.map((c) => c[0]) };
}

const run = (...pts: [number, number][]) => pts.map(([x, y]) => ({ x, y }));

describe("strokeRuns", () => {
  it("draws every run of two or more points in one path, in the style's cap and dashes", () => {
    const { g, calls, names } = fakeContext();
    const style = lineStyle("trade", 2);
    strokeRuns(g, [run([0, 0], [10, 0], [10, 10]), run([5, 5]), run([20, 0], [30, 0])], style, 4, "#e8a33a");
    expect(names()).toEqual(["setLineDash", "beginPath", "moveTo", "lineTo", "lineTo", "moveTo", "lineTo", "stroke", "setLineDash"]);
    // The dashes scale with the line: twice the style's width, twice the dash.
    expect(calls[0]).toEqual(["setLineDash", style.dash.map((v) => v * 2)]);
    expect(calls.find((c) => c[0] === "stroke")).toEqual(["stroke", 4, "#e8a33a", "butt"]);
    // The dash is reset afterwards.
    expect(calls[calls.length - 1]).toEqual(["setLineDash", []]);
  });

  it("does nothing for no runs", () => {
    const { g, calls } = fakeContext();
    strokeRuns(g, [], lineStyle("road"), 3, "#fff");
    expect(calls).toEqual([]);
  });
});

describe("strokeCasing", () => {
  it("strokes a wider dark line under the route, dashed like the route itself", () => {
    const { g, calls } = fakeContext();
    const style = lineStyle("trade", 2);
    strokeCasing(g, [run([0, 0], [10, 0])], style, 4);
    const [, width, colour] = calls.find((c) => c[0] === "stroke")!;
    expect(width).toBeCloseTo(6.4);
    expect(colour).toMatch(/^rgba\(/);
    expect(calls[0]).toEqual(["setLineDash", style.dash.map((v) => v * 2)]);
  });
});

describe("drawArrows", () => {
  it("fills one arrowhead per mark along each run, each in its own saved state", () => {
    const { g, calls, names } = fakeContext();
    const runs = [run([0, 0], [200, 0]), run([0, 50], [0, 140])];
    drawArrows(g, runs, 2, "#e0483e", 90);
    const marks = runs.flatMap((r) => arrowMarks(r, 90));
    expect(marks.length).toBeGreaterThan(1);
    expect(calls.filter((c) => c[0] === "fill")).toEqual(marks.map(() => ["fill", "#e0483e"]));
    expect(calls.filter((c) => c[0] === "translate")).toEqual(marks.map((m) => ["translate", m.x, m.y]));
    expect(names().filter((n) => n === "save").length).toBe(names().filter((n) => n === "restore").length);
  });

  it("draws nothing on a run too short to have a mark", () => {
    const { g, calls } = fakeContext();
    drawArrows(g, [run([0, 0])], 2, "#e0483e");
    expect(calls).toEqual([]);
  });
});

describe("lineSample", () => {
  /** Just enough of `document` for createElementNS. */
  function fakeSvgDocument() {
    interface FakeEl {
      tag: string;
      attrs: Record<string, string>;
      children: FakeEl[];
      setAttribute(k: string, v: string): void;
      append(...c: FakeEl[]): void;
    }
    const el = (tag: string): FakeEl => {
      const attrs: Record<string, string> = {};
      const children: FakeEl[] = [];
      return {
        tag,
        attrs,
        children,
        setAttribute: (k, v) => void (attrs[k] = v),
        append: (...c) => void children.push(...c),
      };
    };
    return { createElementNS: (_ns: string, tag: string) => el(tag) };
  }
  afterEach(() => vi.unstubAllGlobals());

  it("draws the casing, then the line in the kind's style", () => {
    vi.stubGlobal("document", fakeSvgDocument());
    const svg = lineSample("trade", "#e8a33a", 30) as unknown as { attrs: Record<string, string>; children: { tag: string; attrs: Record<string, string> }[] };
    expect(svg.attrs).toMatchObject({ width: "30", height: "12", viewBox: "0 0 30 12", "aria-hidden": "true" });
    expect(svg.children.map((c) => c.tag)).toEqual(["line", "line"]);
    const [casing, line] = svg.children;
    expect(line.attrs).toMatchObject({ x1: "2", x2: "28", stroke: "#e8a33a", "stroke-linecap": "butt", "stroke-dasharray": lineStyle("trade", 2).dash.join(" ") });
    expect(Number(casing.attrs["stroke-width"])).toBeGreaterThan(Number(line.attrs["stroke-width"]));
  });

  it("ends a march in an arrowhead, and leaves a solid line undashed", () => {
    vi.stubGlobal("document", fakeSvgDocument());
    const march = lineSample("march", "#e0483e") as unknown as { children: { tag: string; attrs: Record<string, string> }[] };
    expect(march.children.map((c) => c.tag)).toEqual(["line", "line", "path"]);
    expect(march.children[1].attrs.x2).toBe("19");
    expect(march.children[2].attrs.fill).toBe("#e0483e");
    const road = lineSample("road", "#d6b46a") as unknown as { children: { attrs: Record<string, string> }[] };
    expect(road.children[1].attrs["stroke-dasharray"]).toBeUndefined();
  });
});
