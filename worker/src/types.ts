/** The admin API's shared types: its bindings (Env), the upstream fetch, the session token's payload, and HttpError. */
import type * as comments from "./comments.ts";
import type * as proposals from "./proposals.ts";
import type { RateLimiter } from "./ratelimit.ts";

export interface KV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number; metadata?: unknown }): Promise<void>;
  delete(key: string): Promise<void>;
  list(opts?: { prefix?: string; limit?: number; cursor?: string }): Promise<{ keys: { name: string; metadata?: unknown }[]; list_complete?: boolean; cursor?: string }>;
}

export interface Env {
  /** owner/name of the content repository. */
  REPO: string;
  /** Branch the admin page writes to (normally the default branch). */
  BRANCH?: string;
  /** GitHub account id of the repository owner: always has every permission. */
  OWNER_ID: string;
  /** Comma-separated URL prefixes the sign-in may return to (the admin page's address, e.g. https://flanz1.github.io/world-globe-embed/admin/). */
  ADMIN_URLS: string;
  APP_ID: string;
  APP_PRIVATE_KEY: string;
  APP_CLIENT_ID: string;
  APP_CLIENT_SECRET: string;
  /** Random secret (32+ characters) that signs sessions. Changing it signs everyone out. */
  SESSION_KEY: string;
  /** People who signed in but aren't on the list yet, shown in the Users tab. Optional. */
  WAITING?: KV;
  /** Cloudflare rate-limiting binding (wrangler.toml). Optional: each Worker instance also counts on its own. */
  RATE_LIMITER?: RateLimiter;
  /** The stricter binding for the sign-in endpoints (/auth/*). Optional: without it they count against RATE_LIMITER. */
  AUTH_RATE_LIMITER?: RateLimiter;
  /** Where each account's colour theme is kept. Optional; the waiting list's namespace is used when it isn't bound. */
  PREFS?: KV;
  /** Where suggested changes are kept (src/proposals.ts). Optional; the waiting list's namespace is used when it isn't bound. */
  PROPOSALS?: proposals.ProposalKV;
  /** Where reviewer comments are kept (src/comments.ts). Optional; falls back to the proposals store, then the waiting list's. */
  COMMENTS?: comments.CommentKV;
  /** The EditingRoom Durable Object (index.ts, presence.ts). Optional: without it there are no "X is editing" notices. */
  EDITING_ROOM?: { idFromName(name: string): unknown; get(id: unknown): { fetch(req: Request): Promise<Response> } };
}

export type Upstream = (url: string, init?: RequestInit) => Promise<Response>;

export interface Prefs {
  seed: string;
  mode: "light" | "dark" | "system";
}

export interface Session {
  id: number;
  login: string;
  exp: number;
  /** 1 when the person ticked "Keep me signed in". */
  m?: 1;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
