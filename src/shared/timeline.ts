/**
 * Dates on the map. Regions, pins and routes may carry the dates they exist (`from` inclusive, `to` exclusive, either
 * may be missing for open-ended), and a slot may have a timeline: the world's calendar (its own months and how dates
 * are written), a list of dates readers scroll through, each with an optional name of its own, and the date embeds
 * open at.
 *
 * A date is one number, so code only ever compares numbers: the year, plus the month as hundredths and the day as
 * ten-thousandths (412.0314 is day 14 of month 3 of the year 412; 412 alone is the start of that year). Month and day
 * are positions in the slot's calendar, so no calendar arithmetic is ever needed and any calendar works. Whole years
 * (every date written before months existed) mean what they always did.
 *
 * Pure and generic over `{ from?, to? }`, so regions, pins and routes share one rule. No DOM.
 */

/** Anything with a date range: `from` inclusive, `to` exclusive; a missing end is open. */
export interface Dated {
  from?: number;
  to?: number;
}

/** One month of a slot's calendar: its name and, when the days are counted, how many it has. */
export interface CalendarMonth {
  name: string;
  days?: number;
}

/** How dates are written, by how exact the date is. Tokens: {d} day, {m} month number, {month} month name, {y} year. */
export interface DateFormats {
  day?: string;
  month?: string;
  year?: string;
}

/** One date of a slot's timeline: a stop of the embed's scrubber. A name replaces the written date ("The Sundering"). */
export interface TimelineDate {
  at: number;
  name?: string;
}

/**
 * A slot's timeline (content/slots.json `timeline`): the date embeds open at (`year`, a date number), what follows a
 * year ("AR"), the calendar (`months`, `formats`) and the dates readers scroll through (`dates`).
 */
export interface SlotTimeline {
  year: number;
  label?: string;
  months?: CalendarMonth[];
  formats?: DateFormats;
  dates?: TimelineDate[];
  /** From when the timeline was a year slider with bounds: still accepted, no longer used. */
  start?: number;
  end?: number;
}

/** What formatting a date needs of a timeline (all optional: a bare number still reads as a year). */
export type Calendar = Pick<SlotTimeline, "label" | "months" | "formats" | "dates">;

/** Years are whole numbers in this range (negative years are fine). */
export const YEAR_MIN = -1_000_000;
export const YEAR_MAX = 1_000_000;
export const TIMELINE_LABEL_MAX = 12;
/** A month or a day is a position from 1 to this (0: not given). */
export const DATE_PART_MAX = 99;
export const MONTHS_MAX = 60;
export const MONTH_NAME_MAX = 24;
export const DATE_FORMAT_MAX = 60;
export const TIMELINE_DATES_MAX = 200;
export const DATE_NAME_MAX = 60;

/** A date taken apart: `month` and `day` are 0 when the date doesn't say. */
export interface DateParts {
  year: number;
  month: number;
  day: number;
}

/** The date number of a year, month and day (month and day 0 or left out: not given). */
export const dateOf = (year: number, month = 0, day = 0): number => (year * 10000 + month * 100 + day) / 10000;

/** A date number taken apart (call only with a date: see isYear). */
export function dateParts(v: number): DateParts {
  const s = Math.round(v * 10000);
  const year = Math.floor(s / 10000);
  const rest = s - year * 10000;
  return { year, month: Math.floor(rest / 100), day: rest % 100 };
}

/**
 * Whether `v` is a date number: a whole year in range, alone or with a month (and a day) in its decimals. The name is
 * from when every date was a whole year; a day needs its month.
 */
export const isYear = (v: unknown): v is number => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < YEAR_MIN || v >= YEAR_MAX + 1) return false;
  if (Number.isInteger(v)) return true;
  const s = Math.round(v * 10000);
  if (s / 10000 !== v) return false;
  const p = dateParts(v);
  return p.month >= 1 && p.day >= 0;
};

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

const NOT_A_DATE = `must be a date: a whole year between ${YEAR_MIN} and ${YEAR_MAX}, alone or with a month and day in its decimals (412.0314 is day 14 of month 3 of 412)`;

/** Problems with an item's dates beyond the schema (real dates, from before to). `where` starts each message. */
export function checkDates(p: Dated, where: string): string[] {
  const out: string[] = [];
  if (p.from !== undefined && !isYear(p.from)) out.push(`${where}: "from" ${NOT_A_DATE}`);
  if (p.to !== undefined && !isYear(p.to)) out.push(`${where}: "to" ${NOT_A_DATE}`);
  if (isYear(p.from) && isYear(p.to) && p.from >= p.to) out.push(`${where}: "from" (${p.from}) must be before "to" (${p.to}); "to" is the first date it no longer exists`);
  return out;
}

/** Problems with a slot's timeline beyond the schema: real dates, each timeline date once, months and formats within their limits. */
export function checkTimeline(t: SlotTimeline, where: string): string[] {
  const out: string[] = [];
  const text = (v: unknown, max: number) => typeof v === "string" && v.trim().length > 0 && v.length <= max;
  if (!isYear(t.year)) out.push(`${where}: the timeline's year (the date embeds open at) ${NOT_A_DATE}`);
  if (t.label !== undefined && (typeof t.label !== "string" || t.label.length > TIMELINE_LABEL_MAX)) out.push(`${where}: the timeline's label must be at most ${TIMELINE_LABEL_MAX} characters`);
  if (t.months !== undefined) {
    if (!Array.isArray(t.months) || t.months.length > MONTHS_MAX) out.push(`${where}: the timeline can have at most ${MONTHS_MAX} months`);
    else
      t.months.forEach((m, i) => {
        if (!m || !text(m.name, MONTH_NAME_MAX)) out.push(`${where}: month ${i + 1} of the timeline needs a name of at most ${MONTH_NAME_MAX} characters`);
        else if (m.days !== undefined && !(Number.isInteger(m.days) && m.days >= 1 && m.days <= DATE_PART_MAX)) out.push(`${where}: month ${i + 1} of the timeline ("${m.name}") must have between 1 and ${DATE_PART_MAX} days`);
      });
  }
  if (t.formats !== undefined) {
    if (!t.formats || typeof t.formats !== "object") out.push(`${where}: the timeline's formats must be an object`);
    else for (const k of ["day", "month", "year"] as const) if (t.formats[k] !== undefined && !text(t.formats[k], DATE_FORMAT_MAX)) out.push(`${where}: the timeline's ${k} format must be 1 to ${DATE_FORMAT_MAX} characters`);
  }
  if (t.dates !== undefined) {
    if (!Array.isArray(t.dates) || t.dates.length > TIMELINE_DATES_MAX) out.push(`${where}: the timeline can have at most ${TIMELINE_DATES_MAX} dates`);
    else {
      const seen = new Set<number>();
      t.dates.forEach((d, i) => {
        if (!d || !isYear(d.at)) return void out.push(`${where}: date ${i + 1} of the timeline: "at" ${NOT_A_DATE}`);
        if (seen.has(d.at)) out.push(`${where}: the timeline has the date ${d.at} twice`);
        seen.add(d.at);
        if (d.name !== undefined && !text(d.name, DATE_NAME_MAX)) out.push(`${where}: date ${i + 1} of the timeline (${d.at}): its name must be 1 to ${DATE_NAME_MAX} characters`);
      });
    }
  }
  return out;
}

/** A timeline from outside (the page's inline config), with whatever of it is usable; null when it has no date to open at. */
export function parseTimeline(v: unknown): SlotTimeline | null {
  if (!v || typeof v !== "object") return null;
  const t = v as Record<string, unknown>;
  if (!isYear(t.year)) return null;
  const str = (x: unknown, max: number) => (typeof x === "string" ? x.trim().slice(0, max) : "");
  const label = str(t.label, TIMELINE_LABEL_MAX);
  const months: CalendarMonth[] = [];
  if (Array.isArray(t.months))
    for (const m of t.months.slice(0, MONTHS_MAX) as Record<string, unknown>[]) {
      // A month without a name keeps its place (dates count months by position): it reads as its number.
      const name = str(m?.name, MONTH_NAME_MAX);
      const days = m?.days;
      months.push({ name: name || String(months.length + 1), ...(typeof days === "number" && Number.isInteger(days) && days >= 1 && days <= DATE_PART_MAX ? { days } : {}) });
    }
  const formats: DateFormats = {};
  if (t.formats && typeof t.formats === "object")
    for (const k of ["day", "month", "year"] as const) {
      const f = str((t.formats as Record<string, unknown>)[k], DATE_FORMAT_MAX);
      if (f) formats[k] = f;
    }
  const dates = new Map<number, TimelineDate>();
  if (Array.isArray(t.dates))
    for (const d of t.dates.slice(0, TIMELINE_DATES_MAX) as Record<string, unknown>[]) {
      if (!d || !isYear(d.at) || dates.has(d.at)) continue;
      const name = str(d.name, DATE_NAME_MAX);
      dates.set(d.at, { at: d.at, ...(name ? { name } : {}) });
    }
  return {
    year: t.year,
    ...(label ? { label } : {}),
    ...(months.length ? { months } : {}),
    ...(Object.keys(formats).length ? { formats } : {}),
    ...(dates.size ? { dates: [...dates.values()].sort((a, b) => a.at - b.at) } : {}),
  };
}

/**
 * A typed date (an admin field, ?year=): a year ("412", "-40"), a year and month ("412-3") or a year, month and day
 * ("412-3-14", also with slashes), or the stored number itself ("412.0314"). Null when it isn't one.
 */
export function parseDate(v: string | null | undefined): number | null {
  if (v == null) return null;
  const t = v.trim().replace(/^−/, "-");
  const m = /^([-+]?\d{1,7})(?:[-/](\d{1,2})(?:[-/](\d{1,2}))?)?$/.exec(t);
  if (m) {
    const month = m[2] === undefined ? 0 : Number(m[2]);
    const day = m[3] === undefined ? 0 : Number(m[3]);
    if ((m[2] !== undefined && month < 1) || (m[3] !== undefined && day < 1)) return null;
    const d = dateOf(Number(m[1]), month, day);
    return isYear(d) ? d : null;
  }
  if (/^[-+]?\d{1,7}\.\d{4}$/.test(t)) {
    const d = Number(t);
    return isYear(d) ? d : null;
  }
  return null;
}

/** A date from a URL (?year=…): see parseDate. The name is from when it was a whole year. */
export const parseYear = parseDate;

/** A date as it is typed (the inverse of parseDate): "412", "412-3", "412-3-14". Also what ids and addresses use. */
export function dateText(v: number): string {
  const p = dateParts(v);
  return `${p.year}${p.month ? `-${p.month}` : ""}${p.day ? `-${p.day}` : ""}`;
}

/**
 * The date an embed opens at: ?year= when it is a date, else the timeline's own. Null means "no filtering": a slot
 * without a timeline ignores dates unless ?year= is given.
 */
export function startYear(timeline: SlotTimeline | null | undefined, param: string | null | undefined): number | null {
  const y = parseDate(param);
  if (!timeline) return y;
  return y === null ? timeline.year : y;
}

const minus = (n: number): string => (n < 0 ? `−${Math.abs(n)}` : String(n));

/** How dates are written when the slot doesn't say: "14 Frostmoon 412 AR" with named months, "14/3/412 AR" without. */
export function defaultFormats(cal?: Calendar | null): Required<DateFormats> {
  const label = cal?.label?.trim();
  const year = `{y}${label ? ` ${label}` : ""}`;
  const named = !!cal?.months?.length;
  return { year, month: named ? `{month} ${year}` : `{m}/${year}`, day: named ? `{d} {month} ${year}` : `{d}/{m}/${year}` };
}

/**
 * A date as its calendar writes it, without looking at the timeline's named dates: "412 AR", "Frostmoon 412 AR",
 * "14 Frostmoon 412 AR" (the slot's formats when it has them; a proper minus sign for years before 0).
 */
export function writeDate(v: number, cal?: Calendar | null): string {
  const p = dateParts(v);
  const k = p.day ? "day" : p.month ? "month" : "year";
  const pattern = cal?.formats?.[k] ?? defaultFormats(cal)[k];
  const parts: Record<string, string> = { d: String(p.day), m: String(p.month), month: cal?.months?.[p.month - 1]?.name || String(p.month), y: minus(p.year) };
  return pattern.replace(/\{(d|m|month|y)\}/g, (_, t: string) => parts[t]);
}

/** The name the timeline gives the date `v`, or "". */
export const dateName = (v: number, cal?: Calendar | null): string => cal?.dates?.find((d) => d.at === v)?.name?.trim() ?? "";

/** A date as readers see it: the name the timeline gives it ("The Sundering"), else as its calendar writes it. */
export const formatDate = (v: number, cal?: Calendar | null): string => dateName(v, cal) || writeDate(v, cal);

/** A year as readers see it: a proper minus sign for years before 0, then the era label ("1200 AR", "−40 AR"). */
export const formatYear = (year: number, label?: string): string => writeDate(year, label ? { label } : null);

/** Why the date doesn't fit the slot's calendar (a month it doesn't have, a day past the month's end), or "". */
export function calendarProblem(v: number, cal?: Calendar | null): string {
  const p = dateParts(v);
  const months = cal?.months;
  if (!p.month || !months?.length) return "";
  const m = months[p.month - 1];
  if (!m) return `The calendar has ${months.length} months, so there is no month ${p.month}.`;
  if (p.day && m.days !== undefined && p.day > m.days) return `${m.name} has ${m.days} days.`;
  return "";
}

/**
 * The stops of an embed's scrubber, in order: the timeline's dates, the date it opens at, and every date where
 * something in `items` starts or ends, so no state of the map is out of reach.
 */
export function timelineStops(timeline: Pick<SlotTimeline, "dates" | "year"> | null | undefined, items: Iterable<Dated>, also: readonly number[] = []): number[] {
  const out = new Set<number>();
  for (const d of timeline?.dates ?? []) if (isYear(d.at)) out.add(d.at);
  if (timeline && isYear(timeline.year)) out.add(timeline.year);
  for (const p of items) for (const v of [p.from, p.to]) if (isYear(v)) out.add(v);
  for (const v of also) if (isYear(v)) out.add(v);
  return [...out].sort((a, b) => a - b);
}

/** The stop a date falls on: the latest one at or before it (the first when it is before them all); -1 without stops. */
export function stopAt(stops: readonly number[], year: number): number {
  let at = stops.length ? 0 : -1;
  for (let i = 0; i < stops.length; i++) if (stops[i] <= year) at = i;
  return at;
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

/** A short readable range for lists ("1200–1350", "from 1200", "until 1350"), or "" when undated. `cal` writes and names the dates. */
export function rangeText(p: Dated | null | undefined, cal?: Calendar | null): string {
  const f = isYear(p?.from) ? formatDate(p!.from!, cal) : "";
  const t = isYear(p?.to) ? formatDate(p!.to!, cal) : "";
  if (f && t) return `${f}–${t}`;
  if (f) return `from ${f}`;
  if (t) return `until ${t}`;
  return "";
}
