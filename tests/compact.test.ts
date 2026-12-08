/** src/shared/compact.ts: the media queries for a small embed (legend chip) and the part card's bottom sheet. */
import { describe, expect, it } from "vitest";
import { COMPACT_QUERY, SHEET_QUERY } from "../src/shared/compact.ts";
import { CRITICAL_CSS } from "../src/shared/page.ts";

/** Evaluates a comma-separated list of `(max-width:Npx)` / `(max-height:Npx)` conditions, the only kind these use. */
function matches(query: string, w: number, h: number): boolean {
  return query.split(",").some((part) => {
    const m = /^\((max-width|max-height):\s*([\d.]+)px\)$/.exec(part.trim());
    if (!m) throw new Error(`unexpected media condition: ${part}`);
    return (m[1] === "max-width" ? w : h) <= Number(m[2]);
  });
}

describe("COMPACT_QUERY", () => {
  it("is under 480 px wide or under 360 px tall", () => {
    expect(matches(COMPACT_QUERY, 479, 800)).toBe(true);
    expect(matches(COMPACT_QUERY, 480, 800)).toBe(false);
    expect(matches(COMPACT_QUERY, 1200, 359)).toBe(true);
    expect(matches(COMPACT_QUERY, 1200, 360)).toBe(false);
  });

  it("is the one the page's inline CSS folds the legend with", () => {
    expect(CRITICAL_CSS).toContain(`@media ${COMPACT_QUERY}{`);
  });
});

describe("SHEET_QUERY", () => {
  it("is 480 px wide or less, whatever the height", () => {
    expect(matches(SHEET_QUERY, 480, 200)).toBe(true);
    expect(matches(SHEET_QUERY, 481, 200)).toBe(false);
    expect(matches(SHEET_QUERY, 481, 2000)).toBe(false);
  });
});
