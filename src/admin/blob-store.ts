/**
 * The map, pin and route files this browser has already downloaded, kept in IndexedDB between visits, so opening the
 * admin page asks only for the files that changed (each request costs a round trip of its own, even for one the
 * browser's cache answers). Files are kept by blob SHA per repository, and only while the branch still lists them.
 *
 * It is a convenience and never more: with no IndexedDB (a private window, blocked storage), a full disk, a database
 * that doesn't answer or an entry that isn't what its SHA names, the caller gets less back, or nothing, and downloads
 * as if the store weren't there. Nothing here rejects.
 */

interface Kept {
  /** "content/regions" */
  folder: string;
  sha: string;
  text: string;
}

const STORE = "blobs";
/** How long a load waits for the database before it downloads instead, and signing out for it to be emptied (ms). */
const PATIENCE = 1000;

let db: Promise<IDBDatabase> | null = null;
/** Given up on for as long as the page is open: it failed, didn't answer, or was emptied for good (forgetKept). */
let off = false;
/** What the database holds of a folder, as far as this page knows: what has to go once it isn't listed any more. */
const held = new Map<string, Set<string>>();

const result = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

function open(repo: string): Promise<IDBDatabase> {
  db ??= (async () => {
    const r = indexedDB.open(`wge-admin-files:${repo}`, 1);
    r.onupgradeneeded = () => void r.result.createObjectStore(STORE, { keyPath: ["folder", "sha"] });
    return result(r);
  })();
  return db;
}

/** Runs `work` on the store in one transaction; resolves once that is on disk. */
async function write(repo: string, work: (s: IDBObjectStore) => void): Promise<void> {
  const tx = (await open(repo)).transaction(STORE, "readwrite");
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error);
    work(tx.objectStore(STORE));
  });
}

/** `work`, or `otherwise` when it fails or takes too long; after either the store is left alone. */
async function patiently<T>(work: () => Promise<T>, otherwise: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("The database doesn't answer")), PATIENCE)));
  try {
    return await Promise.race([work(), late]);
  } catch {
    off = true;
    return otherwise;
  } finally {
    clearTimeout(timer);
  }
}

/** Whether `text` is the file git calls `sha`: the SHA-1 of "blob <bytes>\0" and the content. */
async function isBlob(sha: string, text: string): Promise<boolean> {
  const body = new TextEncoder().encode(text);
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", all));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("") === sha;
}

/** The texts kept of `folder`'s files, by SHA, out of the ones asked for. An entry that isn't what its SHA names is left out. */
export async function readKept(repo: string, folder: string, shas: Iterable<string>): Promise<Map<string, string>> {
  if (off) return new Map();
  return patiently(async () => {
    const store = (await open(repo)).transaction(STORE).objectStore(STORE);
    const all = (await result(store.getAll(IDBKeyRange.bound([folder], [folder, []])))) as Partial<Kept>[];
    held.set(folder, new Set(all.map((x) => String(x.sha))));
    const want = new Set(shas);
    const out = new Map<string, string>();
    await Promise.all(
      all.map(async ({ sha, text }) => {
        if (typeof sha === "string" && typeof text === "string" && want.has(sha) && (await isBlob(sha, text))) out.set(sha, text);
      }),
    );
    return out;
  }, new Map<string, string>());
}

/** Keeps the files just downloaded, and drops the folder's files that aren't `current` any more. */
export async function keep(repo: string, folder: string, fresh: ReadonlyMap<string, string>, current: ReadonlySet<string>): Promise<void> {
  const had = held.get(folder) ?? new Set<string>();
  const gone = [...had].filter((sha) => !current.has(sha));
  if (off || (!fresh.size && !gone.length)) return;
  held.set(folder, new Set([...had, ...fresh.keys()].filter((sha) => current.has(sha))));
  try {
    await write(repo, (s) => {
      for (const sha of gone) s.delete([folder, sha]);
      for (const [sha, text] of fresh) s.put({ folder, sha, text } satisfies Kept);
    });
  } catch {
    off = true;
  }
}

/** Forgets every file, and keeps none until the page is opened again: nobody is signed in any more. */
export async function forgetKept(repo: string): Promise<void> {
  off = true;
  await patiently(() => write(repo, (s) => void s.clear()), undefined);
}
