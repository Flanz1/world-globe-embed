/** /gh/...: the admin page's whole GitHub vocabulary, passed on as the App, and the branch move that runs the commit review. */
import { pathKind } from "../../src/shared/access.ts";
import { withPageTrailer } from "../../src/shared/history.ts";
import { syncCommentOwners } from "./collab.ts";
import { early, gh, ghJson } from "./github.ts";
import { branchOf, json, MAX_COMMIT_BODY, MAX_TREE_BODY, readCapped, readObject, repoPath } from "./http.ts";
import { changedFiles, MAX_CHANGED_FILES, reviewCommit } from "./review.ts";
import { actorOf, canWriteAnything, clearAccessCache, listedActor, loadAccess, noreplyEmail } from "./session.ts";
import { HttpError, type Env, type Upstream } from "./types.ts";

/** A part of a big map upload is 8 MB, ~11 MB as base64 JSON. */
const MAX_BLOB_REQUEST = 16 * 1024 * 1024;

/** The admin page's whole GitHub vocabulary, and nothing more. */
export async function proxy(req: Request, env: Env, up: Upstream, path: string, url: URL): Promise<Response> {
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
    // Each step below waits for GitHub, so what doesn't depend on the step before is asked for early and awaited in its place.
    const ref = early(ghJson<{ object: { sha: string } }>(env, up, `${base}/git/ref/heads/${branch}`));
    const wanted = early(ghJson<{ tree: { sha: string }; parents?: { sha: string }[]; author?: { email?: string } }>(env, up, `${base}/git/commits/${body.sha}`));
    const head = (await ref).object.sha;
    const commit = await wanted;
    // Same answer GitHub gives, so the admin page rebuilds its commit on the new head and tries again.
    if (commit.parents?.length !== 1 || commit.parents[0].sha !== head) throw new HttpError(422, "Update is not a fast forward");
    // The commit must be credited to the person moving the branch (the API itself wrote it that way in POST /git/commits), not to someone else.
    if (commit.author?.email?.toLowerCase() !== noreplyEmail(actor).toLowerCase()) throw new HttpError(403, "That commit isn't credited to you, so it can't be put on the branch.");
    const changes = early(changedFiles(env, up, head, commit.tree.sha));
    // Permissions as of the commit being built on, read fresh (not from the cache).
    const fresh = actorOf({ id: actor.id, login: actor.login, exp: 0 }, await loadAccess(env, up, head), env);
    if (!fresh) throw new HttpError(403, `${actor.login} isn't on the admin list any more.`);
    const owners: Record<string, number> = {};
    const { problems, schemaErrors } = await reviewCommit(env, up, fresh, head, body.sha, await changes, owners);
    if (problems.length) throw new HttpError(403, problems.length === 1 ? problems[0] : `${problems[0]} (and ${problems.length - 1} more)`, { errors: problems, ...(schemaErrors.length ? { schemaErrors } : {}) });
    const r = await gh(env, up, `${base}/git/refs/heads/${branch}`, { method: "PATCH", body: JSON.stringify({ sha: body.sha, force: false }) });
    if (r.ok) {
      clearAccessCache();
      await syncCommentOwners(env, owners);
    }
    return pass(r);
  }
  throw new HttpError(404, `The admin API doesn't do ${method} ${rest || "/"}.`);
}
