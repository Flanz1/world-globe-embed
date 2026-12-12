/**
 * Admin API sign-in (worker/src/auth.ts) and session tokens (worker/src/session.ts): where a session may be sent,
 * the GitHub round trip, remembered sessions and their renewal, forged or expired tokens, and every way a sign-in fails.
 * Setup: tests/worker-harness.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { GitHub } from "../src/admin/github.ts";
import { handle, returnAllowed } from "../worker/src/handler.ts";
import { sign, verify } from "../worker/src/crypto.ts";
import { mockFetch } from "../scripts/e2e/lib/mock-github.mjs";
import { ADMIN, ANN, API, KEY, OWNER, REPO, STRANGER, call, env, mock, session, useAdminApi } from "./worker-harness.ts";

useAdminApi();

describe("admin API sign-in", () => {
  it("only sends sessions back to the admin page", () => {
    expect(returnAllowed(ADMIN, env)).toBe(true);
    expect(returnAllowed(`${ADMIN}?x=1`, env)).toBe(true);
    expect(returnAllowed("https://flanz1.github.io/world-globe-embed/admin", env)).toBe(false);
    expect(returnAllowed("https://flanz1.github.io/other-site/admin/", env)).toBe(false);
    expect(returnAllowed("https://flanz1.github.io.evil.example/world-globe-embed/admin/", env)).toBe(false);
    expect(returnAllowed("https://evil.example/?https://flanz1.github.io/world-globe-embed/admin/", env)).toBe(false);
    expect(returnAllowed("https://user:pw@flanz1.github.io/world-globe-embed/admin/", env)).toBe(false);
    expect(returnAllowed("javascript:alert(1)", env)).toBe(false);
    // An ADMIN_URLS entry without trailing slash must not match sibling prefixes like /admin-evil.
    const noSlash = { ...env, ADMIN_URLS: "https://flanz1.github.io/world-globe-embed/admin" };
    expect(returnAllowed("https://flanz1.github.io/world-globe-embed/admin", noSlash)).toBe(true);
    expect(returnAllowed("https://flanz1.github.io/world-globe-embed/admin/index.html", noSlash)).toBe(true);
    expect(returnAllowed("https://flanz1.github.io/world-globe-embed/admin-evil", noSlash)).toBe(false);
    // Raw control characters (CRLF/tab) in return URLs are rejected.
    expect(returnAllowed(`${ADMIN}?x=1\r\nSet-Cookie: a=1`, env)).toBe(false);
    expect(returnAllowed(`${ADMIN}?x=1\t`, env)).toBe(false);
  });

  it("refuses CRLF in return URLs during login and callback without throwing 500", async () => {
    const NONCE = "n".repeat(24);
    const badLogin = await call(`${API}/auth/login?return=${encodeURIComponent(`${ADMIN}?x=1\r\nSet-Cookie: a=1`)}&nonce=${NONCE}`);
    expect(badLogin.status).toBe(400);
    const badState = await sign({ r: `${ADMIN}?x=1\r\nSet-Cookie: a=1`, c: NONCE, exp: Math.floor(Date.now() / 1000) + 600 }, KEY);
    const badCb = await call(`${API}/auth/callback?code=${mock.oauthCode("carto-ann")}&state=${encodeURIComponent(badState)}`);
    expect(badCb.status).toBe(400);
  });

  it("signs in through GitHub and hands the admin page a session for that account", async () => {
    const bad = await call(`${API}/auth/login?return=${encodeURIComponent("https://evil.example/")}`);
    expect(bad.status).toBe(400);
    const NONCE = "n".repeat(24);
    const start = await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=${NONCE}`);
    expect(start.status).toBe(302);
    const to = new URL(start.headers.get("Location")!);
    expect(to.origin + to.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(to.searchParams.get("client_id")).toBe("Iv1.client");
    expect(to.searchParams.get("redirect_uri")).toBe(`${API}/auth/callback`);
    const state = to.searchParams.get("state")!;

    // Change one character well inside the signature: every bit there counts (the last character carries spare bits,
    // and a signature may already end in what a fixed suffix would write), so this is always a different, bad token.
    const at = state.indexOf(".") + 10;
    const forgedState = state.slice(0, at) + (state[at] === "A" ? "B" : "A") + state.slice(at + 1);
    expect(forgedState).not.toBe(state);
    const forged = await call(`${API}/auth/callback?code=${mock.oauthCode("carto-ann")}&state=${encodeURIComponent(forgedState)}`);
    expect(forged.status).toBe(400);

    const back = await call(`${API}/auth/callback?code=${mock.oauthCode("carto-ann")}&state=${encodeURIComponent(state)}`);
    expect(back.status).toBe(302);
    const loc = back.headers.get("Location")!;
    expect(loc.startsWith(`${ADMIN}#session=`)).toBe(true);
    expect(loc.endsWith(`&nonce=${NONCE}`)).toBe(true);
    const token = loc.split("#session=")[1].split("&")[0];
    const s = await verify<{ id: number; login: string; exp: number }>(token, KEY);
    expect(s).toMatchObject(ANN);
    expect(s!.exp - Date.now() / 1000).toBeLessThanOrEqual(12 * 3600 + 5);

    const me = await new GitHub(token, REPO, API).whoAmI();
    expect(me).toEqual({ ...ANN, owner: false, permissions: ["regions"], prefs: null });
  });

  it("keeps a remembered sign-in for 30 days, renews it and tab-only sessions without storing anything", async () => {
    const NONCE = "r".repeat(24);
    const login = async (remember: boolean) => {
      const start = await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=${NONCE}${remember ? "&remember=1" : ""}`);
      const state = new URL(start.headers.get("Location")!).searchParams.get("state")!;
      const back = await call(`${API}/auth/callback?code=${mock.oauthCode("carto-ann")}&state=${encodeURIComponent(state)}`);
      return back.headers.get("Location")!.split("#session=")[1].split("&")[0];
    };
    const plain = await verify<{ m?: number; exp: number }>(await login(false), KEY);
    expect(plain!.m).toBeUndefined();
    expect(plain!.exp - Date.now() / 1000).toBeLessThanOrEqual(12 * 3600 + 5);

    const kept = await login(true);
    const k = await verify<{ m?: number; exp: number }>(kept, KEY);
    expect(k!.m).toBe(1);
    expect(k!.exp - Date.now() / 1000).toBeGreaterThan(29 * 86400);

    // Renewing a session that has 2 days left gives a fresh 30 days, for the same person.
    const old = await sign({ ...ANN, m: 1, exp: Math.floor(Date.now() / 1000) + 2 * 86400 }, KEY);
    const r = await call(`${API}/session/refresh`, { method: "POST", headers: { Authorization: `Bearer ${old}` } });
    expect(r.status).toBe(200);
    const fresh = ((await r.json()) as { session: string }).session;
    const f = await verify<{ id: number; login: string; m?: number; exp: number }>(fresh, KEY);
    expect(f).toMatchObject({ ...ANN, m: 1 });
    expect(f!.exp - Date.now() / 1000).toBeGreaterThan(29 * 86400);

    // A tab-only session with an hour left gets a fresh 12 hours and stays tab-only: exactly id, login and exp.
    const short = await session(ANN);
    const same = await call(`${API}/session/refresh`, { method: "POST", headers: { Authorization: `Bearer ${short}` } });
    expect(same.status).toBe(200);
    const renewed = (await same.json()) as { session: string; exp: number };
    expect(renewed.session).not.toBe(short);
    const p = await verify<{ id: number; login: string; m?: number; exp: number }>(renewed.session, KEY);
    expect(p).toEqual({ ...ANN, exp: renewed.exp });
    expect(renewed.exp - Date.now() / 1000).toBeGreaterThan(12 * 3600 - 5);
    expect(renewed.exp - Date.now() / 1000).toBeLessThanOrEqual(12 * 3600 + 5);
    // Nothing the caller sends can make it remembered or longer: only the signed token counts.
    const asked = await call(`${API}/session/refresh?remember=1`, { method: "POST", headers: { Authorization: `Bearer ${short}`, "Content-Type": "application/json" }, body: JSON.stringify({ m: 1, exp: 9e9 }) });
    const a = (await asked.json()) as { session: string; exp: number };
    expect(await verify<{ m?: number; exp: number }>(a.session, KEY)).toEqual({ ...ANN, exp: a.exp });
    expect(a.exp - Date.now() / 1000).toBeLessThanOrEqual(12 * 3600 + 5);

    // Expired or forged sessions of either kind can't be renewed.
    const past = Math.floor(Date.now() / 1000) - 5;
    for (const t of [
      await sign({ ...ANN, m: 1, exp: past }, KEY),
      await sign({ ...ANN, exp: past }, KEY),
      await sign({ ...ANN, m: 1, exp: 9e9 }, "x".repeat(40)),
      await sign({ ...ANN, exp: 9e9 }, "x".repeat(40)),
    ]) {
      expect((await call(`${API}/session/refresh`, { method: "POST", headers: { Authorization: `Bearer ${t}` } })).status).toBe(401);
    }
    // Someone removed from the list is still refused with a renewed session.
    expect((await call(`${API}/session`, { headers: { Authorization: `Bearer ${await sign({ ...STRANGER, m: 1, exp: 9e9 }, KEY)}` } })).status).toBe(403);
  });

  it("rejects forged, tampered and expired sessions", async () => {
    const good = await session(ANN);
    const [body] = good.split(".");
    const tampered = `${btoa(JSON.stringify({ ...ANN, id: OWNER.id, exp: 9e9 })).replace(/=+$/, "")}.${good.split(".")[1]}`;
    for (const t of [tampered, `${body}.AAAA`, await sign({ ...OWNER, exp: 9e9 }, "x".repeat(40)), await session(ANN, -1)]) {
      const r = await call(`${API}/session`, { headers: { Authorization: `Bearer ${t}` } });
      expect(r.status).toBe(401);
    }
  });
});

describe("admin API sign-in failures", () => {
  const NONCE = "f".repeat(24);
  const startState = async () => {
    const start = await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=${NONCE}`);
    return new URL(start.headers.get("Location")!).searchParams.get("state")!;
  };
  /** The fragment the callback sends the admin page back with, or null when it didn't redirect there. */
  const fragment = (r: Response): URLSearchParams | null => {
    const loc = r.headers.get("Location");
    if (r.status !== 302 || !loc?.startsWith(`${ADMIN}#`)) return null;
    return new URLSearchParams(loc.slice(ADMIN.length + 1));
  };
  const callback = (state: string, code?: string, extra = "", upstream = mockFetch(mock)) =>
    handle(new Request(`${API}/auth/callback?state=${encodeURIComponent(state)}${code === undefined ? "" : `&code=${encodeURIComponent(code)}`}${extra}`), env, upstream);

  it("a cancelled sign-in (GitHub sends error=access_denied, no code) goes back with an error and no session", async () => {
    const r = await callback(await startState(), undefined, "&error=access_denied&error_description=denied");
    const f = fragment(r)!;
    expect(f.get("signin-error")).toMatch(/cancelled/);
    expect(f.get("nonce")).toBe(NONCE);
    expect(f.has("session")).toBe(false);
  });

  it("a code GitHub doesn't accept, or one used twice, signs nobody in", async () => {
    const state = await startState();
    const bad = fragment(await callback(state, "made-up-code"))!;
    expect(bad.get("signin-error")).toMatch(/didn't confirm/);
    expect(bad.has("session")).toBe(false);
    const code = mock.oauthCode("carto-ann");
    expect(fragment(await callback(state, code))!.has("session")).toBe(true);
    const again = fragment(await callback(state, code))!;
    expect(again.has("session")).toBe(false);
    expect(again.get("signin-error")).toMatch(/didn't confirm/);
  });

  it("GitHub failing to exchange the code, or to say who signed in, signs nobody in", async () => {
    const base = mockFetch(mock);
    const failing = (match: string, res: () => Response) => async (url: string, init?: RequestInit) => (url.includes(match) ? res() : base(url, init));
    for (const up of [
      failing("/login/oauth/access_token", () => new Response("down", { status: 502 })),
      failing("/login/oauth/access_token", () => new Response("not json", { status: 200 })),
    ]) {
      const f = fragment(await callback(await startState(), mock.oauthCode("carto-ann"), "", up))!;
      expect(f.get("signin-error")).toMatch(/didn't confirm/);
      expect(f.has("session")).toBe(false);
    }
    for (const up of [
      failing("api.github.com/user", () => new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 })),
      failing("api.github.com/user", () => new Response(JSON.stringify({ id: "5002", login: "carto-ann" }), { status: 200 })),
      failing("api.github.com/user", () => new Response(JSON.stringify({ id: 5002 }), { status: 200 })),
    ]) {
      const f = fragment(await callback(await startState(), mock.oauthCode("carto-ann"), "", up))!;
      expect(f.get("signin-error")).toMatch(/Couldn't read your GitHub account/);
      expect(f.has("session")).toBe(false);
    }
  });

  it("asks GitHub who signed in with the same headers as every other API call (ghHeaders)", async () => {
    const base = mockFetch(mock);
    const seen: Record<string, string>[] = [];
    const recording = async (url: string, init?: RequestInit) => {
      if (url === "https://api.github.com/user") seen.push(Object.fromEntries(new Headers(init?.headers).entries()));
      return base(url, init);
    };
    expect(fragment(await callback(await startState(), mock.oauthCode("carto-ann"), "", recording))!.has("session")).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "world-globe-admin" });
    expect(seen[0].authorization).toMatch(/^Bearer \S+$/);
  });

  it("an expired state this API signed goes back to the admin page with an error, before anything reaches GitHub", async () => {
    let calls = 0;
    const base = mockFetch(mock);
    const counting = async (url: string, init?: RequestInit) => (calls++, base(url, init));
    const expired = await sign({ r: ADMIN, c: NONCE, exp: Math.floor(Date.now() / 1000) - 5 }, KEY);
    const f = fragment(await callback(expired, mock.oauthCode("carto-ann"), "", counting))!;
    expect(f.get("signin-error")).toMatch(/took too long/);
    expect(f.get("nonce")).toBe(NONCE);
    expect(f.has("session")).toBe(false);
    expect(calls).toBe(0);
  });

  it("a missing state, one signed elsewhere, or one for another address is refused with a 400 and never redirected", async () => {
    let calls = 0;
    const base = mockFetch(mock);
    const counting = async (url: string, init?: RequestInit) => (calls++, base(url, init));
    const past = Math.floor(Date.now() / 1000) - 5;
    expect((await handle(new Request(`${API}/auth/callback?code=${mock.oauthCode("carto-ann")}`), env, counting)).status).toBe(400);
    for (const state of [
      await sign({ r: ADMIN, c: NONCE, exp: past }, "x".repeat(40)),
      await sign({ r: "https://evil.example/", c: NONCE, exp: past }, KEY),
      await sign({ r: "https://evil.example/", c: NONCE, exp: past + 600 }, KEY),
    ]) {
      const r = await callback(state, mock.oauthCode("carto-ann"), "", counting);
      expect(r.status).toBe(400);
      expect(r.headers.get("Location")).toBeNull();
    }
    expect(calls).toBe(0);
  });

  it("a login with a missing or bad tab value goes back to the admin page with an error, not to GitHub", async () => {
    for (const q of ["", "&nonce=", "&nonce=short", `&nonce=${"n".repeat(65)}`, `&nonce=${"n".repeat(23)}!`]) {
      const r = await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}${q}`);
      const f = fragment(r)!;
      expect(f.get("signin-error"), q).toMatch(/didn't start on the admin page/);
      // The bad value isn't echoed back, so the page ignores the error and stays on its sign-in screen.
      expect(f.get("nonce")).toBe("");
      expect(r.headers.get("Cache-Control")).toBe("no-store");
      expect(r.headers.get("Referrer-Policy")).toBe("no-referrer");
    }
  });

  it("answers every plain-text refusal with no-store and nosniff", async () => {
    const past = Math.floor(Date.now() / 1000) - 5;
    for (const r of [
      await call(`${API}/auth/login?return=${encodeURIComponent("https://evil.example/")}&nonce=${NONCE}`),
      await callback(await sign({ r: "https://evil.example/", c: NONCE, exp: past + 600 }, KEY), "x"),
      await call(`${API}/`),
    ]) {
      expect(r.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
      expect(r.headers.get("Cache-Control")).toBe("no-store");
      expect(r.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(await r.text()).toMatch(/admin page/);
    }
  });

  describe("GitHub unreachable", () => {
    const SECRET = "gho_0123456789abcdefSECRET";
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    });

    it("goes back to the admin page with an error (not a 500) and logs only the error's name", async () => {
      vi.stubEnv("ADMIN_API_DEBUG", "");
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const base = mockFetch(mock);
      for (const match of ["/login/oauth/access_token", "api.github.com/user"]) {
        const throwing = async (url: string, init?: RequestInit) => {
          if (url.includes(match)) throw new TypeError(`fetch failed for ${url}?token=${SECRET}`);
          return base(url, init);
        };
        const f = fragment(await callback(await startState(), mock.oauthCode("carto-ann"), "", throwing))!;
        expect(f.get("signin-error")).toMatch(/Couldn't reach GitHub/);
        expect(f.get("nonce")).toBe(NONCE);
        expect(f.has("session")).toBe(false);
      }
      expect(logged.mock.calls).toEqual([
        ["admin API: sign-in couldn't reach GitHub:", "TypeError"],
        ["admin API: sign-in couldn't reach GitHub:", "TypeError"],
      ]);
      expect(JSON.stringify(logged.mock.calls)).not.toContain(SECRET);
    });
  });
});
