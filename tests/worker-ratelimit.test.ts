/**
 * The admin API's rate limits (worker/src/ratelimit.ts): the buckets, the fixed one-minute window, the size bound of
 * the local map, and the Cloudflare limiter bindings. Setup: tests/worker-harness.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_KEYS, rateLimited, rateLimitSize } from "../worker/src/ratelimit.ts";
import { sign } from "../worker/src/crypto.ts";
import { ADMIN, API, KEY, call, env, useAdminApi } from "./worker-harness.ts";

useAdminApi();

describe("admin API hardening", () => {
  it("refuses one address that asks too much, and counts sign-in apart", async () => {
    const ip = { "CF-Connecting-IP": "203.0.113.9" };
    for (let i = 0; i < 20; i++) expect((await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=${"n".repeat(24)}`, { headers: ip })).headers.get("Location")).toMatch(/^https:\/\/github\.com\//);
    const r = await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=${"n".repeat(24)}`, { headers: ip });
    expect(r.headers.get("Location")).toMatch(/#signin-error=/);
    expect(r.headers.get("Retry-After")).toBe("60");
    // Other addresses and the rest of the API are unaffected.
    expect((await call(`${API}/`, { headers: ip })).status).toBe(200);
    expect((await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=${"n".repeat(24)}`, { headers: { "CF-Connecting-IP": "203.0.113.10" } })).status).toBe(302);
  });

  it("uses the Cloudflare limiter when there is one", async () => {
    env.RATE_LIMITER = { limit: async () => ({ success: false }) };
    expect((await call(`${API}/`, { headers: { "CF-Connecting-IP": "203.0.113.11" } })).status).toBe(429);
  });

  it("bounds the rate-limit map size to MAX_KEYS during a burst of unique IPs", async () => {
    for (let i = 0; i < MAX_KEYS + 250; i++) {
      expect(await rateLimited(`198.51.${Math.floor(i / 256)}.${i % 256}`, "/session")).toBe(false);
    }
    expect(rateLimitSize()).toBe(MAX_KEYS);
    // The newest IP stays tracked even after eviction.
    const newest = "198.51.255.254";
    for (let i = 0; i < 20; i++) expect(await rateLimited(newest, "/auth/login")).toBe(false);
    expect(await rateLimited(newest, "/auth/login")).toBe(true);
    expect(rateLimitSize()).toBe(MAX_KEYS);
  });
});

describe("admin API rate-limit windows and the Cloudflare limiter", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens again once the window has passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    const ip = "203.0.113.50";
    for (let i = 0; i < 20; i++) expect(await rateLimited(ip, "/auth/login")).toBe(false);
    expect(await rateLimited(ip, "/auth/login")).toBe(true);
    // The other bucket for the same address is counted apart.
    expect(await rateLimited(ip, "/session")).toBe(false);
    vi.setSystemTime(new Date("2026-12-01T00:00:59.999Z"));
    expect(await rateLimited(ip, "/auth/login")).toBe(true);
    vi.setSystemTime(new Date("2026-12-01T00:01:00Z"));
    // A fresh window: the full allowance again, then refused.
    for (let i = 0; i < 20; i++) expect(await rateLimited(ip, "/auth/login")).toBe(false);
    expect(await rateLimited(ip, "/auth/login")).toBe(true);
  });

  it("never counts a request without an address, and doesn't ask the limiter about it", async () => {
    let asked = 0;
    const limiter = { limit: async () => (asked++, { success: false }) };
    for (let i = 0; i < 30; i++) expect(await rateLimited(null, "/auth/login", limiter)).toBe(false);
    expect(asked).toBe(0);
    expect(rateLimitSize()).toBe(0);
  });

  it("asks the limiter per bucket and address, and the local limit still applies when it says yes", async () => {
    const keys: string[] = [];
    env.RATE_LIMITER = { limit: async ({ key }) => (keys.push(key), { success: true }) };
    const ip = { "CF-Connecting-IP": "203.0.113.51" };
    expect((await call(`${API}/`, { headers: ip })).status).toBe(200);
    for (let i = 0; i < 20; i++) expect((await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=${"n".repeat(24)}`, { headers: ip })).status).toBe(302);
    expect((await call(`${API}/auth/login?return=https://evil.example/&nonce=${"n".repeat(24)}`, { headers: ip })).status).toBe(429);
    expect(keys[0]).toBe("api:203.0.113.51");
    expect(keys[1]).toBe("auth:203.0.113.51");
  });

  it("fails open when the Cloudflare limiter errors", async () => {
    env.RATE_LIMITER = {
      limit: async () => {
        throw new Error("limiter down");
      },
    };
    const ip = { "CF-Connecting-IP": "203.0.113.52" };
    expect((await call(`${API}/`, { headers: ip })).status).toBe(200);
    expect(await rateLimited("203.0.113.53", "/session", { limit: () => Promise.reject(new Error("down")) })).toBe(false);
  });
});

describe("review fixes: commit checks, owner snapshots, live sockets, limits", () => {
  it("counts sign-ins against the stricter limiter binding when there is one", async () => {
    const used: string[] = [];
    const general = { limit: async () => (used.push("general"), { success: true }) };
    const auth = { limit: async () => (used.push("auth"), { success: false }) };
    expect(await rateLimited("203.0.113.90", "/auth/login", general, auth)).toBe(true);
    expect(await rateLimited("203.0.113.90", "/session", general, auth)).toBe(false);
    expect(await rateLimited("203.0.113.91", "/auth/login", general)).toBe(false);
    expect(used).toEqual(["auth", "general", "general"]);
  });
});

describe("rate-limit buckets, the fixed window and the limiter bindings", () => {
  const T0 = new Date("2026-12-01T00:00:00Z").getTime();
  afterEach(() => {
    vi.useRealTimers();
  });
  const at = (ms: number) => vi.setSystemTime(new Date(T0 + ms));
  /** Asks `n` times and says how many were let through. */
  const allowed = async (n: number, ip: string, path: string) => {
    let ok = 0;
    for (let i = 0; i < n; i++) if (!(await rateLimited(ip, path))) ok++;
    return ok;
  };

  it("puts every /auth/ path in the sign-in bucket (20 a minute) and everything else in the general one (900)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    at(0);
    // /auth/login and /auth/callback share one count.
    expect(await allowed(10, "198.18.0.1", "/auth/login")).toBe(10);
    expect(await allowed(10, "198.18.0.1", "/auth/callback")).toBe(10);
    expect(await rateLimited("198.18.0.1", "/auth/anything")).toBe(true);
    // Only the /auth/ prefix counts as sign-in: /authority, /session, /gh/… and / share the general bucket.
    expect(await allowed(300, "198.18.0.2", "/authority")).toBe(300);
    expect(await allowed(300, "198.18.0.2", "/session")).toBe(300);
    expect(await allowed(300, "198.18.0.2", "/gh/repos/x/y/contents/z")).toBe(300);
    expect(await rateLimited("198.18.0.2", "/")).toBe(true);
    // One key per bucket and address.
    expect(rateLimitSize()).toBe(2);
    expect(await rateLimited("198.18.0.2", "/auth/login")).toBe(false);
    expect(rateLimitSize()).toBe(3);
  });

  it("counts in fixed windows from an address's first request, refused requests included", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const ip = "198.18.1.1";
    at(0);
    expect(await allowed(1, ip, "/auth/login")).toBe(1);
    // The rest of the allowance late in the window: the window doesn't slide with them.
    at(59_000);
    expect(await allowed(25, ip, "/auth/login")).toBe(19);
    at(59_999);
    expect(await rateLimited(ip, "/auth/login")).toBe(true);
    // A minute after the first request a new window starts, with the full allowance.
    at(60_000);
    expect(await allowed(25, ip, "/auth/login")).toBe(20);
    // That window started at 60 s, so it still holds at 119.999 s and opens at 120 s.
    at(119_999);
    expect(await rateLimited(ip, "/auth/login")).toBe(true);
    at(120_000);
    expect(await rateLimited(ip, "/auth/login")).toBe(false);
  });

  it("drops windows that have run out before newer ones when the map is full", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    at(0);
    for (let i = 0; i < MAX_KEYS; i++) await rateLimited(`198.19.${Math.floor(i / 256)}.${i % 256}`, "/session");
    expect(rateLimitSize()).toBe(MAX_KEYS);
    // A minute on, every one of them has run out: one new address clears them all.
    at(60_000);
    expect(await rateLimited("198.18.2.1", "/session")).toBe(false);
    expect(rateLimitSize()).toBe(1);
  });

  it("asks the binding with the bucket's key only after the local count lets the request through", async () => {
    const keys: string[] = [];
    const limiter = { limit: async ({ key }: { key: string }) => (keys.push(key), { success: true }) };
    expect(await allowed(25, "198.18.3.1", "/auth/login")).toBe(20);
    keys.length = 0;
    expect(await rateLimited("198.18.3.2", "/auth/login", limiter)).toBe(false);
    expect(await rateLimited("198.18.3.2", "/session", limiter)).toBe(false);
    expect(keys).toEqual(["auth:198.18.3.2", "api:198.18.3.2"]);
    // Over the local limit: refused without asking.
    for (let i = 0; i < 19; i++) await rateLimited("198.18.3.2", "/auth/login", limiter);
    keys.length = 0;
    expect(await rateLimited("198.18.3.2", "/auth/login", limiter)).toBe(true);
    expect(keys).toEqual([]);
  });

  it("refuses what the binding refuses, uses the sign-in binding for /auth/ only, and fails open", async () => {
    const no = { limit: async () => ({ success: false }) };
    const yes = { limit: async () => ({ success: true }) };
    expect(await rateLimited("198.18.4.1", "/session", no)).toBe(true);
    expect(await rateLimited("198.18.4.1", "/auth/login", no)).toBe(true);
    expect(await rateLimited("198.18.4.1", "/auth/login", yes, no)).toBe(true);
    expect(await rateLimited("198.18.4.1", "/session", yes, no)).toBe(false);
    expect(await rateLimited("198.18.4.1", "/auth/login", no, yes)).toBe(false);
    expect(await rateLimited("198.18.4.1", "/auth/login", { limit: async () => Promise.reject(new Error("down")) })).toBe(false);
  });

  it("the handler passes both bindings from env and answers 429 when either refuses", async () => {
    env.RATE_LIMITER = { limit: async () => ({ success: true }) };
    env.AUTH_RATE_LIMITER = { limit: async () => ({ success: false }) };
    const ip = { "CF-Connecting-IP": "198.18.5.1" };
    expect((await call(`${API}/`, { headers: ip })).status).toBe(200);
    // A sign-in with no safe address to go back to (here no `return` at all) gets the JSON 429 every other route gets.
    const r = await call(`${API}/auth/login?nonce=${"n".repeat(24)}`, { headers: ip });
    expect(r.status).toBe(429);
    expect(r.headers.get("Retry-After")).toBe("60");
    expect(await r.json()).toEqual({ message: "Too many requests. Wait a minute and try again." });
  });
});

describe("a sign-in over the rate limit", () => {
  const NONCE = "r".repeat(24);
  const ip = { "CF-Connecting-IP": "198.18.6.1" };
  const over = () => {
    env.AUTH_RATE_LIMITER = { limit: async () => ({ success: false }) };
  };
  /** The response's redirect back to the admin page, as its fragment; null when it isn't one. */
  const back = (r: Response): URLSearchParams | null => {
    const loc = r.headers.get("Location");
    return r.status === 302 && loc?.startsWith(`${ADMIN}#`) ? new URLSearchParams(loc.slice(ADMIN.length + 1)) : null;
  };

  it("goes back to the admin page with #signin-error= and Retry-After from /auth/login, with the tab's value when it has a good one", async () => {
    over();
    const r = await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=${NONCE}`, { headers: ip });
    expect(r.headers.get("Retry-After")).toBe("60");
    expect(r.headers.get("Cache-Control")).toBe("no-store");
    const f = back(r)!;
    expect(f.get("signin-error")).toMatch(/Too many sign-in attempts/);
    expect(f.get("nonce")).toBe(NONCE);
    // A bad tab value isn't echoed back: the page then ignores the error.
    const bad = back(await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=short`, { headers: ip }))!;
    expect(bad.get("signin-error")).toMatch(/Too many/);
    expect(bad.get("nonce")).toBe("");
  });

  it("goes back from /auth/callback only with a state this API signed for the admin page, even an expired one", async () => {
    over();
    const past = Math.floor(Date.now() / 1000) - 5;
    for (const exp of [past + 600, past]) {
      const state = await sign({ r: ADMIN, c: NONCE, exp }, KEY);
      const r = await call(`${API}/auth/callback?code=x&state=${encodeURIComponent(state)}`, { headers: ip });
      expect(r.headers.get("Retry-After")).toBe("60");
      const f = back(r)!;
      expect(f.get("signin-error")).toMatch(/Too many sign-in attempts/);
      expect(f.get("nonce")).toBe(NONCE);
      expect(f.has("session")).toBe(false);
    }
    // No state, one signed elsewhere, or one for another address: the JSON 429, never a redirect.
    for (const q of ["code=x", `code=x&state=${encodeURIComponent(await sign({ r: ADMIN, c: NONCE, exp: past + 600 }, "x".repeat(40)))}`, `code=x&state=${encodeURIComponent(await sign({ r: "https://evil.example/", c: NONCE, exp: past + 600 }, KEY))}`]) {
      const r = await call(`${API}/auth/callback?${q}`, { headers: ip });
      expect(r.status).toBe(429);
      expect(r.headers.get("Location")).toBeNull();
      expect(r.headers.get("Retry-After")).toBe("60");
    }
  });

  it("answers 429 for a login whose return address isn't the admin page's, and for anything that isn't a GET", async () => {
    over();
    for (const [method, url] of [
      ["GET", `${API}/auth/login?return=${encodeURIComponent("https://evil.example/")}&nonce=${NONCE}`],
      ["GET", `${API}/auth/login?nonce=${NONCE}`],
      ["POST", `${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=${NONCE}`],
      ["GET", `${API}/auth/other?return=${encodeURIComponent(ADMIN)}&nonce=${NONCE}`],
    ] as const) {
      const r = await call(url, { method, headers: ip });
      expect(r.status, `${method} ${url}`).toBe(429);
      expect(r.headers.get("Location")).toBeNull();
    }
  });
});
