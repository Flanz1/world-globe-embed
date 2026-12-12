import { describe, expect, it } from "vitest";
import { createDocState, creatorOf, ownIds } from "../src/admin/editor/doc-state.ts";
import type { RegionFeature } from "../src/shared/region.ts";

const feature = (props: Partial<RegionFeature["properties"]> = {}): RegionFeature =>
  ({ type: "Feature", id: "north", properties: { slot: "main", map: "world", color: "#336699", fillOpacity: 0.5, label: true, ...props }, geometry: { type: "MultiPolygon", coordinates: [] } }) as RegionFeature;

describe("editor doc state", () => {
  it("opens a saved map: its sha, file and creator, with the saved state read once", () => {
    let reads = 0;
    const f = feature({ created: "2026-01-02T03:04:05Z", createdBy: { login: "ann", id: 1 } } as Partial<RegionFeature["properties"]>);
    const doc = createDocState({ id: "north", sha: "abc", isNew: false, feature: f, saved: () => (reads++, "{saved}"), newOwner: "" });
    expect(reads).toBe(1);
    expect(doc).toMatchObject({ id: "north", sha: "abc", isNew: false, lastFeature: f, saved: "{saved}", saving: false, draftHold: true, draftTimer: 0, newOwner: "", newPartOwner: null });
    expect(doc.creator).toEqual({ created: "2026-01-02T03:04:05Z", createdBy: { login: "ann", id: 1 } });
    expect([...doc.ownSet]).toEqual([]);
  });

  it("opens a new map with nothing saved and no creator (the first save sets it)", () => {
    let reads = 0;
    const doc = createDocState({ id: "region-x1", sha: null, isNew: true, feature: undefined, saved: () => (reads++, "{}"), newOwner: "a" });
    expect(reads).toBe(0);
    expect(doc).toMatchObject({ id: "region-x1", sha: null, isNew: true, lastFeature: undefined, saved: "", creator: null, newOwner: "a" });
  });

  it("keeps only the creator fields a region has", () => {
    expect(creatorOf(feature())).toEqual({});
    expect(creatorOf(undefined)).toEqual({});
    expect(creatorOf(feature({ created: "2026-01-02T03:04:05Z" }))).toEqual({ created: "2026-01-02T03:04:05Z" });
  });

  it("owns the pins of every map edited together, else of the map once it's saved", () => {
    expect(ownIds({ id: "north", isNew: false }, null)).toEqual(["north"]);
    expect(ownIds({ id: "north", isNew: true }, null)).toEqual([]);
    expect(ownIds({ id: "north", isNew: false }, [{ id: "a" }, { id: "b" }])).toEqual(["a", "b"]);
  });
});
