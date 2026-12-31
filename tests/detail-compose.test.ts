/**
 * Unit tests for Detail / Compose map features across Layer 1 (schema/parse/frame/pins),
 * Layer 2 (borders/paint/raster), and Layer 3 (editor model-state / toStyledGeometry).
 */
import { describe, expect, it } from "vitest";
import { regionBorders } from "../src/shared/borders.ts";
import { basemapFilter } from "../src/shared/raster.ts";
import { paintSpecOf, regionPaintSpec } from "../src/shared/region-paint.ts";
import { FLAT_K_MAX, flatFit, legendRows, parseRegionData, regionData, regionIndexEntry, regionLabelPoints, type RegionFeature } from "../src/shared/region.ts";
import { parsePinsFile, pinData, PIN_KINDS, type PinFeature } from "../src/shared/pins.ts";
import { validatePin, validateRegion } from "../worker/src/generated/validators.js";
import { cutParts, stateOf, toStyledGeometry } from "../src/admin/editor/model.ts";
import { combineParts } from "../src/admin/editor/merge.ts";
import { liveState, previewLegend, splitLive } from "../src/admin/editor/live.ts";

const square = (x0: number, y0: number, x1: number, y1: number) => [
  [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
    [x0, y0],
  ] as [number, number][],
];

describe("Layer 1: Detail / Compose schema, parsing, frame, and pins", () => {
  it("raises FLAT_K_MAX to 400 and supports tight custom flat frames", () => {
    expect(FLAT_K_MAX).toBe(400);
    const v = flatFit([0, 0, 2, 2], 2, 800, 800, 0);
    expect(v.cx).toBe(1);
    expect(v.cy).toBe(1);
    expect(v.k).toBe(400);
    const idx = regionIndexEntry({ type: "MultiPolygon", coordinates: [square(0, 0, 10, 10)] }, { north: 0, south: 0, shift: 0 }, [], undefined, [1, 2, 5, 6]);
    expect(idx.b).toEqual([1, 2, 5, 6]);
  });

  it("validates and round-trips additive Detail / Compose region fields through worker validator, regionData, and parseRegionData", () => {
    const f: RegionFeature = {
      type: "Feature",
      id: "twins-war",
      properties: {
        name: "The Twins War",
        slot: "aerthos",
        map: "globe-map",
        color: "#3f74b8",
        colorLabel: "Gildher",
        colorStripe: "#e2c44d",
        fillOpacity: 0.45,
        label: true,
        legendTitle: "The Twins War",
        legend: [
          { label: "Kilean", color: "#c2453d" },
          { label: "No levies", color: "#3f74b8", stripeColor: "#e2c44d" },
        ],
        partLegend: [-1, 1],
        partLabels: ["Meadi Crownlands", "Lenjolais"],
        partLabelOffsets: [null, { at: [12, 12], anchor: [11, 11], leader: true, style: "dark", tier: "major" }],
        nationalBorders: true,
        internalBorders: true,
        basemapStyle: "grayscale",
        basemapBrightness: 1.06,
        fillBlend: "tint",
        frame: [-24, -12, -1, 6],
        legendPosition: "top-right",
        legendUnified: true,
        annotations: [{ id: "ann_1", text: "Sulbra-Kol", at: [-20, 4], anchor: [-19, 3], leader: true, style: "light", tier: "minor" }],
        pinStyle: { badge: "contrast", dynamic: true, scale: 0.9, showLabels: true, cluster: false },
      },
      geometry: { type: "MultiPolygon", coordinates: [square(0, 0, 5, 5), square(5, 0, 10, 5)] },
    };
    expect(validateRegion(f), JSON.stringify(validateRegion.errors)).toBe(true);
    const rd = regionData(f);
    const parsed = parseRegionData(JSON.parse(JSON.stringify(rd)));
    expect(parsed).not.toBeNull();
    expect(parsed!.colorStripe).toBe("#e2c44d");
    expect(parsed!.legend[1].stripeColor).toBe("#e2c44d");
    expect(parsed!.internalBorders).toBe(true);
    expect(parsed!.basemapStyle).toBe("grayscale");
    expect(parsed!.basemapBrightness).toBe(1.06);
    expect(parsed!.fillBlend).toBe("tint");
    expect(parsed!.frame).toEqual([-24, -12, -1, 6]);
    expect(parsed!.legendPosition).toBe("top-right");
    expect(parsed!.legendUnified).toBe(true);
    expect(parsed!.partLabelOffsets?.[1]).toEqual({ at: [12, 12], anchor: [11, 11], leader: true, style: "dark", tier: "major" });
    expect(parsed!.annotations).toHaveLength(1);
    expect(parsed!.pinStyle).toEqual({ badge: "contrast", dynamic: true, scale: 0.9, showLabels: true, cluster: false });

    const rows = legendRows(parsed!);
    expect(rows[0].stripeColor).toBe("#e2c44d");
    expect(rows[2].stripeColor).toBe("#e2c44d");

    const pts = regionLabelPoints(parsed!);
    expect(pts.map((p) => p.text)).toEqual(["Meadi Crownlands", "Lenjolais", "Sulbra-Kol"]);
    expect(pts[1]).toMatchObject({ at: [12, 12], anchor: [11, 11], leader: true, style: "dark", tier: "major", manual: true });
    expect(pts[2]).toMatchObject({ text: "Sulbra-Kol", leader: true, style: "light", tier: "minor", annotationId: "ann_1" });
  });

  it("supports siege, raid, and army pin kinds and detail caption/badge fields", () => {
    const ids = PIN_KINDS.map((k) => k.id);
    expect(ids).toEqual(expect.arrayContaining(["siege", "raid", "army"]));
    const pin: PinFeature = {
      type: "Feature",
      id: "siege-of-ginz",
      properties: {
        slot: "aerthos",
        map: "globe-map",
        name: "Siege of Ginz",
        kind: "siege",
        region: "twins-war",
        labelAlways: true,
        labelAt: [-10, 2],
        labelStyle: "dark",
        dateLabel: "780–784 PA",
        badge: "contrast",
        scale: 1.1,
        dynamic: true,
      },
      geometry: { type: "Point", coordinates: [-11, 1] },
    };
    expect(validatePin(pin), JSON.stringify(validatePin.errors)).toBe(true);
    const pd = pinData(pin);
    const parsed = parsePinsFile({ pins: [pd], regions: [] });
    expect(parsed?.pins[0]).toMatchObject({
      kind: "siege",
      labelAlways: true,
      labelAt: [-10, 2],
      labelStyle: "dark",
      dateLabel: "780–784 PA",
      badge: "contrast",
      scale: 1.1,
      dynamic: true,
    });
  });
});

describe("Layer 2: Internal polity borders, striped swatches, and basemap filter", () => {
  it("computes same-colour internal polity borders separately from different-colour national borders", () => {
    const polys = [square(0, 0, 5, 5), square(5, 0, 10, 5), square(10, 0, 15, 5)];
    const b = regionBorders(polys, (p) => (p < 2 ? 0 : 1));
    expect(b.internal).toHaveLength(1);
    expect(b.national).toHaveLength(1);
    const spec = paintSpecOf(
      {
        color: "#3f74b8",
        legend: [{ label: "Kilean", color: "#c2453d", stripeColor: "#f1c40f" }],
        parts: [-1, -1, 0],
        geometry: { type: "MultiPolygon", coordinates: polys },
        nationalBorders: true,
        internalBorders: true,
      },
      { internal: [] },
    );
    expect(spec.plain).toBe(false);
    expect(spec.borders?.internal).toHaveLength(1);
    expect(spec.borders?.national).toHaveLength(1);
    expect(spec.parts[2].stripeColor).toBe("#f1c40f");
  });

  it("forces non-plain paintSpec when a swatch has stripeColor", () => {
    const spec = regionPaintSpec({
      color: "#3f74b8",
      colorStripe: "#f1c40f",
      legend: [],
      parts: [-1],
      geometry: { type: "MultiPolygon", coordinates: [square(0, 0, 4, 4)] },
    });
    expect(spec.plain).toBe(false);
    expect(spec.parts[0].stripeColor).toBe("#f1c40f");
  });

  it("builds canvas basemap filters with multiply brightness compensation", () => {
    expect(basemapFilter("default", 1, "wash")).toBe("none");
    expect(basemapFilter("grayscale", 1.04, "tint")).toBe("grayscale(1) brightness(1.04)");
    expect(basemapFilter("muted", 1, "multiply")).toBe("saturate(0.35) brightness(1.14)");
  });
});

describe("Layer 3: Editor state round-trip for Compose properties", () => {
  it("preserves Compose props, striped swatches, and partLabelOffsets in stateOf and toStyledGeometry", () => {
    const f: RegionFeature = {
      type: "Feature",
      id: "detail-test",
      properties: {
        name: "Detail Test",
        slot: "aerthos",
        map: "globe-map",
        color: "#3f74b8",
        colorStripe: "#f1c40f",
        legend: [{ label: "A", color: "#c2453d", stripeColor: "#3f74b8" }],
        partLegend: [0],
        partLabels: ["North"],
        partLabelOffsets: [{ at: [2, 2], anchor: [1, 1], leader: true, style: "light", tier: "major" }],
        internalBorders: true,
        basemapStyle: "muted",
        basemapBrightness: 1.1,
        fillBlend: "tint",
        frame: [0, 0, 10, 10],
        legendPosition: "top-right",
        legendUnified: true,
        annotations: [{ id: "a1", text: "Note", at: [3, 3] }],
        pinStyle: { badge: "contrast", cluster: false },
      },
      geometry: { type: "MultiPolygon", coordinates: [square(0, 0, 5, 5)] },
    };
    const st = stateOf(f);
    expect(st.props.colorStripe).toBe("#f1c40f");
    expect(st.props.legend[0].stripeColor).toBe("#3f74b8");
    expect(st.props.internalBorders).toBe(true);
    expect(st.props.basemapStyle).toBe("muted");
    expect(st.props.fillBlend).toBe("tint");
    expect(st.props.frame).toEqual([0, 0, 10, 10]);
    expect(st.props.legendPosition).toBe("top-right");
    expect(st.props.legendUnified).toBe(true);
    expect(st.props.annotations).toHaveLength(1);
    expect(st.props.pinStyle).toEqual({ badge: "contrast", cluster: false });
    expect(st.labelOffsets?.[0]?.leader).toBe(true);

    const out = toStyledGeometry(st.parts, st.styles, st.labels, st.contested, st.locked, st.labelHidden, st.labelOffsets);
    expect(out.partLabelOffsets?.[0]).toEqual({ at: [2, 2], anchor: [1, 1], leader: true, style: "light", tier: "major" });
  });

  it("remaps labelOffsets cleanly across cutParts and combineParts", () => {
    const f: RegionFeature = {
      type: "Feature",
      id: "cut-merge-test",
      properties: {
        slot: "aerthos",
        map: "globe-map",
        color: "#3f74b8",
        partLabels: ["West", "East", "South"],
        partLabelOffsets: [
          { at: [2, 2], style: "dark" },
          { at: [7, 2], style: "light" },
          { at: [12, 2], style: "plain" },
        ],
      },
      geometry: {
        type: "MultiPolygon",
        coordinates: [square(0, 0, 5, 5), square(5, 0, 10, 5), square(10, 0, 15, 5)],
      },
    };
    const st = stateOf(f);
    // Cut completely removes part 0 (West); remaining parts shift down cleanly.
    const cut = cutParts(st, [[[-1, -1], [6, -1], [6, 6], [-1, 6]]]);
    expect(cut.state.parts).toHaveLength(2);
    expect(cut.state.labelOffsets).toEqual([{ at: [7, 2], style: "light" }, { at: [12, 2], style: "plain" }]);

    // Combine parts 0 and 1 (West + East); South keeps its offset at index 1.
    const merged = combineParts(st, [0, 1], 0.1, 1);
    expect(typeof merged).not.toBe("string");
    if (typeof merged !== "string") {
      expect(merged.state.parts).toHaveLength(2);
      expect(merged.state.labelOffsets).toEqual([{ at: [2, 2], style: "dark" }, { at: [12, 2], style: "plain" }]);
    }
  });

  it("preserves labelOffsets, stripeColor, and colorStripe through liveState, previewLegend, and splitLive", () => {
    const a: RegionFeature = {
      type: "Feature",
      id: "reg-a",
      properties: {
        name: "Alpha",
        slot: "aerthos",
        map: "globe-map",
        color: "#3f74b8",
        colorStripe: "#f1c40f",
        legend: [{ label: "Striped A", color: "#c2453d", stripeColor: "#3f74b8" }],
        partLegend: [-1, 0],
        partLabels: ["A1", "A2"],
        partLabelOffsets: [{ at: [1, 1], style: "dark" }, null],
      },
      geometry: { type: "MultiPolygon", coordinates: [square(0, 0, 4, 4), square(4, 0, 8, 4)] },
    };
    const b: RegionFeature = {
      type: "Feature",
      id: "reg-b",
      properties: {
        name: "Beta",
        slot: "aerthos",
        map: "globe-map",
        color: "#28b463",
        colorStripe: "#e67e22",
        partLabels: ["B1"],
        partLabelOffsets: [{ at: [10, 1], style: "light", leader: true, anchor: [9, 1] }],
      },
      geometry: { type: "MultiPolygon", coordinates: [square(8, 0, 12, 4)] },
    };
    const sources = [
      { id: "reg-a", state: stateOf(a), name: "Alpha" },
      { id: "reg-b", state: stateOf(b), name: "Beta" },
    ];
    const combined = liveState(sources);
    expect(combined.labelOffsets).toEqual([
      { at: [1, 1], style: "dark" },
      null,
      { at: [10, 1], style: "light", leader: true, anchor: [9, 1] },
    ]);
    expect(combined.props.legend[0].stripeColor).toBe("#3f74b8");
    expect(combined.props.legend[1].stripeColor).toBe("#e67e22");
    expect(previewLegend(combined).legend[0].stripeColor).toBe("#3f74b8");

    const split = splitLive(combined, sources);
    expect(split[0].state.props.colorStripe).toBe("#f1c40f");
    expect(split[0].state.props.legend[0].stripeColor).toBe("#3f74b8");
    expect(split[0].state.labelOffsets).toEqual([{ at: [1, 1], style: "dark" }, null]);
    expect(split[1].state.props.colorStripe).toBe("#e67e22");
    expect(split[1].state.labelOffsets).toEqual([{ at: [10, 1], style: "light", leader: true, anchor: [9, 1] }]);
  });
});
