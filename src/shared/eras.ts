/**
 * A map at several dates: a region whose borders change over time is a group of region files, one per date. The first
 * made (the base) is an ordinary region; each other one is a copy with `eraOf: "<base id>"`. Every map of the group is
 * tied to the date it starts at (its `from`; the base may have none: it is there from the beginning) and shows until
 * the group's next map starts, so adding, moving or deleting one never needs another file changed. An embed of any of
 * them (`?region=<id>`) shows the map of the group at the chosen date. Pure; no DOM.
 */
import { dateText, isYear, type Dated } from "./timeline.ts";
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

const start = (e: Dated) => (isYear(e.from) ? e.from! : -Infinity);

/**
 * The map of the group shown at the date `year`: the latest one that has started by then (its own `to`, when it has
 * one, may still hide it). Null before the first one starts.
 */
export function eraAt(group: readonly Era[], year: number): string | null {
  let best: Era | null = null;
  for (const e of group) if (start(e) <= year && (!best || order(best, e) < 0)) best = e;
  return best?.id ?? null;
}

/**
 * When each map of the group stops showing: when the next one starts, or at its own `to` when that comes first
 * (undefined: never). Embeds and facts read a map's dates through this, so no file has to store another one's start.
 */
export function eraEnds(group: readonly Era[]): Map<string, number | undefined> {
  const sorted = [...group].sort(order);
  const out = new Map<string, number | undefined>();
  sorted.forEach((e, i) => {
    const next = sorted[i + 1];
    // Two maps starting together: the later id is the one shown (as eraAt picks), the other never is.
    const until = next ? (isYear(next.from) ? next.from : e.from) : undefined;
    out.set(e.id, isYear(until) && (!isYear(e.to) || until < e.to) ? until : e.to);
  });
  return out;
}

/** Every region's dates as embeds see them (eraEnds applied to each group), for the build: only the regions it changes. */
export function groupEnds(regions: ReadonlyMap<string, { properties: EraInfo & { slot?: string } }>): Map<string, number> {
  const bases = new Set<string>();
  for (const r of regions.values()) if (r.properties.eraOf) bases.add(r.properties.eraOf);
  const out = new Map<string, number>();
  for (const base of bases) {
    const b = regions.get(base);
    if (!b) continue;
    // Only maps on the base's own slot are its group (as the page index has it).
    const ids = [...regions].filter(([id, r]) => id === base || (r.properties.eraOf === base && r.properties.slot === b.properties.slot)).map(([id]) => id);
    const ends = eraEnds(eraGroup((id) => regions.get(id)?.properties, ids, base));
    for (const [id, to] of ends) if (isYear(to) && to !== regions.get(id)?.properties.to) out.set(id, to);
  }
  return out;
}

/** The default id of the map of `base` at the date `year`: `<base>-<year>` ("kingdom-412", "kingdom-412-3-14"; a year before 0 as `<base>-minus-<n>`), within 64 characters. */
export function eraId(base: string, year: number): string {
  const text = dateText(year);
  const suffix = text.startsWith("-") ? `-minus-${text.slice(1)}` : `-${text}`;
  return base.slice(0, 64 - suffix.length).replace(/-+$/, "") + suffix;
}

/**
 * "Add this map at another date…": a copy of `current` with the id `newId`, tied to the date `year`, anywhere on the
 * timeline (before, between or after the group's other maps; `group` is eraGroup's list, or [] when `current` is alone
 * so far). Nothing else changes: each map shows until the next one starts. The copy belongs to the same group (its
 * eraOf is the base) and keeps the original's end only when that lies after its own date. Returns why it can't be done
 * instead.
 */
export function eraCopy(current: RegionFeature, group: readonly Era[], year: number, newId: string, taken: ReadonlySet<string>): RegionFeature | string {
  const p = current.properties;
  if (!isYear(year)) return "Enter a date: a year, or year-month-day.";
  // The date first: its default id is usually the clashing map's own, which would only say the id is taken.
  const eras: Era[] = group.length ? [...group] : [{ id: current.id, ...(isYear(p.from) ? { from: p.from } : {}) }];
  const clash = eras.find((e) => e.from === year);
  if (clash) return `"${clash.id}" is already the map of that date. Pick another date, or open that map to change it.`;
  if (!REGION_ID.test(newId)) return "The id can only use lowercase letters, digits and dashes (up to 64), starting with a letter or digit.";
  if (newId === current.id || taken.has(newId)) return `There's already a map called "${newId}".`;
  const next = structuredClone(current);
  next.id = newId;
  next.properties.eraOf = p.eraOf ?? current.id;
  next.properties.from = year;
  if (!(isYear(p.to) && p.to > year)) delete next.properties.to;
  // The copy is a new region: a fresh history, owned by whoever saves it (the caller stamps it).
  delete next.properties.created;
  delete next.properties.createdBy;
  delete next.properties.updated;
  delete next.properties.updatedBy;
  // Combined regions and suggestions aren't copied into a new map.
  delete next.properties.linked;
  delete next.properties.linkedNames;
  return next;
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
