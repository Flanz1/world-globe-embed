import { describe, expect, it } from "vitest";
import { commentSpot, moveSuggestion, movedNote, placementSince, roundedFile as coarse } from "../src/shared/align-history.ts";
import { mapPosition } from "../src/shared/align.ts";
import type { RegionFeature } from "../src/shared/region.ts";
import type { MapAlignment, MapMeta, Placement } from "../src/shared/types.ts";

const EAST: Placement = { u0: 0, su: 0.866, v0: 0, sv: 1 };
const HALF: Placement = { u0: 0, su: 0.5, v0: 0, sv: 1 };
const UNDO: Placement = { u0: 0, su: 1 / 0.866, v0: 0, sv: 1 };

const al = (date: string, placement: Placement, source: MapAlignment["source"] = "auto"): MapAlignment => ({ from: "a", to: "b", date, by: "x", placement, source, score: 1, moved: { regions: 0, pins: 0, routes: 0, slots: 0 }, flagged: [] });
/** Newest first, as process-maps writes it. */
const map = (...alignments: MapAlignment[]): Pick<MapMeta, "id" | "alignments"> => ({ id: "m", alignments });

const close = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 2));

describe("placementSince", () => {
  it("is null with no history or nothing newer", () => {
    expect(placementSince(map(), "2026-01-01T00:00:00Z")).toBeNull();
    expect(placementSince(undefined, "2026-01-01T00:00:00Z")).toBeNull();
    expect(placementSince(map(al("2026-01-01T00:00:00Z", EAST)), "2026-02-01T00:00:00Z")).toBeNull();
  });
  it("gives the placement of one newer alignment, whatever its source", () => {
    expect(placementSince(map(al("2026-03-01T00:00:00Z", EAST)), "2026-02-01T00:00:00Z")).toEqual(EAST);
    expect(placementSince(map(al("2026-03-01T00:00:00Z", EAST, "manual")), "2026-02-01T00:00:00Z")).toEqual(EAST);
  });
  it("compares instants, not strings", () => {
    // 01:00 at +02:00 is 23:00 the evening before in UTC: before the alignment.
    expect(placementSince(map(al("2026-03-01T00:00:00Z", EAST)), "2026-03-01T01:00:00+02:00")).toEqual(EAST);
    expect(placementSince(map(al("2026-03-01T00:00:00Z", EAST)), "garbage")).toBeNull();
  });
  it("composes several in the order they happened, skipping older ones", () => {
    const m = map(al("2026-04-01T00:00:00Z", HALF), al("2026-03-01T00:00:00Z", EAST), al("2026-01-01T00:00:00Z", { u0: 0.3, su: 0.7, v0: 0, sv: 1 }));
    const p = placementSince(m, "2026-02-01T00:00:00Z")!;
    close([p.u0, p.su, p.v0, p.sv], [0, 0.433, 0, 1]);
    // Order matters: a point goes through EAST, then HALF.
    close(mapPosition(p, [100, 20]), mapPosition(HALF, mapPosition(EAST, [100, 20])));
    expect(placementSince(m, "2025-12-01T00:00:00Z")).not.toBeNull();
  });
  it("an undo cancels the move out", () => {
    const m = map(al("2026-04-01T00:00:00Z", UNDO, "manual"), al("2026-03-01T00:00:00Z", EAST));
    expect(placementSince(m, "2026-02-01T00:00:00Z")).toBeNull();
    expect(placementSince(m, "2026-03-15T00:00:00Z")).toEqual(UNDO);
  });
});

const ring = [[10, 10], [30, 10], [30, 30], [10, 30], [10, 10]];
const feature = { type: "Feature", id: "r", properties: { map: "m", slot: "s", color: "#fff" }, geometry: { type: "Polygon", coordinates: [ring] } } as unknown as RegionFeature;

describe("moveSuggestion", () => {
  it("leaves a suggestion sent after the last re-upload alone", () => {
    const r = moveSuggestion(feature, "2026-05-01T00:00:00Z", [map(al("2026-03-01T00:00:00Z", EAST))]);
    expect(r.feature).toBe(feature);
    expect(r).toMatchObject({ moved: false, seam: false, truncated: false });
    expect(movedNote(r)).toBe("");
  });
  it("moves one sent before, through the map's placement", () => {
    const r = moveSuggestion(feature, "2026-02-01T00:00:00Z", [map(al("2026-03-01T00:00:00Z", EAST))]);
    expect(r.moved).toBe(true);
    expect(r.seam).toBe(false);
    const g = r.feature.geometry as { coordinates: number[][][] };
    close(g.coordinates[0][0], mapPosition(EAST, [10, 10]));
    expect(r.feature.properties).toEqual(feature.properties);
    expect(movedNote(r)).toMatch(/moved to the new map/);
  });
  it("words the note for what was moved", () => {
    expect(movedNote({ moved: true, seam: true, truncated: true }, "Made")).toBe(
      "Made before the re-upload: moved to the new map. Crosses the map edge: check the outline. Older than the kept re-upload history: position may be off.",
    );
  });
  it("uses the map the feature is on, and ignores others", () => {
    const other = { ...map(al("2026-03-01T00:00:00Z", EAST)), id: "other" };
    expect(moveSuggestion(feature, "2026-02-01T00:00:00Z", [other]).moved).toBe(false);
  });
  it("flags one older than a full history", () => {
    const full = Array.from({ length: 10 }, (_, i) => al(`2026-0${(i % 9) + 1}-15T00:00:00Z`, i % 2 ? UNDO : EAST)).sort((a, b) => b.date.localeCompare(a.date));
    const r = moveSuggestion(feature, "2025-01-01T00:00:00Z", [map(...full)]);
    expect(r.truncated).toBe(true);
    expect(movedNote(r)).toMatch(/may be off/);
    expect(moveSuggestion(feature, "2026-01-20T00:00:00Z", [map(...full)]).truncated).toBe(false);
  });
  it("a short history is complete: not too old", () => {
    expect(moveSuggestion(feature, "2000-01-01T00:00:00Z", [map(al("2026-03-01T00:00:00Z", EAST))]).truncated).toBe(false);
  });
});

describe("an old version of a region file", () => {
  const ver = (props: Record<string, unknown> = {}) => ({ ...feature, properties: { ...feature.properties, ...props } }) as RegionFeature;
  const first = (r: { feature: RegionFeature }) => (r.feature.geometry as unknown as { coordinates: number[][][] }).coordinates[0][0];
  it("is moved when saved before the re-upload, by the commit's date", () => {
    const m = [map(al("2026-03-01T00:00:00Z", EAST))];
    const r = moveSuggestion(ver(), "2026-02-28T23:59:59Z", m);
    expect(r.moved).toBe(true);
    close(first(r), mapPosition(EAST, [10, 10]));
    expect(movedNote(r, "Saved")).toBe("Saved before the re-upload: moved to the new map.");
  });
  it("is left alone when saved at or after it (the bot's own move commit is dated later)", () => {
    const m = [map(al("2026-03-01T00:00:00Z", EAST))];
    for (const at of ["2026-03-01T00:00:00Z", "2026-03-01T00:00:07Z", "2026-05-01T00:00:00Z"]) {
      const v = ver();
      expect(moveSuggestion(v, at, m)).toMatchObject({ feature: v, moved: false });
    }
  });
  it("composes two re-uploads", () => {
    const m = [map(al("2026-04-01T00:00:00Z", HALF), al("2026-03-01T00:00:00Z", EAST))];
    close(first(moveSuggestion(ver(), "2026-02-01T00:00:00Z", m)), mapPosition(HALF, mapPosition(EAST, [10, 10])));
  });
  it("moves province borders with the outline", () => {
    const r = moveSuggestion(ver({ provinceBorders: [[[15, 15], [25, 25]]] }), "2026-02-01T00:00:00Z", [map(al("2026-03-01T00:00:00Z", EAST))]);
    close(r.feature.properties.provinceBorders![0][1], mapPosition(EAST, [25, 25]));
  });
  it("uses the version's own map: a different known map moves it, an unknown one does not", () => {
    const other = { ...map(al("2026-03-01T00:00:00Z", HALF)), id: "other" };
    const maps = [map(al("2026-03-01T00:00:00Z", EAST)), other];
    close(first(moveSuggestion(ver({ map: "other" }), "2026-02-01T00:00:00Z", maps)), mapPosition(HALF, [10, 10]));
    expect(moveSuggestion(ver({ map: "gone" }), "2026-02-01T00:00:00Z", maps).moved).toBe(false);
  });
});

describe("commentSpot", () => {
  const c = { lon: 100, lat: 20, at: "2026-02-01T00:00:00Z" };
  it("keeps a spot the map hasn't moved from", () => {
    expect(commentSpot(c, map(al("2026-01-01T00:00:00Z", EAST)))).toEqual({ spot: [100, 20], truncated: false, moved: false });
    expect(commentSpot(c, undefined).spot).toEqual([100, 20]);
  });
  it("moves a spot made before a re-upload", () => {
    const r = commentSpot(c, map(al("2026-03-01T00:00:00Z", EAST)));
    expect(r.moved).toBe(true);
    expect(r.spot).toEqual(mapPosition(EAST, [100, 20]));
  });
});

const f = (ring: number[][], name = "A") => ({ ...feature, properties: { ...feature.properties, name, fillOpacity: 0.35 }, geometry: { type: "Polygon", coordinates: [ring] } }) as unknown as RegionFeature;

describe("the 'same as now' check for a moved version", () => {
  const sq = [[10, 10], [30, 10], [30, 30], [10, 30], [10, 10]];
  const maps = [map(al("2026-03-01T00:00:00Z", EAST))];
  it("treats the version moved onto the new image as the file process-maps wrote, despite rounding", () => {
    const moved = moveSuggestion(f(sq), "2026-02-01T00:00:00Z", maps).feature;
    // The file the bot wrote can differ in the last digit.
    const written = structuredClone(moved) as unknown as { geometry: { coordinates: number[][][] } };
    written.geometry.coordinates[0][1][0] += 0.0001;
    expect(coarse(moved)).toBe(coarse(written as unknown as RegionFeature));
  });
  it("still sees a real change, and a changed property", () => {
    const a = f(sq);
    expect(coarse(a)).not.toBe(coarse(f([[10, 10], [30, 10], [30, 30.01], [10, 30], [10, 10]])));
    expect(coarse(a)).not.toBe(coarse(f(sq, "B")));
  });
});
