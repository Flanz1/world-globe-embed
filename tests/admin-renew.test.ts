import { afterEach, describe, expect, it, vi } from "vitest";
import { Renewer, type Timers } from "../src/admin/renew.ts";
import { GitHub, GitHubError, SIGNED_OUT_MESSAGE } from "../src/admin/github.ts";

const tok = (p: object) => `${btoa(JSON.stringify(p)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}.${"A".repeat(43)}`;
const now = () => Math.floor(Date.now() / 1000);
/** A tab-only token with an hour left (due for renewal), and a fresh one. */
const due = () => tok({ id: 1, login: "a", exp: now() + 3600 });
const fresh = () => tok({ id: 1, login: "a", exp: now() + 12 * 3600 });

function fakeTimers(): Timers & { pending: Map<number, { fn: () => void; ms: number }> } {
  let n = 0;
  const pending = new Map<number, { fn: () => void; ms: number }>();
  return { pending, set: (fn, ms) => (pending.set(++n, { fn, ms }), n), clear: (id) => void pending.delete(id) };
}
/** A refreshSession that answers only when told to. */
function slowClient() {
  let answer!: (t: string) => void;
  return { refreshSession: () => new Promise<string>((r) => (answer = r)), answer: (t: string) => answer(t) };
}

describe("session renewal (admin page)", () => {
  it("renews a tab-only session that is due, stores the new token and looks again in an hour", async () => {
    const timers = fakeTimers();
    const stored: string[] = [];
    const next = fresh();
    await new Renewer(timers).start({ refreshSession: async () => next }, due(), (t) => stored.push(t));
    expect(stored).toEqual([next]);
    expect([...timers.pending.values()].map((t) => t.ms)).toEqual([3600_000]);
  });

  it("drops a renewal that answers after sign-out: the token is never stored again", async () => {
    const timers = fakeTimers();
    const stored: string[] = [];
    const client = slowClient();
    const r = new Renewer(timers);
    const first = r.start(client, due(), (t) => stored.push(t));
    r.stop(); // sign-out while the API is still answering
    client.answer(fresh());
    await first;
    expect(stored).toEqual([]);
    expect(timers.pending.size).toBe(0);
  });

  it("a newer start replaces an older one still waiting for the API", async () => {
    const timers = fakeTimers();
    const stored: string[] = [];
    const old = slowClient();
    const r = new Renewer(timers);
    const first = r.start(old, due(), (t) => stored.push(`old:${t}`));
    const second = r.start({ refreshSession: async () => "new" }, fresh(), (t) => stored.push(`new:${t}`));
    old.answer(due());
    await Promise.all([first, second]);
    expect(stored).toEqual([]); // the second session wasn't due, and the first one's answer is dropped
    expect(timers.pending.size).toBe(1);
  });

  it("keeps the old token when the API can't be reached, and tries again later", async () => {
    const timers = fakeTimers();
    const stored: string[] = [];
    await new Renewer(timers).start({ refreshSession: () => Promise.reject(new Error("offline")) }, due(), (t) => stored.push(t));
    expect(stored).toEqual([]);
    expect(timers.pending.size).toBe(1);
  });
});

describe("one 401 rule (admin page)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("calls onSignedOut once, however many requests get a 401, and says so in one wording", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 }));
    const client = new GitHub("t", "o/r", "https://api.example");
    const onSignedOut = vi.fn();
    client.onSignedOut = onSignedOut;
    const results = await Promise.allSettled([client.request("/repos/o/r"), client.request("/repos/o/r/contents/x"), client.refreshSession()]);
    expect(onSignedOut).toHaveBeenCalledTimes(1);
    for (const r of results) {
      expect(r.status).toBe("rejected");
      const e = (r as PromiseRejectedResult).reason;
      expect(e).toBeInstanceOf(GitHubError);
      expect(e).toMatchObject({ status: 401, message: SIGNED_OUT_MESSAGE });
    }
  });

  it("leaves other errors to the caller", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ message: "Not Found" }), { status: 404 }));
    const client = new GitHub("t", "o/r", "https://api.example");
    const onSignedOut = vi.fn();
    client.onSignedOut = onSignedOut;
    await expect(client.request("/repos/o/r")).rejects.toMatchObject({ status: 404, message: "Not Found" });
    expect(onSignedOut).not.toHaveBeenCalled();
  });
});
