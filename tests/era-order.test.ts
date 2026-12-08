import { afterAll, describe, expect, it } from "vitest";

/** region-eras.ts eraOrder: no map goes missing from the list, whatever its eraOf says. */
const g = globalThis as Record<string, unknown>;
const saved = { location: g.location };
g.location = { href: "http://localhost/admin/" };
afterAll(() => Object.assign(g, saved));

const { eraOrder } = await import("../src/admin/region-eras.ts");

const e = (id: string, eraOf?: string, from?: number) => ({ id, feature: { properties: { eraOf, from } } }) as unknown as Parameters<typeof eraOrder>[0][number];
const ids = (list: Parameters<typeof eraOrder>[0]) => eraOrder(list).map((x) => x.id);

describe("eraOrder", () => {
  it("puts a base's eras right after it, by start year", () => {
    expect(ids([e("b2", "a", 1500), e("x"), e("a"), e("b1", "a", 1200)])).toEqual(["x", "a", "b1", "b2"]);
  });
  it("keeps an era of an era (not indented under the era) instead of dropping it", () => {
    expect(ids([e("a"), e("b", "a"), e("c", "b")])).toEqual(["a", "b", "c"]);
  });
  it("keeps both maps of an eraOf loop", () => {
    expect(ids([e("x", "y"), e("y", "x")]).sort()).toEqual(["x", "y"]);
  });
});
