/**
 * The save log: who changed what in content/, and when, as the admin API's GET /history serves it.
 * The Regions tab's version history and the activity feed both read it; they share these types and
 * helpers so neither has to re-parse GitHub's commit format.
 */

/** One save: a commit on the content branch. */
export interface HistoryEntry {
  sha: string;
  /** The save this one built on (its first parent); null for the very first. */
  parent?: string | null;
  /** ISO time of the commit. */
  date: string;
  /** Who made it. `id` is the GitHub account id when GitHub knows the account (a commit by a bot or an unlinked email has none). */
  author: { login: string; id: number | null };
  /** The commit message (first 300 characters). */
  message: string;
  /** Changed files, only when asked for with `files=1`. */
  files?: { path: string; status: "added" | "modified" | "removed" | "renamed" }[];
}

export interface HistoryPage {
  entries: HistoryEntry[];
  /** Pass as `page` to get older saves, or null when there are no more. */
  next: number | null;
}

export const HISTORY_MAX_LIMIT = 50;
/** `files=1` costs one GitHub request per save, so it covers fewer saves per page. */
export const HISTORY_MAX_WITH_FILES = 20;

/** The region id of a changed file (`content/regions/<id>.json`), or null for any other file. */
export function regionIdOf(path: string): string | null {
  const m = /^content\/regions\/([^/]+)\.json$/.exec(path);
  return m ? m[1] : null;
}

/**
 * Written by the admin API at the end of every commit the admin/editor page makes. It is how the Deploys list tells a
 * deploy that came from the page (a map or region save) from one caused by a code push: author and committer can't,
 * because a developer's own commits carry the same noreply address.
 */
export const PAGE_COMMIT_TRAILER = "Made-with: admin-page";

/** The commit message with the page trailer appended (once). */
export const withPageTrailer = (message: string): string => (isPageCommit(message) ? message : `${message.replace(/\s+$/, "")}\n\n${PAGE_COMMIT_TRAILER}`);

/** Was this commit made by the admin/editor page? */
export const isPageCommit = (message: string | null | undefined): boolean => (message ?? "").split("\n").some((l) => l.trim() === PAGE_COMMIT_TRAILER);

/** The message as people wrote it, without the page trailer. */
export const withoutPageTrailer = (message: string): string => message.split("\n").filter((l) => l.trim() !== PAGE_COMMIT_TRAILER).join("\n").replace(/\s+$/, "");

/**
 * The workflow runs the Deploys list shows: pushes of commits the page made. Scheduled and manually started runs carry
 * the branch's latest commit message, so a nightly run after a page save would otherwise look like the page's own.
 */
export function pageRuns<T extends { event?: string; head_commit?: { message: string } | null }>(runs: T[]): T[] {
  return runs.filter((r) => r.event === "push" && isPageCommit(r.head_commit?.message));
}
