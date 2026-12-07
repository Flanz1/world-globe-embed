import { afterAll, describe, expect, it } from "vitest";

/** optimistic.ts: a save queued while the previous one's reload runs keeps its "saving" line (it isn't shown as saved). */
const g = globalThis as Record<string, unknown>;
const saved = { window: g.window };
g.window = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
afterAll(() => Object.assign(g, saved));

const { initOptimistic, optimistic } = await import("../src/admin/optimistic.ts");

describe("optimistic: the last-saved line", () => {
  it("isn't shown while a change queued during the previous reload is still saving", async () => {
    const checks: { state: string; detail?: string }[] = [];
    let reloadA = () => {};
    let commitB: (sha: string) => void = () => {};
    initOptimistic({
      setCheck: (c) => void (c && checks.push(c)),
      setStatus: () => {},
      committed: (sha) => (sha === "a" ? new Promise<void>((r) => (reloadA = r)) : Promise.resolve()),
      reload: async () => {},
    });
    const change = (label: string, commit: () => Promise<string>) => optimistic({ label, apply: () => null, undo: () => {}, render: () => {}, commit });
    const a = change("A", async () => "a");
    // A has committed and its reload (committed hook) is running.
    await new Promise((r) => setTimeout(r, 0));
    const b = change("B", () => new Promise<string>((r) => (commitB = r)));
    reloadA();
    await a;
    expect(checks.at(-1)).toMatchObject({ state: "pending", detail: "B" });
    await new Promise((r) => setTimeout(r, 0)); // B's commit has started
    commitB("b");
    await b;
    expect(checks.at(-1)).toMatchObject({ state: "ok", detail: "B" });
  });
});
