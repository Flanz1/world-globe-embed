/** Request and response helpers for the admin API: JSON and plain-text responses, error logging, CORS, the sign-in return check, capped body readers, schema errors (and the size check before the schema). */
import { MAX_VERTICES } from "../../src/shared/geo.ts";
import { PROVINCE_BORDER_MAX } from "../../src/shared/region.ts";
import { schemaProblems, type SchemaErrorLike } from "../../src/shared/schema-errors.ts";
import type { ValidateFn } from "./generated/validators.js";
import { HttpError, type Env } from "./types.ts";

export const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers } });

/** Every plain-text response the API gives (the sign-in refusals, the hello at /, the Durable Object's refusals). As fantasy-timeline's text() (worker/src/http.ts). */
export const text = (status: number, body: string) => new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });

/**
 * Logs an error the API didn't expect (Workers Logs): a fixed "admin API: <where>:" prefix and the error's name only (or
 * the type of something thrown that isn't an Error). Never its message or stack, the request, its headers or body: any
 * of them can hold a token or someone's content. ADMIN_API_DEBUG (local runs only) prints the whole error.
 * The hand-kept copy of authCallback (auth.ts) calls it as fantasy-timeline's calls its logError (worker/src/http.ts),
 * which logs the same way since fantasy-timeline#50 ("timeline API" and TIMELINE_API_DEBUG).
 */
export function logError(where: string, e: unknown): void {
  console.error(`admin API: ${where}:`, e instanceof Error ? e.name : typeof e);
  if (globalThis.process?.env?.ADMIN_API_DEBUG) console.error(e);
}

const allowedUrls = (env: Env) =>
  env.ADMIN_URLS.split(",")
    .map((s) => s.trim())
    .filter(Boolean);

// Copied as returnAllowed in fantasy-timeline worker/src/http.ts (https://github.com/Flanz1/fantasy-timeline/blob/master/worker/src/http.ts), kept by hand; last compared at 9c9eafa.
// Intended differences: the doc comment's wording ("the admin page" / "the site") and the list allowedUrls reads
// (ADMIN_URLS here, SITE_URLS there).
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

// Copied as corsHeaders in fantasy-timeline worker/src/http.ts (https://github.com/Flanz1/fantasy-timeline/blob/master/worker/src/http.ts), kept by hand; last compared at 9c9eafa.
// Intended differences: the list allowedUrls reads (ADMIN_URLS here, SITE_URLS there).
export function corsHeaders(req: Request, env: Env): Record<string, string> {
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

export const ownerId = (env: Env) => Number(env.OWNER_ID);
export const repoPath = (env: Env) => `/repos/${env.REPO}`;
export const branchOf = (env: Env) => env.BRANCH || "main";

export async function readJson<T>(r: Response | Request): Promise<T> {
  try {
    return (await r.json()) as T;
  } catch {
    return {} as T;
  }
}

/** The largest JSON body most routes take (a comment, a decline reason, the theme, a branch move): far over what the admin page sends. */
export const MAX_SMALL_BODY = 64 * 1024;
/** POST /git/trees: up to MAX_CHANGED_FILES entries of a path and a hash each. */
export const MAX_TREE_BODY = 1024 * 1024;
/** POST /git/commits: the message is cut to 1,900 characters, but the page may send a longer one. */
export const MAX_COMMIT_BODY = 256 * 1024;

/**
 * The request body as UTF-8 text, refused with 413 once it is over `maxBytes`: by its Content-Length header first, then
 * while it streams in, so a body that lies about (or leaves out) its length is never held in memory whole.
 */
export async function readBodyText(req: Request, maxBytes: number, tooBig: string): Promise<string> {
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

/** A JSON body of at most `maxBytes` (413 over it); anything that isn't a JSON object is refused with 400. As fantasy-timeline's readObject (worker/src/http.ts). */
export async function readObject(r: Request, maxBytes = MAX_SMALL_BODY): Promise<Record<string, unknown>> {
  const raw = await readBodyText(r, maxBytes, "That request is too big.");
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "That request isn't JSON.");
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new HttpError(400, "That request isn't a JSON object.");
  return v as Record<string, unknown>;
}

/**
 * The request body as text, refused with 413 when it is over `max`: by its Content-Length header and streamed size first, then by
 * `measure`d size (callers differ: the suggestion limit counts UTF-8 bytes, the upload limit UTF-16 code units; uploads are base64,
 * so their bytes and code units are the same count).
 */
export async function readCapped(req: Request, max: number, tooBig: string, measure: (text: string) => number): Promise<{ text: string; size: number }> {
  const text = await readBodyText(req, max, tooBig);
  const size = measure(text);
  if (size > max) throw new HttpError(413, tooBig);
  return { text, size };
}

export function decodeParam(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    throw new HttpError(400, "Bad URL.");
  }
}

/*
 * Schema errors: sizeProblem, then the schema (schemaError).
 *
 * Ported from fantasy-timeline worker/src/check.ts (sizeProblem) and scripts/build-worker-validators.mjs (appendErrors)
 * as of its PR #50; kept by hand. Intended differences:
 *  - The per-list caps (MAX_ITEMS) are this repository's field names and schema limits, not the timeline's.
 *  - Geometry lists (GEOMETRY_ITEMS): the lists inside them are counted too (the timeline has no lists of lists), and a
 *    position counts once, without its two numbers. See MAX_ENTRIES.
 *  - An object under a field in MAX_FIELDS (the slots map) may hold more than MAX_KEYS fields.
 *  - A refusal is worded "<where> <what>", as schema errors are (src/shared/schema-errors.ts), so it reads as one.
 *  - schemaError takes no `what`: the message starts with the file's path, as before.
 * Identical in both repositories: MAX_SCHEMA_ERRORS, MAX_SCHEMA_LINE and clip; schemaError's single pass over the
 * errors (count, keep the first MAX_SCHEMA_ERRORS, then v.errors = null), and appendErrors in the generated preamble.
 */

/** How many schema errors a response lists (a file can be mostly wrong; the message still counts them all). */
export const MAX_SCHEMA_ERRORS = 100;

/** Longest schema error line a response carries: a line can quote a field name from the request, which has no length limit. */
export const MAX_SCHEMA_LINE = 300;

const clip = (s: string) => (s.length > MAX_SCHEMA_LINE ? `${s.slice(0, MAX_SCHEMA_LINE - 1)}…` : s);

/*
 * Sizes checked before the schema (sizeProblem). The schema validator lists every error, and a body of a few MB can fail
 * in a million places (each error is an object of about 290 bytes, measured in Node: far over a Worker's 128 MB), so any
 * list the schema looks into is held to a size the schema refuses anyway, or that no real file comes near.
 */

/** Fields in any one object: the schemas' objects have at most 35 (a region's properties). */
export const MAX_KEYS = 100;
/** The schemas look no deeper than 6 levels (geometry.coordinates.0.0.0.1, a MultiPolygon's latitude), so nothing deeper is counted. */
export const MAX_DEPTH = 8;
/**
 * List entries and fields in the whole file, counted together. The lists below are limited one at a time, but they
 * multiply (200 categories of 5,000 regions each), and an entry can fail the schema in about two places (a position in
 * both its numbers), so 100,000 holds a refused save's errors to some 60 MB.
 *
 * Geometry is counted by its polygons, rings and positions; a position counts once, as an entry of its ring, and its two
 * numbers aren't counted (counting them, as the timeline counts every list entry, would refuse a region of 30,000
 * vertices). A region at MAX_VERTICES then counts 70,000 plus three per ring (its closing position, its entry in its
 * polygon, and at most one polygon), plus at most about 13,000 for its other lists and province borders: it fits with up
 * to 5,600 rings, 12.5 vertices a ring on average. The real regions average 57 positions a ring; the biggest counts 10,700
 * (31,800 if every number were counted).
 */
export const MAX_ENTRIES = 100_000;

/** The most entries a list may hold, by the field it is in (wherever that field is: "regions" is a category's list and a layer group's). */
export const MAX_ITEMS: Readonly<Record<string, number>> = {
  // access.json: the schema's maxItems; a person's permissions have no maxItems, but there are 6 and they must differ.
  users: 500,
  permissions: 20,
  // categories.json; "regions" is also a layer group's list (16).
  categories: 200,
  pinned: 5000,
  regions: 5000,
  // Regions: the legend is 96, the linked maps' legend 192.
  legend: 192,
  partLegend: 1000,
  partLabels: 1000,
  partLabelHidden: 1000,
  partContested: 1000,
  partOccupied: 1000,
  partLocked: 1000,
  partLabelOffsets: 1000,
  annotations: 120,
  frame: 4,
  at: 2,
  anchor: 2,
  labelAt: 2,
  linked: 23,
  layerGroups: 8,
  under: 8,
  // A slot's timeline and travel speeds.
  months: 60,
  dates: 200,
  travel: 6,
  // A map file's re-upload record (ALIGNMENT_HISTORY) and each entry's items to check by hand: the schema's maxItems.
  alignments: 10,
  flagged: 200,
  // Geometry: the list itself (see GEOMETRY_ITEMS for the lists inside it). A region's polygons or rings, a route's
  // positions or lines, a pin's position.
  coordinates: MAX_VERTICES + 1,
  provinceBorders: 500,
};

/**
 * Geometry lists, and the most entries each list inside them may hold: a polygon's rings or a ring's positions
 * (MAX_VERTICES plus the closing one), a province border's positions (the schema's maxItems). Every list in them is
 * counted, positions once each (MAX_ENTRIES); an object in one isn't looked into (the schema wants numbers or lists there).
 */
export const GEOMETRY_ITEMS: Readonly<Record<string, number>> = { coordinates: MAX_VERTICES + 1, provinceBorders: PROVINCE_BORDER_MAX };

/** Objects that are maps rather than records, by the field they are in, and the most fields each may hold: slots.json's slots (no real file comes near). */
export const MAX_FIELDS: Readonly<Record<string, number>> = { slots: 5000 };

/** A position: a list of at most two things, none of them a list. Counted as its ring's entry; its numbers aren't. */
const isPosition = (v: unknown[]) => v.length <= 2 && !v.some(Array.isArray);

/**
 * Why `data` is too big to check against a schema, or null: "<where> <what>", as schemaProblems words an error. Only what
 * a schema would look into is counted: a list under a field none knows is refused by the schema without looking inside.
 */
export function sizeProblem(data: unknown): string | null {
  let entries = 0;
  const where = (at: string) => (at ? clip(at) : "(top level)");
  const tooMany = `(top level) has more than ${MAX_ENTRIES} list entries and fields in all`;
  const walkGeometry = (v: unknown[], at: string, max: number, inner: number, depth: number): string | null => {
    if (depth > MAX_DEPTH) return null;
    if (v.length > max) return `${where(at)} has more than ${max} entries`;
    if ((entries += v.length) > MAX_ENTRIES) return tooMany;
    for (let i = 0; i < v.length; i++) {
      const x = v[i];
      if (!Array.isArray(x) || isPosition(x)) continue;
      const p = walkGeometry(x, `${at}.${i}`, inner, inner, depth + 1);
      if (p) return p;
    }
    return null;
  };
  const walk = (v: unknown, at: string, key: string, depth: number): string | null => {
    if (depth > MAX_DEPTH || !v || typeof v !== "object") return null;
    if (Array.isArray(v)) {
      const max = Object.hasOwn(MAX_ITEMS, key) ? MAX_ITEMS[key] : undefined;
      if (max === undefined) return null;
      if (Object.hasOwn(GEOMETRY_ITEMS, key)) return walkGeometry(v, at, max, GEOMETRY_ITEMS[key], depth);
      if (v.length > max) return `${where(at)} has more than ${max} entries`;
      if ((entries += v.length) > MAX_ENTRIES) return tooMany;
      for (let i = 0; i < v.length; i++) {
        const p = walk(v[i], `${at}.${i}`, "", depth + 1);
        if (p) return p;
      }
      return null;
    }
    const keys = Object.keys(v);
    const maxKeys = Object.hasOwn(MAX_FIELDS, key) ? MAX_FIELDS[key] : MAX_KEYS;
    if (keys.length > maxKeys) return `${where(at)} has more than ${maxKeys} fields`;
    if ((entries += keys.length) > MAX_ENTRIES) return tooMany;
    for (const k of keys) {
      const p = walk((v as Record<string, unknown>)[k], at ? `${at}.${k}` : k, k, depth + 1);
      if (p) return p;
    }
    return null;
  };
  return walk(data, "", "", 0);
}

/** A file that fails its schema: one line for the message, and every error as `npm run validate` lists them. */
export interface SchemaFailure {
  /** "<file> doesn't match its schema: <where> <what>", naming the first error and how many more there are. */
  message: string;
  /** "<file>: <where> <what>", one per error (at most MAX_SCHEMA_ERRORS). */
  errors: string[];
}

/**
 * Null when `data` matches the schema; otherwise what is wrong, worded as the build words it (src/shared/schema-errors.ts).
 * A file too big to check (sizeProblem) fails with that one line instead, before the schema looks at it.
 */
export function schemaError(v: ValidateFn, data: unknown, file: string): SchemaFailure | null {
  // A file's path is bounded by the access patterns except a map file's, so it is cut too.
  const tooBig = sizeProblem(data);
  if (tooBig) return { message: `${clip(file)} doesn't match its schema: ${clip(tooBig)}.`, errors: [clip(`${file}: ${tooBig}`)] };
  if (v(data)) return null;
  // Count every error, but keep and word only the ones the response lists: a hostile body can fail in tens of thousands
  // of places. One pass, no copy of the list.
  const kept: SchemaErrorLike[] = [];
  let count = 0;
  for (const e of v.errors ?? []) {
    if (e.keyword === "if") continue;
    count++;
    if (kept.length < MAX_SCHEMA_ERRORS) kept.push(e);
  }
  // The validator keeps its last errors until it runs again; let them go now.
  v.errors = null;
  const shown = schemaProblems(kept);
  const more = count - 1;
  const first = shown[0] ? `: ${clip(`${shown[0].at} ${shown[0].msg}`)}${more > 0 ? `, and ${more} more problem${more === 1 ? "" : "s"}` : ""}` : "";
  return { message: `${clip(file)} doesn't match its schema${first}.`, errors: shown.map((p) => clip(`${file}: ${p.at} ${p.msg}`)) };
}
