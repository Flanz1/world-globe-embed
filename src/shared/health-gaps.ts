/**
 * The gap and sliver checks of the content health check (gaps.ts finds them, this turns them into health issues):
 * which regions are compared with which, and how a finding is worded. Kept apart from health.ts because it is the
 * one check that is slow enough to run after the rest.
 *
 * Regions are compared when they are on the same slot and map and in the same top-level folder (the same grouping
 * as the region facts: countries border countries, not religions). A region that links other regions repeats their
 * borders and takes no part. Regions in no folder are compared with each other.
 */
import { categoryRoots } from "./categories.ts";
import { findSpotsSteps, type Spot } from "./gaps.ts";
import type { HealthInput, HealthIssue } from "./health.ts";
import { formatArea, formatPercent, sphereAreaKm2, validRadius } from "./measure.ts";
import { DEFAULT_VIEW } from "./types.ts";

/** What a caller drives: `next()` until done; each step is about a millisecond of work. The result is the issues of one comparison. */
export type SpotJob = Generator<void, HealthIssue[], void>;

/** The comparisons to make, one per slot, map and top-level folder, each in small steps so a caller can let the page breathe. */
export function spotJobs(input: HealthInput): (() => SpotJob)[] {
  const roots = categoryRoots(input.categories ?? undefined);
  const groups = new Map<string, { slot: string; regions: { id: string; geometry: NonNullable<HealthInput["regions"][number]["feature"]>["geometry"] }[] }>();
  for (const { id, feature } of input.regions) {
    if (!feature || feature.properties.linked?.length) continue;
    const slot = feature.properties.slot;
    const key = `${slot}\n${feature.properties.map}\n${roots.get(id) ?? ""}`;
    const g = groups.get(key);
    if (g) g.regions.push({ id, geometry: feature.geometry });
    else groups.set(key, { slot, regions: [{ id, geometry: feature.geometry }] });
  }
  return [...groups.values()]
    .filter((g) => g.regions.length > 1 && input.slots.slots[g.slot])
    .map((g) => function* (): SpotJob {
      const slot = input.slots.slots[g.slot];
      const frame = { north: slot.north ?? DEFAULT_VIEW.north, south: slot.south ?? DEFAULT_VIEW.south, shift: slot.shift ?? DEFAULT_VIEW.shift };
      const radius = validRadius(slot.radius) ? slot.radius : undefined;
      return (yield* findSpotsSteps(g.regions, frame)).map((s) => issueOf(s, radius));
    });
}

/** Runs a job to the end. */
export function finish(job: SpotJob): HealthIssue[] {
  for (;;) {
    const r = job.next();
    if (r.done) return r.value;
  }
}

/** All gap and sliver issues at once. */
export const spotIssues = (input: HealthInput): HealthIssue[] => spotJobs(input).flatMap((job) => finish(job()));

const names = (ids: readonly string[]): string => {
  const q = ids.map((id) => `"${id}"`);
  return q.length <= 2 ? q.join(" and ") : `${q.slice(0, -1).join(", ")} and ${q[q.length - 1]}`;
};

function issueOf(s: Spot, radius: number | undefined): HealthIssue {
  const areaKm2 = radius ? s.area * sphereAreaKm2(radius) : undefined;
  const size = areaKm2 !== undefined ? formatArea(areaKm2, "km") : `${formatPercent(s.area)} of the map`;
  const message = s.kind === "gap" ? `Unclaimed strip between ${names(s.regions)}, about ${size}.` : `Thin overlap of ${names(s.regions)}, about ${size}.`;
  return {
    code: s.kind,
    severity: "notice",
    subject: { kind: "region", id: s.regions[0] },
    message,
    spot: { kind: s.kind, regions: s.regions, at: s.at, bounds: s.bounds, width: s.width, area: s.area, ...(areaKm2 !== undefined ? { areaKm2 } : {}) },
  };
}
