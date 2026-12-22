import { afterAll, describe, expect, it } from "vitest";
import type { HealthInput } from "../src/shared/health.ts";
import type { PinFeature } from "../src/shared/pins.ts";
import type { RegionFeature } from "../src/shared/region.ts";
import type { RegionEntry } from "../src/admin/regions-store.ts";

/** Files that didn't download (src/admin/unread.ts): not a Health problem, but said, and a map they may refer to keeps its id. */
const g = globalThis as Record<string, unknown>;
const saved = { window: g.window, location: g.location, document: g.document };
g.window = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
g.location = { href: "http://localhost/admin/", pathname: "/admin/", search: "", hash: "" };
g.document = { querySelector: () => null, addEventListener: () => {}, removeEventListener: () => {} };
afterAll(() => Object.assign(g, saved));

const { checkRead, unreadText } = await import("../src/admin/unread.ts");
const { setEntries } = await import("../src/admin/regions-state.ts");
const { linkProblem } = await import("../src/admin/regions-actions.ts");
const { setMe } = await import("../src/admin/session.ts");

const region = (id: string, extra: Partial<RegionFeature["properties"]> = {}): RegionFeature => ({
  type: "Feature",
  id,
  properties: { slot: "inara", map: "terra", color: "#5881ad", ...extra } as RegionFeature["properties"],
  geometry: { type: "Polygon", coordinates: [[[0, 0], [10, 0], [10, 10], [0, 0]]] },
});
const entry = (id: string, feature: RegionFeature | null, more: Partial<RegionEntry> = {}): RegionEntry => ({ id, path: `content/regions/${id}.json`, sha: feature ? "1" : "", feature, ...more });
const pin: PinFeature = { type: "Feature", id: "port", properties: { slot: "inara", map: "terra", name: "Port", kind: "port", region: "lost" }, geometry: { type: "Point", coordinates: [1, 1] } } as PinFeature;

describe("Health", () => {
  const input = (lost: Partial<RegionEntry>): HealthInput => ({
    regions: [entry("fine", region("fine")), entry("lost", null, { problem: "It broke.", ...lost })],
    pins: [{ id: "port", feature: pin }],
    categories: null,
    slots: { slots: { inara: { map: "terra" } } },
  });

  it("doesn't count a map that didn't download, nor the pins on it", () => {
    expect(checkRead(input({ unread: true }))).toEqual([]);
  });

  it("still counts a broken file", () => {
    expect(checkRead(input({})).map((i) => [i.code, i.subject.id])).toEqual([["unreadable", "lost"]]);
  });
});

describe("the Maps tab", () => {
  it("says how much didn't load", () => {
    setEntries([entry("a", region("a"))]);
    expect(unreadText()).toBe("");
    setEntries([entry("a", null, { unread: true }), entry("b", null, { unread: true }), entry("c", null)]);
    expect(unreadText()).toBe("2 maps");
  });

  it("a linked map can't be edited while one it links didn't load", () => {
    setMe({ id: 1, login: "ann", owner: true, permissions: [] });
    const linked = entry("both", region("both", { linked: ["a", "b"] }));
    setEntries([entry("a", region("a")), entry("b", null, { unread: true }), linked]);
    expect(linkProblem(linked)).toMatch(/b, which didn't load/);
    setEntries([entry("a", region("a")), entry("b", region("b")), linked]);
    expect(linkProblem(linked)).toBe("");
  });
});
