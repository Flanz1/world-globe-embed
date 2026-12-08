/**
 * The rules one region, pin or route file must follow beyond its JSON schema, in one place: `npm run validate`
 * (scripts/lib/content.ts) checks every file with them, and the admin API (worker/src/review.ts) checks each file a
 * save writes, so a save can't put a file on the branch that fails every deploy after it. Rules that span files
 * (slots, eras, ids that must exist, counts per slot) stay in the build. No DOM: the Worker bundles this file.
 */
import { checkGeometry } from "./geo.ts";
import { checkPin, type PinFeature } from "./pins.ts";
import { checkLegend, checkParts, type RegionFeature } from "./region.ts";
import { checkRoute, type RouteFeature } from "./routes.ts";
import { checkDates } from "./timeline.ts";

/**
 * What is wrong with one file of `kind` ("region", "pin" or "route"; any other kind has no rules here) that already
 * matches its schema. `rel` is its repository path, which starts each message. Empty when it's fine.
 */
export function fileProblems(kind: string, rel: string, data: unknown): string[] {
  if (kind === "region") {
    const r = data as RegionFeature;
    return [...checkGeometry(r.geometry, `${rel}: geometry`), ...checkLegend(r.properties, r.geometry, rel), ...checkParts(r.properties, r.geometry, rel), ...checkDates(r.properties, rel)];
  }
  if (kind === "pin") return checkPin(data as PinFeature, rel);
  if (kind === "route") return checkRoute(data as RouteFeature, rel);
  return [];
}
