/**
 * Years on the map: regions and pins may carry the years they exist (`from` inclusive, `to` exclusive, either may be
 * missing for open-ended), and a slot may have a timeline (slider bounds, the default year and an era label). Pure and
 * generic over `{ from?, to? }`, so regions, pins and anything later (routes) share one rule. No DOM.
 */

/** Anything with a date range: `from` inclusive, `to` exclusive; a missing end is open. */
export interface Dated {
  from?: number;
  to?: number;
}

/** A slot's timeline (content/slots.json `timeline`): the slider's bounds, the year it starts at and an optional era label ("AR"). */
export interface SlotTimeline {
  start: number;
  end: number;
  year: number;
  label?: string;
}

/** Years are whole numbers in this range (negative years are fine). */
export const YEAR_MIN = -1_000_000;
export const YEAR_MAX = 1_000_000;
export const TIMELINE_LABEL_MAX = 12;

export const isYear = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= YEAR_MIN && v <= YEAR_MAX;

/** Whether the item has a date at all (an item without one always shows). */
export const hasDates = (p: Dated | null | undefined): boolean => !!p && (isYear(p.from) || isYear(p.to));

/** Whether the item exists in `year`: from ≤ year < to, a missing end open. Items without dates always do. */
export function activeAt(p: Dated | null | undefined, year: number): boolean {
  if (!p) return true;
  if (isYear(p.from) && year < p.from) return false;
  if (isYear(p.to) && year >= p.to) return false;
  return true;
}

/** Whether two items exist at the same time for at least one year (an undated item overlaps everything). */
export function rangesOverlap(a: Dated | null | undefined, b: Dated | null | undefined): boolean {
  const lo = Math.max(isYear(a?.from) ? a!.from! : -Infinity, isYear(b?.from) ? b!.from! : -Infinity);
  const hi = Math.min(isYear(a?.to) ? a!.to! : Infinity, isYear(b?.to) ? b!.to! : Infinity);
  return lo < hi;
}

/** Problems with an item's dates beyond the schema (whole years in range, from before to). `where` starts each message. */
export function checkDates(p: Dated, where: string): string[] {
  const out: string[] = [];
  if (p.from !== undefined && !isYear(p.from)) out.push(`${where}: "from" must be a whole year between ${YEAR_MIN} and ${YEAR_MAX}`);
  if (p.to !== undefined && !isYear(p.to)) out.push(`${where}: "to" must be a whole year between ${YEAR_MIN} and ${YEAR_MAX}`);
  if (isYear(p.from) && isYear(p.to) && p.from >= p.to) out.push(`${where}: "from" (${p.from}) must be before "to" (${p.to}); "to" is the first year it no longer exists`);
  return out;
}

/** Problems with a slot's timeline beyond the schema: start before end, the default year inside them. */
export function checkTimeline(t: SlotTimeline, where: string): string[] {
  const out: string[] = [];
  if (!isYear(t.start) || !isYear(t.end) || !isYear(t.year)) return [`${where}: the timeline's start, end and year must be whole years between ${YEAR_MIN} and ${YEAR_MAX}`];
  if (t.start >= t.end) out.push(`${where}: the timeline's start (${t.start}) must be before its end (${t.end})`);
  else if (t.year < t.start || t.year > t.end) out.push(`${where}: the timeline's year (${t.year}) must be between its start (${t.start}) and end (${t.end})`);
  if (t.label !== undefined && (typeof t.label !== "string" || t.label.length > TIMELINE_LABEL_MAX)) out.push(`${where}: the timeline's label must be at most ${TIMELINE_LABEL_MAX} characters`);
  return out;
}

/** A timeline from outside (the page's inline config); null when it isn't a usable one. */
export function parseTimeline(v: unknown): SlotTimeline | null {
  if (!v || typeof v !== "object") return null;
  const t = v as Record<string, unknown>;
  if (!isYear(t.start) || !isYear(t.end) || !isYear(t.year) || t.start >= t.end) return null;
  const label = typeof t.label === "string" ? t.label.trim().slice(0, TIMELINE_LABEL_MAX) : "";
  return { start: t.start, end: t.end, year: Math.min(t.end, Math.max(t.start, t.year)), ...(label ? { label } : {}) };
}

/** A year from a URL (?year=…): a whole number in range, else null. */
export function parseYear(v: string | null | undefined): number | null {
  if (v == null || !/^\s*[-+]?\d+\s*$/.test(v)) return null;
  const n = Number(v);
  return isYear(n) ? n : null;
}

/**
 * The year an embed starts at: ?year= (kept inside the slot timeline's bounds when it has one), else the timeline's own
 * year. Null means "no filtering": a slot without a timeline ignores dates unless ?year= is given.
 */
export function startYear(timeline: SlotTimeline | null | undefined, param: string | null | undefined): number | null {
  const y = parseYear(param);
  if (!timeline) return y;
  return y === null ? timeline.year : Math.min(timeline.end, Math.max(timeline.start, y));
}

/** A year as readers see it: a proper minus sign for years before 0, then the era label ("1200 AR", "−40 AR"). */
export function formatYear(year: number, label?: string): string {
  const n = year < 0 ? `−${Math.abs(year)}` : String(year);
  return label?.trim() ? `${n} ${label.trim()}` : n;
}

/** The years where something in `items` starts or ends, inside (start, end], sorted. These are the slider's ticks. */
export function changeYears(items: Iterable<Dated>, start: number, end: number): number[] {
  const out = new Set<number>();
  for (const p of items)
    for (const v of [p.from, p.to]) if (isYear(v) && v > start && v <= end) out.add(v);
  return [...out].sort((a, b) => a - b);
}

/** The latest change year before `year`, or null. */
export const prevChange = (years: readonly number[], year: number): number | null => {
  let best: number | null = null;
  for (const v of years) if (v < year && (best === null || v > best)) best = v;
  return best;
};

/** The first change year after `year`, or null. */
export const nextChange = (years: readonly number[], year: number): number | null => {
  let best: number | null = null;
  for (const v of years) if (v > year && (best === null || v < best)) best = v;
  return best;
};

/** A short readable range for lists ("1200–1350", "from 1200", "until 1350"), or "" when undated. */
export function rangeText(p: Dated | null | undefined, label?: string): string {
  const f = isYear(p?.from) ? formatYear(p!.from!) : "";
  const t = isYear(p?.to) ? formatYear(p!.to!) : "";
  const l = label?.trim() ? ` ${label.trim()}` : "";
  if (f && t) return `${f}–${t}${l}`;
  if (f) return `from ${f}${l}`;
  if (t) return `until ${t}${l}`;
  return "";
}
