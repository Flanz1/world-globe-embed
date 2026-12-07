/**
 * "Not live yet": which saved changes the live site doesn't have, and how long until it does. Every deploy writes its commit to
 * version.txt on the live site; the saves made after that commit are the ones waiting. Pure (no DOM, no network), so the admin
 * page's strip and cards (src/admin/live.ts) and the tests share it.
 */
import type { HistoryEntry } from "./history.ts";

/** The commit in a version.txt body (a full or abbreviated SHA), or null when it isn't one. */
export function parseVersion(text: string): string | null {
  const m = /^\s*([0-9a-f]{7,40})\s*$/i.exec(text);
  return m ? m[1].toLowerCase() : null;
}

/** Does `sha` (from the save log, full length) name the same commit as `live` (version.txt: full, or abbreviated)? */
export const sameCommit = (sha: string, live: string): boolean => !!live && sha.toLowerCase().startsWith(live.toLowerCase());

/**
 * The saves (newest first) that came after the live commit. Found by the live commit's place in the log; when the live commit
 * isn't a save (a code push, which the log doesn't list), by its date. Null when neither is known.
 */
export function savesAfterLive(saves: readonly HistoryEntry[], live: { sha: string; date?: string | null }): HistoryEntry[] | null {
  const at = saves.findIndex((s) => sameCommit(s.sha, live.sha));
  if (at >= 0) return saves.slice(0, at);
  const t = live.date ? Date.parse(live.date) : NaN;
  if (!Number.isFinite(t)) return null;
  return saves.filter((s) => Date.parse(s.date) > t);
}

/** What the waiting saves changed, by the ids the admin page's cards use. */
export interface Waiting {
  /** How many saves are waiting. */
  saves: number;
  regions: Set<string>;
  pins: Set<string>;
  routes: Set<string>;
  /** Ids of maps whose file changed (the slots that show them are waiting too). */
  maps: Set<string>;
  /** content/slots.json changed (which slot is worked out from its contents, see changedSlots). */
  slotsFile: boolean;
}

const FILE = /^content\/(regions|pins|routes|maps)\/([a-z0-9][a-z0-9-]*)\.json$/;

export function waitingFrom(saves: readonly HistoryEntry[]): Waiting {
  const w: Waiting = { saves: saves.length, regions: new Set(), pins: new Set(), routes: new Set(), maps: new Set(), slotsFile: false };
  for (const s of saves)
    for (const f of s.files ?? []) {
      if (f.path === "content/slots.json") w.slotsFile = true;
      const m = FILE.exec(f.path);
      if (!m) continue;
      (m[1] === "regions" ? w.regions : m[1] === "pins" ? w.pins : m[1] === "routes" ? w.routes : w.maps).add(m[2]);
    }
  return w;
}

/** The slots whose entry differs between two versions of slots.json (added, changed or removed), plus every slot that shows one of `maps`. */
export function changedSlots(before: { slots?: Record<string, unknown> } | null, after: { slots?: Record<string, { map?: string }> } | null, maps: ReadonlySet<string> = new Set()): Set<string> {
  const out = new Set<string>();
  const b = before?.slots ?? {};
  const a = after?.slots ?? {};
  for (const id of new Set([...Object.keys(b), ...Object.keys(a)])) if (JSON.stringify(b[id]) !== JSON.stringify(a[id])) out.add(id);
  for (const [id, s] of Object.entries(a)) if (s?.map && maps.has(s.map)) out.add(id);
  return out;
}

/* ── How long until it is live ── */

/** The parts of a workflow run the estimate reads (the Deploys pane's runs). */
export interface DeployRun {
  name: string;
  status: string;
  conclusion: string | null;
  created_at: string;
  run_started_at?: string;
  updated_at?: string;
}

const QUEUED = new Set(["queued", "pending", "waiting", "requested"]);
/** Longest a deploy can have taken for its time to count (a run that sat on an approval or was stuck says nothing). */
const MAX_COUNTED = 2 * 3600_000;

/** How long recent successful deploys took (newest first), from when each started running to when it finished. */
export function deployDurations(runs: readonly DeployRun[], count = 5): number[] {
  const out: number[] = [];
  for (const r of runs) {
    if (out.length >= count) break;
    if (r.name !== "Deploy" || r.status !== "completed" || r.conclusion !== "success") continue;
    const d = Date.parse(r.updated_at ?? "") - Date.parse(r.run_started_at ?? r.created_at);
    if (d > 0 && d < MAX_COUNTED) out.push(d);
  }
  return out;
}

export function median(xs: readonly number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Milliseconds until what is waiting is live: the time left on the deploy that is running (at least half a minute: it is past the
 * usual time but not done), plus a usual deploy for each one queued behind it. Null without any finished deploy to go by.
 */
export function deployEta(runs: readonly DeployRun[], now = Date.now()): number | null {
  const usual = median(deployDurations(runs));
  if (usual === null) return null;
  const deploys = runs.filter((r) => r.name === "Deploy");
  const running = deploys.find((r) => r.status === "in_progress");
  const queued = deploys.filter((r) => QUEUED.has(r.status)).length;
  if (!running && !queued) return usual;
  const left = running ? Math.max(30_000, usual - Math.max(0, now - Date.parse(running.run_started_at ?? running.created_at))) : 0;
  return left + queued * usual;
}

/** "about 4 min", or "under a minute". */
export function etaText(ms: number): string {
  if (ms < 45_000) return "under a minute";
  return `about ${Math.max(1, Math.round(ms / 60_000))} min`;
}

/** "3 changes waiting to go live · about 4 min" (without the estimate when there is none). */
export function waitingText(n: number, etaMs: number | null): string {
  return `${n} change${n === 1 ? "" : "s"} waiting to go live${etaMs === null ? "" : ` · ${etaText(etaMs)}`}`;
}

/** The short form for phones: "3 waiting · ~4 min". */
export function waitingShort(n: number, etaMs: number | null): string {
  return `${n} waiting${etaMs === null ? "" : ` · ${etaMs < 45_000 ? "<1 min" : `~${Math.max(1, Math.round(etaMs / 60_000))} min`}`}`;
}

/** How long to wait before checking version.txt again, after `attempt` checks that found nothing new: 20 s, growing gently to a minute. */
export const pollDelay = (attempt: number): number => Math.min(60_000, Math.round(20_000 * 1.25 ** Math.max(0, attempt)));
