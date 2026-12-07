import { describe, expect, it } from "vitest";
import {
  activeAt,
  calendarProblem,
  checkDates,
  checkTimeline,
  dateOf,
  dateParts,
  dateText,
  formatDate,
  formatYear,
  hasDates,
  isYear,
  nextChange,
  parseDate,
  parseTimeline,
  parseYear,
  prevChange,
  rangeText,
  rangesOverlap,
  startYear,
  stopAt,
  timelineStops,
  writeDate,
  type SlotTimeline,
} from "../src/shared/timeline.ts";
import { bordering, type FactsRegion } from "../src/shared/facts.ts";
import type { Ring } from "../src/shared/geo.ts";

describe("activeAt", () => {
  it("shows an item from its start (inclusive) until its end (exclusive)", () => {
    const p = { from: 1000, to: 1200 };
    expect(activeAt(p, 999)).toBe(false);
    expect(activeAt(p, 1000)).toBe(true);
    expect(activeAt(p, 1199)).toBe(true);
    expect(activeAt(p, 1200)).toBe(false);
  });
  it("treats a missing end as open, and an undated item as always there", () => {
    expect(activeAt({ from: 5 }, 1e6)).toBe(true);
    expect(activeAt({ from: 5 }, 4)).toBe(false);
    expect(activeAt({ to: -40 }, -41)).toBe(true);
    expect(activeAt({ to: -40 }, -40)).toBe(false);
    expect(activeAt({}, 0)).toBe(true);
    expect(activeAt(undefined, 0)).toBe(true);
  });
  it("ignores dates that aren't dates", () => {
    expect(activeAt({ from: 1.00001 } as never, 0)).toBe(true);
    expect(activeAt({ from: "10" } as never, 0)).toBe(true);
    expect(hasDates({ from: Number.NaN })).toBe(false);
    expect(hasDates({ to: 3 })).toBe(true);
  });
});

describe("rangesOverlap", () => {
  it("overlaps when they share at least one year (ends are exclusive)", () => {
    expect(rangesOverlap({ from: 0, to: 10 }, { from: 9, to: 20 })).toBe(true);
    expect(rangesOverlap({ from: 0, to: 10 }, { from: 10, to: 20 })).toBe(false);
    expect(rangesOverlap({ to: 10 }, { from: 20 })).toBe(false);
    expect(rangesOverlap({}, { from: 20, to: 21 })).toBe(true);
    expect(rangesOverlap(undefined, undefined)).toBe(true);
  });
});

describe("checks", () => {
  it("wants from before to", () => {
    expect(checkDates({ from: 10, to: 20 }, "r")).toEqual([]);
    expect(checkDates({ from: 20, to: 20 }, "r")[0]).toMatch(/^r: "from" \(20\) must be before "to" \(20\)/);
    expect(checkDates({ from: 2.00001 }, "r")[0]).toMatch(/must be a date/);
    expect(checkDates({ from: 2.0314, to: 2.0315 }, "r")).toEqual([]);
    expect(checkDates({ from: 2.0314, to: 2.0314 }, "r")[0]).toMatch(/must be before/);
  });
  it("wants a timeline's dates to be dates, each once, and its months and formats within their limits", () => {
    expect(checkTimeline({ year: 10 }, "s")).toEqual([]);
    // From when the timeline was a year slider: still fine, whatever the bounds say.
    expect(checkTimeline({ start: 10, end: 0, year: 99 }, "s")).toEqual([]);
    expect(checkTimeline({ year: 0.5 + 1e-7 }, "s")[0]).toMatch(/^s: the timeline's year \(the date embeds open at\) must be a date/);
    expect(checkTimeline({ year: 5, label: "x".repeat(13) }, "s")[0]).toMatch(/label/);
    expect(checkTimeline({ year: 5, label: "   " }, "s")[0]).toMatch(/label/);
    expect(checkTimeline({ year: 5, months: [{ name: "Thaw", days: 30 }, { name: " " }] }, "s")[0]).toMatch(/month 2 of the timeline needs a name/);
    expect(checkTimeline({ year: 5, months: [{ name: "Thaw", days: 0 }] }, "s")[0]).toMatch(/"Thaw"\) must have between 1 and 99 days/);
    expect(checkTimeline({ year: 5, formats: { day: "" } }, "s")[0]).toMatch(/day format/);
    expect(checkTimeline({ year: 5, dates: [{ at: 1 }, { at: 2, name: "Two" }, { at: 1, name: "One" }] }, "s")).toEqual(["s: the timeline has the date 1 twice"]);
    expect(checkTimeline({ year: 5, dates: [{ at: 1.00001 }] }, "s")[0]).toMatch(/date 1 of the timeline: "at" must be a date/);
  });
});

describe("date numbers", () => {
  it("packs a year, month and day into one number that sorts like the date", () => {
    expect(dateOf(412)).toBe(412);
    expect(dateOf(412, 3)).toBe(412.03);
    expect(dateOf(412, 3, 14)).toBe(412.0314);
    expect(dateParts(412.0314)).toEqual({ year: 412, month: 3, day: 14 });
    expect(dateParts(412)).toEqual({ year: 412, month: 0, day: 0 });
    // A year before 0 still counts its months upwards: −5-3-14 lies between −5 and −4.
    expect(dateOf(-5, 3, 14)).toBe(-4.9686);
    expect(dateParts(-4.9686)).toEqual({ year: -5, month: 3, day: 14 });
    const sorted = [dateOf(-5), dateOf(-5, 3, 14), dateOf(-5, 12), dateOf(-4), dateOf(0), dateOf(0, 1, 1), dateOf(412), dateOf(412, 2, 30), dateOf(412, 3), dateOf(412, 3, 14), dateOf(413)];
    expect([...sorted].sort((a, b) => a - b)).toEqual(sorted);
    // Written to JSON and read back, it is the same number.
    for (const d of sorted) expect(JSON.parse(JSON.stringify(d))).toBe(d);
  });
  it("knows a date from other numbers", () => {
    for (const v of [0, -40, 1e6, 412.03, 412.0314, 412.9999, -4.9686, 1e6 + 0.1231]) expect(isYear(v)).toBe(true);
    // A day needs its month; no finer than a day; in range; a number.
    for (const v of [412.0014, 412.03141, 1e6 + 1, -1e6 - 1, Number.NaN, Infinity, "412", null]) expect(isYear(v)).toBe(false);
  });
  it("reads a typed date and writes it back the same way", () => {
    expect(parseDate("412")).toBe(412);
    expect(parseDate(" -40 ")).toBe(-40);
    expect(parseDate("−40")).toBe(-40);
    expect(parseDate("412-3")).toBe(412.03);
    expect(parseDate("412-3-14")).toBe(412.0314);
    expect(parseDate("412/03/14")).toBe(412.0314);
    expect(parseDate("-5-3-14")).toBe(-4.9686);
    expect(parseDate("412.0314")).toBe(412.0314);
    for (const v of ["", "abc", "412-0", "412-3-0", "412-100", "412-3-14-1", "1.5", "1e3", "99999999", null, undefined]) expect(parseDate(v)).toBeNull();
    for (const v of [412, 412.03, 412.0314, -40, -4.9686]) expect(parseDate(dateText(v))).toBe(v);
    expect(dateText(-4.9686)).toBe("-5-3-14");
  });
});

describe("calendars", () => {
  const cal: SlotTimeline = {
    year: 412,
    label: "AR",
    months: [{ name: "Thaw", days: 30 }, { name: "Midsummer", days: 1 }, { name: "Frostmoon" }],
    dates: [{ at: 0, name: "The Founding" }, { at: 412.0314 }, { at: 500, name: "The Sundering" }],
  };
  it("writes a date as exactly as it is given, in the world's own months", () => {
    expect(writeDate(412, cal)).toBe("412 AR");
    expect(writeDate(412.03, cal)).toBe("Frostmoon 412 AR");
    expect(writeDate(412.0314, cal)).toBe("14 Frostmoon 412 AR");
    expect(writeDate(-39.9799, cal)).toBe("1 Midsummer −40 AR");
    // A month the calendar doesn't have reads as its number.
    expect(writeDate(412.0902, cal)).toBe("2 9 412 AR");
  });
  it("writes numbers when the slot has no months", () => {
    expect(writeDate(412.0314)).toBe("14/3/412");
    expect(writeDate(412.03, { label: "AR" })).toBe("3/412 AR");
    expect(formatYear(1200, "AR")).toBe("1200 AR");
    expect(formatYear(-40)).toBe("−40");
  });
  it("follows the slot's own formats", () => {
    const own = { ...cal, formats: { day: "{month} the {d}th, year {y} of the Third Age", month: "{month} ({m}) of {y}", year: "Year {y}, Third Age" } };
    expect(writeDate(412.0314, own)).toBe("Frostmoon the 14th, year 412 of the Third Age");
    expect(writeDate(412.03, own)).toBe("Frostmoon (3) of 412");
    expect(writeDate(412, own)).toBe("Year 412, Third Age");
    // A format for full dates only: months and years keep the usual order.
    expect(writeDate(412.01, { ...cal, formats: { day: "{y}-{m}-{d}" } })).toBe("Thaw 412 AR");
  });
  it("shows the name the timeline gives a date instead", () => {
    expect(formatDate(500, cal)).toBe("The Sundering");
    expect(formatDate(0, cal)).toBe("The Founding");
    expect(formatDate(412.0314, cal)).toBe("14 Frostmoon 412 AR");
    expect(formatDate(501, cal)).toBe("501 AR");
    expect(rangeText({ from: 0, to: 500 }, cal)).toBe("The Founding–The Sundering");
    expect(rangeText({ from: 412.0314 }, cal)).toBe("from 14 Frostmoon 412 AR");
  });
  it("says when a date doesn't fit the calendar", () => {
    expect(calendarProblem(412.0130, cal)).toBe("");
    expect(calendarProblem(412.0131, cal)).toBe("Thaw has 30 days.");
    expect(calendarProblem(412.0402, cal)).toMatch(/3 months, so there is no month 4/);
    // Uncounted days, a bare year, and a slot without months: nothing to check.
    expect(calendarProblem(412.0399, cal)).toBe("");
    expect(calendarProblem(412, cal)).toBe("");
    expect(calendarProblem(412.5099)).toBe("");
  });
});

describe("start date", () => {
  const tl = { year: 1100, label: "AR" };
  it("reads ?year= as a date", () => {
    expect(parseYear("1250")).toBe(1250);
    expect(parseYear("-40")).toBe(-40);
    expect(parseYear(" 7 ")).toBe(7);
    expect(parseYear("1250-3-14")).toBe(1250.0314);
    for (const v of ["", "1.5", "1e3", "abc", null, "99999999"]) expect(parseYear(v)).toBeNull();
  });
  it("uses ?year=, else the timeline's own", () => {
    expect(startYear(tl, null)).toBe(1100);
    expect(startYear(tl, "1250")).toBe(1250);
    expect(startYear(tl, "2000-1-1")).toBe(2000.0101);
    expect(startYear(tl, "nope")).toBe(1100);
  });
  it("ignores dates on a slot without a timeline unless ?year= is given", () => {
    expect(startYear(undefined, null)).toBeNull();
    expect(startYear(undefined, "3")).toBe(3);
  });
  it("keeps what is usable of a timeline from the page", () => {
    expect(parseTimeline(tl)).toEqual(tl);
    // The old slider's bounds are dropped; so is anything that isn't what it should be.
    expect(parseTimeline({ start: 0, end: 10, year: 50, label: "  " })).toEqual({ year: 50 });
    expect(parseTimeline({ start: 0, end: 10 })).toBeNull();
    expect(parseTimeline("x")).toBeNull();
    expect(
      parseTimeline({
        year: 5,
        months: [{ name: " Thaw ", days: 30 }, { days: 400 }, "x"],
        formats: { day: "{d}.{m}.{y}", year: 7, other: "x" },
        dates: [{ at: 9, name: " Late " }, { at: 1 }, { at: 9, name: "Twice" }, { at: "x" }, null],
      }),
    ).toEqual({ year: 5, months: [{ name: "Thaw", days: 30 }, { name: "2" }, { name: "3" }], formats: { day: "{d}.{m}.{y}" }, dates: [{ at: 1 }, { at: 9, name: "Late" }] });
  });
});

describe("stops and steps", () => {
  const items = [{ from: 1000, to: 1200 }, { from: 1200 }, { to: 1150 }, { from: 1150.06 }, {}, { from: 900, to: 1600 }];
  it("stops at the timeline's dates, the date it opens at and every change of what is shown, once each, in order", () => {
    expect(timelineStops({ year: 1100 }, items)).toEqual([900, 1000, 1100, 1150, 1150.06, 1200, 1600]);
    expect(timelineStops({ year: 1200, dates: [{ at: 5, name: "Dawn" }, { at: 1200 }] }, [])).toEqual([5, 1200]);
    expect(timelineStops({ year: 1200 }, [], [7, 1200])).toEqual([7, 1200]);
    expect(timelineStops(null, [{ from: 3 }])).toEqual([3]);
  });
  it("puts a date on the latest stop at or before it", () => {
    const t = [900, 1150, 1200];
    expect(stopAt(t, 1150)).toBe(1);
    expect(stopAt(t, 1199.1231)).toBe(1);
    expect(stopAt(t, 99999)).toBe(2);
    expect(stopAt(t, 5)).toBe(0);
    expect(stopAt([], 5)).toBe(-1);
  });
  it("steps to the stop before and after", () => {
    const t = [1150, 1200];
    expect(prevChange(t, 1100)).toBeNull();
    expect(nextChange(t, 1100)).toBe(1150);
    expect(nextChange(t, 1150)).toBe(1200);
    expect(prevChange(t, 1200)).toBe(1150);
    expect(prevChange(t, 1300)).toBe(1200);
    expect(nextChange(t, 1200)).toBeNull();
  });
  it("writes ranges for lists", () => {
    expect(rangeText({ from: 1000, to: 1200 })).toBe("1000–1200");
    expect(rangeText({ from: 1000 })).toBe("from 1000");
    expect(rangeText({ to: -5 })).toBe("until −5");
    expect(rangeText({})).toBe("");
  });
});

describe("facts: borders only between regions of overlapping years", () => {
  const box = (w: number, s: number, e: number, n: number): Ring => [[w, s], [e, s], [e, n], [w, n], [w, s]];
  const r = (id: string, ring: Ring, d: { from?: number; to?: number } = {}): FactsRegion => ({ id, name: id, geometry: { type: "Polygon", coordinates: [ring] }, group: "", ...d });
  it("doesn't count two regions whose years never overlap as neighbours", () => {
    expect(bordering([r("a", box(0, 0, 10, 10), { to: 1200 }), r("b", box(10, 0, 20, 10), { from: 1200 })])[0]).toEqual([[]]);
  });
  it("still counts them when their years overlap, or when one is undated", () => {
    expect(bordering([r("a", box(0, 0, 10, 10), { to: 1201 }), r("b", box(10, 0, 20, 10), { from: 1200 })])[0]).toEqual([[1]]);
    expect(bordering([r("a", box(0, 0, 10, 10)), r("b", box(10, 0, 20, 10), { from: 1200 })])[0]).toEqual([[1]]);
  });
});
