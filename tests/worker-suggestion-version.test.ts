/**
 * Accepting and declining a suggestion decides the version the reviewer looked at (worker/src/proposals.ts `decide`):
 * sending again replaces a suggestion under the same id, so without the version's `at` a newer one nobody has seen would
 * be closed in its place. Setup: tests/worker-harness.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GitHub } from "../src/admin/github.ts";
import { ANN, API, BO, MANAGER, SIMON, bearer, call, client, kv, region, useAdminApi } from "./worker-harness.ts";

useAdminApi();

const ID = `simon-land~${ANN.id}`;
const colored = (color: string) => JSON.parse(region("simon-land", SIMON, ANN, { color }));
const stored = () => JSON.parse(kv.values.get(`p:${ID}`)!);
const conflict = { status: 409, message: expect.stringMatching(/carto-ann has sent a newer version/) };

let ann: GitHub;
let simon: GitHub;
/** Sends a version; a second later each time, so no two share a time. */
const send = async (color: string) => {
  vi.setSystemTime(Date.now() + 1000);
  return ann.suggest("simon-land", colored(color), color);
};
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  ann = await client(ANN);
  simon = await client(SIMON);
});
afterEach(() => void vi.useRealTimers());

describe("deciding a suggestion that was sent again", () => {
  it.each(["accepted", "declined"] as const)("refuses to mark the version the reviewer didn't see as %s, and leaves it waiting", async (status) => {
    const first = await send("#111111");
    const second = await send("#222222");
    expect(second.at).not.toBe(first.at);
    await expect(simon.decideSuggestion(ID, status, "no", first.at)).rejects.toMatchObject(conflict);
    expect(stored()).toMatchObject({ status: "pending", at: second.at, feature: { properties: { color: "#222222" } } });
    expect(stored().decidedBy).toBeUndefined();
    expect((await simon.suggestions()).map((s) => [s.id, s.status])).toEqual([[ID, "pending"]]);
    // Having looked at the new version, they can decide it.
    await simon.decideSuggestion(ID, status, "", (await simon.suggestion(ID)).at);
    expect(stored()).toMatchObject({ status, decidedBy: SIMON.login });
  });

  it("refuses too when the store hasn't caught up with the version the reviewer saw", async () => {
    await send("#111111");
    const old = kv.values.get(`p:${ID}`)!;
    const second = await send("#222222");
    kv.values.set(`p:${ID}`, old);
    await expect(simon.decideSuggestion(ID, "accepted", "", second.at)).rejects.toMatchObject(conflict);
    expect(kv.values.get(`p:${ID}`)).toBe(old);
  });

  it("still decides whatever is stored for an admin page that sends no version, with or without a body", async () => {
    for (const init of [{ body: JSON.stringify({ reason: "" }) }, {}]) {
      await send("#111111");
      await send("#222222");
      const r = await call(`${API}/proposals/${ID}/accepted`, { method: "POST", headers: await bearer(SIMON), ...init });
      expect(r.status).toBe(200);
      expect(stored()).toMatchObject({ status: "accepted", decidedBy: SIMON.login });
    }
    await send("#333333");
    const r = await call(`${API}/proposals/${ID}/declined`, { method: "POST", headers: await bearer(SIMON), body: JSON.stringify({ reason: "keep it" }) });
    expect(r.status).toBe(200);
    expect(stored()).toMatchObject({ status: "declined", reason: "keep it" });
  });

  it("gives the older refusals first: not yours to decide, and already decided", async () => {
    const first = await send("#111111");
    await send("#222222");
    await expect(ann.decideSuggestion(ID, "accepted", "", first.at)).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/your own suggestion/) });
    await expect((await client(MANAGER)).decideSuggestion(ID, "accepted", "", first.at)).rejects.toMatchObject({ status: 403 });
    await (await client(BO)).decideSuggestion(ID, "declined");
    await expect(simon.decideSuggestion(ID, "accepted", "", first.at)).rejects.toMatchObject({ status: 409, message: "That suggestion was already declined." });
  });
});
