import { describe, expect, it } from "vitest";
import { liveState, ownEntry, previewLegend, removeLiveEntry, splitLive, type LiveSource } from "../src/admin/editor/live.ts";
import { stateOf, type EditorState } from "../src/admin/editor/model.ts";
import { LEGEND_LABEL_MAX, LEGEND_MAX, OWN_COLOUR, type RegionFeature } from "../src/shared/region.ts";

/* Editing several regions together: liveState → edits → splitLive, and the preview legend. */

const sq = (x: number): [number, number][][] => [[[x, 0], [x + 2, 0], [x + 2, 2], [x, 2], [x, 0]]];
const region = (id: string, props: Partial<RegionFeature["properties"]>, polys: [number, number][][][]): RegionFeature => ({
  $schema: "../../schema/region.schema.json",
  type: "Feature",
  id,
  properties: { slot: "inara", map: "terra", color: "#c0392b", ...props },
  geometry: polys.length === 1 ? { type: "Polygon", coordinates: polys[0] } : { type: "MultiPolygon", coordinates: polys },
});

const a = region(
  "a",
  { name: "Ay", color: "#aa0000", legend: [{ label: "L1", color: "#111111" }, { label: "L2", color: "#222222" }], partLegend: [-1, 1], partLabels: ["A0", "A1"], provinceBorders: [[[0.5, 0], [0.5, 2]]] },
  [sq(0), sq(3)],
);
const b = region("b", { name: "Bee", color: "#bb0000", legend: [{ label: "M1", color: "#333333" }], partLegend: [0, -1], partLabels: ["B0", "B1"] }, [sq(10), sq(13)]);
const c = region("c", { color: "#cc0000", colorLabel: "Sea" }, [sq(20)]);
const sources: LiveSource[] = [a, b, c].map((f) => ({ id: f.id, state: stateOf(f), name: f.properties.name }));

describe("liveState tags every part with its region", () => {
  it("lists the sources' legends, their own colours (after the first) and owners in order", () => {
    const s = liveState(sources);
    expect(s.props.color).toBe("#aa0000");
    expect(s.props.legend).toEqual([
      { label: "L1", color: "#111111", src: "a", srcIdx: 0 },
      { label: "L2", color: "#222222", src: "a", srcIdx: 1 },
      { label: "M1", color: "#333333", src: "b", srcIdx: 0 },
      { label: "Bee", color: "#bb0000", src: "b", own: true },
      { label: "Sea", color: "#cc0000", src: "c", own: true },
    ]);
    expect(s.styles).toEqual([OWN_COLOUR, 1, 2, 3, 4]);
    expect(s.owners).toEqual(["a", "a", "b", "b", "c"]);
    expect(s.labels).toEqual(["A0", "A1", "B0", "B1", ""]);
    // Province borders stay with their regions; the live state has none.
    expect(s.lines).toEqual([]);
    expect(ownEntry(s, "a")).toBe(-1);
    expect(ownEntry(s, "b")).toBe(3);
    expect(ownEntry(s, "c")).toBe(4);
  });
  it("refuses an empty list", () => {
    expect(() => liveState([])).toThrow();
  });
});

describe("removeLiveEntry", () => {
  it("sends each part using the removed entry back to its own region's colour, and shifts later indices", () => {
    const s = liveState(sources);
    // c's part borrows a's L2.
    s.styles[4] = 1;
    const before = structuredClone(s);
    const next = removeLiveEntry(s, 1);
    expect(next.props.legend.map((e) => e.label)).toEqual(["L1", "M1", "Bee", "Sea"]);
    // a's part (first region) goes to the editor's own colour; c's part to c's own entry (now index 3), not a's.
    expect(next.styles).toEqual([OWN_COLOUR, OWN_COLOUR, 1, 2, 3]);
    expect(s).toEqual(before);
  });
  it("removing a region's legend entry sends its parts to that region's (shifted) own entry", () => {
    const next = removeLiveEntry(liveState(sources), 2);
    expect(next.styles).toEqual([OWN_COLOUR, 1, 2, 2, 3]);
    expect(ownEntry(next, "b")).toBe(2);
  });
  it("removing a region's own entry leaves its parts in the editor's own colour", () => {
    const next = removeLiveEntry(liveState(sources), 3);
    expect(ownEntry(next, "b")).toBe(-1);
    expect(next.styles).toEqual([OWN_COLOUR, 1, 2, OWN_COLOUR, 3]);
  });
});

describe("splitLive", () => {
  it("an unedited live state splits back into the regions exactly as saved", () => {
    const split = splitLive(liveState(sources), sources);
    expect(split.map((x) => x.id)).toEqual(["a", "b", "c"]);
    split.forEach((x, i) => {
      const orig = sources[i].state;
      expect(x.problem).toBeNull();
      expect(x.state.parts).toEqual(orig.parts);
      expect(x.state.styles).toEqual(orig.styles);
      expect(x.state.labels).toEqual(orig.labels);
      expect(x.state.lines).toEqual(orig.lines);
      expect(x.state.props).toEqual(orig.props);
    });
  });
  it("a part moved to another region goes with its owner, borrowing the colour it uses", () => {
    const s = liveState(sources);
    s.owners![1] = "b"; // a's L2 part now belongs to b
    const [sa, sb] = splitLive(s, sources);
    expect(sa.state.parts).toEqual([sources[0].state.parts[0]]);
    expect(sa.state.styles).toEqual([OWN_COLOUR]);
    expect(sa.state.props.legend).toEqual([{ label: "L1", color: "#111111" }, { label: "L2", color: "#222222" }]);
    expect(sa.state.lines).toEqual(sources[0].state.lines);
    // b gets the part first (live order), with a borrowed L2 entry after its own M1.
    expect(sb.state.parts).toEqual([sources[0].state.parts[1], ...sources[1].state.parts]);
    expect(sb.state.labels).toEqual(["A1", "B0", "B1"]);
    expect(sb.state.props.legend).toEqual([{ label: "M1", color: "#333333" }, { label: "L2", color: "#222222" }]);
    expect(sb.state.styles).toEqual([1, 0, OWN_COLOUR]);
    expect(sb.state.lines).toEqual([]);
  });
  it("a later region's part in the editor's own colour borrows the first region's colour", () => {
    const s = liveState(sources);
    s.styles[3] = OWN_COLOUR;
    const sb = splitLive(s, sources)[1];
    expect(sb.state.props.color).toBe("#bb0000");
    expect(sb.state.props.legend).toEqual([{ label: "M1", color: "#333333" }, { label: "Ay", color: "#aa0000" }]);
    expect(sb.state.styles).toEqual([0, 1]);
  });
  it("a changed own colour and label go back to their region", () => {
    const s = liveState(sources);
    s.props.color = "#abcdef";
    s.props.legend[3] = { ...s.props.legend[3], color: "#123456", label: "Bees" };
    const [sa, sb] = splitLive(s, sources);
    expect(sa.state.props.color).toBe("#abcdef");
    expect(sb.state.props.color).toBe("#123456");
    expect(sb.state.props.colorLabel).toBe("Bees");
    expect(sb.state.styles).toEqual([0, OWN_COLOUR]);
  });
  it("flags a region that would lose all its parts", () => {
    const s = liveState(sources);
    s.owners![4] = "a";
    const split = splitLive(s, sources);
    expect(split[2].state.parts).toEqual([]);
    expect(split[2].problem).toMatch(/^c would have no parts left/);
    expect(split[0].problem).toBeNull();
    // a takes c's part, borrowing c's colour.
    expect(split[0].state.props.legend.at(-1)).toEqual({ label: "Sea", color: "#cc0000" });
  });
  it("flags a region that would need more than LEGEND_MAX colours", () => {
    const full = region("f", { color: "#ff0000", legend: Array.from({ length: LEGEND_MAX }, (_, i) => ({ label: `E${i}`, color: `#00${i.toString(16).padStart(2, "0")}00` })) }, [sq(0)]);
    const srcs: LiveSource[] = [full, b].map((f) => ({ id: f.id, state: stateOf(f), name: f.properties.name }));
    const s = liveState(srcs);
    s.owners![1] = "f"; // b's M1 part moves to the full region
    const split = splitLive(s, srcs);
    expect(split[0].state.props.legend).toHaveLength(LEGEND_MAX + 1);
    expect(split[0].problem).toMatch(new RegExp(`^f would use ${LEGEND_MAX + 1} legend colours`));
  });
});

describe("previewLegend", () => {
  const state = (legend: { label: string; color: string }[], styles: number[]): EditorState => ({ ...liveState(sources), props: { ...liveState(sources).props, legend }, styles });
  it("shares identical entries and keeps the own colour", () => {
    const p = previewLegend(state([{ label: "X", color: "#010101" }, { label: "Y", color: "#020202" }, { label: "X", color: "#010101" }, { label: "X", color: "#030303" }], [0, 1, 2, 3, OWN_COLOUR]));
    expect(p.legend).toEqual([{ label: "X", color: "#010101" }, { label: "Y", color: "#020202" }, { label: "X", color: "#030303" }]);
    expect(p.styles).toEqual([0, 1, 0, 2, OWN_COLOUR]);
  });
  it("past LEGEND_MAX the rest show in the main colour; long labels are cut; unknown indices fall back", () => {
    const legend = Array.from({ length: LEGEND_MAX + 2 }, (_, i) => ({ label: i === 0 ? "z".repeat(LEGEND_LABEL_MAX + 10) : `E${i}`, color: `#0000${(i % 256).toString(16).padStart(2, "0")}` }));
    const p = previewLegend(state(legend, [0, LEGEND_MAX - 1, LEGEND_MAX, LEGEND_MAX + 1, LEGEND_MAX + 5]));
    expect(p.legend).toHaveLength(LEGEND_MAX);
    expect(p.legend[0].label).toBe("z".repeat(LEGEND_LABEL_MAX));
    expect(p.styles).toEqual([0, LEGEND_MAX - 1, OWN_COLOUR, OWN_COLOUR, OWN_COLOUR]);
  });
});
