/**
 * The admin API's rate limits (worker/src/ratelimit.ts): the buckets, the fixed one-minute window, the size bound of
 * the local map, and the Cloudflare limiter bindings. Setup: tests/worker-harness.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_KEYS, rateLimited, rateLimitSize } from "../worker/src/ratelimit.ts";
import { ADMIN, API, call, env, useAdminApi } from "./worker-harness.ts";

useAdminApi();

describe("admin API hardening", () => {
  it("answers 429 when one address asks too much, and counts sign-in apart", async () => {
    const ip = { "CF-Connecting-IP": "203.0.113.9" };
    for (let i = 0; i < 20; i++) expect((await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=${"n".repeat(24)}`, { headers: ip })).status).toBe(302);
    const r = await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=${"n".repeat(24)}`, { headers: ip });
    expect(r.status).toBe(429);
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
    expect((await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=${"n".repeat(24)}`, { headers: ip })).status).toBe(429);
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
    const r = await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=${"n".repeat(24)}`, { headers: ip });
    expect(r.status).toBe(429);
    expect(r.headers.get("Retry-After")).toBe("60");
    expect(await r.json()).toEqual({ message: "Too many requests. Wait a minute and try again." });
  });
});
