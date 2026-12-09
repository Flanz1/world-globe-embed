import { afterAll, describe, expect, it } from "vitest";
import { displayLine, edgeMid, near } from "../src/admin/editor/route-geometry.ts";
import { createRouteState, prefs } from "../src/admin/editor/route-state.ts";
import type { RouteToolOptions } from "../src/admin/editor/route-tool.ts";
import type { GlobeFrame, Position } from "../src/shared/geo.ts";
import type { RouteFeature } from "../src/shared/routes.ts";

/**
 * Parts of the Route tool (src/admin/editor/route-tool.ts) that run without a canvas: the flat-map geometry, the state
 * object, and the checks the save makes before it commits. route-save.ts reaches the admin DOM helpers, which read
 * location and document as they load: stub them for this file.
 */
const g = globalThis as Record<string, unknown>;
const saved = { window: g.window, location: g.location, document: g.document };
g.window = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
g.location = { href: "http://localhost/admin/", pathname: "/admin/", search: "", hash: "" };
g.document = { querySelector: () => null, addEventListener: () => {}, removeEventListener: () => {} };
afterAll(() => Object.assign(g, saved));

const { createRouteSave } = await import("../src/admin/editor/route-save.ts");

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

describe("the Route tool's save refuses before it commits", () => {
  const draft = { type: "Feature", id: "", properties: { slot: "s", map: "m", name: "R", kind: "road" }, geometry: { type: "LineString", coordinates: [] } } as unknown as RouteFeature;
  function setup(lines: Position[][], drawing: number | null) {
    const st = createRouteState();
    st.draft = draft;
    st.selected = "new";
    st.lines = lines;
    st.drawing = drawing;
    const save = createRouteSave({ st, o: {} as RouteToolOptions, state: () => "", render: () => {}, savedOf: () => null, close: () => {} });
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
