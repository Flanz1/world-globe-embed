/**
 * Eras: a region whose borders change over time is a group of region files, one per era. The first made (the base) is an
 * ordinary region; each other era is a copy with `eraOf: "<base id>"` and its own dates. Eras are points in time: each
 * starts in its year and lasts until the next one starts (insertEra keeps the files that way). An embed of any of them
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

/** What inserting an era does: the new region, and the era before it, which now ends where the new one starts (null: none). */
export interface EraInsert {
  next: RegionFeature;
  /** The era the new one follows: it now lasts until the new one starts. May be `current` itself. */
  prev: { id: string; to: number } | null;
}

/**
 * "New era from year…": a copy of `current` with the id `newId` starting in `year`, anywhere on the timeline (before,
 * between or after the group's other eras; `group` is eraGroup's list, or [] when `current` has none yet). The eras are
 * points in time: each lasts until the next one starts. So the era before `year` (if any) now ends there, and the new
 * one lasts until the next era starts, or, as the last one, until the group's end (the old last era's end, when later).
 * The copy belongs to the same group (its eraOf is the base). Returns why it can't be done instead.
 */
export function insertEra(current: RegionFeature, group: readonly Era[], year: number, newId: string, taken: ReadonlySet<string>): EraInsert | string {
  const p = current.properties;
  if (!isYear(year)) return "Enter a whole year.";
  // The year first: its default id is usually the clashing era's own, which would only say the id is taken.
  const eras: Era[] = group.length ? [...group] : [{ id: current.id, ...(isYear(p.from) ? { from: p.from } : {}), ...(isYear(p.to) ? { to: p.to } : {}) }];
  const clash = eras.find((e) => e.from === year);
  if (clash) return `"${clash.id}" already starts in ${year}. Pick another year, or open that map to change it.`;
  if (!REGION_ID.test(newId)) return "The id can only use lowercase letters, digits and dashes (up to 64), starting with a letter or digit.";
  if (newId === current.id || taken.has(newId)) return `There's already a map called "${newId}".`;
  eras.sort(order);
  const start = (e: Era) => (isYear(e.from) ? e.from : -Infinity);
  const prev = eras.filter((e) => start(e) < year).pop() ?? null;
  const after = eras.find((e) => start(e) > year);
  const to = after ? after.from : prev && isYear(prev.to) && prev.to > year ? prev.to : undefined;
  const base = p.eraOf ?? current.id;
  const next = structuredClone(current);
  next.id = newId;
  next.properties.eraOf = base;
  next.properties.from = year;
  if (isYear(to)) next.properties.to = to;
  else delete next.properties.to;
  // The copy is a new region: a fresh history, owned by whoever saves it (the caller stamps it).
  delete next.properties.created;
  delete next.properties.createdBy;
  delete next.properties.updated;
  delete next.properties.updatedBy;
  // Combined regions and suggestions aren't copied into a new era.
  delete next.properties.linked;
  delete next.properties.linkedNames;
  return { next, prev: prev && prev.to !== year ? { id: prev.id, to: year } : null };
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
    if (base === id) errors.push(`${rel}: "eraOf" points at the map itself`);
    // A deleted base mustn't break the next deploy: the era then shows on its own.
    else if (!b) warnings.push(`${rel}: "eraOf" points at "${base}", which doesn't exist, so it shows as a map of its own.`);
    else if (b.properties.slot !== r.properties.slot) errors.push(`${rel}: "eraOf" points at "${base}", which is on slot "${b.properties.slot}", not "${r.properties.slot}"`);
    else if (b.properties.eraOf !== undefined) errors.push(`${rel}: "eraOf" points at "${base}", which is itself an era of "${b.properties.eraOf}". Point it at "${b.properties.eraOf}" (eras all share the first map of the group)`);
  }
  return { errors, warnings };
}
