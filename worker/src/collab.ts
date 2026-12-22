/**
 * Working together: the live "X is editing" socket (presence.ts, in the EditingRoom Durable Object), suggested changes
 * (proposals.ts) and reviewer comments (comments.ts).
 */
import * as comments from "./comments.ts";
import { validateRegion } from "./generated/validators.js";
import { regionInfo } from "./github.ts";
import { corsHeaders, decodeParam, json, ownerId, readCapped, readJson, readObject, schemaError } from "./http.ts";
import * as proposals from "./proposals.ts";
import { actorOf, cachedAccess, canWriteAnything, listedActor, requireSession } from "./session.ts";
import { HttpError, type Env, type Upstream } from "./types.ts";

/** How long a live-editing socket stays open before it must reconnect, so access is checked again (the admin page reconnects on its own). */
const LIVE_AUTH_SECONDS = 15 * 60;

/**
 * A tab's WebSocket to the editing room. Browsers can't send an Authorization header with a WebSocket, so the
 * session token comes as the second subprotocol: `new WebSocket(url, ["presence", token])`.
 */
export async function editingLive(req: Request, env: Env, up: Upstream): Promise<Response> {
  if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") throw new HttpError(426, "Expected a WebSocket.");
  if (!corsHeaders(req, env)["Access-Control-Allow-Origin"]) throw new HttpError(403, "Not from the admin page.");
  if (!env.EDITING_ROOM) throw new HttpError(501, "Live editing notices aren't set up.");
  const [proto, token] = (req.headers.get("Sec-WebSocket-Protocol") ?? "").split(",").map((s) => s.trim());
  if (proto !== "presence" || !token) throw new HttpError(401, "You're signed out (the session expired). Sign in again.");
  const s = await requireSession(new Request(req.url, { headers: { Authorization: `Bearer ${token}` } }), env);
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

/** The refusals of proposals.ts and comments.ts become responses; anything else is unexpected and goes on up. */
function storeFailed(e: unknown): never {
  if (e instanceof proposals.StoreError) throw new HttpError(e.status, e.message, e.extra);
  throw e;
}

/* ── Suggested changes (worker/src/proposals.ts) ── */

export async function suggestions(req: Request, env: Env, up: Upstream, p: string): Promise<Response> {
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
      // Accepting needs no body.
      const body = m[2] === "declined" || req.body ? await readObject(req) : {};
      return json(200, await proposals.decide(ctx, decodeParam(m[1]), m[2] as "accepted" | "declined", body.reason, body.at));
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
export async function syncCommentOwners(env: Env, owners: Record<string, number>): Promise<void> {
  if (!Object.keys(owners).length) return;
  try {
    await commentBook(env)?.({ op: "owners", owners });
  } catch {
    /* The stored owners stay as they were until the next save of that region. */
  }
}

export async function commentRoutes(req: Request, env: Env, up: Upstream, p: string): Promise<Response> {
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
