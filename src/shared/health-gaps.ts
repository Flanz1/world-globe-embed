/**
 * The gap and sliver checks of the content health check (gaps.ts finds them, this turns them into health issues):
 * which regions are compared with which, and how a finding is worded. Kept apart from health.ts because it is the
 * one check that is slow enough to run after the rest.
 *
 * Regions are compared when they are on the same slot and map and in the same top-level folder (the same grouping
 * as the region facts: countries border countries, not religions). A region that links other regions repeats their
 * borders and takes no part. Regions in no folder are compared with each other. Only regions that exist at the same
 * time are compared: one comparison per distinct set of regions alive together (`from`/`to`), with one era of each
 * era group (`eraOf`) at a time, the one the embed would show.
 */
import { categoryRoots } from "./categories.ts";
import { findSpotsSteps, type Spot, type SpotRegion } from "./gaps.ts";
import type { HealthInput, HealthIssue } from "./health.ts";
import { formatArea, formatPercent, sphereAreaKm2, validRadius } from "./measure.ts";
import { activeAt, isYear, type Dated } from "./timeline.ts";
import { DEFAULT_VIEW } from "./types.ts";

/** What a caller drives: `next()` until done; each step is about a millisecond of work. The result is the issues of one comparison. */
export type SpotJob = Generator<void, HealthIssue[], void>;

/** The comparisons to make, one per slot, map and top-level folder, each in small steps so a caller can let the page breathe. */
export function spotJobs(input: HealthInput): (() => SpotJob)[] {
  const roots = categoryRoots(input.categories ?? undefined);
  const groups = new Map<string, { slot: string; regions: TimedRegion[] }>();
  // An era's group is its base's, as in eras.ts eraGroup: an era whose base is missing (or is itself an era) stands alone.
  const props = new Map(input.regions.map((r) => [r.id, r.feature?.properties]));
  const groupOf = (id: string, eraOf: string | undefined) => (eraOf && props.get(eraOf) && !props.get(eraOf)!.eraOf ? eraOf : id);
  for (const { id, feature } of input.regions) {
    if (!feature || feature.properties.linked?.length) continue;
    const p = feature.properties;
    const slot = p.slot;
    const key = `${slot}\n${p.map}\n${roots.get(id) ?? ""}`;
    const r: TimedRegion = { id, geometry: feature.geometry, era: groupOf(id, p.eraOf), ...(isYear(p.from) ? { from: p.from } : {}), ...(isYear(p.to) ? { to: p.to } : {}) };
    const g = groups.get(key);
    if (g) g.regions.push(r);
    else groups.set(key, { slot, regions: [r] });
  }
  return [...groups.values()]
    .filter((g) => g.regions.length > 1 && input.slots.slots[g.slot])
    .map((g) => function* (): SpotJob {
      const slot = input.slots.slots[g.slot];
      const frame = { north: slot.north ?? DEFAULT_VIEW.north, south: slot.south ?? DEFAULT_VIEW.south, shift: slot.shift ?? DEFAULT_VIEW.shift };
      const radius = validRadius(slot.radius) ? slot.radius : undefined;
      const seen = new Set<string>();
      const out: HealthIssue[] = [];
      for (const slice of timeSlices(g.regions))
        for (const s of yield* findSpotsSteps(slice, frame)) {
          // The same spot between regions that live through several slices is found in each of them.
          const k = `${s.kind}|${s.regions.join(",")}|${s.bounds.map((v) => v.toFixed(3)).join(",")}`;
          if (!seen.has(k)) out.push(issueOf(s, radius));
          seen.add(k);
        }
      return out;
    });
}

type TimedRegion = SpotRegion & Dated & { era: string };

/**
 * The sets of regions that exist together (at least two each), one per change year: an undated group is one set. Of an
 * era group only the era shown then counts (the latest-starting active one, as eras.ts eraAt picks).
 */
export function timeSlices<T extends TimedRegion>(regions: readonly T[]): T[][] {
  const years = [...new Set(regions.flatMap((r) => [r.from, r.to]).filter(isYear))].sort((a, b) => a - b);
  const at = years.length ? [years[0] - 1, ...years] : [0];
  const start = (r: T) => (isYear(r.from) ? r.from : -Infinity);
  const out = new Map<string, T[]>();
  for (const y of at) {
    const shown = new Map<string, T>();
    for (const r of regions) {
      if (!activeAt(r, y)) continue;
      const other = shown.get(r.era);
      if (!other || start(r) > start(other) || (start(r) === start(other) && r.id.localeCompare(other.id) > 0)) shown.set(r.era, r);
    }
    const alive = regions.filter((r) => shown.get(r.era) === r);
    if (alive.length > 1) out.set(alive.map((r) => r.id).join("\n"), alive);
  }
  return [...out.values()];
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
