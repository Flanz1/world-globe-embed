/**
 * Rate limits for the public admin API, kept apart from the handler so the endpoints other features add
 * only have to be listed in `bucketFor`.
 *
 * Two layers:
 *  - Cloudflare's rate-limiting binding (`RATE_LIMITER`, see wrangler.toml), which counts across every
 *    Worker instance. Optional: without it only the second layer applies.
 *  - A small fixed-window counter per Worker instance, always on. It's weaker (each instance counts for
 *    itself) but needs no setup and is what the tests exercise.
 *
 * Hand-kept copy, shared with fantasy-timeline (https://github.com/Flanz1/fantasy-timeline/blob/master/worker/src/ratelimit.ts).
 * The two copies are kept in step by hand: change both in paired PRs. scripts/check-copies.mjs compares them (comments
 * left out); last compared at 9c9eafa (fantasy-timeline).
 * Known difference: the header wording only. GENERAL is 900 requests a minute in both (the timeline's 300 was drift, raised to
 * 900 in its paired PR). See docs/architecture/02-embed-contract.md, "Hand-kept copies".
 */

export interface RateLimiter {
  limit(opts: { key: string }): Promise<{ success: boolean }>;
}

interface Bucket {
  max: number;
  windowMs: number;
}

/** Sign-in endpoints: nobody needs more than a handful a minute. */
const AUTH: Bucket = { max: 20, windowMs: 60_000 };
/** Everything else: a big save is a few hundred small requests, so this is generous. */
const GENERAL: Bucket = { max: 900, windowMs: 60_000 };

const windows = new Map<string, { start: number; count: number }>();
export const MAX_KEYS = 5000;

/** Forget all counters (tests). */
export function resetRateLimits(): void {
  windows.clear();
}

/** Number of tracked rate-limit keys (tests). */
export function rateLimitSize(): number {
  return windows.size;
}

function bucketFor(path: string): { name: string; bucket: Bucket } {
  return path.startsWith("/auth/") ? { name: "auth", bucket: AUTH } : { name: "api", bucket: GENERAL };
}

/**
 * Whether this request is over its limit. `ip` is the caller's address; Cloudflare always sends it, so a
 * request without one isn't coming through Cloudflare (a test run) and isn't counted. `authLimiter` is the
 * binding with the sign-in limit (a binding has one limit for all its keys); without it sign-ins use `limiter`.
 */
export async function rateLimited(ip: string | null, path: string, limiter?: RateLimiter, authLimiter?: RateLimiter): Promise<boolean> {
  if (!ip) return false;
  const { name, bucket } = bucketFor(path);
  const now = Date.now();
  const key = `${name}:${ip}`;
  const w = windows.get(key);
  if (!w || now - w.start >= bucket.windowMs) {
    if (w) windows.delete(key);
    windows.set(key, { start: now, count: 1 });
  } else if (++w.count > bucket.max) return true;
  if (windows.size > MAX_KEYS) {
    const maxWindow = Math.max(AUTH.windowMs, GENERAL.windowMs);
    for (const [k, entry] of windows) {
      if (now - entry.start < maxWindow) break;
      windows.delete(k);
    }
    for (const k of windows.keys()) {
      if (windows.size <= MAX_KEYS) break;
      windows.delete(k);
    }
  }
  const binding = name === "auth" ? (authLimiter ?? limiter) : limiter;
  if (binding) {
    try {
      if (!(await binding.limit({ key })).success) return true;
    } catch {
      /* A limiter outage must never take the API down with it. */
    }
  }
  return false;
}
