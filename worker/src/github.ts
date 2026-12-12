/** GitHub as the site's App: the installation token (cached per Worker instance), API calls, and reading files and regions. */
import { regionOwner } from "../../src/shared/access.ts";
import { appJwt } from "./crypto.ts";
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

/** An installation token for the App, limited to this repository (contents write, actions read). */
async function appToken(env: Env, up: Upstream): Promise<string> {
  const key = `${env.APP_ID}:${env.REPO}`;
  if (installToken && installToken.key === key && installToken.until > Date.now()) return installToken.token;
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

/** Calls the GitHub API as the App. */
export async function gh(env: Env, up: Upstream, path: string, init: RequestInit = {}): Promise<Response> {
  const token = await appToken(env, up);
  return up(`${API}${path}`, { ...init, headers: ghHeaders(token, !!init.body) });
}

export async function ghJson<T>(env: Env, up: Upstream, path: string, init: RequestInit = {}): Promise<T> {
  const r = await gh(env, up, path, init);
  if (!r.ok) {
    const b = await readJson<{ message?: string }>(r);
    throw new HttpError(r.status, b.message ?? `GitHub answered ${r.status}.`);
  }
  return readJson<T>(r);
}

const utf8 = (b64: string) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, "")), (c) => c.charCodeAt(0)));

export async function blobText(env: Env, up: Upstream, sha: string): Promise<string> {
  const b = await ghJson<{ content: string; encoding: string }>(env, up, `${repoPath(env)}/git/blobs/${sha}`);
  return b.encoding === "base64" ? utf8(b.content) : b.content;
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
