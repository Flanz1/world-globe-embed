import { describe, expect, it } from "vitest";
import { commentSpot, moveSuggestion, movedNote, placementSince } from "../src/shared/align-history.ts";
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
    expect(movedNote(r)).toMatch(/moved onto the new map image/);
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
