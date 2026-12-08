/**
 * Reviewer comments: anyone on the admin list can drop a short comment at a spot on a region ("the border
 * looks off here"). The people who may edit that region see the comment in the editor and tick it off
 * (resolve it). It is lighter than a suggested change (proposals.ts), which needs a whole redrawn region.
 *
 * Nothing reaches main: a comment never causes a commit, a rebuild or a deploy. Each comment is a small
 * record with the id `<region>~<8 hex>`, and all of them are one JSON value (a few hundred small records at most).
 *
 * Where that value lives: a `CommentBook`, which applies every change as one read-modify-write, one change at a time.
 * - In production the book runs inside a Durable Object (index.ts: the EditingRoom class, its instance named
 *   "comments"), and the Worker sends it each change. A Durable Object handles its requests one after another and
 *   its storage is strongly consistent, so two people posting, resolving or deleting at once never lose each
 *   other's changes, never bring a deleted comment back, and can't both slip past the caps. KV can't promise
 *   that: it is eventually consistent and has no compare-and-swap. The first time the book is used it copies the
 *   list over from the old KV key ("comments"), so no comment is lost; the KV key is left as it was.
 * - Without the Durable Object binding it falls back to the KV key itself (changes serialized only within one
 *   Worker instance), as before.
 *
 * Cost: no KV lists, no KV writes once moved over; each request is one Durable Object request. Nothing polls.
 * Old records are dropped on write.
 */
import type { Actor, Permission } from "../../src/shared/access.ts";
import { ID_PATTERN } from "../../src/shared/ids.ts";
import type { KV } from "./types.ts";
import { StoreError, mayReview, seen } from "./proposals.ts";

export interface CommentKV extends KV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

export interface Comment {
  /** `<region>~<8 hex>` */
  id: string;
  region: string;
  by: { id: number; login: string };
  at: string;
  text: string;
  /** Where on the map the comment sits, in degrees. */
  lon: number;
  lat: number;
  /** Account id of the region's creator when the comment was posted. */
  owner: number;
  status: "open" | "resolved";
  resolvedBy?: string;
  resolvedAt?: string;
}

export const TEXT_MAX = 240;
const TEXT_MAX_BYTES = 480;
export const MAX_OPEN_PER_PERSON = 20;
export const MAX_TOTAL = 800;
const OPEN_DAYS = 180;
const RESOLVED_DAYS = 14;
const ID = /^[a-z0-9][a-z0-9-]{0,63}~[0-9a-f]{8}$/;
const REGION = ID_PATTERN;
/** The key of the whole list, in the Durable Object's storage and (before the move, or as the fallback) in KV. */
export const INDEX = "comments";

/** Who is asking, as it crosses over to the Durable Object (a Set doesn't survive JSON). */
export interface WireActor {
  id: number;
  login: string;
  owner: boolean;
  permissions: Permission[];
}

/**
 * One change (or the read) the book applies. `regionOwner` is the creator of the comment's region as it is now (null: no such region).
 * `owners` gives the current creator of regions a save just wrote (region id → account id), so who may see their comments follows a transfer.
 */
export type CommentOp =
  | { op: "list" }
  | { op: "owners"; owners: Record<string, number> }
  | { op: "post"; comment: Comment }
  | { op: "status"; id: string; status: "open" | "resolved"; actor: WireActor; regionOwner: number | null }
  | { op: "remove"; id: string; actor: WireActor; regionOwner: number | null };

/** What the book answers, over the wire: a value, or a refusal for the Worker to pass on. */
export type CommentReply = { ok: true; value: unknown } | { ok: false; status: number; message: string };

/** Where the book keeps the list: Durable Object storage (get answers undefined when missing) or a KV namespace (null). */
export interface CommentStorage {
  get(key: string): Promise<unknown>;
  put(key: string, value: string): Promise<void>;
}

export interface CommentCtx {
  /** Applies one op in the book (a Durable Object, or the KV fallback); undefined when there is nowhere to keep comments. */
  book: ((op: CommentOp) => Promise<unknown>) | undefined;
  actor: Actor;
  /** The region as it is on the branch now: its creator's id, or null when there is no such region. */
  region: (id: string) => Promise<{ owner: number } | null>;
}

const run = <T>(c: CommentCtx, op: CommentOp): Promise<T> => {
  if (!c.book) throw new StoreError(501, "Comments aren't set up on this admin API (it has no key-value store).");
  return c.book(op) as Promise<T>;
};

const wire = (a: Actor): WireActor => ({ id: a.id, login: a.login, owner: a.owner, permissions: [...a.permissions] });
const unwire = (a: WireActor): Actor => ({ id: a.id, login: a.login, owner: a.owner, permissions: new Set(a.permissions) });

const WS = /\s/;
const utf8Length = (cp: number) => (cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4);

/**
 * The text, trimmed, with each run of whitespace made one space, and cut to its limits (characters, and bytes so records
 * stay small in the single-value store). Walks the string once and stops at the limit, so a huge string is never copied.
 */
export function cleanText(s: unknown): string {
  if (typeof s !== "string") return "";
  let out = "";
  let chars = 0;
  let bytes = 0;
  let space = false;
  for (const ch of s) {
    if (WS.test(ch)) {
      space = chars > 0;
      continue;
    }
    const add = space ? [" ", ch] : [ch];
    space = false;
    for (const x of add) {
      const b = utf8Length(x.codePointAt(0)!);
      if (chars + 1 > TEXT_MAX || bytes + b > TEXT_MAX_BYTES) return out;
      out += x;
      chars++;
      bytes += b;
    }
  }
  return out;
}

const coord = (v: unknown, max: number): number | null => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= max ? Math.round(v * 1e4) / 1e4 : null);

/** Drops expired records (open ones after 180 days, resolved after 14). */
function prune(all: Comment[], now = Date.now()): Comment[] {
  return all.filter((m) => now - Date.parse(m.status === "open" ? m.at : (m.resolvedAt ?? m.at)) < (m.status === "open" ? OPEN_DAYS : RESOLVED_DAYS) * 86400_000);
}

const parseList = (raw: unknown): Comment[] => {
  if (typeof raw !== "string" || !raw) return [];
  try {
    const a = JSON.parse(raw) as Comment[];
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
};

/**
 * The list and the changes to it. Each op is a read and (for changes) a write with nothing in between but this code, and ops
 * run one at a time, so in a Durable Object (one instance, requests in order, consistent storage) no change is ever lost.
 */
export class CommentBook {
  private queue: Promise<unknown> = Promise.resolve();

  /** `legacy` reads the list from where it was kept before (the KV key), for the first time this storage is used. */
  constructor(
    private readonly storage: CommentStorage,
    private readonly legacy?: () => Promise<string | null>,
  ) {}

  run(op: CommentOp): Promise<unknown> {
    const next = this.queue.then(() => this.apply(op));
    this.queue = next.catch(() => {});
    return next;
  }

  /** Like run, but refusals come back as a reply instead of a throw (what the Durable Object sends to the Worker). */
  async reply(op: CommentOp): Promise<CommentReply> {
    try {
      return { ok: true, value: await this.run(op) };
    } catch (e) {
      if (e instanceof StoreError) return { ok: false, status: e.status, message: e.message };
      throw e;
    }
  }

  private async readAll(): Promise<Comment[]> {
    let raw = await this.storage.get(INDEX);
    if ((raw === undefined || raw === null) && this.legacy) {
      // First use: copy the old list over (or an empty one), so it is never read from KV again.
      raw = (await this.legacy()) ?? "[]";
      await this.storage.put(INDEX, typeof raw === "string" ? raw : "[]");
    }
    return prune(parseList(raw));
  }

  private async writeAll(all: Comment[]): Promise<void> {
    await this.storage.put(INDEX, JSON.stringify(prune(all)));
  }

  private find(all: Comment[], id: string): Comment {
    const m = all.find((x) => x.id === id);
    if (!m) throw new StoreError(404, "That comment is gone (it may have been deleted or expired).");
    return m;
  }

  private async apply(op: CommentOp): Promise<unknown> {
    const all = await this.readAll();
    switch (op.op) {
      case "list":
        return all;
      case "owners": {
        const owners = op.owners && typeof op.owners === "object" ? op.owners : {};
        let changed = false;
        const next = all.map((x) => {
          const owner = Object.hasOwn(owners, x.region) ? owners[x.region] : undefined;
          if (!Number.isSafeInteger(owner) || owner === x.owner) return x;
          changed = true;
          return { ...x, owner: owner! };
        });
        if (changed) await this.writeAll(next);
        return null;
      }
      case "post": {
        const m = op.comment;
        if (all.length >= MAX_TOTAL) throw new StoreError(429, "There are too many comments on this site right now. Ask a reviewer to clear some.");
        const mine = all.filter((x) => x.by.id === m.by.id && x.status === "open").length;
        if (mine >= MAX_OPEN_PER_PERSON) throw new StoreError(429, `You already have ${MAX_OPEN_PER_PERSON} open comments. Delete some first.`);
        if (all.some((x) => x.id === m.id)) throw new StoreError(409, "That comment id is taken. Try again.");
        await this.writeAll([...all, m]);
        return m;
      }
      case "status": {
        const m = this.find(all, op.id);
        const owner = op.regionOwner ?? m.owner;
        if (!mayReview(unwire(op.actor), owner)) throw new StoreError(403, `You can't resolve comments on "${m.region}": someone else created it.`);
        if (m.status === op.status) return m;
        const next: Comment = { ...m, owner, status: op.status };
        delete next.resolvedBy;
        delete next.resolvedAt;
        if (op.status === "resolved") Object.assign(next, { resolvedBy: op.actor.login, resolvedAt: new Date().toISOString() });
        await this.writeAll(all.map((x) => (x.id === op.id ? next : x)));
        return next;
      }
      case "remove": {
        const m = this.find(all, op.id);
        if (m.by.id !== op.actor.id && !mayReview(unwire(op.actor), op.regionOwner ?? m.owner))
          throw new StoreError(403, "Only the person who wrote a comment, or someone who can edit the map, can delete it.");
        await this.writeAll(all.filter((x) => x.id !== op.id));
        return null;
      }
    }
  }
}

/** The region a comment id belongs to (ids are `<region>~<8 hex>`), or a 400 for a bad id. */
function regionOfId(id: string): string {
  if (!ID.test(id)) throw new StoreError(400, "Bad comment id.");
  return id.slice(0, id.indexOf("~"));
}

/** The comments this person may see (their own, and those on regions they may edit), newest first. One region, or all of them. */
export async function listComments(c: CommentCtx, region?: string): Promise<Comment[]> {
  if (region !== undefined && !REGION.test(region)) throw new StoreError(400, "Bad map id.");
  return (await run<Comment[]>(c, { op: "list" }))
    .filter((m) => (!region || m.region === region) && seen(c.actor, m))
    .sort((a, b) => b.at.localeCompare(a.at));
}

export async function postComment(c: CommentCtx, body: { region?: unknown; text?: unknown; lon?: unknown; lat?: unknown }): Promise<Comment> {
  if (typeof body.region !== "string" || !REGION.test(body.region)) throw new StoreError(400, "Bad map id.");
  const text = cleanText(body.text);
  if (!text) throw new StoreError(422, "Write something in the comment.");
  const lon = coord(body.lon, 180);
  const lat = coord(body.lat, 90);
  if (lon === null || lat === null) throw new StoreError(422, "A comment needs a spot on the map.");
  const cur = await c.region(body.region);
  if (!cur) throw new StoreError(404, `There's no map "${body.region}" to comment on.`);
  const rnd = crypto.getRandomValues(new Uint8Array(4));
  const m: Comment = {
    id: `${body.region}~${[...rnd].map((b) => b.toString(16).padStart(2, "0")).join("")}`,
    region: body.region,
    by: { id: c.actor.id, login: c.actor.login },
    at: new Date().toISOString(),
    text,
    lon,
    lat,
    owner: cur.owner,
    status: "open",
  };
  return run(c, { op: "post", comment: m });
}

/** Ticks a comment off (or reopens it). Only people who may edit the region, as it is now. */
export async function setStatus(c: CommentCtx, id: string, status: "open" | "resolved"): Promise<Comment> {
  const cur = await c.region(regionOfId(id));
  return run(c, { op: "status", id, status, actor: wire(c.actor), regionOwner: cur?.owner ?? null });
}

/** Deletes a comment: its author, or a reviewer of the region. */
export async function removeComment(c: CommentCtx, id: string): Promise<void> {
  const cur = await c.region(regionOfId(id));
  await run(c, { op: "remove", id, actor: wire(c.actor), regionOwner: cur?.owner ?? null });
}
