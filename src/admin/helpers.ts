/**
 * Small helpers with no DOM in them that several admin tabs repeated: the timestamp written into saved files,
 * singular/plural counts, the region colour fallback, a bounded-parallel loop, and the cache of parsed files
 * (by blob SHA) that regions and pins are both read through.
 */
import { REGION_COLOR } from "../shared/region.ts";
import { keep, readKept } from "./blob-store.ts";
import type { GitHub } from "./github.ts";

type TreeFile = Awaited<ReturnType<GitHub["listTree"]>>[number];

/** Now, as ISO 8601 UTC without milliseconds: the `updated` stamp of a saved file. */
export const stamp = (): string => new Date().toISOString().replace(/\.\d+Z$/, "Z");

/** "1 region", "3 regions". */
export const plural = (n: number, what: string): string => `${n} ${what}${n === 1 ? "" : "s"}`;

/** A region's colour, or grey when it isn't a #rrggbb value. */
export const safeColor = (c: unknown): string => (typeof c === "string" && REGION_COLOR.test(c) ? c : "#888888");

/** Runs `work` on every item, at most `limit` at a time. */
export async function pool<T>(items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await work(items[next++]);
    }),
  );
}

export interface Parsed<F> {
  feature: F | null;
  problem?: string;
}

/** One loaded content file: what the tab keeps per region or pin. */
export interface Loaded<F> {
  id: string;
  path: string;
  /** Blob SHA when loaded, to notice concurrent edits. */
  sha: string;
  feature: F | null;
  problem?: string;
  /** The file couldn't be downloaded, so nothing is known about it: loading again may be all it takes. */
  unread?: boolean;
}

/**
 * Reads every `.json` file in `files`, the listing of `folder` (at most 8 at a time), and parses it with `parse`, which returns the feature and
 * what is wrong with it, or throws for a file that isn't of the right kind. A blob never changes, so parsed files are
 * cached by SHA in `cache`; a reload after a save only reads the file that changed, and files no longer current are
 * forgotten. The first load starts from the files this browser kept from the last visit (blob-store.ts). Each entry gets a copy of the cached feature, so editing an entry in memory can't change the cache.
 * The result is sorted by id.
 */
export async function loadParsed<F>(gh: GitHub, folder: string, files: TreeFile[], cache: Map<string, Parsed<F>>, parse: (text: string) => Parsed<F>, badFile: string): Promise<Loaded<F>[]> {
  const loaded: Loaded<F>[] = [];
  const kept = cache.size ? new Map<string, string>() : await readKept(gh.repo, folder, files.map((f) => f.sha));
  const fresh = new Map<string, string>();
  await pool(files, 8, async (f) => {
    const id = f.name.slice(0, -5);
    let hit = cache.get(f.sha);
    if (!hit) {
      try {
        const text = kept.get(f.sha) ?? (await gh.readBlob(f.sha));
        if (!kept.has(f.sha)) fresh.set(f.sha, text);
        try {
          hit = parse(text);
        } catch {
          hit = { feature: null, problem: badFile };
        }
        cache.set(f.sha, hit);
      } catch (e) {
        loaded.push({ id, path: f.path, sha: "", feature: null, problem: `It couldn't be downloaded (${(e as Error).message}). The saved file may be fine.`, unread: true });
        return;
      }
    }
    loaded.push({ id, path: f.path, sha: f.sha, feature: hit.feature ? structuredClone(hit.feature) : null, problem: hit.problem });
  });
  const current = new Set(files.map((f) => f.sha));
  for (const k of cache.keys()) if (!current.has(k)) cache.delete(k);
  void keep(gh.repo, folder, fresh, current);
  loaded.sort((a, b) => a.id.localeCompare(b.id));
  return loaded;
}
