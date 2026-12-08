/** Request and response helpers for the admin API: JSON and plain-text responses, error logging, CORS, the sign-in return check, capped body readers, schema errors. */
import { schemaProblems } from "../../src/shared/schema-errors.ts";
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
 * The hand-kept copy of authCallback (auth.ts) calls it as fantasy-timeline's calls its logError (worker/src/http.ts);
 * that one also logs the message and stack, this one doesn't.
 */
export function logError(where: string, e: unknown): void {
  console.error(`admin API: ${where}:`, e instanceof Error ? e.name : typeof e);
  if (globalThis.process?.env?.ADMIN_API_DEBUG) console.error(e);
}

const allowedUrls = (env: Env) =>
  env.ADMIN_URLS.split(",")
    .map((s) => s.trim())
    .filter(Boolean);

// Copied as returnAllowed in fantasy-timeline worker/src/http.ts (https://github.com/Flanz1/fantasy-timeline/blob/master/worker/src/http.ts), kept by hand; last compared at 22c4fce (fantasy-timeline#44).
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

// Copied as corsHeaders in fantasy-timeline worker/src/http.ts (https://github.com/Flanz1/fantasy-timeline/blob/master/worker/src/http.ts), kept by hand; last compared at 22c4fce (fantasy-timeline#44).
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

/** How many schema errors a response lists (a file can be mostly wrong; the message still counts them all). */
export const MAX_SCHEMA_ERRORS = 100;

/** Longest schema error line a response carries: a line can quote a field name from the request, which has no length limit. */
export const MAX_SCHEMA_LINE = 300;

const clip = (s: string) => (s.length > MAX_SCHEMA_LINE ? `${s.slice(0, MAX_SCHEMA_LINE - 1)}…` : s);

/** A file that fails its schema: one line for the message, and every error as `npm run validate` lists them. */
export interface SchemaFailure {
  /** "<file> doesn't match its schema: <where> <what>", naming the first error and how many more there are. */
  message: string;
  /** "<file>: <where> <what>", one per error (at most MAX_SCHEMA_ERRORS). */
  errors: string[];
}

/** Null when `data` matches the schema; otherwise what is wrong, worded as the build words it (src/shared/schema-errors.ts). */
export function schemaError(v: ValidateFn, data: unknown, file: string): SchemaFailure | null {
  if (v(data)) return null;
  // Count every error, but word only the ones the response lists: a hostile body can fail in tens of thousands of places.
  const raw = (v.errors ?? []).filter((e) => e.keyword !== "if");
  const shown = schemaProblems(raw.slice(0, MAX_SCHEMA_ERRORS));
  const more = raw.length - 1;
  const first = shown[0] ? `: ${clip(`${shown[0].at} ${shown[0].msg}`)}${more > 0 ? `, and ${more} more problem${more === 1 ? "" : "s"}` : ""}` : "";
  // A file's path is bounded by the access patterns except a map file's, so it is cut too.
  return { message: `${clip(file)} doesn't match its schema${first}.`, errors: shown.map((p) => clip(`${file}: ${p.at} ${p.msg}`)) };
}
