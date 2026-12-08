/** The signed-in person's session info and colour theme, and the Users tab's routes (look up an account, the waiting list). */
import { PERMISSIONS, type Actor } from "../../src/shared/access.ts";
import type { Prefs } from "../../src/shared/theme-prefs.ts";
import { validatePrefs } from "./generated/validators.js";
import { gh } from "./github.ts";
import { branchOf, json, MAX_SMALL_BODY, readBodyText, readJson, sizeProblem } from "./http.ts";
import { listedActor } from "./session.ts";
import { HttpError, type Env, type Upstream } from "./types.ts";

export async function sessionInfo(req: Request, env: Env, up: Upstream): Promise<Response> {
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
export async function savePrefs(req: Request, env: Env, up: Upstream): Promise<Response> {
  const a = await listedActor(req, env, up);
  const kv = prefsStore(env);
  if (!kv) throw new HttpError(501, "This admin API has no place to keep preferences.");
  let body: unknown = {};
  try {
    body = JSON.parse(await readBodyText(req, MAX_SMALL_BODY, "That request is too big."));
  } catch (e) {
    if (e instanceof HttpError) throw e;
  }
  // Sized first, as schemaError does: a body of thousands of unknown fields is refused without listing each.
  if (sizeProblem(body) !== null || !validatePrefs(body)) {
    // The validator keeps its last errors until it runs again; let them go now, as schemaError does.
    validatePrefs.errors = null;
    throw new HttpError(400, "That isn't a valid colour theme (a #rrggbb colour and light, dark or system).");
  }
  const next = body as Prefs;
  // KV's free plan allows 1,000 writes a day: skip the write when nothing changed.
  const cur = await readPrefs(env, a.id);
  if (!cur || cur.seed !== next.seed || cur.mode !== next.mode) await kv.put(`pref:${a.id}`, JSON.stringify({ seed: next.seed, mode: next.mode }));
  return json(200, { seed: next.seed, mode: next.mode });
}

function needUsers(a: Actor): void {
  if (!a.owner && !a.permissions.has("users")) throw new HttpError(403, "You don't have permission to manage users.");
}

export async function lookupUser(req: Request, env: Env, up: Upstream, login: string): Promise<Response> {
  needUsers(await listedActor(req, env, up));
  if (!/^[A-Za-z0-9-]{1,39}$/.test(login)) throw new HttpError(400, "That isn't a GitHub username.");
  const r = await gh(env, up, `/users/${encodeURIComponent(login)}`);
  if (r.status === 404) throw new HttpError(404, `There's no GitHub account called "${login}".`);
  const u = await readJson<{ id: number; login: string; type: string }>(r);
  if (!r.ok) throw new HttpError(502, "Couldn't look the account up on GitHub.");
  if (u.type !== "User") throw new HttpError(400, `"${u.login}" is an organization or bot, not a person.`);
  return json(200, { id: u.id, login: u.login });
}

export async function waitingList(req: Request, env: Env, up: Upstream): Promise<Response> {
  needUsers(await listedActor(req, env, up));
  if (!env.WAITING) return json(200, []);
  const { keys } = await env.WAITING.list({ prefix: "w:", limit: 100 });
  return json(200, keys.map((k) => k.metadata).filter(Boolean));
}

export async function dismissWaiting(req: Request, env: Env, up: Upstream, id: string): Promise<Response> {
  needUsers(await listedActor(req, env, up));
  if (!/^\d{1,15}$/.test(id)) throw new HttpError(400, "Bad account id.");
  await env.WAITING?.delete(`w:${id}`);
  return new Response(null, { status: 204 });
}
