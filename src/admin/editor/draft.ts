/**
 * Local copy of the editor's unsaved work, so a crash, a reload or a closed tab doesn't lose it.
 *
 * Kept in this browser's IndexedDB, one draft per thing being edited (a region, a new region on a slot,
 * or a set of regions edited together). The editor writes it shortly after every change, removes it
 * once the work is saved (or the person chose to discard it) and offers it back when the same thing is
 * opened again. Everything here fails quietly: a browser that blocks storage just has no recovery.
 */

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

export async function loadDraft(key: string): Promise<Draft | null> {
  const d = await run("readonly", (s) => s.get(key));
  if (!validDraft(d)) return null;
  if (Date.now() - d.at > MAX_AGE_MS) {
    void clearDraft(key);
    return null;
  }
  return d;
}

export async function saveDraft(key: string, d: Draft): Promise<void> {
  await run("readwrite", (s) => s.put(d, key));
}

export async function clearDraft(key: string): Promise<void> {
  await run("readwrite", (s) => s.delete(key));
}
