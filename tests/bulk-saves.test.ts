import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PinFeature } from "../src/shared/pins.ts";
import type { Item } from "../src/admin/warp.ts";
import { ANN, client, head, mock, OWNER, useAdminApi } from "./worker-harness.ts";

/**
 * Changing many files takes several saves (src/admin/bulk.ts). The files of a save are read a few at a time and in
 * order, and the page reads everything back once, after the last save, also when a later one fails or is refused.
 */
const g = globalThis as Record<string, unknown>;
const saved = { window: g.window, location: g.location, document: g.document };
g.window = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
g.location = { href: "http://localhost/admin/", pathname: "/admin/", search: "", hash: "" };
g.document = { querySelector: () => null, addEventListener: () => {}, removeEventListener: () => {} };
afterAll(() => Object.assign(g, saved));

const { initOptimistic, optimistic } = await import("../src/admin/optimistic.ts");
const { setMe } = await import("../src/admin/session.ts");
const pins = await import("../src/admin/pins.ts");
const { readBatch } = await import("../src/admin/warp-apply.ts");
const { GitHubError } = await import("../src/admin/github.ts");

useAdminApi();

const N = 40; // three saves of at most 16
const ids = Array.from({ length: N }, (_, i) => `pin-${String(i).padStart(2, "0")}`);
const at = (id: string) => `content/pins/${id}.json`;
const pin = (id: string): PinFeature => ({
  type: "Feature",
  id,
  properties: { slot: "aerthos", map: "globe-map", name: id, kind: "port", region: "ann-land", created: "2026-11-12T10:00:00Z", createdBy: ANN, updated: "2026-11-12T10:00:00Z", updatedBy: ANN } as PinFeature["properties"],
  geometry: { type: "Point", coordinates: [5, 5] },
});
const regionAt = (id: string) => (JSON.parse(mock.read("main", at(id))!) as PinFeature).properties.region;
const shownRegion = (id: string) => pins.pinEntries().find((e) => e.id === id)!.feature!.properties.region;

const reload = vi.fn(() => pins.loadPins());
/** Watches the requests: the most file reads under way at once, and what to do before a branch move. */
let most = 0;
let beforeMove: (n: number) => void = () => {};
beforeAll(() => {
  setMe({ id: OWNER.id, login: OWNER.login, owner: true, permissions: ["regions"] });
  initOptimistic({ setCheck: () => {}, setStatus: () => {}, committed: async (_sha, last) => void (last && (await reload())), reload });
});
beforeEach(async () => {
  for (const id of ids) mock.externalWrite("main", at(id), `${JSON.stringify(pin(id), null, 2)}\n`);
  const gh = await client(OWNER);
  pins.initPins({ gh: () => gh });
  await pins.loadPins();
  reload.mockClear();
  most = 0;
  beforeMove = () => {};
  let reading = 0;
  let moves = 0;
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PATCH") beforeMove(++moves);
    const read = !init?.method && String(input).includes("/contents/content/pins/");
    if (read) most = Math.max(most, ++reading);
    try {
      return await inner(input, init);
    } finally {
      if (read) reading--;
    }
  }) as typeof fetch;
});

describe("moving more pins than one save holds", () => {
  it("moves them all in three saves, reading a few at a time, and reloads once", async () => {
    const saves = mock.log.length;
    await pins.movePinsToRegion(ids, "simon-land");
    expect(mock.log.slice(saves).map((c) => c.changes.length)).toEqual([16, 16, 8]);
    expect(mock.log[saves].changes.map((c) => c.path)).toEqual(ids.slice(0, 16).map(at));
    expect(ids.map(regionAt)).toEqual(ids.map(() => "simon-land"));
    expect(ids.map(shownRegion)).toEqual(ids.map(() => "simon-land"));
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(8);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("stops at a save that fails, keeps the ones before it, and shows what the server has", async () => {
    beforeMove = (n) => {
      if (n === 2) throw new Error("Connection lost");
    };
    await pins.movePinsToRegion(ids, "simon-land");
    const now = ids.map((_, i) => (i < 16 ? "simon-land" : "ann-land"));
    expect(ids.map(regionAt)).toEqual(now);
    expect(ids.map(shownRegion)).toEqual(now);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("deletes them all, reloading once", async () => {
    const before = head();
    await pins.deletePins(ids);
    expect(head()).not.toBe(before);
    expect(ids.filter((id) => mock.read("main", at(id)) !== null)).toEqual([]);
    expect(pins.pinEntries()).toEqual([]);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("a save with more to come", () => {
  const change = (more: boolean, check?: () => string | null) => ({ label: "Part", more, check, apply: () => 0, undo: () => {}, render: () => {}, commit: async () => "sha" });

  it("is still read back when the next one is refused", async () => {
    expect(await optimistic(change(true))).toBeNull();
    expect(reload).not.toHaveBeenCalled();
    expect(await optimistic(change(false, () => "Not allowed."))).toBe("Not allowed.");
    expect(reload).toHaveBeenCalledTimes(1);
    // Nothing is owed any more: another refusal reads nothing.
    expect(await optimistic(change(false, () => "Not allowed."))).toBe("Not allowed.");
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("the files of a warp's save", () => {
  const items = ["a", "gone", "b"].map((id) => ({ kind: "pin", id, path: at(id), name: id }) as Item);

  it("come back in order, with null for one deleted meanwhile", async () => {
    const gh = { readFile: async (p: string) => (p === at("gone") ? Promise.reject(new GitHubError(404, "Not Found")) : { text: p, sha: "" }) };
    expect(await readBatch(gh, items)).toEqual([at("a"), null, at("b")]);
  });

  it("any other failure stops the save", async () => {
    await expect(readBatch({ readFile: async () => Promise.reject(new GitHubError(500, "Busy")) }, items)).rejects.toThrow("Busy");
  });
});
