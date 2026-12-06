import { describe, expect, it } from "vitest";
import {
  activeAt,
  changeYears,
  checkDates,
  checkTimeline,
  formatYear,
  hasDates,
  nextChange,
  parseTimeline,
  parseYear,
  prevChange,
  rangeText,
  rangesOverlap,
  startYear,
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
  it("ignores dates that aren't whole years", () => {
    expect(activeAt({ from: 1.5 } as never, 0)).toBe(true);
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
    expect(checkDates({ from: 2.5 }, "r")[0]).toMatch(/whole year/);
  });
  it("wants a timeline's start before its end and its year between them", () => {
    expect(checkTimeline({ start: 0, end: 10, year: 10 }, "s")).toEqual([]);
    expect(checkTimeline({ start: 10, end: 10, year: 10 }, "s")[0]).toMatch(/start \(10\) must be before its end/);
    expect(checkTimeline({ start: 0, end: 10, year: 11 }, "s")[0]).toMatch(/year \(11\) must be between/);
    expect(checkTimeline({ start: 0, end: 10, year: 5, label: "x".repeat(13) }, "s")[0]).toMatch(/label/);
  });
});

describe("start year", () => {
  const tl = { start: 1000, end: 1500, year: 1100, label: "AR" };
  it("reads ?year= as a whole year only", () => {
    expect(parseYear("1250")).toBe(1250);
    expect(parseYear("-40")).toBe(-40);
    expect(parseYear(" 7 ")).toBe(7);
    for (const v of ["", "1.5", "1e3", "abc", null, "99999999"]) expect(parseYear(v)).toBeNull();
  });
  it("uses ?year= (kept inside the timeline), else the timeline's year", () => {
    expect(startYear(tl, null)).toBe(1100);
    expect(startYear(tl, "1250")).toBe(1250);
    expect(startYear(tl, "2000")).toBe(1500);
    expect(startYear(tl, "nope")).toBe(1100);
  });
  it("ignores dates on a slot without a timeline unless ?year= is given", () => {
    expect(startYear(undefined, null)).toBeNull();
    expect(startYear(undefined, "3")).toBe(3);
  });
  it("parses only usable timelines from the page", () => {
    expect(parseTimeline(tl)).toEqual(tl);
    expect(parseTimeline({ start: 5, end: 1, year: 3 })).toBeNull();
    expect(parseTimeline({ start: 0, end: 10, year: 50, label: "  " })).toEqual({ start: 0, end: 10, year: 10 });
    expect(parseTimeline("x")).toBeNull();
  });
});

describe("ticks and steps", () => {
  const items = [{ from: 1000, to: 1200 }, { from: 1200 }, { to: 1150 }, { from: 1150 }, {}, { from: 900, to: 1600 }];
  it("lists the change years inside (start, end], once each, in order", () => {
    expect(changeYears(items, 1000, 1500)).toEqual([1150, 1200]);
    expect(changeYears(items, 800, 1600)).toEqual([900, 1000, 1150, 1200, 1600]);
  });
  it("steps to the previous and next change", () => {
    const t = [1150, 1200];
    expect(prevChange(t, 1100)).toBeNull();
    expect(nextChange(t, 1100)).toBe(1150);
    expect(nextChange(t, 1150)).toBe(1200);
    expect(prevChange(t, 1200)).toBe(1150);
    expect(prevChange(t, 1300)).toBe(1200);
    expect(nextChange(t, 1200)).toBeNull();
  });
  it("writes years for readers", () => {
    expect(formatYear(1200, "AR")).toBe("1200 AR");
    expect(formatYear(-40)).toBe("−40");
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
