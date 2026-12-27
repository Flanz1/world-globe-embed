/**
 * Moving things that live outside the content files (suggestions and comments, both kept by the admin API) onto a
 * map's current image. process-maps moves every file when an image is re-uploaded and records the move in
 * `MapMeta.alignments` (newest first, at most ALIGNMENT_HISTORY); a suggestion or comment made before that is still in the
 * old image's frame; so is an old version of a region file and an editor draft. Pure: the callers pick the map and show the result.
 */
import { composePlacements, isIdentity, mapPosition, realignRegion } from "./align.ts";
import type { Position } from "./geo.ts";
import type { RegionFeature } from "./region.ts";
import { ALIGNMENT_HISTORY, type MapMeta, type Placement } from "./types.ts";

export interface PlacementSince {
  /** Every alignment after `since`, composed in the order they happened; null when none applies or they cancel out. */
  placement: Placement | null;
  /** `since` is older than everything the history keeps (it is full): earlier re-uploads may be missing, so the result may be off. */
  truncated: boolean;
}

/** The alignments of `map` after `since` (ISO 8601), oldest first. Entries with an unreadable date are left out. */
function after(map: Pick<MapMeta, "alignments"> | undefined, since: number): { date: number; placement: Placement }[] {
  const out: { date: number; placement: Placement; i: number }[] = [];
  (map?.alignments ?? []).forEach((a, i) => {
    const date = Date.parse(a.date);
    if (Number.isFinite(date) && date > since) out.push({ date, placement: a.placement, i });
  });
  // The list is newest first: on equal dates the later index happened first.
  return out.sort((a, b) => a.date - b.date || b.i - a.i);
}

/** What moved a thing made at `since` onto the map's current image, and whether the history reaches back that far. */
export function placementHistory(map: Pick<MapMeta, "alignments"> | undefined, since: string): PlacementSince {
  const t = Date.parse(since);
  if (!Number.isFinite(t)) return { placement: null, truncated: false };
  const list = after(map, t);
  if (!list.length) return { placement: null, truncated: false };
  const all = map?.alignments ?? [];
  const oldest = all.length ? Math.min(...all.map((a) => Date.parse(a.date)).filter(Number.isFinite)) : Infinity;
  const truncated = all.length >= ALIGNMENT_HISTORY && oldest > t;
  const placement = list.map((x) => x.placement).reduce(composePlacements);
  return { placement: isIdentity(placement) ? null : placement, truncated };
}

/** The one placement that moves something made at `since` (ISO 8601) onto `map`'s current image, or null when nothing needs moving. */
export const placementSince = (map: Pick<MapMeta, "alignments"> | undefined, since: string): Placement | null => placementHistory(map, since).placement;

export interface MovedSuggestion {
  feature: RegionFeature;
  /** The suggestion was in an older image's frame and has been moved. */
  moved: boolean;
  /** The move put part of the outline across the map's edge, or collapsed a part: look at it. */
  seam: boolean;
  /** Older than the kept history: the position may be off. */
  truncated: boolean;
}

/** A suggestion's (or an old version's) region file moved onto the current image of its map (`maps` has the map of `feature.properties.map`). */
export function moveSuggestion(feature: RegionFeature, sentAt: string, maps: readonly Pick<MapMeta, "id" | "alignments">[]): MovedSuggestion {
  const map = maps.find((m) => m.id === feature.properties.map);
  const { placement, truncated } = placementHistory(map, sentAt);
  if (!placement) return { feature, moved: false, seam: false, truncated };
  const r = realignRegion(placement, feature);
  return { feature: r.value, moved: true, seam: r.seam, truncated };
}

/** The words for the warning about what happened to something saved earlier (empty when nothing). `made` starts the sentence: "Sent" for a suggestion, "Saved" for a version, "Made" for a draft. */
export function movedNote(m: Pick<MovedSuggestion, "moved" | "seam" | "truncated">, made = "Sent"): string {
  const parts: string[] = [];
  if (m.moved) parts.push(`${made} before the re-upload: moved to the new map.`);
  if (m.seam) parts.push("Crosses the map edge: check the outline.");
  if (m.truncated) parts.push("Older than the kept re-upload history: position may be off.");
  return parts.join(" ");
}

/**
 * The same file, with coordinates rounded to ~100 m. A version moved onto the new image and the file process-maps moved
 * (one step, or composed in a different order) can differ by rounding alone.
 */
export function roundedFile(f: RegionFeature): string {
  return JSON.stringify(f, function (this: unknown, _k, v) {
    return Array.isArray(this) && typeof v === "number" ? Math.round(v * 1e3) / 1e3 : v;
  });
}

/** Where a comment's spot is on the map now, and whether that is a guess.. */
export function commentSpot(c: { lon: number; lat: number; at: string }, map: Pick<MapMeta, "alignments"> | undefined): { spot: Position; truncated: boolean; moved: boolean } {
  const { placement, truncated } = placementHistory(map, c.at);
  return placement ? { spot: mapPosition(placement, [c.lon, c.lat]), truncated, moved: true } : { spot: [c.lon, c.lat], truncated, moved: false };
}
