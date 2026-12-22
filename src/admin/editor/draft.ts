/**
 * Local copy of the editor's unsaved work, so a crash, a reload or a closed tab doesn't lose it.
 *
 * Kept in this browser's IndexedDB, one draft per thing being edited (a region, a new region on a slot,
 * or a set of regions edited together). The editor writes it shortly after every change, removes it
 * once the work is saved (or the person chose to discard it) and offers it back when the same thing is
 * opened again. Everything here fails quietly: a browser that blocks storage just has no recovery.
 */

import { placementHistory } from "../../shared/align-history.ts";
import { realignRegion } from "../../shared/align.ts";
import { unwrapRing, wrapLon, type Position } from "../../shared/geo.ts";
import type { RegionFeature } from "../../shared/region.ts";
import type { MapMeta } from "../../shared/types.ts";
import { partsFromGeometry, toGeometry, type EditorState } from "./model-state.ts";

const DB = "wge-editor";
const STORE = "drafts";
/** Drafts older than this are ignored and removed. */
const MAX_AGE_MS = 30 * 24 * 3600 * 1000;

export interface Draft {
  v: 1;
  /** When the draft was written (ms). */
  at: number;
  /** Blob SHA of each file the work was based on (regions, and a linked region as `link:<id>`), to tell if GitHub's copy changed since. */
  shas: Record<string, string | null>;
  /** The editor state (EditorState; JSON). */
  state: unknown;
  /** A new region's id as typed. */
  id?: string;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  try {
    const db = await open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** What the draft is about: the GitHub branch (and the signed-in account) plus the region(s) being edited. */
export function draftKey(branch: string, login: string, what: string): string {
  return `${branch}|${login}|${what}`;
}

const isArr = (x: unknown, each: (v: unknown) => boolean): boolean => Array.isArray(x) && x.every(each);
const isNum = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const isPos = (v: unknown) => Array.isArray(v) && v.length >= 2 && isNum(v[0]) && isNum(v[1]);
const isRing = (v: unknown) => isArr(v, isPos);

/**
 * Whether a stored value looks like a draft this editor wrote: the shape the editor state needs to load (parts as rings of
 * points, the per-part lists, the properties with a legend). Anything else (an older or damaged copy) is ignored.
 */
export function validDraft(d: unknown): d is Draft {
  if (!d || typeof d !== "object") return false;
  const x = d as Partial<Draft>;
  if (x.v !== 1 || !isNum(x.at) || !x.shas || typeof x.shas !== "object" || (x.id !== undefined && typeof x.id !== "string")) return false;
  const s = x.state as Record<string, unknown> | null | undefined;
  if (!s || typeof s !== "object") return false;
  const props = s.props as { legend?: unknown } | null | undefined;
  return (
    isArr(s.parts, (p) => isArr(p, isRing)) &&
    isArr(s.styles, isNum) &&
    isArr(s.labels, (v) => typeof v === "string") &&
    isArr(s.contested, isNum) &&
    isArr(s.locked, (v) => typeof v === "boolean") &&
    (s.labelHidden === undefined || isArr(s.labelHidden, (v) => typeof v === "boolean")) &&
    (s.lines === undefined || isArr(s.lines, isRing)) &&
    (s.owners === undefined || isArr(s.owners, (v) => typeof v === "string")) &&
    !!props && typeof props === "object" && Array.isArray(props.legend)
  );
}

export interface MovedDraft {
  state: EditorState;
  /** The draft was written before a re-upload of the map's image and has been moved onto the new one. */
  moved: boolean;
  /** The move put part of the work across the map's edge, or collapsed a part (that part is left as it was): look at it. */
  seam: boolean;
  /** Older than the kept re-upload history: the position may be off. */
  truncated: boolean;
}

/**
 * A draft's editor state moved onto the current image of `map`: every outline part (holes with it) and every province
 * border written before the re-upload. The rest of the state has no coordinates. Pure; the state given is not changed.
 */
export function moveDraft(d: Pick<Draft, "at" | "state">, map: Pick<MapMeta, "alignments"> | undefined): MovedDraft {
  const state = d.state as EditorState;
  const { placement, truncated } = placementHistory(map, new Date(d.at).toISOString());
  if (!placement) return { state, moved: false, seam: false, truncated };
  let seam = false;
  // One part at a time, so a part that collapses stays as it was and the per-part lists keep lining up.
  const parts = state.parts.map((rings) => {
    const f = { type: "Feature", properties: {}, geometry: toGeometry([rings]) } as unknown as RegionFeature;
    const r = realignRegion(placement, f);
    if (r.seam) seam = true;
    return r.value.geometry === f.geometry ? rings : (partsFromGeometry(r.value.geometry)[0] ?? rings);
  });
  let lines = state.lines;
  if (lines?.length) {
    const f = { type: "Feature", properties: { provinceBorders: lines.map((l) => l.map(([x, y]) => [wrapLon(x), y])) }, geometry: { type: "MultiPolygon", coordinates: [] } } as unknown as RegionFeature;
    const r = realignRegion(placement, f);
    if (r.seam) seam = true;
    lines = (r.value.properties.provinceBorders ?? []).map((l) => unwrapRing(l.map(([x, y]) => [x, y] as Position)));
  }
  return { state: { ...state, parts, ...(lines ? { lines } : {}) }, moved: true, seam, truncated };
}

/** Where a draft goes when newer work takes its place before anyone answered for it. */
export const olderKey = (key: string, at: number): string => `${key}|older:${at}`;

/** The draft kept under `key` and the ones put aside for it, newest first. */
export async function loadDrafts(key: string): Promise<{ key: string; draft: Draft }[]> {
  const newest = await run("readonly", (s) => s.get(key));
  const older = (await run("readonly", (s) => s.getAll(IDBKeyRange.bound(`${key}|older:`, `${key}|older:\uffff`)))) ?? [];
  const found = [{ key, draft: newest as unknown }, ...older.map((d) => ({ key: olderKey(key, (d as Draft | null)?.at ?? 0), draft: d as unknown }))];
  return found
    .filter((x): x is { key: string; draft: Draft } => {
      if (!validDraft(x.draft)) return false;
      if (Date.now() - x.draft.at <= MAX_AGE_MS) return true;
      void clearDraft(x.key);
      return false;
    })
    .sort((a, b) => b.draft.at - a.draft.at);
}

/** Keeps the draft (with `aside`, also an older one under a key of its own: both or neither). False when it couldn't. */
export async function saveDraft(key: string, d: Draft, aside?: { key: string; draft: Draft }): Promise<boolean> {
  const put = await run("readwrite", (s) => {
    if (aside) s.put(aside.draft, aside.key);
    return s.put(d, key);
  });
  return put !== null;
}

export async function clearDraft(key: string): Promise<void> {
  await run("readwrite", (s) => s.delete(key));
}
