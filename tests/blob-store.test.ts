import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GitHub } from "../src/admin/github.ts";

/**
 * The downloaded files kept between visits (src/admin/blob-store.ts), as the lists load through them (helpers.ts
 * loadParsed): the same entries as without the store, fewer downloads, and today's path whenever the browser's
 * database is missing, blocked, full, silent or holds something odd.
 */
const REPO = "o/r";
const FOLDER = "content/pins";
const shaOf = (text: string) => createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0${text}`).digest("hex");

/** Just enough of IndexedDB for blob-store.ts, over `rows`, which outlives a "visit". `trouble` makes it fail. */
type Row = { folder: string; sha: string; text: unknown };
type Trouble = "blocked" | "silent" | "full" | null;
let rows: Map<string, Row>;
let opened: string[];
let trouble: Trouble;
const keyOf = (k: string[]) => k.join("|");
function fakeIndexedDB() {
  const request = <T>(make: () => T) => {
    const r: { result?: T; error?: Error; onsuccess?: () => void; onerror?: () => void; onupgradeneeded?: () => void } = {};
    queueMicrotask(() => {
      r.result = make();
      r.onupgradeneeded?.();
      r.onsuccess?.();
    });
    return r;
  };
  const transaction = () => {
    const tx: { error?: Error; oncomplete?: () => void; onabort?: () => void; objectStore?: unknown } = {};
    const next = new Map(rows);
    let failed: Error | null = null;
    tx.objectStore = () => ({
      getAll: (range: { folder: string }) => request(() => [...rows.values()].filter((x) => x.folder === range.folder)),
      put: (row: Row) => (trouble === "full" ? void (failed = new DOMException("No room", "QuotaExceededError")) : void next.set(keyOf([row.folder, row.sha]), row)),
      delete: (k: string[]) => void next.delete(keyOf(k)),
      clear: () => next.clear(),
    });
    setTimeout(() => {
      if (failed) {
        tx.error = failed;
        return tx.onabort?.();
      }
      rows = next;
      tx.oncomplete?.();
    }, 0);
    return tx;
  };
  return {
    open: (name: string) => {
      if (trouble === "blocked") throw new DOMException("The operation is insecure.", "SecurityError");
      opened.push(name);
      if (trouble === "silent") return {};
      return request(() => ({ transaction, createObjectStore: () => {} }));
    },
  };
}

/** The repository's files by name; the SHAs listed are the real ones. */
let files: Record<string, string>;
let downloads: string[];
/** One visit to the page: fresh modules (nothing left in memory), then a load. Returns the entries and a way to load again. */
async function visit(repo = REPO) {
  vi.resetModules();
  const { loadParsed } = await import("../src/admin/helpers.ts");
  const { forgetKept } = await import("../src/admin/blob-store.ts");
  const cache = new Map();
  const gh = {
    repo,
    readBlob: async (sha: string) => {
      downloads.push(sha);
      return Object.values(files).find((t) => shaOf(t) === sha)!;
    },
  } as unknown as GitHub;
  const load = async () => {
    const list = Object.entries(files).map(([id, text]) => ({ name: `${id}.json`, path: `${FOLDER}/${id}.json`, sha: shaOf(text), type: "file" }));
    const got = await loadParsed(gh, FOLDER, list, cache, (text) => ({ feature: JSON.parse(text) as { n: number } }), "Broken.");
    // Keeping what was read goes on in the background.
    await new Promise((r) => setTimeout(r, 5));
    return got;
  };
  return { load, forgetKept, got: await load() };
}
const kept = () => [...rows.values()].map((r) => r.sha).sort();
const listed = () => Object.values(files).map(shaOf).sort();

beforeEach(() => {
  rows = new Map();
  opened = [];
  trouble = null;
  downloads = [];
  files = { a: '{"n":1}', b: '{"n":2,"name":"Ærø"}', c: '{"n":3}' };
  vi.stubGlobal("indexedDB", fakeIndexedDB());
  vi.stubGlobal("IDBKeyRange", { bound: ([folder]: [string]) => ({ folder }) });
});
afterEach(() => void vi.unstubAllGlobals());

describe("files kept between visits", () => {
  it("a second visit downloads nothing and shows the same", async () => {
    const first = await visit();
    expect(downloads).toHaveLength(3);
    expect(kept()).toEqual(listed());
    downloads = [];
    const second = await visit();
    expect(downloads).toEqual([]);
    expect(second.got).toEqual(first.got);
  });

  it("only what changed is downloaded, and files no longer listed are dropped", async () => {
    await visit();
    downloads = [];
    files = { a: '{"n":1}', b: '{"n":20}' };
    const { got } = await visit();
    expect(got.map((e) => (e.feature as { n: number }).n)).toEqual([1, 20]);
    expect(downloads).toEqual([shaOf(files.b)]);
    expect(kept()).toEqual(listed());
  });

  it("a reload after a save keeps the store in step too", async () => {
    const page = await visit();
    files.a = '{"n":10}';
    delete files.c;
    await page.load();
    expect(kept()).toEqual(listed());
    files = {};
    await page.load();
    expect(kept()).toEqual([]);
  });

  it("an entry can be changed without changing what is kept", async () => {
    const { got } = await visit();
    (got[0].feature as { n: number }).n = 99;
    expect(((await visit()).got[0].feature as { n: number }).n).toBe(1);
  });

  it("each repository has its own", async () => {
    await visit();
    await visit("o/other");
    expect(new Set(opened).size).toBe(2);
  });

  it("signing out empties it, and nothing is kept after that", async () => {
    const page = await visit();
    await page.forgetKept(REPO);
    expect(kept()).toEqual([]);
    files.d = '{"n":4}';
    await page.load();
    expect(kept()).toEqual([]);
  });
});

describe("a store that can't be used", () => {
  const same = [1, 2, 3];
  const numbers = (got: { feature: unknown }[]) => got.map((e) => (e.feature as { n: number }).n);

  it("missing altogether", async () => {
    vi.stubGlobal("indexedDB", undefined);
    const page = await visit();
    expect(numbers(page.got)).toEqual(same);
    await expect(page.forgetKept(REPO)).resolves.toBeUndefined();
  });

  it.each(["blocked", "full"] as const)("%s", async (why) => {
    trouble = why;
    expect(numbers((await visit()).got)).toEqual(same);
    expect(numbers((await visit()).got)).toEqual(same);
    expect(downloads).toHaveLength(6);
    expect(kept()).toEqual([]);
  });

  it("one that never answers holds a load up for a second at most, once", async () => {
    trouble = "silent";
    const from = Date.now();
    const page = await visit();
    expect(numbers(page.got)).toEqual(same);
    expect(Date.now() - from).toBeLessThan(2000);
    const again = Date.now();
    await page.forgetKept(REPO);
    expect(Date.now() - again).toBeLessThan(2000);
  });

  it("entries that aren't what they say are downloaded again and put right", async () => {
    await visit();
    const [a, b, c] = [...rows.values()];
    rows.set(keyOf([a.folder, a.sha]), { ...a, text: '{"n":666}' }); // another file's text
    rows.set(keyOf([b.folder, b.sha]), { ...b, text: 7 }); // not a text
    rows.set(keyOf([c.folder, c.sha]), { ...c, text: '{"n"' }); // cut off
    downloads = [];
    expect(numbers((await visit()).got)).toEqual(same);
    expect(downloads).toHaveLength(3);
    downloads = [];
    expect(numbers((await visit()).got)).toEqual(same);
    expect(downloads).toEqual([]);
  });
});
