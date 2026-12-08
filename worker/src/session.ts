/** Who is calling: the session token, the access list (cached per Worker instance), the waiting list, and what a person may write. */
import { ACCESS_PATH, permissionsOf, type AccessFile, type Actor, type Permission } from "../../src/shared/access.ts";
import { verify } from "./crypto.ts";
import { clearInstallToken, contentsText, gh } from "./github.ts";
import { branchOf, ownerId, readJson, repoPath } from "./http.ts";
import { HttpError, type Env, type Session, type Upstream } from "./types.ts";

const WAITING_DAYS = 30;

let accessCache: { key: string; at: number; access: AccessFile | null } | null = null;
/** Forget the cached access list (after the branch moves, its access.json may have changed). */
export function clearAccessCache(): void {
  accessCache = null;
}
/** Forget cached tokens and access lists (tests). */
export function resetCaches(): void {
  clearInstallToken();
  clearAccessCache();
}

/** content/access.json at a commit (or the branch), or null when there is none. */
export async function loadAccess(env: Env, up: Upstream, ref: string): Promise<AccessFile | null> {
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

/** The access list on the branch, read fresh; the cache takes it too. */
async function freshAccess(env: Env, up: Upstream): Promise<AccessFile | null> {
  const access = await loadAccess(env, up, branchOf(env));
  accessCache = { key: `${env.REPO}@${branchOf(env)}`, at: Date.now(), access };
  return access;
}

/** The access list, cached for 30 s (writes always read it fresh at the commit they build on; so does listedActor with `need`). */
export async function cachedAccess(env: Env, up: Upstream): Promise<AccessFile | null> {
  const key = `${env.REPO}@${branchOf(env)}`;
  if (accessCache && accessCache.key === key && Date.now() - accessCache.at < 30_000) return accessCache.access;
  return freshAccess(env, up);
}

export function actorOf(s: Session, access: AccessFile | null, env: Env): Actor | null {
  const perms = permissionsOf(access, s.id, ownerId(env));
  return perms ? { id: s.id, login: s.login, permissions: perms, owner: s.id === ownerId(env) } : null;
}

/** The caller's session from the Bearer token; throws a 401 when it is missing, expired or not ours. */
export async function requireSession(req: Request, env: Env): Promise<Session> {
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

/**
 * A signed-in person who is on the list (or the owner). With `need`, they must hold that permission, and the list is
 * read fresh so that someone taken off it (or the permission taken away) loses it at once. As fantasy-timeline's
 * listedActor (worker/src/session.ts).
 */
export async function listedActor(req: Request, env: Env, up: Upstream, opts: { need?: Permission; noteWaiting?: boolean } = {}): Promise<Actor> {
  const s = await requireSession(req, env);
  const actor = actorOf(s, opts.need ? await freshAccess(env, up) : await cachedAccess(env, up), env);
  if (!actor) {
    // Only the page's own sign-in check (/session) puts someone on the waiting list, not every refused request.
    if (opts.noteWaiting) await noteWaiting(env, s);
    throw new HttpError(403, `${s.login} isn't on the admin list yet. Ask the site's owner to add you in the Users tab.`, { notListed: true, login: s.login });
  }
  if (opts.need && !actor.owner && !actor.permissions.has(opts.need)) throw new HttpError(403, REFUSED[opts.need] ?? "You don't have permission to do that.");
  return actor;
}

/** What a person without the `need`ed permission is told. */
const REFUSED: Partial<Record<Permission, string>> = {
  users: "You don't have permission to manage users.",
};

/** The address GitHub links to a person's account; commits made through the API carry it as their author. */
export const noreplyEmail = (a: { id: number; login: string }) => `${a.id}+${a.login}@users.noreply.github.com`;

const WRITE_PERMS: Permission[] = ["maps", "regions", "editOthers", "deleteOthers", "renameIds", "users"];
export const canWriteAnything = (a: Actor) => a.owner || WRITE_PERMS.some((p) => a.permissions.has(p));
