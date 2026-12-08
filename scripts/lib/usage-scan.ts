/**
 * Reads the published Obsidian notes and finds the embeds of this site in them (the part of scripts/embed-usage.ts that talks to
 * the network; `fetch` is a parameter so the tests use a fake Publish site).
 *
 * How Obsidian Publish serves a site (the endpoints its own pages load, so they are as stable as the sites themselves):
 *  - The site's page has `window.siteInfo = { uid, host, customurl, … }`: the site's id and the host that serves its files.
 *  - `https://<host>/cache/<uid>` is the file list: a JSON object keyed by every published path (notes end in .md).
 *  - `https://<host>/access/<uid>/<path>` is one file; for a note it is the rendered HTML, with the iframes in it.
 * Requests go one after another (a few at a time), with a generic User-Agent, and the CDN caches all of them.
 */
import { findEmbeds, noteTitle, noteUrl, parseUsage, type UsageFile, type UsageNote } from "../../src/shared/usage.ts";

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export const USER_AGENT = "embed-usage-scan/1.0";

/** `fetcher`, giving up on each request (body included) after `ms`, so a stalled server can never hold up a deploy. */
export const withTimeout =
  (fetcher: Fetcher, ms: number): Fetcher =>
  (url, init = {}) =>
    fetcher(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms) });

export interface PublishSite {
  uid: string;
  /** Origin that serves the site's files (https://publish-01.obsidian.md). */
  files: string;
  /** Where the site's notes are read by people. */
  base: string;
}

/** The site's id and hosts, from the `window.siteInfo` line of its page (following redirects to a custom domain). */
export async function resolveSite(siteUrl: string, fetcher: Fetcher): Promise<PublishSite> {
  const r = await fetcher(siteUrl, { headers: { "User-Agent": USER_AGENT, Accept: "text/html" }, redirect: "follow" });
  if (!r.ok) throw new Error(`The site answered ${r.status}`);
  const html = await r.text();
  const m = /window\.siteInfo\s*=\s*(\{[^;]*?\});/.exec(html);
  if (!m) throw new Error("The page has no Obsidian Publish site info (is it a Publish site?)");
  const info = JSON.parse(m[1]) as { uid?: unknown; host?: unknown; customurl?: unknown };
  if (typeof info.uid !== "string" || !/^[0-9a-f]{8,64}$/i.test(info.uid)) throw new Error("The site info has no site id");
  const host = typeof info.host === "string" && /^[a-z0-9.-]+$/i.test(info.host) ? info.host : "publish.obsidian.md";
  const custom = typeof info.customurl === "string" && /^[a-z0-9.-]+$/i.test(info.customurl) ? `https://${info.customurl}` : null;
  const landed = r.url && /^https?:\/\//.test(r.url) ? r.url : siteUrl;
  return { uid: info.uid, files: `https://${host}`, base: (custom ?? landed).replace(/\/+$/, "") };
}

/** The published notes (paths ending in .md), from the site's file list. */
export async function listNotes(site: PublishSite, fetcher: Fetcher): Promise<string[]> {
  const r = await fetcher(`${site.files}/cache/${site.uid}`, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
  if (!r.ok) throw new Error(`The file list answered ${r.status}`);
  const files = (await r.json()) as unknown;
  if (!files || typeof files !== "object" || Array.isArray(files)) throw new Error("The file list isn't what Obsidian Publish serves");
  return Object.keys(files).filter((p) => /\.md$/i.test(p)).sort();
}

const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

/** One note's text (HTML as served), or null when it is gone (404). */
export async function readNote(site: PublishSite, path: string, fetcher: Fetcher): Promise<string | null> {
  const r = await fetcher(`${site.files}/access/${site.uid}/${encodePath(path)}`, { headers: { "User-Agent": USER_AGENT } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${path}: answered ${r.status}`);
  return r.text();
}

export interface ScanOptions {
  siteUrl: string;
  fetcher: Fetcher;
  /** Notes read at the same time (default 3: polite, and the CDN has them cached). */
  concurrency?: number;
  /** Tries per note before giving up on it (default 3). */
  tries?: number;
  /** Milliseconds to wait before a retry (default 500, doubling). */
  pause?: number;
  /** How many notes may fail before the whole scan counts as failed (default 2%, at least 3). */
  maxFailures?: number;
  now?: () => Date;
  log?: (line: string) => void;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Reads every published note and returns the usage file; throws when the site can't be read (or too many notes fail). */
export async function scanSite(o: ScanOptions): Promise<UsageFile> {
  const log = o.log ?? (() => {});
  const site = await resolveSite(o.siteUrl, o.fetcher);
  const paths = await listNotes(site, o.fetcher);
  if (!paths.length) throw new Error("The site has no notes");
  log(`Reading ${paths.length} notes from ${site.base}`);
  const tries = o.tries ?? 3;
  const limit = o.maxFailures ?? Math.max(3, Math.ceil(paths.length * 0.02));
  const notes: UsageNote[] = [];
  const failed: string[] = [];
  let next = 0;
  let done = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= paths.length || failed.length > limit) return;
      const path = paths[i];
      let text: string | null = null;
      let ok = false;
      for (let t = 1; t <= tries && !ok; t++) {
        try {
          text = await readNote(site, path, o.fetcher);
          ok = true;
        } catch (e) {
          if (t === tries) log(`Couldn't read ${path}: ${(e as Error).message}`);
          else await sleep((o.pause ?? 500) * 2 ** (t - 1));
        }
      }
      if (!ok) failed.push(path);
      else {
        const embeds = text ? findEmbeds(text) : [];
        if (embeds.length) notes.push({ path, title: noteTitle(path), url: noteUrl(site.base, path), embeds });
      }
      if (++done % 250 === 0) log(`${done} of ${paths.length} notes read`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, o.concurrency ?? 3) }, worker));
  if (failed.length > limit) throw new Error(`Couldn't read ${failed.length} of ${paths.length} notes`);
  if (failed.length) log(`Skipped ${failed.length} notes that couldn't be read`);
  notes.sort((a, b) => a.path.localeCompare(b.path));
  return { version: 1, generated: (o.now?.() ?? new Date()).toISOString(), site: site.base, scanned: paths.length - failed.length, notes };
}

/** The earlier usage file at `url` (the live site's), or null when there is none or it isn't one. */
export async function fetchPrevious(url: string, fetcher: Fetcher): Promise<UsageFile | null> {
  try {
    const r = await fetcher(url, { headers: { "User-Agent": USER_AGENT, "Cache-Control": "no-cache" } });
    return r.ok ? parseUsage(await r.json()) : null;
  } catch {
    return null;
  }
}

export interface RefreshResult {
  file: UsageFile | null;
  /** What `file` is: freshly scanned, the previous one kept because it is recent enough, or the previous one because the scan failed. */
  source: "scanned" | "kept" | "previous" | "none";
  /** Set when the scan failed. */
  warning?: string;
}

/**
 * Decides what usage.json to publish: a recent enough previous file is kept (so an ordinary deploy doesn't read a thousand notes);
 * otherwise the notes are scanned; and if that fails, the previous file stays (or there is none). Never throws.
 */
export async function refreshUsage(o: { scan: () => Promise<UsageFile>; previous: () => Promise<UsageFile | null>; maxAgeHours: number; now?: () => Date }): Promise<RefreshResult> {
  const now = (o.now?.() ?? new Date()).getTime();
  let prev: UsageFile | null | undefined;
  const previous = async () => (prev === undefined ? (prev = await o.previous().catch(() => null)) : prev);
  if (o.maxAgeHours > 0) {
    const p = await previous();
    const age = p ? now - Date.parse(p.generated) : Infinity;
    if (p && age >= 0 && age < o.maxAgeHours * 3600_000) return { file: p, source: "kept" };
  }
  try {
    return { file: await o.scan(), source: "scanned" };
  } catch (e) {
    const p = await previous();
    return { file: p, source: p ? "previous" : "none", warning: (e as Error).message };
  }
}
