/**
 * Eras: a region whose borders change over time is a group of region files, one per era. The first (the base) is an
 * ordinary region; each later era is a copy with `eraOf: "<base id>"` and its own dates. An embed of any of them
 * (`?region=<id>`) shows the era of the group active at the chosen year. Pure; no DOM.
 */
import { activeAt, isYear, type Dated } from "./timeline.ts";
import type { RegionFeature } from "./region.ts";
import { REGION_ID } from "./region.ts";

/** One era of a group, as the embed and the admin page need it. */
export interface Era extends Dated {
  id: string;
}

/** What eraGroup needs of each region: its dates and, on an era copy, its base. */
export interface EraInfo extends Dated {
  eraOf?: string;
}

const order = (a: Era, b: Era) => (isYear(a.from) ? a.from! : -Infinity) - (isYear(b.from) ? b.from! : -Infinity) || a.id.localeCompare(b.id);

/**
 * The eras of the group `id` belongs to (the base first, then the eras by their start year), or [] when it has no eras.
 * `id` may be the base or any era. An era whose base is missing (or is itself an era) has no group.
 */
export function eraGroup(all: (id: string) => EraInfo | undefined, ids: Iterable<string>, id: string): Era[] {
  const me = all(id);
  if (!me) return [];
  const base = me.eraOf ?? id;
  const b = all(base);
  if (!b || b.eraOf) return [];
  const out: Era[] = [];
  for (const x of ids) {
    const e = all(x);
    if (e && (x === base || e.eraOf === base)) out.push({ id: x, ...(isYear(e.from) ? { from: e.from } : {}), ...(isYear(e.to) ? { to: e.to } : {}) });
  }
  return out.length > 1 ? out.sort(order) : [];
}

/** The era shown at `year`: the active one (the latest-starting if several overlap), or null when none exists then. */
export function eraAt(group: readonly Era[], year: number): string | null {
  let best: Era | null = null;
  for (const e of group) if (activeAt(e, year) && (!best || order(best, e) < 0)) best = e;
  return best?.id ?? null;
}

/** The default id of a new era of `base` starting in `year`: `<base>-<year>` (a year before 0 as `<base>-minus-<n>`), within 64 characters. */
export function eraId(base: string, year: number): string {
  const suffix = year < 0 ? `-minus-${Math.abs(year)}` : `-${year}`;
  return base.slice(0, 64 - suffix.length).replace(/-+$/, "") + suffix;
}

/**
 * "New era from year…": `current` ends at `year` and a copy with the id `newId` starts there (keeping current's own end).
 * The copy belongs to the same group (its eraOf is the base). Returns why it can't be done instead.
 */
export function splitEra(current: RegionFeature, year: number, newId: string, taken: ReadonlySet<string>): { current: RegionFeature; next: RegionFeature } | string {
  const p = current.properties;
  if (!isYear(year)) return "Enter a whole year.";
  if (isYear(p.from) && year <= p.from) return `The new era has to start after this one does (${p.from}).`;
  if (isYear(p.to) && year >= p.to) return `The new era has to start before this one ends (${p.to}).`;
  if (!REGION_ID.test(newId)) return "The id can only use lowercase letters, digits and dashes (up to 64), starting with a letter or digit.";
  if (newId === current.id || taken.has(newId)) return `There's already a region called "${newId}".`;
  const base = p.eraOf ?? current.id;
  const next = structuredClone(current);
  next.id = newId;
  next.properties.eraOf = base;
  next.properties.from = year;
  // The copy is a new region: a fresh history, owned by whoever saves it (the caller stamps it).
  delete next.properties.created;
  delete next.properties.createdBy;
  delete next.properties.updated;
  delete next.properties.updatedBy;
  // Combined regions and suggestions aren't copied into a new era.
  delete next.properties.linked;
  delete next.properties.linkedNames;
  const now = structuredClone(current);
  now.properties.to = year;
  return { current: now, next };
}

/** Problems with eraOf across all regions (for npm run validate): errors that fail the build, warnings that don't. */
export function checkEras(regions: ReadonlyMap<string, RegionFeature>): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const [id, r] of regions) {
    const base = r.properties.eraOf;
    if (base === undefined) continue;
    const rel = `content/regions/${id}.json`;
    const b = regions.get(base);
    if (base === id) errors.push(`${rel}: "eraOf" points at the region itself`);
    // A deleted base mustn't break the next deploy: the era then shows on its own.
    else if (!b) warnings.push(`${rel}: "eraOf" points at "${base}", which doesn't exist, so it shows as a region of its own.`);
    else if (b.properties.slot !== r.properties.slot) errors.push(`${rel}: "eraOf" points at "${base}", which is on slot "${b.properties.slot}", not "${r.properties.slot}"`);
    else if (b.properties.eraOf !== undefined) errors.push(`${rel}: "eraOf" points at "${base}", which is itself an era of "${b.properties.eraOf}". Point it at "${b.properties.eraOf}" (eras all share the first region of the group)`);
  }
  return { errors, warnings };
}
