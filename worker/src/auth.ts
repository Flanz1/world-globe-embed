/** Sign-in with GitHub (the App's user authorization) and session renewal. Diagram: docs/architecture/06-sign-in.md. */
import { nonce, sign, verify } from "./crypto.ts";
import { AGENT, API, WEB, ghHeaders } from "./github.ts";
import { json, logError, readJson, returnAllowed, text } from "./http.ts";
import { requireSession } from "./session.ts";
import type { Env, Session, Upstream } from "./types.ts";

const SESSION_HOURS = 12;
/** "Keep me signed in": a longer session that the admin page renews as it is used (POST /session/refresh), so people who keep coming back never get signed out. */
const REMEMBER_DAYS = 30;
const sessionSeconds = (remember: boolean) => (remember ? REMEMBER_DAYS * 86400 : SESSION_HOURS * 3600);

/* ── Sign-in ── */

const TAB = /^[A-Za-z0-9_-]{16,64}$/;

/** What the sign-in state token carries: the return address, a random value, the tab's value and the remember tick. */
type State = { r: string; n?: string; c?: string; m?: 1; exp: number };

/**
 * Back to the admin page at `ret` (an address returnAllowed passed) with `#<fragment>&nonce=<tab value>`. The page only
 * takes a fragment that carries its own tab value, so with `tab` empty it ignores it. The same as fantasy-timeline's
 * backTo (worker/src/auth.ts).
 */
function backTo(ret: string, fragment: string, tab: string, headers: Record<string, string> = {}): Response {
  const u = new URL(ret);
  u.hash = "";
  return new Response(null, { status: 302, headers: { Location: `${u.href}#${fragment}&nonce=${encodeURIComponent(tab)}`, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", ...headers } });
}

const failed = (reason: string) => `signin-error=${encodeURIComponent(reason)}`;

/**
 * A state token this API signed, even one past its time, so a sign-in that took too long can still go back to the
 * admin page. Null when it wasn't signed here or names an address that isn't the admin page's. As fantasy-timeline's
 * signedState (worker/src/auth.ts).
 */
async function signedState(raw: string, env: Env): Promise<State | null> {
  if (!env.SESSION_KEY || env.SESSION_KEY.length < 32) return null;
  const st = await verify<State>(raw, env.SESSION_KEY, 0);
  return st && typeof st.r === "string" && returnAllowed(st.r, env) ? st : null;
}

/**
 * The answer to a sign-in request over the rate limit. Sign-in pages are full-page visits, so when the admin page's
 * address can be told safely (the login's `return`, or the callback's signed state) the person goes back to it with
 * `#signin-error=`; otherwise null, and the caller answers 429 as for any other route. As fantasy-timeline's
 * authRateLimited (worker/src/auth.ts).
 */
export async function authRateLimited(req: Request, env: Env): Promise<Response | null> {
  if (req.method !== "GET") return null;
  const url = new URL(req.url);
  const reason = failed("Too many sign-in attempts. Wait a minute and try again.");
  const wait = { "Retry-After": "60" };
  if (url.pathname === "/auth/login") {
    const ret = url.searchParams.get("return") ?? "";
    if (!returnAllowed(ret, env)) return null;
    const tab = url.searchParams.get("nonce") ?? "";
    return backTo(ret, reason, TAB.test(tab) ? tab : "", wait);
  }
  if (url.pathname === "/auth/callback") {
    const st = await signedState(url.searchParams.get("state") ?? "", env);
    return st ? backTo(st.r, reason, st.c ?? "", wait) : null;
  }
  return null;
}

export async function authLogin(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const ret = url.searchParams.get("return") ?? "";
  if (!returnAllowed(ret, env)) return text(400, "This sign-in link doesn't come from the admin page.");
  const normalizedRet = new URL(ret).href;
  // The admin page keeps a random value for this tab and gets it back with the session, so a session link from somewhere else is refused.
  // Without a good one the page can't recognise the error either (it ignores it), but it lands back on the sign-in screen.
  const tab = url.searchParams.get("nonce") ?? "";
  if (!TAB.test(tab)) return backTo(normalizedRet, failed("This sign-in didn't start on the admin page. Sign in again."), "");
  const state = await sign({ r: normalizedRet, n: nonce(), c: tab, ...(url.searchParams.get("remember") === "1" ? { m: 1 } : {}), exp: Math.floor(Date.now() / 1000) + 600 }, env.SESSION_KEY);
  const to = new URL(`${WEB}/login/oauth/authorize`);
  to.searchParams.set("client_id", env.APP_CLIENT_ID);
  to.searchParams.set("redirect_uri", new URL("/auth/callback", url).href);
  to.searchParams.set("state", state);
  to.searchParams.set("allow_signup", "false");
  return new Response(null, { status: 302, headers: { Location: to.href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}

// Copied as authCallback in fantasy-timeline worker/src/auth.ts (https://github.com/Flanz1/fantasy-timeline/blob/master/worker/src/auth.ts), kept by hand; last compared at 9c9eafa.
// Intended differences: the User-Agent (AGENT) and the copy text ("the admin page" / "the timeline"). The helpers it
// calls are kept in step too (text(), backTo(), signedState(), and logError(), which logs the error's name only in both
// since fantasy-timeline#50, the whole error only with ADMIN_API_DEBUG / TIMELINE_API_DEBUG in local runs).
export async function authCallback(req: Request, env: Env, up: Upstream): Promise<Response> {
  const url = new URL(req.url);
  const raw = url.searchParams.get("state") ?? "";
  const st = await verify<State>(raw, env.SESSION_KEY);
  if (!st || typeof st.r !== "string" || !returnAllowed(st.r, env)) {
    const old = await signedState(raw, env);
    if (old) return backTo(old.r, failed("The sign-in took too long. Sign in again."), old.c ?? "");
    return text(400, "This sign-in link has expired. Go back to the admin page and sign in again.");
  }
  const back = (fragment: string) => backTo(st.r, fragment, st.c ?? "");
  const code = url.searchParams.get("code");
  if (!code) return back(failed("GitHub sign-in was cancelled."));
  let u: { id?: number; login?: string };
  try {
    const tok = await up(`${WEB}/login/oauth/access_token`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": AGENT },
      body: JSON.stringify({ client_id: env.APP_CLIENT_ID, client_secret: env.APP_CLIENT_SECRET, code, redirect_uri: new URL("/auth/callback", url).href }),
    });
    const t = await readJson<{ access_token?: string }>(tok);
    if (!tok.ok || !t.access_token) return back(failed("GitHub didn't confirm the sign-in. Try again."));
    const me = await up(`${API}/user`, { headers: ghHeaders(t.access_token) });
    u = await readJson<{ id?: number; login?: string }>(me);
    if (!me.ok || !Number.isSafeInteger(u.id) || typeof u.login !== "string") return back(failed("Couldn't read your GitHub account. Try again."));
  } catch (e) {
    logError("sign-in couldn't reach GitHub", e);
    return back(failed("Couldn't reach GitHub to finish the sign-in. Try again."));
  }
  // The person's GitHub token isn't kept: the API only needed to learn who they are.
  const s: Session = { id: u.id!, login: u.login!, ...(st.m ? { m: 1 as const } : {}), exp: Math.floor(Date.now() / 1000) + sessionSeconds(!!st.m) };
  return back(`session=${await sign(s, env.SESSION_KEY)}`);
}

// Copied as refreshSession in fantasy-timeline worker/src/auth.ts (https://github.com/Flanz1/fantasy-timeline/blob/master/worker/src/auth.ts), kept by hand; last compared at 9c9eafa.
// Intended differences: the doc comment's wording ("so no KV use").
/**
 * Renews a session from now: a "Keep me signed in" one for another 30 days, a tab-only one for another 12 hours (and
 * it stays tab-only). It is stateless (nothing stored, so no KV use) and only works while the old session is still
 * valid, so a session left unused for its whole length ends. Access is still checked on every real request, so someone
 * removed from the list loses access at once.
 */
export async function refreshSession(req: Request, env: Env): Promise<Response> {
  const s = await requireSession(req, env);
  const remember = !!s.m;
  const exp = Math.floor(Date.now() / 1000) + sessionSeconds(remember);
  return json(200, { session: await sign({ id: s.id, login: s.login, ...(remember ? { m: 1 as const } : {}), exp }, env.SESSION_KEY), exp });
}
