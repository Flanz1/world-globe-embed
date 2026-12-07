import { describe, expect, it } from "vitest";
import { GROUPS, TOOL_ORDER, activeTool, arrowTarget, dimTitle, groupOf, sameFacts, toolWhy, type ToolFacts, type ToolKey } from "../src/admin/editor/tool-groups.ts";

const facts = (f: Partial<ToolFacts> = {}): ToolFacts => ({ parts: 0, selected: false, picked: 0, saved: true, ...f });

describe("editor tool groups", () => {
  it("names four groups in order, each tool once, Select outside them", () => {
    expect(GROUPS.map((g) => [g.title, g.tools])).toEqual([
      ["Draw", ["polygon", "freehand", "fill", "part"]],
      ["Reshape", ["cut", "split", "combine", "extend", "border"]],
      ["Tidy", ["simplify", "smooth"]],
      ["Place", ["pin", "route", "comment"]],
    ]);
    expect(TOOL_ORDER).toHaveLength(15);
    expect(new Set(TOOL_ORDER).size).toBe(15);
    expect(TOOL_ORDER[0]).toBe("select");
    expect(groupOf("select")).toBeNull();
    expect(groupOf("combine")).toBe("reshape");
    expect(groupOf("comment")).toBe("place");
  });
  it("the current tool: placing tools first, then Cut / Split / Border / Extend over the drawing tool", () => {
    const base = { pin: false, route: false, comment: false, tool: "select" as const, target: "part" };
    expect(activeTool(base)).toBe("select");
    expect(activeTool({ ...base, tool: "fill" })).toBe("fill");
    expect(activeTool({ ...base, tool: "freehand" })).toBe("freehand");
    expect(activeTool({ ...base, tool: "freehand", target: "cut" })).toBe("cut");
    expect(activeTool({ ...base, tool: "polygon", target: "border" })).toBe("border");
    expect(activeTool({ ...base, tool: "polygon", target: "extend" })).toBe("extend");
    expect(activeTool({ ...base, tool: "polygon", pin: true })).toBe("pin");
    expect(activeTool({ ...base, route: true })).toBe("route");
    expect(activeTool({ ...base, comment: true, pin: true })).toBe("comment");
  });
});

describe("why a tool is dimmed", () => {
  it("an empty map: the tools that act on a part say to draw one first", () => {
    for (const t of ["cut", "split", "border", "extend", "simplify", "smooth"] as ToolKey[]) expect(toolWhy(t, facts()), t).toMatch(/^Draw a part first, then /);
    expect(toolWhy("cut", facts())).toBe("Draw a part first, then cut it.");
    expect(toolWhy("border", facts())).toBe("Draw a part first, then draw province borders in it.");
  });
  it("with a part they are all usable", () => {
    for (const t of ["cut", "split", "border", "extend", "simplify", "smooth"] as ToolKey[]) expect(toolWhy(t, facts({ parts: 1 })), t).toBe("");
  });
  it("Combine needs two parts, and a pick unless there are exactly two", () => {
    expect(toolWhy("combine", facts({ parts: 1, selected: true }))).toBe("Combine needs at least two parts.");
    expect(toolWhy("combine", facts({ parts: 3 }))).toMatch(/^Pick the parts to combine first/);
    expect(toolWhy("combine", facts({ parts: 3, selected: true }))).toBe("");
    expect(toolWhy("combine", facts({ parts: 3, picked: 2 }))).toBe("");
    expect(toolWhy("combine", facts({ parts: 3, picked: 1 }))).not.toBe("");
    expect(toolWhy("combine", facts({ parts: 2 }))).toBe("");
  });
  it("Pin and Route belong to a saved map", () => {
    expect(toolWhy("pin", facts({ saved: false }))).toMatch(/^Save the map first/);
    expect(toolWhy("route", facts({ saved: false }))).toMatch(/^Save the map first/);
    expect(toolWhy("pin", facts())).toBe("");
    expect(toolWhy("route", facts())).toBe("");
  });
  it("Select, the drawing tools and Part are always usable", () => {
    for (const t of ["select", "polygon", "freehand", "fill", "part"] as ToolKey[]) expect(toolWhy(t, facts({ saved: false })), t).toBe("");
  });
  it("the tooltip of a dimmed tool: name, key, then the reason", () => {
    expect(dimTitle("Combine", "C", "Combine needs at least two parts.")).toBe("Combine (C): Combine needs at least two parts.");
    expect(dimTitle("Cut", "", "Draw a part first, then cut it.")).toBe("Cut: Draw a part first, then cut it.");
  });
  it("compares facts", () => {
    expect(sameFacts(facts(), facts())).toBe(true);
    expect(sameFacts(facts(), facts({ picked: 1 }))).toBe(false);
    expect(sameFacts(facts(), facts({ saved: false }))).toBe(false);
  });
});

describe("arrow keys in the palette", () => {
  // Two columns of 58 px, rows 50 px apart: Select alone, then Polygon Freehand / Fill Part / Cut (alone).
  const cell = (col: number, row: number) => ({ x: col * 60, y: row * 50, w: 58, h: 48 });
  const rects = [cell(0, 0), cell(0, 1), cell(1, 1), cell(0, 2), cell(1, 2), cell(0, 3)];
  it("Left and Right step through the tools in order and stop at the ends", () => {
    expect(arrowTarget(rects, 1, "ArrowRight")).toBe(2);
    expect(arrowTarget(rects, 2, "ArrowRight")).toBe(3);
    expect(arrowTarget(rects, 2, "ArrowLeft")).toBe(1);
    expect(arrowTarget(rects, 0, "ArrowLeft")).toBe(0);
    expect(arrowTarget(rects, 5, "ArrowRight")).toBe(5);
  });
  it("Up and Down go to the tool above or below in the same column, or the nearest one", () => {
    expect(arrowTarget(rects, 2, "ArrowDown")).toBe(4);
    expect(arrowTarget(rects, 4, "ArrowUp")).toBe(2);
    expect(arrowTarget(rects, 4, "ArrowDown")).toBe(5);
    expect(arrowTarget(rects, 1, "ArrowUp")).toBe(0);
    expect(arrowTarget(rects, 5, "ArrowDown")).toBe(5);
    expect(arrowTarget(rects, 0, "ArrowUp")).toBe(0);
  });
  it("Home and End; nothing for other keys or an unknown tool", () => {
    expect(arrowTarget(rects, 3, "Home")).toBe(0);
    expect(arrowTarget(rects, 3, "End")).toBe(5);
    expect(arrowTarget(rects, 3, "a")).toBe(-1);
    expect(arrowTarget(rects, -1, "ArrowDown")).toBe(-1);
    expect(arrowTarget([], 0, "Home")).toBe(-1);
  });
  it("on a phone (one row) Up and Down stay put", () => {
    const row = [0, 1, 2, 3].map((c) => cell(c, 0));
    expect(arrowTarget(row, 1, "ArrowDown")).toBe(1);
    expect(arrowTarget(row, 1, "ArrowUp")).toBe(1);
  });
});
