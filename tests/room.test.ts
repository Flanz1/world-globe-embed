// How much a local test run may start at once (scripts/lib/room.mjs).
import { describe, expect, it } from "vitest";
import { crowded, machine, room, waitForRoom } from "../scripts/lib/room.mjs";

const SUITE = { cores: 2, gb: 1.5, max: 4 };

describe("room", () => {
  it("is half the cores of an idle machine, up to the limit", () => {
    expect(room({}, { cores: 12, load: 0, freeGb: 12 })).toBe(6);
    expect(room(SUITE, { cores: 12, load: 0, freeGb: 12 })).toBe(4);
    expect(room(SUITE, { cores: 4, load: 0, freeGb: 6 })).toBe(2);
  });
  it("shrinks with what others use, and is never less than one", () => {
    expect(room(SUITE, { cores: 12, load: 8, freeGb: 12 })).toBe(2);
    expect(room(SUITE, { cores: 12, load: 0, freeGb: 4 })).toBe(2);
    expect(room(SUITE, { cores: 12, load: 43, freeGb: 0.3 })).toBe(1);
  });
  it("reads this machine", () => {
    const m = machine();
    expect(m.cores).toBeGreaterThan(0);
    expect(m.freeGb).toBeGreaterThan(0);
    expect(room()).toBeGreaterThanOrEqual(1);
  });
});

describe("waitForRoom", () => {
  it("waits while memory or CPU is short, says so once, and goes on when there is room or time is up", async () => {
    expect(crowded(1.5, { cores: 4, load: 10, freeGb: 3 })).toBe("load 10 on 4 cores");
    expect(crowded(1.5, { cores: 4, load: 1, freeGb: 0.9 })).toBe("0.9 GB of memory free");
    expect(crowded(1.5, { cores: 4, load: 6, freeGb: 1.5 })).toBe("");
    const said: string[] = [];
    const seen = [0.5, 0.7, 4];
    await waitForRoom(1.5, { everyMs: 1, say: (s) => said.push(s), look: () => ({ cores: 4, load: 0, freeGb: seen.shift()! }) });
    expect(seen).toEqual([]);
    expect(said).toEqual(["Waiting up to 10 min for room on this machine (0.5 GB of memory free)"]);
    await waitForRoom(1.5, { minutes: 0.0005, everyMs: 1, say: () => {}, look: () => ({ cores: 4, load: 99, freeGb: 0 }) });
  });
});
