/**
 * Reviewing a suggestion on the admin page (src/admin/suggestions.ts, regions-open.ts reviewSuggestion): what the reviewer
 * decides is the version they were shown, and when the admin API says a newer one was sent they are told and see it.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditorOptions } from "../src/admin/editor/editor.ts";
import type { SuggestionSummary } from "../src/admin/github.ts";

const g = globalThis as Record<string, unknown>;
const saved = { window: g.window, location: g.location, document: g.document };
g.window = new EventTarget();
g.location = { hash: "", pathname: "/admin/", search: "", href: "http://localhost/admin/" };
// Signed out, so the panel only hides itself: these tests are about the calls, not the rows.
g.document = { querySelector: () => ({ hidden: false }) };
afterAll(() => Object.assign(g, saved));

const openEditor = vi.fn<(o: EditorOptions) => void>();
const alertBox = vi.fn();
vi.mock("../src/admin/editor/editor.ts", () => ({ openEditor }));
vi.mock("../src/admin/region-dialogs.ts", () => ({ alertBox, askText: async () => "not like this", confirmBox: vi.fn() }));

const { GitHubError } = await import("../src/admin/github.ts");
const { declineSuggestion, initSuggestions, markAccepted, pendingFor } = await import("../src/admin/suggestions.ts");
const { reviewSuggestion } = await import("../src/admin/regions-open.ts");
const { setDeps, setEntries } = await import("../src/admin/regions-state.ts");

const summary = (n: number): SuggestionSummary => ({ id: "aldoria~7", region: "aldoria", by: { id: 7, login: "ann" }, at: `2026-12-0${n}T10:00:00.000Z`, note: `version ${n}`, owner: 1, base: `blob${n}`, status: "pending" });
const feature = { type: "Feature", id: "aldoria", properties: { slot: "aerthos", map: "globe-map" }, geometry: { type: "Polygon", coordinates: [] } };

/** An admin API that holds version `n` of the suggestion and refuses to decide any other, as worker/src/proposals.ts does. */
let n = 1;
let fail: Error | null = null;
const decided: unknown[][] = [];
const gh = {
  suggestions: vi.fn(async () => (decided.length ? [] : [summary(n)])),
  suggestion: async () => ({ ...summary(n), feature }),
  decideSuggestion: async (id: string, status: string, reason?: string, at?: string) => {
    if (fail) throw fail;
    if (at !== summary(n).at) throw new GitHubError(409, "ann has sent a newer version of this suggestion.");
    decided.push([id, status, reason, at]);
  },
};
const changed = vi.fn();
const deps = { gh: () => gh, maps: () => [], slots: () => ({ slots: {} }), act: async () => {}, afterCommit: async () => {} };
setDeps(deps as unknown as Parameters<typeof setDeps>[0]);
setEntries([{ id: "aldoria", path: "", sha: "blob2", feature }] as unknown as Parameters<typeof setEntries>[0]);
initSuggestions({ gh: () => gh as never, review: () => {}, changed });

beforeEach(() => {
  n = 1;
  fail = null;
  decided.length = 0;
  for (const f of [openEditor, alertBox, gh.suggestions, changed]) f.mockClear();
});

describe("deciding a suggestion", () => {
  it("says which version it is about", async () => {
    await markAccepted(summary(1));
    await declineSuggestion(summary(1));
    expect(decided).toEqual([
      ["aldoria~7", "accepted", undefined, summary(1).at],
      ["aldoria~7", "declined", "not like this", summary(1).at],
    ]);
    expect(changed).toHaveBeenCalledTimes(2);
    expect(alertBox).not.toHaveBeenCalled();
  });

  it("after accepting an older version: says the save went through and lists the newer one", async () => {
    n = 2;
    await markAccepted(summary(1));
    expect(alertBox).toHaveBeenCalledExactlyOnceWith("Suggestion not marked as accepted", "Your save of aldoria went through. ann has sent a newer version of this suggestion.");
    expect(pendingFor("aldoria")).toBe(1);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("when declining an older version: lists the newer one and hands the reason to the caller", async () => {
    n = 2;
    await expect(declineSuggestion(summary(1))).rejects.toThrow(/newer version/);
    expect(gh.suggestions).toHaveBeenCalledTimes(1);
    expect(decided).toEqual([]);
  });

  it("leaves every other failure to the caller, as before", async () => {
    for (const e of [new GitHubError(502, "GitHub is down."), new TypeError("Failed to fetch")]) {
      fail = e;
      await expect(markAccepted(summary(1))).rejects.toBe(e);
      await expect(declineSuggestion(summary(1))).rejects.toBe(e);
    }
    expect(gh.suggestions).not.toHaveBeenCalled();
    expect(alertBox).not.toHaveBeenCalled();
  });
});

describe("the editor on a suggestion", () => {
  it("is about the version it shows, also when the list was older", async () => {
    n = 2;
    await reviewSuggestion(summary(1));
    const review = openEditor.mock.calls[0][0].suggest;
    if (review?.kind !== "review") throw new Error("not a review");
    // Version 2 started from the map as it is now (blob2); version 1 didn't.
    expect([review.note, review.warning]).toEqual(["version 2", ""]);
    await review.accepted();
    await review.decline();
    expect(decided.map((d) => d[3])).toEqual([summary(2).at, summary(2).at]);
  });
});
