/**
 * "Not live yet": which saved changes the live site doesn't have. Every deploy writes its commit to version.txt on the live site; the
 * saves made after that commit (from the save log) are the ones waiting. This keeps that list (src/shared/live.ts does the sums),
 * gives region cards, pin rows and markers and slot rows their "Not live yet" badge, and gives the strip its "3 changes waiting to go
 * live · about 4 min" line. While anything waits it re-reads version.txt every 20 seconds or so (slower and slower, and not at all while
 * the tab is hidden) and stops once the live site has caught up. No other polling.
 */
import { h, SITE } from "./dom.ts";
import type { GitHub, WorkflowRun } from "./github.ts";
import type { HistoryEntry } from "../shared/history.ts";
import { changedSlots, deployEta, parseVersion, pollDelay, sameCommit, savesAfterLive, waitingFrom, waitingShort, waitingText, type Waiting } from "../shared/live.ts";
import type { SlotsFile } from "../shared/types.ts";

export interface LiveDeps {
  gh: () => GitHub;
  /** The slots as the page has them now. */
  slots: () => SlotsFile;
  /** Recent deploy runs (newest first), for the time estimate. */
  runs: () => WorkflowRun[];
  /** Something changed: redraw the cards and the strip. */
  changed: () => void;
}

interface State {
  /** The live commit, or null when unknown (no version.txt, a test branch): then nothing is flagged. */
  live: string | null;
  /** Saves after the live commit, newest first. */
  saves: HistoryEntry[];
  waiting: Waiting | null;
  slots: Set<string>;
}

const EMPTY: State = { live: null, saves: [], waiting: null, slots: new Set() };
let deps: LiveDeps;
let state: State = EMPTY;
/** Which refresh is current: an older one that finishes late is dropped. */
let run = 0;
let timer = 0;
let misses = 0;

export const initLive = (d: LiveDeps): void => {
  deps = d;
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.waiting?.saves) {
      clearTimeout(timer);
      void tick();
    }
  });
};

/** Changes only deploy from the default branch; on a test branch nothing is "waiting". */
const enabled = (): boolean => !!deps && deps.gh().branch === deps.gh().defaultBranch;

/** The commit the live site was built from (version.txt), or null when it can't be read. */
export async function readLiveCommit(): Promise<string | null> {
  try {
    const r = await fetch(new URL(`version.txt?nocache=${Date.now()}`, SITE), { cache: "no-store" });
    return r.ok ? parseVersion(await r.text()) : null;
  } catch {
    return null;
  }
}

const dateCache = new Map<string, string | null>();
async function commitDate(sha: string): Promise<string | null> {
  if (dateCache.has(sha)) return dateCache.get(sha)!;
  try {
    const gh = deps.gh();
    const c = await gh.request<{ committer?: { date?: string }; author?: { date?: string } }>(`/repos/${gh.repo}/git/commits/${sha}`);
    const date = c.committer?.date ?? c.author?.date ?? null;
    dateCache.set(sha, date);
    return date;
  } catch {
    /* unknown for now (not cached, so the next check asks again): the log alone has to place the commit */
    return null;
  }
}

const filesCache = new Map<string, HistoryEntry["files"]>();
/** The most waiting saves worth reading the files of (each one costs the API a request). */
const MAX_SAVES = 60;

/** The saves after `live`, newest first, each with its changed files. */
async function savesSince(live: string, date: string | null): Promise<HistoryEntry[] | null> {
  const gh = deps.gh();
  const since = date && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(date) ? date : undefined;
  // The newest saves, without files: cheap, and enough to see which are new to us.
  const all: HistoryEntry[] = [];
  for (let page: number | null = 1; page && all.length < MAX_SAVES; ) {
    const r = await gh.history({ limit: 50, page, since });
    all.push(...r.entries);
    page = r.next;
    if (all.some((e) => sameCommit(e.sha, live))) break;
  }
  const after = savesAfterLive(all, { sha: live, date });
  if (!after) return null;
  const waiting = after.slice(0, MAX_SAVES);
  // Files are only in the log when asked for, one request per save: fetch just the newest saves we haven't read before.
  const need = waiting.reduce((n, e, i) => (filesCache.has(e.sha) ? n : i + 1), 0);
  // (The same page size for every page, or the pages wouldn't line up.)
  const limit = Math.min(20, need);
  for (let got = 0, page = 1; got < need; page++) {
    const r = await gh.history({ limit, page, files: true, since });
    for (const e of r.entries) filesCache.set(e.sha, e.files ?? []);
    got += r.entries.length;
    if (!r.entries.length || r.next === null) break;
  }
  return waiting.map((e) => ({ ...e, files: filesCache.get(e.sha) ?? [] }));
}

/** Which slots the waiting saves changed: the live slots.json against the current one. */
async function slotsChanged(live: string, w: Waiting): Promise<Set<string>> {
  if (!w.slotsFile && !w.maps.size) return new Set();
  try {
    const before = await deps.gh().readFileAt("content/slots.json", live);
    return changedSlots(before ? (JSON.parse(before) as SlotsFile) : null, deps.slots(), w.maps);
  } catch {
    return new Set();
  }
}

async function compute(live: string, mine: number): Promise<void> {
  const saves = await savesSince(live, await commitDate(live));
  if (mine !== run) return;
  if (!saves) return void set(EMPTY);
  const waiting = waitingFrom(saves);
  const slots = await slotsChanged(live, waiting);
  if (mine !== run) return;
  set({ live, saves, waiting, slots });
}

function set(next: State): void {
  state = next;
  clearTimeout(timer);
  if (state.waiting?.saves) {
    misses = 0;
    timer = window.setTimeout(() => void tick(), pollDelay(misses++));
  }
  deps.changed();
}

/** Works out again what is waiting. Called when the page has loaded and after every save. Never throws. */
export async function refreshLive(): Promise<void> {
  const mine = ++run;
  try {
    if (!enabled()) return void (state !== EMPTY && set(EMPTY));
    const live = await readLiveCommit();
    if (mine !== run) return;
    if (!live) return void (state !== EMPTY && set(EMPTY));
    await compute(live, mine);
  } catch {
    /* The badges are a hint: if the log can't be read they simply don't show. */
    if (mine === run && state !== EMPTY) set(EMPTY);
  }
}

/** One check of version.txt while something waits: when the live commit moved, drop what it caught up with. */
async function tick(): Promise<void> {
  if (document.hidden || !state.waiting?.saves) return;
  const mine = ++run;
  const live = await readLiveCommit();
  if (mine !== run) return;
  if (live && live !== state.live) {
    misses = 0;
    // Usually the new live commit is one of the saves we know: everything up to it is live now.
    const at = state.saves.findIndex((s) => sameCommit(s.sha, live));
    if (at >= 0) {
      const saves = state.saves.slice(0, at);
      const waiting = waitingFrom(saves);
      const slots = saves.length ? await slotsChanged(live, waiting) : new Set<string>();
      if (mine !== run) return;
      return void set({ live, saves, waiting, slots });
    }
    try {
      return void (await compute(live, mine));
    } catch {
      // A failed read mustn't end the polling: fall through and check again later.
      if (mine !== run) return;
    }
  }
  clearTimeout(timer);
  timer = window.setTimeout(() => void tick(), pollDelay(misses++));
}

/* ── What the page shows ── */

export type LiveKind = "region" | "pin" | "slot";

/** Was this saved, but isn't on the live site yet? */
export function notLive(kind: LiveKind, id: string): boolean {
  const w = state.waiting;
  if (!w?.saves) return false;
  return kind === "region" ? w.regions.has(id) : kind === "pin" ? w.pins.has(id) : state.slots.has(id);
}

export const NOT_LIVE_HINT = "Saved, but the live site doesn't have it yet: embeds show the earlier version until the deploy finishes.";

/** The "Not live yet" badge, or null when it's live (or nothing is known). */
export function notLiveBadge(kind: LiveKind, id: string): HTMLElement | null {
  return notLive(kind, id) ? h("span", { className: "badge notlive", textContent: "Not live yet", title: NOT_LIVE_HINT, dataset: { notLive: `${kind}:${id}` } }) : null;
}

/** The strip's words while saved changes wait for the deploy, or null when nothing waits. */
export function liveWaiting(): { long: string; short: string } | null {
  const n = state.waiting?.saves ?? 0;
  if (!n || !enabled()) return null;
  const eta = deployEta(deps.runs());
  return { long: waitingText(n, eta), short: waitingShort(n, eta) };
}
