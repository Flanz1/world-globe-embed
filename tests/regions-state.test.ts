import { describe, expect, it } from "vitest";
import type { HealthIssue } from "../src/shared/health.ts";
import type { RegionEntry, RegionsDeps } from "../src/admin/regions.ts";
import * as state from "../src/admin/regions-state.ts";
import { bar, deps, dragging, entries, healthNow, loadedOnce, picked, setBar, setDeps, setDragging, setEntries, setHealthNow, setLoadedOnce, setPicked, setShownNow, shownNow } from "../src/admin/regions-state.ts";

// The Maps tab's modules read these by name: each setter must update the live binding they see.
describe("regions-state", () => {
  it("starts empty", () => {
    expect(deps).toBeUndefined();
    expect(entries).toEqual([]);
    expect(picked).toBeNull();
    expect(healthNow.size).toBe(0);
    expect(shownNow).toEqual([]);
    expect(dragging).toBeNull();
    expect(loadedOnce).toBe(false);
    expect(bar).toBeUndefined();
  });

  it("each setter updates the live binding", () => {
    const d = { gh: () => null } as unknown as RegionsDeps;
    setDeps(d);
    expect(deps).toBe(d);

    const list: RegionEntry[] = [{ id: "a", path: "content/regions/a.json", sha: "1", feature: null }];
    setEntries(list);
    expect(entries).toBe(list);
    expect(state.entries).toBe(list);

    setPicked({ kind: "folder", id: "f" });
    expect(picked).toEqual({ kind: "folder", id: "f" });
    setPicked(null);
    expect(picked).toBeNull();

    const health = new Map<string, HealthIssue[]>([["a", []]]);
    setHealthNow(health);
    expect(healthNow).toBe(health);

    setShownNow(list);
    expect(shownNow).toBe(list);

    setDragging({ kind: "region", id: "a" });
    expect(dragging).toEqual({ kind: "region", id: "a" });
    setDragging(null);
    expect(dragging).toBeNull();

    setLoadedOnce(true);
    expect(loadedOnce).toBe(true);

    const b = { el: null, update: () => {} } as unknown as NonNullable<typeof bar>;
    setBar(b);
    expect(bar).toBe(b);
    expect(state.bar).toBe(b);
  });
});
