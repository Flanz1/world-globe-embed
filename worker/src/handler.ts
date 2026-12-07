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
 */
import { diffCategories, MAX_MOVED_PER_COMMIT, regionsPerCommit, type CategoriesFile } from "../../src/shared/categories.ts";
import { ACCESS_PATH, PERMISSIONS, checkChange, checkIdChange, pathKind, permissionsOf, regionOwner, type AccessFile, type Actor, type FileDiff, type PathKind, type Permission } from "../../src/shared/access.ts";
import { HISTORY_MAX_LIMIT, HISTORY_MAX_WITH_FILES, withPageTrailer, withoutPageTrailer, type HistoryEntry, type HistoryPage } from "../../src/shared/history.ts";
import { checkGeometry } from "../../src/shared/geo.ts";
import { checkPin, type PinFeature } from "../../src/shared/pins.ts";
import { checkLegend, checkParts, type RegionFeature } from "../../src/shared/region.ts";
import { checkRoute, type RouteFeature } from "../../src/shared/routes.ts";
import { checkDates, checkTimeline, type SlotTimeline } from "../../src/shared/timeline.ts";
import { appJwt, nonce, sign, verify } from "./crypto.ts";
import { validateAccess, validateCategories, validateMap, validatePin, validatePrefs, validateRegion, validateRoute, validateSlots, type ValidateFn } from "./generated/validators.js";
import { rateLimited, type RateLimiter } from "./ratelimit.ts";
import * as comments from "./comments.ts";
import * as proposals from "./proposals.ts";

export interface KV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number; metadata?: unknown }): Promise<void>;
  delete(key: string): Promise<void>;
  list(opts?: { prefix?: string; limit?: number; cursor?: string }): Promise<{ keys: { name: string; metadata?: unknown }[]; list_complete?: boolean; cursor?: string }>;
}

export interface Env {
  /** owner/name of the content repository. */
  REPO: string;
  /** Branch the admin page writes to (normally the default branch). */
  BRANCH?: string;
  /** GitHub account id of the repository owner: always has every permission. */
  OWNER_ID: string;
  /** Comma-separated URL prefixes the sign-in may return to (the admin page's address, e.g. https://flanz1.github.io/world-globe-embed/admin/). */
  ADMIN_URLS: string;
  APP_ID: string;
  APP_PRIVATE_KEY: string;
  APP_CLIENT_ID: string;
  APP_CLIENT_SECRET: string;
  /** Random secret (32+ characters) that signs sessions. Changing it signs everyone out. */
  SESSION_KEY: string;
  /** People who signed in but aren't on the list yet, shown in the Users tab. Optional. */
  WAITING?: KV;
  /** Cloudflare rate-limiting binding (wrangler.toml). Optional: each Worker instance also counts on its own. */
  RATE_LIMITER?: RateLimiter;
  /** The stricter binding for the sign-in endpoints (/auth/*). Optional: without it they count against RATE_LIMITER. */
  AUTH_RATE_LIMITER?: RateLimiter;
  /** Where each account's colour theme is kept. Optional; the waiting list's namespace is used when it isn't bound. */
  PREFS?: KV;
  /** Where suggested changes are kept (src/proposals.ts). Optional; the waiting list's namespace is used when it isn't bound. */
  PROPOSALS?: proposals.ProposalKV;
  /** Where reviewer comments are kept (src/comments.ts). Optional; falls back to the proposals store, then the waiting list's. */
  COMMENTS?: comments.CommentKV;
  /** The EditingRoom Durable Object (index.ts, presence.ts). Optional: without it there are no "X is editing" notices. */
  EDITING_ROOM?: { idFromName(name: string): unknown; get(id: unknown): { fetch(req: Request): Promise<Response> } };
}

export type Upstream = (url: string, init?: RequestInit) => Promise<Response>;

const API = "https://api.github.com";
const WEB = "https://github.com";
const SESSION_HOURS = 12;
/** "Keep me signed in": a longer session that the admin page renews as it is used (POST /session/refresh), so people who keep coming back never get signed out. */
const REMEMBER_DAYS = 30;
const sessionSeconds = (remember: boolean) => (remember ? REMEMBER_DAYS * 86400 : SESSION_HOURS * 3600);
/** A part of a big map upload is 8 MB, ~11 MB as base64 JSON. */
const MAX_BLOB_REQUEST = 16 * 1024 * 1024;
const MAX_CHANGED_FILES = 400;
/** Region and access files whose text a single commit may make the API read (each is a subrequest). */
const MAX_READ_FILES = MAX_MOVED_PER_COMMIT;
const WAITING_DAYS = 30;
/** How long a live-editing socket stays open before it must reconnect, so access is checked again (the admin page reconnects on its own). */
const LIVE_AUTH_SECONDS = 15 * 60;

export interface Prefs {
  seed: string;
  mode: "light" | "dark" | "system";
}

export interface Session {
  id: number;
  login: string;
  exp: number;
  /** 1 when the person ticked "Keep me signed in". */
  m?: 1;
}

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/* ── Small caches (per Worker instance) ── */

let installToken: { key: string; token: string; until: number } | null = null;
let accessCache: { key: string; at: number; access: AccessFile | null } | null = null;
/** Forget cached tokens and access lists (tests). */
export function resetCaches(): void {
  installToken = null;
  accessCache = null;
}

/* ── Helpers ── */

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers } });

const allowedUrls = (env: Env) =>
  env.ADMIN_URLS.split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** Whether the sign-in may send its session to `url`: only the admin page itself, never anywhere else. */
export function returnAllowed(url: string, env: Env): boolean {
  for (let i = 0; i < url.length; i++) {
    const c = url.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return false;
  }
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.origin === "null" || u.username || u.password) return false;
  const clean = `${u.origin}${u.pathname}`;
  return allowedUrls(env).some((p) => {
    try {
      const a = new URL(p);
      const base = `${a.origin}${a.pathname}`;
      return u.origin === a.origin && (clean === base || clean.startsWith(base.endsWith("/") ? base : `${base}/`));
    } catch {
      return false;
    }
  });
}

function corsHeaders(req: Request, env: Env): Record<string, string> {
  const origin = req.headers.get("Origin");
  if (!origin) return {};
  const ok = allowedUrls(env).some((p) => {
    try {
      return new URL(p).origin === origin;
    } catch {
      return false;
    }
  });
  return ok ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : { Vary: "Origin" };
}

const ownerId = (env: Env) => Number(env.OWNER_ID);
const repoPath = (env: Env) => `/repos/${env.REPO}`;
const branchOf = (env: Env) => env.BRANCH || "main";

async function readJson<T>(r: Response | Request): Promise<T> {
  try {
    return (await r.json()) as T;
  } catch {
    return {} as T;
  }
}

/** The largest JSON body most routes take (a comment, a decline reason, the theme, a branch move): far over what the admin page sends. */
const MAX_SMALL_BODY = 64 * 1024;
/** POST /git/trees: up to MAX_CHANGED_FILES entries of a path and a hash each. */
const MAX_TREE_BODY = 1024 * 1024;
/** POST /git/commits: the message is cut to 1,900 characters, but the page may send a longer one. */
const MAX_COMMIT_BODY = 256 * 1024;

/**
 * The request body as UTF-8 text, refused with 413 once it is over `maxBytes`: by its Content-Length header first, then
 * while it streams in, so a body that lies about (or leaves out) its length is never held in memory whole.
 */
async function readBodyText(req: Request, maxBytes: number, tooBig: string): Promise<string> {
  if (Number(req.headers.get("Content-Length") ?? NaN) > maxBytes) throw new HttpError(413, tooBig);
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new HttpError(413, tooBig);
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    buf.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(buf);
}

/** A JSON body of at most `maxBytes` (413 over it); anything that isn't a JSON object reads as {}. */
async function readObject(r: Request, maxBytes = MAX_SMALL_BODY): Promise<Record<string, unknown>> {
  const text = await readBodyText(r, maxBytes, "That request is too big.");
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * The request body as text, refused with 413 when it is over `max`: by its Content-Length header and streamed size first, then by
 * `measure`d size (callers differ: the suggestion limit counts UTF-8 bytes, the upload limit UTF-16 code units; uploads are base64,
 * so their bytes and code units are the same count).
 */
async function readCapped(req: Request, max: number, tooBig: string, measure: (text: string) => number): Promise<{ text: string; size: number }> {
  const text = await readBodyText(req, max, tooBig);
  const size = measure(text);
  if (size > max) throw new HttpError(413, tooBig);
  return { text, size };
}

function decodeParam(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    throw new HttpError(400, "Bad URL.");
  }
}

/** An installation token for the App, limited to this repository (contents write, actions read). */
async function appToken(env: Env, up: Upstream): Promise<string> {
  const key = `${env.APP_ID}:${env.REPO}`;
  if (installToken && installToken.key === key && installToken.until > Date.now()) return installToken.token;
  const jwt = await appJwt(env.APP_ID, env.APP_PRIVATE_KEY);
  const h = { Authorization: `Bearer ${jwt}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "world-globe-admin" };
  const inst = await up(`${API}${repoPath(env)}/installation`, { headers: h });
  if (!inst.ok) throw new HttpError(502, `The admin API's GitHub App isn't installed on ${env.REPO} (GitHub said ${inst.status}).`);
  const { id } = await readJson<{ id: number }>(inst);
  const r = await up(`${API}/app/installations/${id}/access_tokens`, {
    method: "POST",
    headers: { ...h, "Content-Type": "application/json" },
    body: JSON.stringify({ repositories: [env.REPO.split("/")[1]], permissions: { contents: "write", actions: "read", metadata: "read" } }),
  });
  if (!r.ok) throw new HttpError(502, `GitHub refused the admin API a token (${r.status}).`);
  const t = await readJson<{ token: string; expires_at: string }>(r);
  // Renew five minutes early.
  installToken = { key, token: t.token, until: Date.parse(t.expires_at) - 5 * 60_000 };
  return t.token;
}

/** Calls the GitHub API as the App. */
async function gh(env: Env, up: Upstream, path: string, init: RequestInit = {}): Promise<Response> {
  const token = await appToken(env, up);
  return up(`${API}${path}`, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "world-globe-admin",
      Authorization: `Bearer ${token}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
  });
}

async function ghJson<T>(env: Env, up: Upstream, path: string, init: RequestInit = {}): Promise<T> {
  const r = await gh(env, up, path, init);
  if (!r.ok) {
    const b = await readJson<{ message?: string }>(r);
    throw new HttpError(r.status, b.message ?? `GitHub answered ${r.status}.`);
  }
  return readJson<T>(r);
}

const utf8 = (b64: string) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, "")), (c) => c.charCodeAt(0)));

async function blobText(env: Env, up: Upstream, sha: string): Promise<string> {
  const b = await ghJson<{ content: string; encoding: string }>(env, up, `${repoPath(env)}/git/blobs/${sha}`);
  return b.encoding === "base64" ? utf8(b.content) : b.content;
}

/** Text of a /contents/ response, falling back to its git blob when GitHub leaves `content` out (>1 MB). */
async function contentsText(env: Env, up: Upstream, f: { content?: string; encoding?: string; sha?: string }): Promise<string> {
  const text = f.content && f.encoding !== "none" ? utf8(f.content) : "";
  return text || !f.sha ? text : blobText(env, up, f.sha);
}

/** content/access.json at a commit (or the branch), or null when there is none. */
async function loadAccess(env: Env, up: Upstream, ref: string): Promise<AccessFile | null> {
  const r = await gh(env, up, `${repoPath(env)}/contents/${ACCESS_PATH}?ref=${encodeURIComponent(ref)}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new HttpError(502, `Couldn't read ${ACCESS_PATH} (${r.status}).`);
  const f = await readJson<{ content?: string; encoding?: string; sha?: string }>(r);
  const text = await contentsText(env, up, f);
  try {
    const a = JSON.parse(text) as AccessFile;
    return Array.isArray(a?.users) ? a : null;
  } catch {
    return null;
  }
}

/** The access list, cached for 30 s (writes always read it fresh at the commit they build on). */
async function cachedAccess(env: Env, up: Upstream): Promise<AccessFile | null> {
  const key = `${env.REPO}@${branchOf(env)}`;
  if (accessCache && accessCache.key === key && Date.now() - accessCache.at < 30_000) return accessCache.access;
  const access = await loadAccess(env, up, branchOf(env));
  accessCache = { key, at: Date.now(), access };
  return access;
}

function actorOf(s: Session, access: AccessFile | null, env: Env): Actor | null {
  const perms = permissionsOf(access, s.id, ownerId(env));
  return perms ? { id: s.id, login: s.login, permissions: perms, owner: s.id === ownerId(env) } : null;
}

async function session(req: Request, env: Env): Promise<Session> {
  const m = /^Bearer (\S+)$/.exec(req.headers.get("Authorization") ?? "");
  const s = m ? await verify<Session>(m[1], env.SESSION_KEY) : null;
  if (!s || !Number.isSafeInteger(s.id) || typeof s.login !== "string") throw new HttpError(401, "You're signed out (the session expired). Sign in again.");
  return s;
}

async function noteWaiting(env: Env, s: { id: number; login: string }): Promise<void> {
  if (!env.WAITING) return;
  try {
    // KV's free plan allows 1,000 writes a day: only write for someone who isn't on the list yet.
    if ((await env.WAITING.get(`w:${s.id}`)) !== null) return;
    await env.WAITING.put(`w:${s.id}`, "", { expirationTtl: WAITING_DAYS * 86400, metadata: { id: s.id, login: s.login, at: new Date().toISOString() } });
  } catch {
    /* The waiting list is a convenience; never fail sign-in over it. */
  }
}

/** A signed-in person who is on the list (or the owner). */
async function listedActor(req: Request, env: Env, up: Upstream, opts: { noteWaiting?: boolean } = {}): Promise<Actor> {
  const s = await session(req, env);
  const actor = actorOf(s, await cachedAccess(env, up), env);
  if (!actor) {
    // Only the page's own sign-in check (/session) puts someone on the waiting list, not every refused request.
    if (opts.noteWaiting) await noteWaiting(env, s);
    throw new HttpError(403, `${s.login} isn't on the admin list yet. Ask the site's owner to add you in the Users tab.`, { notListed: true, login: s.login });
  }
  return actor;
}

/** The address GitHub links to a person's account; commits made through the API carry it as their author. */
const noreplyEmail = (a: { id: number; login: string }) => `${a.id}+${a.login}@users.noreply.github.com`;

const WRITE_PERMS: Permission[] = ["maps", "regions", "editOthers", "deleteOthers", "renameIds", "users"];
const canWriteAnything = (a: Actor) => a.owner || WRITE_PERMS.some((p) => a.permissions.has(p));

/* ── Sign-in ── */

async function authLogin(req: Request, env: Env): Promise<Response> {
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

async function authCallback(req: Request, env: Env, up: Upstream): Promise<Response> {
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
async function refreshSession(req: Request, env: Env): Promise<Response> {
  const s = await session(req, env);
  if (!s.m) return json(200, { session: req.headers.get("Authorization")!.slice(7), exp: s.exp });
  const exp = Math.floor(Date.now() / 1000) + sessionSeconds(true);
  return json(200, { session: await sign({ id: s.id, login: s.login, m: 1, exp }, env.SESSION_KEY), exp });
}

/* ── Save log ── */

interface GhCommit {
  sha: string;
  parents?: { sha: string }[];
  commit: { message?: string; author?: { name?: string; date?: string } | null; committer?: { date?: string } | null };
  author?: { login?: string; id?: number } | null;
  files?: { filename: string; status: string }[];
}

/**
 * GET /history: the saves (commits) on the content branch, newest first, shaped for the admin page.
 * `path` limits it to saves that touched a file or folder in content/ (default: all of content/),
 * `limit` is how many (up to 50), `page` pages back in time, `files=1` adds each save's changed files and
 * `since` (an ISO time) leaves out older saves.
 * Anyone on the admin list may read it; it carries nothing that isn't already public in the repository.
 */
async function history(req: Request, env: Env, up: Upstream, url: URL): Promise<Response> {
  await listedActor(req, env, up);
  const path = (url.searchParams.get("path") ?? "content").replace(/\/+$/, "");
  if (!/^content(\/[A-Za-z0-9._-]{1,200}){0,4}$/.test(path) || path.split("/").includes("..")) throw new HttpError(400, "History is only kept for files in content/.");
  const withFiles = url.searchParams.get("files") === "1";
  const cap = withFiles ? HISTORY_MAX_WITH_FILES : HISTORY_MAX_LIMIT;
  const limit = Math.min(cap, Math.max(1, Math.floor(Number(url.searchParams.get("limit") ?? 20)) || 20));
  const page = Math.min(1000, Math.max(1, Math.floor(Number(url.searchParams.get("page") ?? 1)) || 1));
  const qs = new URLSearchParams({ path, sha: branchOf(env), per_page: String(limit), page: String(page) });
  const since = url.searchParams.get("since");
  if (since) {
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(since) || Number.isNaN(Date.parse(since))) throw new HttpError(400, "since must be an ISO time such as 2026-11-12T10:00:00Z.");
    qs.set("since", since);
  }
  const list = await ghJson<GhCommit[]>(env, up, `${repoPath(env)}/commits?${qs}`);
  const entries: HistoryEntry[] = await Promise.all(
    list.map(async (c): Promise<HistoryEntry> => {
      const e: HistoryEntry = {
        sha: c.sha,
        parent: c.parents?.[0]?.sha ?? null,
        date: c.commit.author?.date ?? c.commit.committer?.date ?? "",
        author: { login: c.author?.login ?? c.commit.author?.name ?? "unknown", id: typeof c.author?.id === "number" ? c.author.id : null },
        message: withoutPageTrailer(c.commit.message ?? "").slice(0, 300),
      };
      if (withFiles) {
        const d = await ghJson<GhCommit>(env, up, `${repoPath(env)}/commits/${c.sha}`);
        e.files = (d.files ?? []).map((f) => ({ path: f.filename, status: (["added", "removed", "renamed"].includes(f.status) ? f.status : "modified") as "added" | "modified" | "removed" | "renamed" }));
      }
      return e;
    }),
  );
  const body: HistoryPage = { entries, next: list.length === limit ? page + 1 : null };
  return json(200, body);
}

/* ── Session info, users, waiting list ── */

async function sessionInfo(req: Request, env: Env, up: Upstream): Promise<Response> {
  const a = await listedActor(req, env, up, { noteWaiting: true });
  // The account's colour theme rides along, so the page needs no extra request (one KV read per sign-in).
  return json(200, { id: a.id, login: a.login, owner: a.owner, permissions: PERMISSIONS.filter((p) => a.owner || a.permissions.has(p)), repo: env.REPO, branch: branchOf(env), prefs: await readPrefs(env, a.id) });
}

/* ── Account preferences (the colour theme): one small KV value per GitHub account ── */

const prefsStore = (env: Env) => env.PREFS ?? env.WAITING;

async function readPrefs(env: Env, id: number): Promise<Prefs | null> {
  try {
    const raw = await prefsStore(env)?.get(`pref:${id}`);
    const p = raw ? (JSON.parse(raw) as unknown) : null;
    return p && validatePrefs(p) ? (p as Prefs) : null;
  } catch {
    return null; // The theme is a convenience; never fail sign-in over it.
  }
}

/** PUT /prefs: replaces the signed-in person's theme. The page sends it only when they change it. */
async function savePrefs(req: Request, env: Env, up: Upstream): Promise<Response> {
  const a = await listedActor(req, env, up);
  const kv = prefsStore(env);
  if (!kv) throw new HttpError(501, "This admin API has no place to keep preferences.");
  let body: unknown = {};
  try {
    body = JSON.parse(await readBodyText(req, MAX_SMALL_BODY, "That request is too big."));
  } catch (e) {
    if (e instanceof HttpError) throw e;
  }
  const bad = schemaError(validatePrefs, body, "the preferences");
  if (bad) throw new HttpError(400, "That isn't a valid colour theme (a #rrggbb colour and light, dark or system).");
  const next = body as Prefs;
  // KV's free plan allows 1,000 writes a day: skip the write when nothing changed.
  const cur = await readPrefs(env, a.id);
  if (!cur || cur.seed !== next.seed || cur.mode !== next.mode) await kv.put(`pref:${a.id}`, JSON.stringify({ seed: next.seed, mode: next.mode }));
  return json(200, { seed: next.seed, mode: next.mode });
}

function needUsers(a: Actor): void {
  if (!a.owner && !a.permissions.has("users")) throw new HttpError(403, "You don't have permission to manage users.");
}

async function lookupUser(req: Request, env: Env, up: Upstream, login: string): Promise<Response> {
  needUsers(await listedActor(req, env, up));
  if (!/^[A-Za-z0-9-]{1,39}$/.test(login)) throw new HttpError(400, "That isn't a GitHub username.");
  const r = await gh(env, up, `/users/${encodeURIComponent(login)}`);
  if (r.status === 404) throw new HttpError(404, `There's no GitHub account called "${login}".`);
  const u = await readJson<{ id: number; login: string; type: string }>(r);
  if (!r.ok) throw new HttpError(502, "Couldn't look the account up on GitHub.");
  if (u.type !== "User") throw new HttpError(400, `"${u.login}" is an organization or bot, not a person.`);
  return json(200, { id: u.id, login: u.login });
}

async function waitingList(req: Request, env: Env, up: Upstream): Promise<Response> {
  needUsers(await listedActor(req, env, up));
  if (!env.WAITING) return json(200, []);
  const { keys } = await env.WAITING.list({ prefix: "w:", limit: 100 });
  return json(200, keys.map((k) => k.metadata).filter(Boolean));
}

async function dismissWaiting(req: Request, env: Env, up: Upstream, id: string): Promise<Response> {
  needUsers(await listedActor(req, env, up));
  if (!/^\d{1,15}$/.test(id)) throw new HttpError(400, "Bad account id.");
  await env.WAITING?.delete(`w:${id}`);
  return new Response(null, { status: 204 });
}

/* ── Who has a region open (live, in the EditingRoom Durable Object: presence.ts) ── */

export type { Editing } from "./presence.ts";

/**
 * A tab's WebSocket to the editing room. Browsers can't send an Authorization header with a WebSocket, so the
 * session token comes as the second subprotocol: `new WebSocket(url, ["presence", token])`.
 */
async function editingLive(req: Request, env: Env, up: Upstream): Promise<Response> {
  if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") throw new HttpError(426, "Expected a WebSocket.");
  if (!corsHeaders(req, env)["Access-Control-Allow-Origin"]) throw new HttpError(403, "Not from the admin page.");
  if (!env.EDITING_ROOM) throw new HttpError(501, "Live editing notices aren't set up.");
  const [proto, token] = (req.headers.get("Sec-WebSocket-Protocol") ?? "").split(",").map((s) => s.trim());
  if (proto !== "presence" || !token) throw new HttpError(401, "You're signed out (the session expired). Sign in again.");
  const s = await session(new Request(req.url, { headers: { Authorization: `Bearer ${token}` } }), env);
  const actor = actorOf(s, await cachedAccess(env, up), env);
  if (!actor) throw new HttpError(403, `${s.login} isn't on the admin list yet. Ask the site's owner to add you in the Users tab.`, { notListed: true, login: s.login });
  const room = env.EDITING_ROOM.get(env.EDITING_ROOM.idFromName("editing"));
  return room.fetch(
    new Request("https://editing-room/live", {
      // The room closes the socket at `exp`; ending it well before the session does means someone taken off the list loses it soon.
      headers: { Upgrade: "websocket", "X-Editing-Actor": JSON.stringify({ id: actor.id, login: actor.login, write: canWriteAnything(actor), exp: Math.min(s.exp, Math.floor(Date.now() / 1000) + LIVE_AUTH_SECONDS) }) },
    }),
  );
}

/** A region as it is on the branch now (or at commit `ref`): its blob SHA and creator's id, or null when there is none. Regions saved before owners existed belong to the repository owner. */
async function regionInfo(env: Env, up: Upstream, id: string, ref = branchOf(env)): Promise<{ sha: string; owner: number } | null> {
  const r = await gh(env, up, `${repoPath(env)}/contents/content/regions/${id}.json?ref=${encodeURIComponent(ref)}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new HttpError(502, `Couldn't read the map ${id} (${r.status}).`);
  const f = await readJson<{ content?: string; encoding?: string; sha: string }>(r);
  const text = await contentsText(env, up, f);
  try {
    return { sha: f.sha, owner: regionOwner(JSON.parse(text) as { properties?: { createdBy?: { id: number; login: string } } }, ownerId(env)) };
  } catch {
    return { sha: f.sha, owner: ownerId(env) };
  }
}

/** The refusals of proposals.ts and comments.ts become responses; anything else is unexpected and goes on up. */
function storeFailed(e: unknown): never {
  if (e instanceof proposals.StoreError) throw new HttpError(e.status, e.message);
  throw e;
}

/* ── Suggested changes (worker/src/proposals.ts) ── */

async function suggestions(req: Request, env: Env, up: Upstream, p: string): Promise<Response> {
  const actor = await listedActor(req, env, up);
  const ctx: proposals.ProposalCtx = {
    kv: env.PROPOSALS ?? (env.WAITING as proposals.ProposalKV | undefined),
    actor,
    ownerId: ownerId(env),
    schemaProblem: (data) => schemaError(validateRegion, data, "the map"),
    region: (id) => regionInfo(env, up, id),
  };
  try {
    let m: RegExpExecArray | null;
    if (req.method === "GET" && p === "/proposals") return json(200, await proposals.listProposals(ctx));
    if (req.method === "POST" && p === "/proposals") {
      const { text: raw, size: bytes } = await readCapped(req, proposals.MAX_PROPOSAL_BYTES, "That suggestion is too big.", (s) => new TextEncoder().encode(s).length);
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new HttpError(400, "Bad suggestion.");
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new HttpError(400, "Bad suggestion.");
      return json(201, await proposals.propose(ctx, parsed as { region?: unknown; feature?: unknown; note?: unknown }, bytes));
    }
    if (req.method === "GET" && (m = /^\/proposals\/([^/]+)$/.exec(p))) return json(200, await proposals.getProposal(ctx, decodeParam(m[1])));
    if (req.method === "POST" && (m = /^\/proposals\/([^/]+)\/(accepted|declined)$/.exec(p))) {
      const body = m[2] === "declined" ? await readObject(req) : {};
      return json(200, await proposals.decide(ctx, decodeParam(m[1]), m[2] as "accepted" | "declined", body.reason));
    }
    if (req.method === "DELETE" && (m = /^\/proposals\/([^/]+)$/.exec(p))) {
      await proposals.remove(ctx, decodeParam(m[1]));
      return new Response(null, { status: 204 });
    }
  } catch (e) {
    return storeFailed(e);
  }
  throw new HttpError(404, "Not found.");
}

/* ── Reviewer comments (worker/src/comments.ts) ── */

/** Where comments were kept before they moved into the Durable Object (and still are without one). */
export const commentsKV = (env: Env): comments.CommentKV | undefined => env.COMMENTS ?? env.PROPOSALS ?? (env.WAITING as comments.CommentKV | undefined);

/** Without the Durable Object: one book per KV namespace, so at least one Worker instance applies its changes in order. */
const kvBooks = new WeakMap<object, comments.CommentBook>();

/** The comment book: the Durable Object (the EditingRoom class's "comments" instance), or the KV fallback; undefined when there is neither. */
function commentBook(env: Env): comments.CommentCtx["book"] {
  const room = env.EDITING_ROOM;
  if (room) {
    return async (op) => {
      const stub = room.get(room.idFromName("comments"));
      const r = await stub.fetch(new Request("https://editing-room/comments", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(op) }));
      const out = await readJson<{ ok?: boolean; value?: unknown; status?: number; message?: string }>(r);
      if (out.ok === true) return out.value;
      if (out.ok === false && typeof out.status === "number") throw new proposals.StoreError(out.status, out.message ?? "Comments failed.");
      throw new HttpError(502, `The comments store didn't answer properly (${r.status}).`);
    };
  }
  const kv = commentsKV(env);
  if (!kv) return undefined;
  let book = kvBooks.get(kv);
  if (!book) kvBooks.set(kv, (book = new comments.CommentBook(kv)));
  return (op) => book.run(op);
}

/**
 * Who may see a comment follows who created its region now: after a save (a transfer, a restore), the comments on the
 * regions it wrote take their current creator. Best effort: the save already happened, so a failure here mustn't fail it.
 */
async function syncCommentOwners(env: Env, owners: Record<string, number>): Promise<void> {
  if (!Object.keys(owners).length) return;
  try {
    await commentBook(env)?.({ op: "owners", owners });
  } catch {
    /* The stored owners stay as they were until the next save of that region. */
  }
}

async function commentRoutes(req: Request, env: Env, up: Upstream, p: string): Promise<Response> {
  const actor = await listedActor(req, env, up);
  const ctx: comments.CommentCtx = {
    book: commentBook(env),
    actor,
    region: async (id) => {
      const r = await regionInfo(env, up, id);
      return r && { owner: r.owner };
    },
  };
  try {
    let m: RegExpExecArray | null;
    if (req.method === "GET" && p === "/comments") return json(200, await comments.listComments(ctx, new URL(req.url).searchParams.get("region") ?? undefined));
    if (req.method === "POST" && p === "/comments") return json(201, await comments.postComment(ctx, await readObject(req)));
    if (req.method === "POST" && (m = /^\/comments\/([^/]+)\/(open|resolved)$/.exec(p))) return json(200, await comments.setStatus(ctx, decodeParam(m[1]), m[2] as "open" | "resolved"));
    if (req.method === "DELETE" && (m = /^\/comments\/([^/]+)$/.exec(p))) {
      await comments.removeComment(ctx, decodeParam(m[1]));
      return new Response(null, { status: 204 });
    }
  } catch (e) {
    return storeFailed(e);
  }
  throw new HttpError(404, "Not found.");
}

/* ── The GitHub proxy ── */

interface TreeEntry {
  path: string;
  mode: string;
  type: string;
  sha: string;
}
interface Changed {
  path: string;
  before: string | null;
  after: string | null;
  mode?: string;
  type?: string;
}

async function treeEntries(env: Env, up: Upstream, sha: string | null): Promise<Map<string, TreeEntry>> {
  if (!sha) return new Map();
  const t = await ghJson<{ tree: TreeEntry[]; truncated?: boolean }>(env, up, `${repoPath(env)}/git/trees/${sha}`);
  if (t.truncated) throw new HttpError(422, "That folder is too big for the admin API to check.");
  return new Map(t.tree.map((e) => [e.path, e]));
}

/**
 * Every file that differs between two trees, descending only into folders that changed. Anything that
 * changes outside content/ is reported as the folder itself (it's refused anyway).
 */
export async function diffTrees(env: Env, up: Upstream, a: string | null, b: string | null, prefix = "", out: Changed[] = []): Promise<Changed[]> {
  const [ea, eb] = await Promise.all([treeEntries(env, up, a), treeEntries(env, up, b)]);
  for (const name of new Set([...ea.keys(), ...eb.keys()])) {
    const x = ea.get(name);
    const y = eb.get(name);
    if (x && y && x.sha === y.sha && x.type === y.type && x.mode === y.mode) continue;
    const full = prefix + name;
    if (out.length > MAX_CHANGED_FILES) throw new HttpError(422, `That commit changes more than ${MAX_CHANGED_FILES} files.`);
    const xt = x?.type === "tree";
    const yt = y?.type === "tree";
    if (xt || yt) {
      if (full !== "content" && !full.startsWith("content/")) {
        out.push({ path: `${full}/`, before: x?.sha ?? null, after: y?.sha ?? null, type: "tree" });
        continue;
      }
      if (x && !xt) out.push({ path: full, before: x.sha, after: null, mode: x.mode, type: x.type });
      if (y && !yt) out.push({ path: full, before: null, after: y.sha, mode: y.mode, type: y.type });
      await diffTrees(env, up, xt ? x!.sha : null, yt ? y!.sha : null, `${full}/`, out);
    } else out.push({ path: full, before: x?.sha ?? null, after: y?.sha ?? null, mode: y?.mode, type: y?.type });
  }
  return out;
}

function schemaError(v: ValidateFn, data: unknown, file: string): string | null {
  if (v(data)) return null;
  const e = v.errors?.[0];
  return `${file} doesn't match its schema${e ? `: ${e.instancePath || "(top level)"} ${e.message ?? ""}` : ""}.`;
}

/** Ids of the regions a categories.json change moves between folders (empty if the file doesn't parse; the checks report that). */
function movedRegions(d: FileDiff): string[] {
  try {
    const before = d.before === null ? null : (JSON.parse(d.before) as CategoriesFile);
    const after = d.after === null ? null : (JSON.parse(d.after) as CategoriesFile);
    return diffCategories(before, after).moved;
  } catch {
    return [];
  }
}

/** Who created each of these regions as of commit `ref` (null = no such region there). Regions saved before owners existed belong to the repository owner. */
async function regionOwners(env: Env, up: Upstream, ref: string, ids: string[]): Promise<Record<string, number | null>> {
  const out: Record<string, number | null> = {};
  await Promise.all(
    ids.map(async (id) => {
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) return void (out[id] = null);
      out[id] = (await regionInfo(env, up, id, ref))?.owner ?? null;
    }),
  );
  return out;
}

const MAP_FILE = /^content\/maps\/([^/]+)\.json$/;
/** A map or slots file that doesn't match its schema fails `npm run validate`, which holds up every deploy after it: refuse it here. */
async function checkMapsFile(env: Env, up: Upstream, path: string, blob: string, commitSha: string): Promise<string | null> {
  const m = MAP_FILE.exec(path);
  if (path !== "content/slots.json" && !m) return null;
  let data: unknown;
  try {
    data = JSON.parse(await blobText(env, up, blob));
  } catch {
    return `${path} isn't valid JSON.`;
  }
  const bad = schemaError(m ? validateMap : validateSlots, data, path);
  if (bad) return bad;
  if (m) return (data as { id?: string }).id === m[1] ? null : `The map in ${path} must have the id "${m[1]}".`;
  for (const [slug, slot] of Object.entries((data as { slots: Record<string, { timeline?: SlotTimeline }> }).slots)) {
    const bad = slot.timeline ? checkTimeline(slot.timeline, `${path}: slot "${slug}"`) : [];
    if (bad.length) return bad[0];
  }
  // Every slot has to show a map that exists in the commit.
  const maps = new Set<string>();
  const r = await gh(env, up, `${repoPath(env)}/contents/content/maps?ref=${encodeURIComponent(commitSha)}`);
  if (!r.ok) return null; // Can't list the maps (a folder over 1,000 files, or GitHub is unwell): the deploy's own validation is the backstop.
  for (const f of await readJson<{ name: string }[]>(r)) if (f.name.endsWith(".json")) maps.add(f.name.slice(0, -5));
  for (const [slug, slot] of Object.entries((data as { slots: Record<string, { map: string }> }).slots)) if (!maps.has(slot.map)) return `Slot "${slug}" points at the map "${slot.map}", which doesn't exist.`;
  return null;
}

/** The files whose text the API reads and checks, with the schema each must match (any other kind: only whether it exists matters). */
const SCHEMA_OF: Partial<Record<PathKind, ValidateFn>> = { region: validateRegion, pin: validatePin, route: validateRoute, access: validateAccess, categories: validateCategories };

/**
 * The rules `npm run validate` adds to the schema for one region, pin or route file (scripts/lib/content.ts), so a save
 * can't put a file on the branch that fails every deploy after it. Rules that span files (eras, slots) are left to the build.
 */
function contentProblems(kind: PathKind, path: string, data: unknown): string[] {
  if (kind === "region") {
    const r = data as RegionFeature;
    return [...checkGeometry(r.geometry, `${path}: geometry`), ...checkLegend(r.properties, r.geometry, path), ...checkParts(r.properties, r.geometry, path), ...checkDates(r.properties, path)];
  }
  if (kind === "pin") return checkPin(data as PinFeature, path);
  if (kind === "route") return checkRoute(data as RouteFeature, path);
  return [];
}

const REGION_PATH = /^content\/regions\/([^/]+)\.json$/;

/**
 * Checks a commit the admin page wants to put on the branch; returns the reasons it's refused (empty = fine).
 * `owners`, when given, gets the creator of every region the commit writes (by id), for the comments' owner snapshots.
 */
export async function reviewCommit(env: Env, up: Upstream, actor: Actor, parentSha: string, commitSha: string, owners?: Record<string, number>): Promise<string[]> {
  const [parent, next] = await Promise.all([
    ghJson<{ tree: { sha: string } }>(env, up, `${repoPath(env)}/git/commits/${parentSha}`),
    ghJson<{ tree: { sha: string } }>(env, up, `${repoPath(env)}/git/commits/${commitSha}`),
  ]);
  const changes = await diffTrees(env, up, parent.tree.sha, next.tree.sha);
  const problems: string[] = [];
  const reads = changes.filter((c) => SCHEMA_OF[pathKind(c.path)]);
  const maxReads = regionsPerCommit(actor.owner);
  if (reads.length > maxReads) return [`That commit changes ${reads.length} maps; the admin page saves at most ${maxReads} at a time.`];
  const idProblem = checkIdChange(changes.map((c) => ({ path: c.path, before: !!c.before, after: !!c.after })), actor);
  if (idProblem) return [idProblem];
  for (const c of changes) {
    if (c.type === "tree") {
      problems.push(checkChange({ path: c.path, before: null, after: null }, actor, ownerId(env)) ?? `${c.path} can't be changed here.`);
      continue;
    }
    if (c.after && (c.type !== "blob" || c.mode !== "100644")) {
      problems.push(`${c.path} must be a plain file.`);
      continue;
    }
    const kind = pathKind(c.path);
    const schema = SCHEMA_OF[kind];
    const d: FileDiff = { path: c.path, before: null, after: null };
    if (schema) {
      // The owner may change any region, so what one was before doesn't matter: not reading it halves the subrequests of a big save.
      const skipBefore = actor.owner && (kind === "region" || kind === "pin" || kind === "route") && c.after !== null;
      [d.before, d.after] = await Promise.all([c.before ? (skipBefore ? "{}" : blobText(env, up, c.before)) : null, c.after ? blobText(env, up, c.after) : null]);
      if (kind === "categories" && !actor.owner) {
        const moved = movedRegions(d);
        if (moved.length > MAX_READ_FILES) {
          problems.push(`That commit moves ${moved.length} maps between categories; the admin page does at most ${MAX_READ_FILES} at a time.`);
          continue;
        }
        d.regionOwners = await regionOwners(env, up, parentSha, moved);
        // A region created in this same commit isn't in the parent yet: its creator is who the commit says (its own checks hold it to the actor).
        const added = moved.filter((id) => d.regionOwners![id] === null && changes.some((x) => x.path === `content/regions/${id}.json` && !x.before && x.after));
        if (added.length) Object.assign(d.regionOwners, await regionOwners(env, up, commitSha, added));
      }
    } else {
      // Only whether the file exists matters for these.
      d.before = c.before ? "" : null;
      d.after = c.after ? "" : null;
    }
    const why = checkChange(d, actor, ownerId(env));
    if (why) {
      problems.push(why);
      continue;
    }
    if (kind === "maps" && c.after !== null) {
      const err = await checkMapsFile(env, up, c.path, c.after, commitSha);
      if (err) problems.push(err);
    }
    if (d.after !== null && schema) {
      let data: unknown;
      try {
        data = JSON.parse(d.after);
      } catch {
        problems.push(`${c.path} isn't valid JSON.`);
        continue;
      }
      const err = schemaError(schema, data, c.path);
      if (err) {
        problems.push(err);
        continue;
      }
      // The owner's saves skip these (as they skip reading what a file was): they can push to the repository anyway, and a big save would cost too much CPU.
      if (!actor.owner) problems.push(...contentProblems(kind, c.path, data));
      const rm = kind === "region" ? REGION_PATH.exec(c.path) : null;
      if (rm && owners) owners[rm[1]] = regionOwner(data as { properties?: { createdBy?: { id: number; login: string } } }, ownerId(env));
    }
  }
  return problems;
}

/** The admin page's whole GitHub vocabulary, and nothing more. */
async function proxy(req: Request, env: Env, up: Upstream, path: string, url: URL): Promise<Response> {
  const method = req.method;
  const base = repoPath(env);
  // GitHub treats owner/name case-insensitively; so does this check.
  if (path.toLowerCase() !== base.toLowerCase() && !path.toLowerCase().startsWith(`${base.toLowerCase()}/`))
    throw new HttpError(404, `The admin API only works on ${env.REPO}.`);
  const rest = path.slice(base.length);
  const actor = await listedActor(req, env, up);
  const pass = async (r: Response, cache = "no-store") => new Response(r.body, { status: r.status, headers: { "Content-Type": r.headers.get("Content-Type") ?? "application/json", "Cache-Control": r.ok ? cache : "no-store", "X-Content-Type-Options": "nosniff" } });
  const q = (keys: string[]) => {
    const out = new URLSearchParams();
    for (const k of keys) {
      const v = url.searchParams.get(k);
      if (v !== null) out.set(k, v);
    }
    const s = out.toString();
    return s ? `?${s}` : "";
  };
  let m: RegExpExecArray | null;

  if (method === "GET") {
    if (rest === "") {
      const r = await ghJson<{ default_branch: string }>(env, up, base);
      return json(200, { default_branch: r.default_branch, permissions: { push: canWriteAnything(actor) } });
    }
    if ((m = /^\/contents\/([A-Za-z0-9._/-]{1,300})$/.exec(rest)) && !m[1].includes("..")) return pass(await gh(env, up, `${base}/contents/${m[1]}${q(["ref"])}`));
    if (/^\/git\/ref\/heads\/[A-Za-z0-9._/-]{1,200}$/.test(rest) && !rest.includes("..")) return pass(await gh(env, up, `${base}${rest}`));
    // A file over 1 MB (a region with tens of thousands of vertices) comes back from /contents without its content: the admin page reads its blob instead.
    // A blob (or tree) is named by its hash, so the browser may keep it: reloading the Regions tab then only fetches what changed.
    if (/^\/git\/blobs\/[0-9a-f]{40}$/.test(rest)) return pass(await gh(env, up, `${base}${rest}`), "private, max-age=31536000, immutable");
    // A folder listing with no size cap, unlike /contents (which stops at 1,000 files). Only by hash: the admin page walks down from the branch's commit.
    if (/^\/git\/trees\/[0-9a-f]{40}$/.test(rest)) return pass(await gh(env, up, `${base}${rest}`), "private, max-age=31536000, immutable");
    if (/^\/git\/commits\/[0-9a-f]{40}$/.test(rest)) return pass(await gh(env, up, `${base}${rest}`));
    if (rest === "/commits") return pass(await gh(env, up, `${base}/commits${q(["path", "sha", "per_page"])}`));
    if (rest === "/actions/runs") return pass(await gh(env, up, `${base}/actions/runs${q(["per_page", "branch", "event"])}`));
  }
  if (method === "POST" && ["/git/blobs", "/git/trees", "/git/commits"].includes(rest)) {
    if (!canWriteAnything(actor)) throw new HttpError(403, "You can look around, but you don't have permission to change anything.");
    if (rest === "/git/blobs") {
      const { text: body } = await readCapped(req, MAX_BLOB_REQUEST, "That upload part is too big.", (s) => s.length);
      return pass(await gh(env, up, `${base}/git/blobs`, { method: "POST", body }));
    }
    const body = await readObject(req, rest === "/git/trees" ? MAX_TREE_BODY : MAX_COMMIT_BODY);
    if (rest === "/git/trees") {
      const tree = body.tree;
      if (typeof body.base_tree !== "string" || !Array.isArray(tree) || tree.length > MAX_CHANGED_FILES) throw new HttpError(422, "Bad tree.");
      for (const e of tree as Record<string, unknown>[]) {
        if (!e || typeof e !== "object" || typeof e.path !== "string" || e.mode !== "100644" || e.type !== "blob" || !(e.sha === null || typeof e.sha === "string") || "content" in e)
          throw new HttpError(422, "Bad tree entry.");
        const why = pathKind(e.path) === "outside" ? `Only files in content/ can be changed from the admin page (not ${e.path}).` : null;
        if (why) throw new HttpError(403, why);
      }
      return pass(await gh(env, up, `${base}/git/trees`, { method: "POST", body: JSON.stringify({ base_tree: body.base_tree, tree }) }));
    }
    // A commit always has exactly one parent, and is credited to the person signed in (GitHub links the noreply address to their account).
    const parents = body.parents;
    if (typeof body.message !== "string" || typeof body.tree !== "string" || !Array.isArray(parents) || parents.length !== 1 || typeof parents[0] !== "string")
      throw new HttpError(422, "Bad commit.");
    const author = { name: actor.login, email: noreplyEmail(actor) };
    return pass(await gh(env, up, `${base}/git/commits`, { method: "POST", body: JSON.stringify({ message: withPageTrailer(body.message.slice(0, 1900)), tree: body.tree, parents, author }) }));
  }
  if (method === "PATCH" && (m = /^\/git\/refs\/heads\/([A-Za-z0-9._/-]{1,200})$/.exec(rest))) {
    const branch = m[1];
    if (branch !== branchOf(env)) throw new HttpError(403, `The admin API only writes to the branch ${branchOf(env)}.`);
    const body = await readObject(req);
    if (typeof body.sha !== "string" || !/^[0-9a-f]{40}$/.test(body.sha) || body.force) throw new HttpError(422, "Bad branch update.");
    const head = (await ghJson<{ object: { sha: string } }>(env, up, `${base}/git/ref/heads/${branch}`)).object.sha;
    const commit = await ghJson<{ parents?: { sha: string }[]; author?: { email?: string } }>(env, up, `${base}/git/commits/${body.sha}`);
    // Same answer GitHub gives, so the admin page rebuilds its commit on the new head and tries again.
    if (commit.parents?.length !== 1 || commit.parents[0].sha !== head) throw new HttpError(422, "Update is not a fast forward");
    // The commit must be credited to the person moving the branch (the API itself wrote it that way in POST /git/commits), not to someone else.
    if (commit.author?.email?.toLowerCase() !== noreplyEmail(actor).toLowerCase()) throw new HttpError(403, "That commit isn't credited to you, so it can't be put on the branch.");
    // Permissions as of the commit being built on, read fresh (not from the cache).
    const fresh = actorOf({ id: actor.id, login: actor.login, exp: 0 }, await loadAccess(env, up, head), env);
    if (!fresh) throw new HttpError(403, `${actor.login} isn't on the admin list any more.`);
    const owners: Record<string, number> = {};
    const problems = await reviewCommit(env, up, fresh, head, body.sha, owners);
    if (problems.length) throw new HttpError(403, problems.length === 1 ? problems[0] : `${problems[0]} (and ${problems.length - 1} more)`, { errors: problems });
    const r = await gh(env, up, `${base}/git/refs/heads/${branch}`, { method: "PATCH", body: JSON.stringify({ sha: body.sha, force: false }) });
    if (r.ok) {
      accessCache = null;
      await syncCommentOwners(env, owners);
    }
    return pass(r);
  }
  throw new HttpError(404, `The admin API doesn't do ${method} ${rest || "/"}.`);
}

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
    if (globalThis.process?.env?.ADMIN_API_DEBUG) console.error(e);
    return withCors(json(500, { message: "The admin API hit an unexpected error." }));
  }
}
