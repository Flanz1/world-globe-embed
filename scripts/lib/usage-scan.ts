/**
 * Reads the wiki's published notes and finds the embeds of this site in them (the part of scripts/embed-usage.ts that talks to
 * the network; `fetch` is a parameter so the tests use a fake wiki).
 *
 * The wiki is a Quartz site, built from the public repository LoopSimon/Garmeley (read only for us):
 *  - `<site>/static/contentIndex.json` lists every published note (`slug`, `filePath`, `title`), after Quartz's ignore
 *    patterns and drafts. Its `content` is the note's text with the HTML taken out, so the `<iframe>`s aren't in it.
 *  - So each listed note is read as it is written: `https://raw.githubusercontent.com/<repo>/<ref>/<filePath>`, the
 *    Markdown with its iframes, from GitHub's CDN (the default branch unless a ref is given).
 *  - A note's address on the wiki is `<site>/<slug>`.
 *  - Folder pages (`<folder>/index.md`) that Quartz makes itself aren't in the repository, so a 404 there is skipped. A 404 on any
 *    other note counts as a failure: a renamed or private repository must fail the scan, not publish an empty usage.json.
 * Requests go a few at a time, with a generic User-Agent.
 */
import { findEmbeds, noteTitle, noteUrl, parseUsage, type UsageFile, type UsageNote } from "../../src/shared/usage.ts";

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export const USER_AGENT = "embed-usage-scan/1.0";

/** The wiki's source repository, where the notes' Markdown is read. */
export const WIKI_REPO = "LoopSimon/Garmeley";

/** `fetcher`, giving up on each request (body included) after `ms`, so a stalled server can never hold up a deploy. */
export const withTimeout =
  (fetcher: Fetcher, ms: number): Fetcher =>
  (url, init = {}) =>
    fetcher(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms) });

/** One published note: where it is on the wiki (`slug`), its file in the repository (`path`) and its title. */
export interface WikiNote {
  slug: string;
  path: string;
  title: string;
}

/** The published notes (Markdown files only), from the wiki's content index, sorted by path. */
export async function listNotes(siteUrl: string, fetcher: Fetcher): Promise<WikiNote[]> {
  const base = siteUrl.replace(/\/+$/, "");
  const r = await fetcher(`${base}/static/contentIndex.json`, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
  if (!r.ok) throw new Error(`The wiki's content index answered ${r.status}`);
  let index: unknown;
  try {
    index = await r.json();
  } catch {
    throw new Error("The wiki's content index isn't JSON (is it a Quartz site?)");
  }
  if (!index || typeof index !== "object" || Array.isArray(index)) throw new Error("The wiki's content index isn't what Quartz writes");
  const notes: WikiNote[] = [];
  for (const [key, v] of Object.entries(index)) {
    const e = (v ?? {}) as { slug?: unknown; filePath?: unknown; title?: unknown };
    const path = typeof e.filePath === "string" ? e.filePath : "";
    if (!/\.md$/i.test(path) || path.split("/").some((s) => s === ".." || s === "")) continue;
    const slug = typeof e.slug === "string" ? e.slug : key;
    notes.push({ slug, path, title: typeof e.title === "string" && e.title.trim() ? e.title : noteTitle(path) });
  }
  return notes.sort((a, b) => a.path.localeCompare(b.path));
}

const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

/** One note's Markdown from the wiki's repository, or null when it isn't there (404). */
export async function readNote(repo: string, ref: string, path: string, fetcher: Fetcher): Promise<string | null> {
  const r = await fetcher(`https://raw.githubusercontent.com/${repo}/${encodeURIComponent(ref)}/${encodePath(path)}`, { headers: { "User-Agent": USER_AGENT } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${path}: answered ${r.status}`);
  return r.text();
}

export interface ScanOptions {
  /** The wiki (https://wiki.garmeley.com). */
  siteUrl: string;
  /** Its source repository (default WIKI_REPO) and the branch, tag or commit to read (default HEAD, its default branch). */
  repo?: string;
  ref?: string;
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

/** A folder's page (`Politics/index.md`, or the home page): Quartz may make it without a file in the repository. */
const isFolderPage = (path: string) => /(^|\/)index\.md$/i.test(path);

/** Reads every published note and returns the usage file; throws when the site can't be read (or too many notes fail). */
export async function scanSite(o: ScanOptions): Promise<UsageFile> {
  const log = o.log ?? (() => {});
  const base = o.siteUrl.replace(/\/+$/, "");
  const repo = o.repo ?? WIKI_REPO;
  const ref = o.ref ?? "HEAD";
  const tries = o.tries ?? 3;
  const pause = o.pause ?? 500;
  let list: WikiNote[] = [];
  for (let t = 1; ; t++) {
    try {
      list = await listNotes(base, o.fetcher);
      break;
    } catch (e) {
      if (t >= tries) throw e;
      log(`Couldn't read the content index (${(e as Error).message}), trying again`);
      await sleep(pause * 2 ** (t - 1));
    }
  }
  if (!list.length) throw new Error("The wiki's content index lists no notes");
  const paths = list.map((n) => n.path);
  log(`Reading ${paths.length} notes of ${base} from ${repo}@${ref}`);
  const limit = o.maxFailures ?? Math.max(3, Math.ceil(paths.length * 0.02));
  const notes: UsageNote[] = [];
  const failed: string[] = [];
  let missing = 0;
  let skipped = 0;
  let next = 0;
  let done = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= paths.length || failed.length > limit) return;
      const note = list[i];
      const path = note.path;
      let text: string | null = null;
      let ok = false;
      for (let t = 1; t <= tries && !ok; t++) {
        try {
          text = await readNote(repo, ref, path, o.fetcher);
          ok = true;
        } catch (e) {
          if (t === tries) log(`Couldn't read ${path}: ${(e as Error).message}`);
          else await sleep(pause * 2 ** (t - 1));
        }
      }
      if (ok && text === null && !isFolderPage(path)) {
        log(`${path} isn't in ${repo}@${ref}`);
        missing++;
        ok = false;
      }
      if (!ok) failed.push(path);
      else if (text === null) skipped++;
      else {
        const embeds = text ? findEmbeds(text) : [];
        if (embeds.length) notes.push({ path, title: note.title, url: noteUrl(base, note.slug), embeds });
      }
      if (++done % 250 === 0) log(`${done} of ${paths.length} notes read`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, o.concurrency ?? 3) }, worker));
  if (failed.length > limit) throw new Error(`Couldn't read ${failed.length} of ${paths.length} notes${missing ? ` (${missing} of them aren't in ${repo}@${ref})` : ""}`);
  if (failed.length) log(`Skipped ${failed.length} notes that couldn't be read`);
  if (skipped) log(`Skipped ${skipped} folder pages that have no file`);
  notes.sort((a, b) => a.path.localeCompare(b.path));
  return { version: 1, generated: (o.now?.() ?? new Date()).toISOString(), site: base, scanned: paths.length - failed.length - skipped, notes };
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
