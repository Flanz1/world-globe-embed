/**
 * Admin API account routes (worker/src/account.ts): the waiting list of people not on the admin list yet, and each
 * account's colour theme (/prefs). Setup: tests/worker-harness.ts.
 */
import { describe, expect, it } from "vitest";
import { NotListed } from "../src/admin/github.ts";
import { ACCESS, ANN, API, BO, MANAGER, REPO, STRANGER, bearer, call, client, kv, mock, session, useAdminApi } from "./worker-harness.ts";

useAdminApi();

describe("admin API sign-in", () => {
  it("puts people who aren't on the list on the waiting list, which only user managers see", async () => {
    await expect(client(STRANGER)).rejects.toBeInstanceOf(NotListed);
    // The page asks /session and the repo in parallel and gives up on the first refusal; let /session finish.
    await call(`${API}/session`, { headers: await bearer(STRANGER) });
    expect([...kv.data.values()]).toEqual([expect.objectContaining({ id: STRANGER.id, login: STRANGER.login })]);
    // Not listed means no reads or writes either.
    const r = await call(`${API}/gh/repos/${REPO}/contents/content/slots.json`, { headers: { Authorization: `Bearer ${await session(STRANGER)}` } });
    expect(r.status).toBe(403);
    expect(await (await client(MANAGER)).waiting()).toEqual([expect.objectContaining({ login: "stranger" })]);
    await expect((await client(ANN)).waiting()).rejects.toThrow(/manage users/);
    await (await client(MANAGER)).dismissWaiting(STRANGER.id);
    expect(kv.data.size).toBe(0);
  });
});

describe("the Users tab's routes read the access list fresh", () => {
  const routes = async () => {
    const h = await bearer(MANAGER);
    return [
      await call(`${API}/users/octocat`, { headers: h }),
      await call(`${API}/waiting`, { headers: h }),
      await call(`${API}/waiting/${STRANGER.id}`, { method: "DELETE", headers: h }),
    ];
  };
  const writeAccess = (users: typeof ACCESS.users) => mock.externalWrite("main", "content/access.json", JSON.stringify({ ...ACCESS, users }, null, 2) + "\n");

  it("refuses someone whose users permission was just taken away, within the 30 s the access list is cached", async () => {
    // Everything else MANAGER does now reads the cached list; the change below doesn't go through the API, so nothing clears it.
    expect((await call(`${API}/session`, { headers: await bearer(MANAGER) })).status).toBe(200);
    expect((await call(`${API}/waiting`, { headers: await bearer(MANAGER) })).status).toBe(200);
    writeAccess(ACCESS.users.map((u) => (u.id === MANAGER.id ? { ...u, permissions: ["regions"] } : u)));
    for (const r of await routes()) {
      expect(r.status, r.url).toBe(403);
      expect(((await r.json()) as { message: string }).message).toMatch(/manage users/);
    }
  });

  it("refuses someone just taken off the list as not listed", async () => {
    expect((await call(`${API}/waiting`, { headers: await bearer(MANAGER) })).status).toBe(200);
    writeAccess(ACCESS.users.filter((u) => u.id !== MANAGER.id));
    for (const r of await routes()) {
      expect(r.status).toBe(403);
      expect(await r.json()).toMatchObject({ notListed: true, login: MANAGER.login });
    }
  });

  it("lets someone just given the users permission in at once", async () => {
    expect((await call(`${API}/waiting`, { headers: await bearer(ANN) })).status).toBe(403);
    writeAccess(ACCESS.users.map((u) => (u.id === ANN.id ? { ...u, permissions: ["regions", "users"] } : u)));
    expect((await call(`${API}/waiting`, { headers: await bearer(ANN) })).status).toBe(200);
  });
});

describe("account colour theme (/prefs)", () => {
  const PREFS = { seed: "#036879", mode: "dark" };
  const putPrefs = async (a: { id: number; login: string }, body: unknown) => call(`${API}/prefs`, { method: "PUT", headers: { ...(await bearer(a)), "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const prefsOf = async (a: { id: number; login: string }) => ((await (await call(`${API}/session`, { headers: await bearer(a) })).json()) as { prefs: unknown }).prefs;

  it("keeps each account's theme apart and hands it back with /session", async () => {
    expect(await prefsOf(ANN)).toBeNull();
    expect((await putPrefs(ANN, PREFS)).status).toBe(200);
    expect(await prefsOf(ANN)).toEqual(PREFS);
    expect(await prefsOf(BO)).toBeNull();
    expect((await putPrefs(BO, { seed: "#6750a4", mode: "light" })).status).toBe(200);
    expect(await prefsOf(ANN)).toEqual(PREFS);
    expect(await prefsOf(BO)).toEqual({ seed: "#6750a4", mode: "light" });
  });

  it("refuses anything that isn't a #rrggbb colour and light, dark or system", async () => {
    for (const bad of [{}, { seed: "red", mode: "dark" }, { seed: "#8A6A1F", mode: "dark" }, { seed: "#8a6a1f", mode: "auto" }, { seed: "#8a6a1f", mode: "dark", extra: 1 }, Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`k${i}`, 1])), null, "x"])
      expect((await putPrefs(ANN, bad)).status, JSON.stringify(bad)).toBe(400);
    expect(await prefsOf(ANN)).toBeNull();
  });

  it("only lets people on the admin list save, writes only on a change, and reads once per sign-in", async () => {
    expect((await putPrefs(STRANGER, PREFS)).status).toBe(403);
    expect((await call(`${API}/prefs`, { method: "PUT", body: JSON.stringify(PREFS) })).status).toBe(401);
    const before = kv.puts;
    await putPrefs(ANN, PREFS);
    await putPrefs(ANN, PREFS);
    await putPrefs(ANN, PREFS);
    expect(kv.puts - before).toBe(1);
    await putPrefs(ANN, { ...PREFS, mode: "system" });
    expect(kv.puts - before).toBe(2);
  });
});

describe("admin API hardening", () => {
  it("writes the waiting list once per person, and only from /session", async () => {
    await call(`${API}/gh/repos/${REPO}/contents/content/slots.json`, { headers: await bearer(STRANGER) });
    expect(kv.puts).toBe(0);
    for (let i = 0; i < 5; i++) expect((await call(`${API}/session`, { headers: await bearer(STRANGER) })).status).toBe(403);
    expect(kv.puts).toBe(1);
  });
});
