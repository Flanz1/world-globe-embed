/** GitHub as the site's App: the installation token (cached per Worker instance), API calls, and reading files and regions. */
import { regionOwner } from "../../src/shared/access.ts";
import { appJwt, fromB64url } from "./crypto.ts";
import { branchOf, ownerId, readJson, repoPath } from "./http.ts";
import { HttpError, type Env, type Upstream } from "./types.ts";

export const API = "https://api.github.com";
export const WEB = "https://github.com";
export const AGENT = "world-globe-admin";

/**
 * The headers every GitHub API request sends, authenticated as `token` (the App's JWT, an installation token or, at
 * sign-in, the person's own token); `json` adds the body's Content-Type. The same as fantasy-timeline's ghHeaders
 * (worker/src/github.ts), which the hand-kept copy of authCallback uses for /user; only the User-Agent differs.
 */
export function ghHeaders(token: string, json = false): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": AGENT,
    Authorization: `Bearer ${token}`,
    ...(json ? { "Content-Type": "application/json" } : {}),
  };
}

let installToken: { key: string; token: string; until: number } | null = null;
/** Forget the cached installation token (tests, through resetCaches in session.ts). */
export function clearInstallToken(): void {
  installToken = null;
}

/**
 * Token requests on their way, by the upstream they go through: index.ts makes one per request, so parallel reads of one
 * request share a token request, and no request waits for another's (a Worker can't).
 */
const asking = new WeakMap<Upstream, Promise<string>>();

/** An installation token for the App, limited to this repository (contents write, actions read). */
async function appToken(env: Env, up: Upstream): Promise<string> {
  const key = `${env.APP_ID}:${env.REPO}`;
  if (installToken && installToken.key === key && installToken.until > Date.now()) return installToken.token;
  let p = asking.get(up);
  if (!p) {
    p = newAppToken(env, up, key).finally(() => asking.delete(up));
    asking.set(up, p);
  }
  return p;
}

async function newAppToken(env: Env, up: Upstream, key: string): Promise<string> {
  const jwt = await appJwt(env.APP_ID, env.APP_PRIVATE_KEY);
  const inst = await up(`${API}${repoPath(env)}/installation`, { headers: ghHeaders(jwt) });
  if (!inst.ok) throw new HttpError(502, `The admin API's GitHub App isn't installed on ${env.REPO} (GitHub said ${inst.status}).`);
  const { id } = await readJson<{ id: number }>(inst);
  const r = await up(`${API}/app/installations/${id}/access_tokens`, {
    method: "POST",
    headers: ghHeaders(jwt, true),
    body: JSON.stringify({ repositories: [env.REPO.split("/")[1]], permissions: { contents: "write", actions: "read", metadata: "read" } }),
  });
  if (!r.ok) throw new HttpError(502, `GitHub refused the admin API a token (${r.status}).`);
  const t = await readJson<{ token: string; expires_at: string }>(r);
  // Renew five minutes early.
  installToken = { key, token: t.token, until: Date.parse(t.expires_at) - 5 * 60_000 };
  return t.token;
}

/**
 * Calls the GitHub API as the App; `accept` asks for another media type than JSON. A 401 here is about the App's token
 * (taken back before its time), never about the person asking, and the admin page signs people out on a 401: so the
 * token is dropped, the call made once more with a new one, and a second 401 becomes a 502. A refused call did nothing,
 * so repeating it is safe for writes too.
 */
export async function gh(env: Env, up: Upstream, path: string, init: RequestInit = {}, accept?: string): Promise<Response> {
  for (let retried = false; ; retried = true) {
    const token = await appToken(env, up);
    const r = await up(`${API}${path}`, { ...init, headers: { ...ghHeaders(token, !!init.body), ...(accept ? { Accept: accept } : {}) } });
    if (r.status !== 401) return r;
    // Only the token that was refused: a parallel call may have fetched a new one already.
    if (installToken?.token === token) clearInstallToken();
    await r.body?.cancel();
    if (retried) throw new HttpError(502, "GitHub refused the admin API's access. Try again in a minute.");
  }
}

/** A failed call as the error the API answers with: GitHub's status and message. */
async function failed(r: Response): Promise<HttpError> {
  const b = await readJson<{ message?: string }>(r);
  return new HttpError(r.status, b.message ?? `GitHub answered ${r.status}.`);
}

export async function ghJson<T>(env: Env, up: Upstream, path: string, init: RequestInit = {}): Promise<T> {
  const r = await gh(env, up, path, init);
  if (!r.ok) throw await failed(r);
  return readJson<T>(r);
}

/**
 * Marks a read as started ahead of the place that awaits it, so reads that don't depend on each other run together while
 * their results (and the first failure) are still taken in order. A failure nobody gets to is dropped, not unhandled.
 */
export function early<T>(p: Promise<T>): Promise<T> {
  p.catch(() => {});
  return p;
}

/** GitHub's base64 has line breaks and padding, which fromB64url doesn't take. */
const utf8 = (b64: string) => new TextDecoder().decode(fromB64url(b64.replace(/[\s=]/g, "")));

/** A blob's text, asked for raw: decoding base64 was most of the CPU time of checking a big map. */
export async function blobText(env: Env, up: Upstream, sha: string): Promise<string> {
  const r = await gh(env, up, `${repoPath(env)}/git/blobs/${sha}`, {}, "application/vnd.github.raw+json");
  if (!r.ok) throw await failed(r);
  return r.text();
}

/** Text of a /contents/ response, falling back to its git blob when GitHub leaves `content` out (>1 MB). */
export async function contentsText(env: Env, up: Upstream, f: { content?: string; encoding?: string; sha?: string }): Promise<string> {
  const text = f.content && f.encoding !== "none" ? utf8(f.content) : "";
  return text || !f.sha ? text : blobText(env, up, f.sha);
}

/** A region as it is on the branch now (or at commit `ref`): its blob SHA and creator's id, or null when there is none. Regions saved before owners existed belong to the repository owner. */
export async function regionInfo(env: Env, up: Upstream, id: string, ref = branchOf(env)): Promise<{ sha: string; owner: number } | null> {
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
