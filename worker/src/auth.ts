/** Sign-in with GitHub (the App's user authorization) and session renewal. Diagram: docs/architecture/06-sign-in.md. */
import { nonce, sign, verify } from "./crypto.ts";
import { API, WEB } from "./github.ts";
import { json, readJson, returnAllowed } from "./http.ts";
import { session } from "./session.ts";
import type { Env, Session, Upstream } from "./types.ts";

const SESSION_HOURS = 12;
/** "Keep me signed in": a longer session that the admin page renews as it is used (POST /session/refresh), so people who keep coming back never get signed out. */
const REMEMBER_DAYS = 30;
const sessionSeconds = (remember: boolean) => (remember ? REMEMBER_DAYS * 86400 : SESSION_HOURS * 3600);

export async function authLogin(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const ret = url.searchParams.get("return") ?? "";
  if (!returnAllowed(ret, env)) return new Response("This sign-in link doesn't come from the admin page.", { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const normalizedRet = new URL(ret).href;
  // The admin page keeps a random value for this tab and gets it back with the session, so a session link from somewhere else is refused.
  const tab = url.searchParams.get("nonce") ?? "";
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(tab)) return new Response("This sign-in link doesn't come from the admin page.", { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const state = await sign({ r: normalizedRet, n: nonce(), c: tab, ...(url.searchParams.get("remember") === "1" ? { m: 1 } : {}), exp: Math.floor(Date.now() / 1000) + 600 }, env.SESSION_KEY);
  const to = new URL(`${WEB}/login/oauth/authorize`);
  to.searchParams.set("client_id", env.APP_CLIENT_ID);
  to.searchParams.set("redirect_uri", new URL("/auth/callback", url).href);
  to.searchParams.set("state", state);
  to.searchParams.set("allow_signup", "false");
  return new Response(null, { status: 302, headers: { Location: to.href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}

export async function authCallback(req: Request, env: Env, up: Upstream): Promise<Response> {
  const url = new URL(req.url);
  const st = await verify<{ r: string; c?: string; m?: 1; exp: number }>(url.searchParams.get("state") ?? "", env.SESSION_KEY);
  if (!st || typeof st.r !== "string" || !returnAllowed(st.r, env)) return new Response("This sign-in link has expired. Go back to the admin page and sign in again.", { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const retUrl = new URL(st.r);
  retUrl.hash = "";
  const back = (fragment: string) => new Response(null, { status: 302, headers: { Location: `${retUrl.href}#${fragment}&nonce=${encodeURIComponent(st.c ?? "")}`, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
  const code = url.searchParams.get("code");
  if (!code) return back(`signin-error=${encodeURIComponent("GitHub sign-in was cancelled.")}`);
  const tok = await up(`${WEB}/login/oauth/access_token`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "world-globe-admin" },
    body: JSON.stringify({ client_id: env.APP_CLIENT_ID, client_secret: env.APP_CLIENT_SECRET, code, redirect_uri: new URL("/auth/callback", url).href }),
  });
  const t = await readJson<{ access_token?: string }>(tok);
  if (!tok.ok || !t.access_token) return back(`signin-error=${encodeURIComponent("GitHub didn't confirm the sign-in. Try again.")}`);
  const me = await up(`${API}/user`, { headers: { Authorization: `Bearer ${t.access_token}`, Accept: "application/vnd.github+json", "User-Agent": "world-globe-admin" } });
  const u = await readJson<{ id?: number; login?: string }>(me);
  if (!me.ok || !Number.isSafeInteger(u.id) || typeof u.login !== "string") return back(`signin-error=${encodeURIComponent("Couldn't read your GitHub account. Try again.")}`);
  // The user's GitHub token isn't kept: the API only needed to learn who they are.
  const s: Session = { id: u.id!, login: u.login, ...(st.m ? { m: 1 as const } : {}), exp: Math.floor(Date.now() / 1000) + sessionSeconds(!!st.m) };
  return back(`session=${await sign(s, env.SESSION_KEY)}`);
}

/**
 * Renews a "Keep me signed in" session for another 30 days. It is stateless (nothing stored, so no KV use) and only
 * works while the old session is still valid; sessions without the tick are returned unchanged and never grow.
 * Access is still checked on every real request, so someone removed from the list loses access at once.
 */
export async function refreshSession(req: Request, env: Env): Promise<Response> {
  const s = await session(req, env);
  if (!s.m) return json(200, { session: req.headers.get("Authorization")!.slice(7), exp: s.exp });
  const exp = Math.floor(Date.now() / 1000) + sessionSeconds(true);
  return json(200, { session: await sign({ id: s.id, login: s.login, m: 1, exp }, env.SESSION_KEY), exp });
}
