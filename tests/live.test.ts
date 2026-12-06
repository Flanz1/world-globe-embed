import { describe, expect, it } from "vitest";
import { changedSlots, deployDurations, deployEta, etaText, median, parseVersion, pollDelay, savesAfterLive, waitingFrom, waitingShort, waitingText, type DeployRun } from "../src/shared/live.ts";
import type { HistoryEntry } from "../src/shared/history.ts";

const sha = (n: number) => String(n).repeat(40);
const save = (n: number, date: string, ...files: string[]): HistoryEntry => ({
  sha: sha(n),
  date,
  author: { login: "x", id: 1 },
  message: `Save ${n}`,
  files: files.map((path) => ({ path, status: "modified" as const })),
});
/** Newest first, like the save log. */
const log = [save(4, "2026-12-05T12:04:00Z", "content/regions/c.json"), save(3, "2026-12-05T12:03:00Z", "content/pins/p1.json", "content/slots.json"), save(2, "2026-12-05T12:02:00Z", "content/regions/b.json"), save(1, "2026-12-05T12:01:00Z", "content/regions/a.json")];

describe("parseVersion", () => {
  it("reads a commit, with or without a newline", () => {
    expect(parseVersion(`${sha(7)}\n`)).toBe(sha(7));
    expect(parseVersion("ABC1234")).toBe("abc1234");
  });
  it("refuses anything else (an error page, an empty file)", () => {
    expect(parseVersion("")).toBeNull();
    expect(parseVersion("<!doctype html><title>404</title>")).toBeNull();
    expect(parseVersion("zzzzzzz")).toBeNull();
  });
});

describe("savesAfterLive", () => {
  it("is the saves newer than the live commit, by its place in the log", () => {
    expect(savesAfterLive(log, { sha: sha(2) })?.map((s) => s.sha)).toEqual([sha(4), sha(3)]);
  });
  it("is nothing when the newest save is live", () => {
    expect(savesAfterLive(log, { sha: sha(4) })).toEqual([]);
  });
  it("accepts an abbreviated live commit", () => {
    expect(savesAfterLive(log, { sha: sha(3).slice(0, 10) })?.map((s) => s.sha)).toEqual([sha(4)]);
  });
  it("uses the live commit's date when it is a code push the log doesn't list", () => {
    expect(savesAfterLive(log, { sha: "f".repeat(40), date: "2026-12-05T12:02:30Z" })?.map((s) => s.sha)).toEqual([sha(4), sha(3)]);
    expect(savesAfterLive(log, { sha: "f".repeat(40), date: "2026-12-06T00:00:00Z" })).toEqual([]);
  });
  it("is unknown (null) when the live commit is neither in the log nor dated", () => {
    expect(savesAfterLive(log, { sha: "f".repeat(40) })).toBeNull();
  });
  it("catches up as the live commit moves forward", () => {
    expect(savesAfterLive(log, { sha: sha(1) })?.length).toBe(3);
    expect(savesAfterLive(log, { sha: sha(3) })?.length).toBe(1);
    expect(savesAfterLive(log, { sha: sha(4) })?.length).toBe(0);
  });
});

describe("waitingFrom", () => {
  it("collects what the waiting saves changed", () => {
    const w = waitingFrom(log.slice(0, 3));
    expect(w.saves).toBe(3);
    expect([...w.regions].sort()).toEqual(["b", "c"]);
    expect([...w.pins]).toEqual(["p1"]);
    expect(w.slotsFile).toBe(true);
  });
  it("is empty for no saves, and ignores other files", () => {
    const w = waitingFrom([save(9, "2026-12-05T12:00:00Z", "content/categories.json", "content/regions/nested/x.json")]);
    expect(w).toMatchObject({ saves: 1, regions: new Set(), pins: new Set(), slotsFile: false });
    expect(waitingFrom([]).saves).toBe(0);
  });
  it("sees a map's file", () => {
    expect([...waitingFrom([save(9, "2026-12-05T12:00:00Z", "content/maps/inara-map.json")]).maps]).toEqual(["inara-map"]);
  });
});

describe("changedSlots", () => {
  const before = { slots: { inara: { map: "m1" }, second: { map: "m2", view: "flat" }, old: { map: "m1" } } };
  const after = { slots: { inara: { map: "m1" }, second: { map: "m2" }, fresh: { map: "m3" } } };
  it("lists slots that were added, changed or removed", () => {
    expect([...changedSlots(before, after)].sort()).toEqual(["fresh", "old", "second"]);
  });
  it("adds the slots that show a changed map", () => {
    expect([...changedSlots(before, after, new Set(["m1"]))].sort()).toEqual(["fresh", "inara", "old", "second"]);
  });
  it("treats a missing earlier file as everything new", () => {
    expect([...changedSlots(null, after)].sort()).toEqual(["fresh", "inara", "second"]);
  });
});

const min = (m: number) => m * 60_000;
const t0 = Date.parse("2026-12-05T12:00:00Z");
const at = (ms: number) => new Date(t0 + ms).toISOString();
const done = (startMin: number, lengthMin: number, conclusion = "success", name = "Deploy"): DeployRun => ({ name, status: "completed", conclusion, created_at: at(min(startMin) - 5000), run_started_at: at(min(startMin)), updated_at: at(min(startMin + lengthMin)) });

describe("deployDurations", () => {
  it("counts successful deploys, from when they started, newest first", () => {
    const runs = [done(30, 4), done(20, 2, "failure"), done(10, 3, "success", "Process maps"), done(0, 2)];
    expect(deployDurations(runs)).toEqual([min(4), min(2)]);
  });
  it("skips a run that took absurdly long and keeps at most five", () => {
    expect(deployDurations([done(0, 600)])).toEqual([]);
    expect(deployDurations(Array.from({ length: 9 }, (_, i) => done(i, 3))).length).toBe(5);
  });
  it("falls back to the creation time when a run has no start time", () => {
    const r: DeployRun = { name: "Deploy", status: "completed", conclusion: "success", created_at: at(0), updated_at: at(min(3)) };
    expect(deployDurations([r])).toEqual([min(3)]);
  });
});

describe("median", () => {
  it("takes the middle", () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe("deployEta", () => {
  const history = [done(-30, 3), done(-20, 5), done(-10, 4)];
  const running = (startMin: number): DeployRun => ({ name: "Deploy", status: "in_progress", conclusion: null, created_at: at(min(startMin)), run_started_at: at(min(startMin)) });
  const queued: DeployRun = { name: "Deploy", status: "queued", conclusion: null, created_at: at(min(1)) };
  it("is null without a finished deploy to go by", () => {
    expect(deployEta([running(0)], t0)).toBeNull();
  });
  it("is the usual deploy when nothing is running yet", () => {
    expect(deployEta(history, t0)).toBe(min(4));
  });
  it("is what is left of the running deploy", () => {
    expect(deployEta([running(0), ...history], t0 + min(1))).toBe(min(3));
  });
  it("is at least half a minute for a deploy that is running late", () => {
    expect(deployEta([running(0), ...history], t0 + min(9))).toBe(30_000);
  });
  it("counts a queued deploy behind the running one", () => {
    expect(deployEta([queued, running(0), ...history], t0 + min(1))).toBe(min(3) + min(4));
    expect(deployEta([queued, ...history], t0)).toBe(min(4));
  });
  it("ignores other workflows' runs", () => {
    expect(deployEta([{ ...running(0), name: "E2E" }, ...history], t0)).toBe(min(4));
  });
});

describe("wording", () => {
  it("rounds to whole minutes, and says under a minute", () => {
    expect(etaText(min(4))).toBe("about 4 min");
    expect(etaText(min(4) + 20_000)).toBe("about 4 min");
    expect(etaText(50_000)).toBe("about 1 min");
    expect(etaText(30_000)).toBe("under a minute");
  });
  it("makes the strip's sentence", () => {
    expect(waitingText(3, min(4))).toBe("3 changes waiting to go live · about 4 min");
    expect(waitingText(1, null)).toBe("1 change waiting to go live");
    expect(waitingShort(3, min(4))).toBe("3 waiting · ~4 min");
    expect(waitingShort(1, null)).toBe("1 waiting");
  });
});

describe("pollDelay", () => {
  it("starts at 20 s, backs off and stops at a minute", () => {
    expect(pollDelay(0)).toBe(20_000);
    expect(pollDelay(1)).toBe(25_000);
    expect(pollDelay(2)).toBeGreaterThan(pollDelay(1));
    expect(pollDelay(50)).toBe(60_000);
  });
});
