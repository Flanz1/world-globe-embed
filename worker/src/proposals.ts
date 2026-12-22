/**
 * Suggested changes: someone who can't edit a region (they didn't create it and lack "Edit others'
 * regions") edits it anyway in the editor and sends the result as a proposal. The people who may edit
 * that region see it, compare it with the current region, and accept or decline it.
 *
 * Proposals live in KV, not in the repository: nothing about them reaches main, the site isn't rebuilt,
 * and the permission rules for regions stay exactly as they are. Accepting one is an ordinary save by
 * the reviewer (the admin page writes the region with the reviewer's own permissions, through the API's
 * normal commit checks); this module only keeps the proposals and who may see or decide them.
 *
 * Anyone with "Create regions" may propose, including people who can edit the region themselves (to have somebody else
 * make the final call): nobody decides their own proposal.
 *
 * One pending proposal per person per region: sending another one replaces it. Keys: `p:<region>~<proposer id>`.
 * The value is the proposal (JSON); the key's metadata is a short summary for lists.
 */
import { canEditRegion, type Actor } from "../../src/shared/access.ts";
import { ID_PATTERN } from "../../src/shared/ids.ts";
import type { KV } from "./types.ts";

export interface ProposalKV extends KV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number; metadata?: unknown }): Promise<void>;
}

/** What a list shows about a proposal (also the KV metadata, so it stays small). */
export interface ProposalSummary {
  /** `<region>~<proposer id>` */
  id: string;
  region: string;
  by: { id: number; login: string };
  at: string;
  note: string;
  /** Who created the region when this was sent (their id). */
  owner: number;
  /** Blob SHA of the region file the suggestion started from. */
  base: string;
  status: "pending" | "accepted" | "declined";
  decidedBy?: string;
  decidedAt?: string;
  reason?: string;
}

export interface Proposal extends ProposalSummary {
  /** The suggested region (a complete region file). */
  feature: unknown;
}

export const MAX_PROPOSAL_BYTES = 4 * 1024 * 1024;
export const MAX_PENDING_PER_PERSON = 15;
const PENDING_DAYS = 90;
const DECIDED_DAYS = 30;
const NOTE_MAX = 160;
const NOTE_MAX_JSON_BYTES = 220;
const REASON_MAX = 120;
const REASON_MAX_JSON_BYTES = 180;
const ID = /^[a-z0-9][a-z0-9-]{0,63}~\d{1,15}$/;
const REGION = ID_PATTERN;
const enc = new TextEncoder();

/** A refusal with an HTTP status, thrown by this module and comments.ts (handler.ts turns it into the response). */
export class StoreError extends Error {
  constructor(
    public status: number,
    message: string,
    /** More fields for the response body (the schema errors of a refused suggestion). */
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** What the handler lends this module: the store, region lookups and the schema check. */
export interface ProposalCtx {
  kv: ProposalKV | undefined;
  actor: Actor;
  ownerId: number;
  /** The region as it is on the branch now: its blob SHA and creator's id, or null when there is none. */
  region: (id: string) => Promise<{ sha: string; owner: number } | null>;
  /** The reason a region file doesn't match its schema, or null. */
  /** Null when the map matches its schema; otherwise the message and every schema error (worker/src/http.ts schemaError). */
  schemaProblem: (data: unknown) => { message: string; errors: string[] } | null;
}

/** The key-value store, or a 501 when the Worker has none (the message says which feature needs it). */
export function storeOf<K>(kv: K | undefined, missing: string): K {
  if (!kv) throw new StoreError(501, missing);
  return kv;
}

const store = (c: ProposalCtx) => storeOf(c.kv, "Suggested changes aren't set up on this admin API (it has no key-value store).");

/** Clips text by code points and JSON-serialized UTF-8 bytes so KV metadata always stays under 1,024 bytes. */
function clipMeta(s: unknown, maxChars: number, maxJsonBytes: number): string {
  if (typeof s !== "string") return "";
  const chars = [...headCodePoints(s.trim(), maxChars)];
  let t = chars.join("");
  while (chars.length && enc.encode(JSON.stringify(t)).length > maxJsonBytes) {
    chars.pop();
    t = chars.join("");
  }
  return t;
}

/** The first `n` code points of `s`, found without copying the rest (a request may send a huge string). */
export function headCodePoints(s: string, n: number): string {
  let i = 0;
  for (let k = 0; k < n && i < s.length; k++) {
    const c = s.charCodeAt(i);
    i += c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00 ? 2 : 1;
  }
  return s.slice(0, i);
}

/** May this person decide proposals for a region created by `owner`? Same rule as editing the region. */
export const mayReview = (a: Actor, owner: number) => a.owner || canEditRegion(a.permissions, a.id, owner);

/** Whether a proposal or comment is visible to this person: their own, or on a region they may review. */
export const seen = (a: Actor, s: { by: { id: number }; owner: number }) => s.by.id === a.id || mayReview(a, s.owner);

const summaryOf = (p: Proposal): ProposalSummary => {
  const s: Partial<Proposal> = {
    ...p,
    note: clipMeta(p.note, NOTE_MAX, NOTE_MAX_JSON_BYTES),
    ...(p.reason !== undefined ? { reason: clipMeta(p.reason, REASON_MAX, REASON_MAX_JSON_BYTES) } : {}),
  };
  delete s.feature;
  return s as ProposalSummary;
};

const keyOf = (id: string) => `p:${id}`;

/** KV lists at most 1,000 keys a page; this many pages is far past what the per-person cap allows. */
const MAX_LIST_PAGES = 10;
/** Regions whose current creator one list looks up (each is a GitHub request, and a request gets about 50 in all). */
const MAX_OWNER_LOOKUPS = 15;

/** Every proposal's summary (the key metadata), across KV's pages. */
async function summaries(c: ProposalCtx): Promise<ProposalSummary[]> {
  const out: ProposalSummary[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const r = await store(c).list({ prefix: "p:", limit: 1000, ...(cursor ? { cursor } : {}) });
    for (const k of r.keys) {
      const s = k.metadata as ProposalSummary | undefined;
      if (s && typeof s.id === "string") out.push(s);
    }
    if (r.list_complete !== false || !r.cursor) break;
    cursor = r.cursor;
  }
  return out;
}

async function load(c: ProposalCtx, id: string): Promise<Proposal> {
  if (!ID.test(id)) throw new StoreError(400, "Bad suggestion id.");
  const raw = await store(c).get(keyOf(id));
  if (!raw) throw new StoreError(404, "That suggestion is gone (it may have been withdrawn or expired).");
  try {
    return JSON.parse(raw) as Proposal;
  } catch {
    throw new StoreError(500, "That suggestion is damaged.");
  }
}

async function save(c: ProposalCtx, p: Proposal): Promise<void> {
  const summary = summaryOf(p);
  await store(c).put(keyOf(p.id), JSON.stringify(p), { expirationTtl: (p.status === "pending" ? PENDING_DAYS : DECIDED_DAYS) * 86400, metadata: summary });
}


/** The proposals this person may see: their own (any status), and pending/decided ones for regions they may edit. */
export async function listProposals(c: ProposalCtx): Promise<ProposalSummary[]> {
  const all = (await summaries(c)).sort((a, b) => b.at.localeCompare(a.at));
  // Who may see someone else's suggestion follows who created its region now, not when it was sent (a transfer moves it).
  // Someone who may review every region sees them all anyway, and without "regions" nobody reviews any; for anyone else,
  // the newest suggestions' regions are looked up.
  const a = c.actor;
  if (!a.owner && a.permissions.has("regions") && !a.permissions.has("editOthers")) {
    const regions = [...new Set(all.filter((s) => s.by?.id !== a.id).map((s) => s.region))].slice(0, MAX_OWNER_LOOKUPS);
    const now = new Map(
      await Promise.all(
        regions.map(async (r) => {
          try {
            return [r, (await c.region(r))?.owner] as const;
          } catch {
            return [r, undefined] as const; // GitHub is unwell: keep the stored owner.
          }
        }),
      ),
    );
    for (let i = 0; i < all.length; i++) {
      const owner = now.get(all[i].region);
      if (owner !== undefined && owner !== all[i].owner) all[i] = { ...all[i], owner };
    }
  }
  return all.filter((s) => seen(c.actor, s));
}

export async function getProposal(c: ProposalCtx, id: string): Promise<Proposal> {
  const p = await load(c, id);
  const cur = p.by.id !== c.actor.id ? await c.region(p.region) : null;
  const owner = cur?.owner ?? p.owner;
  if (!seen(c.actor, { ...p, owner })) throw new StoreError(403, "You can't see that suggestion.");
  return { ...p, owner };
}

/** Sends (or replaces) the signed-in person's suggestion for a region. */
export async function propose(c: ProposalCtx, body: { region?: unknown; feature?: unknown; note?: unknown }, rawLength: number): Promise<ProposalSummary> {
  if (!c.actor.owner && !c.actor.permissions.has("regions")) throw new StoreError(403, "You don't have permission to suggest changes (it needs \"Create maps\").");
  if (typeof body.region !== "string" || !REGION.test(body.region)) throw new StoreError(400, "Bad map id.");
  if (rawLength > MAX_PROPOSAL_BYTES) throw new StoreError(413, "That suggestion is too big.");
  const f = body.feature as { id?: unknown } | null;
  if (!f || typeof f !== "object" || f.id !== body.region) throw new StoreError(422, `The suggested map must have the id "${body.region}".`);
  const bad = c.schemaProblem(f);
  if (bad) throw new StoreError(422, `The suggestion doesn't match the map schema: ${bad.message}`, { schemaErrors: bad.errors });
  const cur = await c.region(body.region);
  if (!cur) throw new StoreError(404, `There's no map "${body.region}" to suggest changes to.`);
  const id = `${body.region}~${c.actor.id}`;
  const mine = (await summaries(c)).filter((s) => s.by?.id === c.actor.id && s.status === "pending" && s.id !== id);
  if (mine.length >= MAX_PENDING_PER_PERSON) throw new StoreError(429, `You already have ${MAX_PENDING_PER_PERSON} suggestions waiting. Withdraw one first.`);
  const p: Proposal = {
    id,
    region: body.region,
    by: { id: c.actor.id, login: c.actor.login },
    at: new Date().toISOString(),
    note: clipMeta(body.note, NOTE_MAX, NOTE_MAX_JSON_BYTES),
    owner: cur.owner,
    base: cur.sha,
    status: "pending",
    feature: f,
  };
  await save(c, p);
  const summary = summaryOf(p);
  return summary;
}

/**
 * Declines (with an optional reason) or marks accepted. Only people who may edit the region, as it is now.
 * `at` is when the version they looked at was sent: sending again replaces a suggestion under the same id, and a version
 * the reviewer never saw mustn't be decided with it. Left out by admin pages loaded before it existed: then not checked.
 */
export async function decide(c: ProposalCtx, id: string, status: "accepted" | "declined", reason?: unknown, at?: unknown): Promise<ProposalSummary> {
  const p = await load(c, id);
  const cur = await c.region(p.region);
  // A region deleted since: whoever could see the suggestion may close it, as the stored owner.
  const owner = cur?.owner ?? p.owner;
  // Someone who can edit the region may propose too (to leave the final say to somebody else), but never decides their own.
  if (p.by.id === c.actor.id) throw new StoreError(403, "You can't accept or decline your own suggestion: someone else has to. (You can withdraw it.)");
  if (!mayReview(c.actor, owner)) throw new StoreError(403, `You can't decide suggestions for "${p.region}": someone else created it.`);
  if (p.status !== "pending") throw new StoreError(409, `That suggestion was already ${p.status}.`);
  // Different either way: a newer one is stored, or (KV is read from a cache) not here yet. Neither may be written over.
  if (at !== undefined && at !== p.at) throw new StoreError(409, `${p.by.login} has sent a newer version of this suggestion, so it is still waiting. Review it again (a new version can take a minute to show up).`);
  const why = status === "declined" ? clipMeta(reason, REASON_MAX, REASON_MAX_JSON_BYTES) : "";
  const next: Proposal = { ...p, owner, status, decidedBy: c.actor.login, decidedAt: new Date().toISOString(), ...(why ? { reason: why } : {}) };
  await save(c, next);
  const summary = summaryOf(next);
  return summary;
}

/** Withdraws one's own suggestion, or clears a decided one away (the reviewer or the sender). */
export async function remove(c: ProposalCtx, id: string): Promise<void> {
  const p = await load(c, id);
  const cur = p.by.id !== c.actor.id && p.status !== "pending" ? await c.region(p.region) : null;
  const owner = cur?.owner ?? p.owner;
  if (p.by.id !== c.actor.id && !(p.status !== "pending" && mayReview(c.actor, owner))) throw new StoreError(403, "Only the person who sent a suggestion can withdraw it.");
  await store(c).delete(keyOf(id));
}
