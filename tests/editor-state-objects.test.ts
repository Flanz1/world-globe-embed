import { afterEach, describe, expect, it, vi } from "vitest";
import { createViewState } from "../src/admin/editor/view-state.ts";
import { createToolState } from "../src/admin/editor/tool-state.ts";
import { createGestureState } from "../src/admin/editor/gesture-state.ts";
import { COAST_PREF, KEEP_OPEN_PREF, SNAP_PREF, createSnapPrefs } from "../src/admin/editor/snap-prefs.ts";
import { createBaseMapState } from "../src/admin/editor/base-map-state.ts";
import { createSimplifyState } from "../src/admin/editor/tidy-tools.ts";
import { createPanelState } from "../src/admin/editor/panel-state.ts";
import { OWN_COLOUR } from "../src/shared/region.ts";

const storage = (items: Record<string, string>) => ({ getItem: (k: string) => items[k] ?? null }) as Storage;

afterEach(() => vi.unstubAllGlobals());

describe("editor state objects", () => {
  it("the view starts unfitted and untouched", () => {
    expect(createViewState()).toEqual({ view: { cx: 0, cy: 0, k: 1 }, touched: false, cssSize: { w: 1, h: 1, vw: 1 }, fullFit: { w: 0, h: 0, k: 1 }, lastArea: -1, areaOf: null });
  });

  it("the tool starts on Select with nothing selected; new parts go into the map's own colour", () => {
    const t = createToolState();
    expect(t).toMatchObject({ tool: "select", target: "part", drawTool: "freehand", newPartStyle: OWN_COLOUR, newPartOccupied: false, selPart: -1, picked: [], pickedVersion: -1, selLine: -1, cycle: null, pickHint: "", problem: null, hoverPart: -1 });
    expect(t.selection.size).toBe(0);
  });

  it("no gesture is in progress at first", () => {
    expect(createGestureState()).toEqual({ drawing: null, cursor: null, drawSnaps: [], snapHint: null, traceFlip: false, strokeAt: [], extendTarget: -1, spaceHeld: false, drag: null, edgePick: null, pinch: null });
  });

  it("no map image or tile has loaded at first", () => {
    expect(createBaseMapState()).toEqual({ img: null, imgW: 0, upgrading: false, tileVersion: 0 });
  });

  it("no simplify preview shows at first", () => {
    expect(createSimplifyState()).toEqual({ preview: null });
  });

  it("no panel timer is pending and no pin or route change has been counted at first", () => {
    expect(createPanelState()).toEqual({ chipTimer: 0, typingTimer: 0, pinsVersion: 0, routesVersion: 0 });
  });

  it("each editor gets its own objects (nothing shared between two open editors)", () => {
    expect(createToolState().selection).not.toBe(createToolState().selection);
    expect(createGestureState().drawSnaps).not.toBe(createGestureState().drawSnaps);
    expect(createSnapPrefs().glueCache).not.toBe(createSnapPrefs().glueCache);
    expect(createBaseMapState()).not.toBe(createBaseMapState());
    expect(createSimplifyState()).not.toBe(createSimplifyState());
    expect(createPanelState()).not.toBe(createPanelState());
  });

  it("snapping and the coastline are on, the open line off, when nothing is stored or storage is blocked", () => {
    vi.stubGlobal("localStorage", storage({}));
    expect(createSnapPrefs()).toMatchObject({ snapOn: true, keepOpen: false, coast: null, coastOn: true, gridOn: false, ringCache: { version: -1, rings: [] } });
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new DOMException("blocked", "SecurityError");
      },
    });
    expect(createSnapPrefs()).toMatchObject({ snapOn: true, keepOpen: false, coastOn: true });
  });

  it("reads what this browser last chose", () => {
    vi.stubGlobal("localStorage", storage({ [SNAP_PREF]: "off", [KEEP_OPEN_PREF]: "on", [COAST_PREF]: "off" }));
    expect(createSnapPrefs()).toMatchObject({ snapOn: false, keepOpen: true, coastOn: false });
  });
});
