/**
 * The admin API: a Cloudflare Worker that is the only thing allowed to write to the repository.
 *
 * - People sign in with GitHub (the GitHub App's user authorization). The API learns their account id
 *   and login, then hands the admin page a short-lived session token, signed with SESSION_KEY.
 * - The admin page talks to /gh/..., a small allow-listed copy of the GitHub REST API it already used.
 *   Reads and the creation of blobs, trees and commits are passed on with the App's own token; nothing
 *   reaches a branch until the admin page moves the branch (PATCH /gh/repos/<repo>/git/refs/heads/<branch>).
 * - That last step is where permissions are enforced: the API diffs the new commit against the branch
 *   head and checks every changed file against content/access.json (src/shared/access.ts), and against
 *   the JSON schemas for regions and access.json. Only then does it move the branch.
 *
 * `handle` takes the upstream fetch as an argument so tests can point it at an in-memory GitHub.
 *
 * This file is the router. The routes live in: auth.ts (sign-in), account.ts (session info, theme, users), save-log.ts
 * (/history), collab.ts (live editing, proposals, comments), gh-proxy.ts (/gh/..., with review.ts for the branch move).
 * Shared pieces: types.ts, http.ts, github.ts (the App), session.ts (who is calling). Diagram: docs/architecture/.
 */
import { dismissWaiting, lookupUser, savePrefs, sessionInfo, waitingList } from "./account.ts";
import { authCallback, authLogin, refreshSession } from "./auth.ts";
import { commentRoutes, editingLive, suggestions } from "./collab.ts";
import { proxy } from "./gh-proxy.ts";
import { corsHeaders, decodeParam, json } from "./http.ts";
import { rateLimited } from "./ratelimit.ts";
import { history } from "./save-log.ts";
import { HttpError, type Env, type Upstream } from "./types.ts";

// What tests, scripts/e2e/admin-api.mjs and index.ts import from here.
export type { Env, KV, Session, Upstream } from "./types.ts";
export { returnAllowed } from "./http.ts";
export { resetCaches } from "./session.ts";
export { commentsKV } from "./collab.ts";
export { diffTrees, reviewCommit } from "./review.ts";
export type { Editing } from "./presence.ts";

/** The fixed start of the log line for an unexpected error (followed by the error's name only). */
const UNEXPECTED_LOG = "admin API: unexpected error:";

/* ── Entry ── */

export async function handle(req: Request, env: Env, up: Upstream): Promise<Response> {
  const cors = corsHeaders(req, env);
  const withCors = (r: Response) => {
    const out = new Response(r.body, r);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    return out;
  };
  if (req.method === "OPTIONS")
    return new Response(null, {
      status: 204,
      headers: { ...cors, "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE", "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, X-GitHub-Api-Version", "Access-Control-Max-Age": "600" },
    });
  const url = new URL(req.url);
  const p = url.pathname;
  if (await rateLimited(req.headers.get("CF-Connecting-IP"), p, env.RATE_LIMITER, env.AUTH_RATE_LIMITER))
    return withCors(json(429, { message: "Too many requests. Wait a minute and try again." }, { "Retry-After": "60" }));
  try {
    if (!env.SESSION_KEY || env.SESSION_KEY.length < 32) throw new HttpError(500, "The admin API isn't set up yet (SESSION_KEY is missing or too short).");
    if (req.method === "GET" && p === "/auth/login") return await authLogin(req, env);
    if (req.method === "GET" && p === "/auth/callback") return await authCallback(req, env, up);
    let m: RegExpExecArray | null;
    if (req.method === "GET" && p === "/session") return withCors(await sessionInfo(req, env, up));
    if (req.method === "POST" && p === "/session/refresh") return withCors(await refreshSession(req, env));
    if (req.method === "GET" && (m = /^\/users\/([^/]+)$/.exec(p))) return withCors(await lookupUser(req, env, up, decodeParam(m[1])));
    if (req.method === "PUT" && p === "/prefs") return withCors(await savePrefs(req, env, up));
    if (req.method === "GET" && p === "/history") return withCors(await history(req, env, up, url));
    if (req.method === "GET" && p === "/waiting") return withCors(await waitingList(req, env, up));
    if (req.method === "DELETE" && (m = /^\/waiting\/([^/]+)$/.exec(p))) return withCors(await dismissWaiting(req, env, up, decodeParam(m[1])));
    // Not wrapped in withCors: copying the response would lose its WebSocket.
    if (req.method === "GET" && p === "/editing/live") return await editingLive(req, env, up);
    if (p === "/proposals" || p.startsWith("/proposals/")) return withCors(await suggestions(req, env, up, p));
    if (p === "/comments" || p.startsWith("/comments/")) return withCors(await commentRoutes(req, env, up, p));
    if (p.startsWith("/gh/")) return withCors(await proxy(req, env, up, p.slice(3), url));
    if (p === "/") return new Response("World globe admin API. Sign in from the admin page.", { headers: { "Content-Type": "text/plain; charset=utf-8" } });
    throw new HttpError(404, "Not found.");
  } catch (e) {
    if (e instanceof HttpError) return withCors(json(e.status, { message: e.message, ...e.extra }));
    // Always leave a trace in the Worker's logs, but only the error's name: its message, the request and its body can
    // hold a token or someone's content. ADMIN_API_DEBUG (local runs only) prints the whole error.
    console.error(UNEXPECTED_LOG, e instanceof Error ? e.name : typeof e);
    if (globalThis.process?.env?.ADMIN_API_DEBUG) console.error(e);
    return withCors(json(500, { message: "The admin API hit an unexpected error." }));
  }
}
