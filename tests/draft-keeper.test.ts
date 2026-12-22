import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDraftKeeper } from "../src/admin/editor/draft-keeper.ts";
import type { Draft } from "../src/admin/editor/draft.ts";
import { stateOf } from "../src/admin/editor/model.ts";

/** IndexedDB with one store, as far as draft.ts uses it: a transaction's writes land together when it completes, or not at all. */
function fakeIndexedDb() {
  const stored = new Map<string, Draft>();
  const fail = { writes: false };
  const later = (f: () => void) => queueMicrotask(f);
  const transaction = () => {
    const pending: (() => void)[] = [];
    const tx = { error: new Error("quota"), oncomplete: () => {}, onerror: () => {}, onabort: () => {}, objectStore: () => store };
    const req = <T>(result: T) => ({ result });
    const store = {
      get: (k: string) => req(stored.get(k)),
      getAll: (r: { lo: string; hi: string }) => req([...stored].filter(([k]) => k >= r.lo && k <= r.hi).map(([, v]) => v)),
      put: (v: Draft, k: string) => (pending.push(() => stored.set(k, v)), req(k)),
      delete: (k: string) => (pending.push(() => stored.delete(k)), req(undefined)),
    };
    later(() => {
      if (pending.length && fail.writes) return tx.onabort();
      pending.forEach((f) => f());
      tx.oncomplete();
    });
    return tx;
  };
  const open = () => {
    const r = { result: { transaction, close: () => {} }, onsuccess: () => {} };
    later(() => r.onsuccess());
    return r;
  };
  return { stored, fail, indexedDB: { open } };
}

const at = (minutesAgo: number) => Date.now() - minutesAgo * 60_000;
/** A draft whose state says which work it is. */
const work = (name: string, minutesAgo = 0): Draft => {
  const s = stateOf(undefined);
  return { v: 1, at: at(minutesAgo), shas: {}, state: { ...s, props: { ...s.props, name } } };
};
const nameOf = (d: Draft | null | undefined) => (d?.state as { props: { name?: string } } | undefined)?.props.name ?? null;

const KEY = "main|me|region:a";
let db: ReturnType<typeof fakeIndexedDb>;

/** One editor on the map: `mine` is its unsaved work (null: none). */
function editor(key = KEY) {
  const doc = { draftHold: true, draftTimer: 0 };
  const e = { doc, key, mine: null as string | null, shown: null as string | null, closed: false };
  const keeper = createDraftKeeper({ doc, key: () => e.key, draft: () => (e.mine === null ? null : work(e.mine)), show: (d) => (e.shown = nameOf(d)), closed: () => e.closed });
  const edit = async (name: string | null) => {
    e.mine = name;
    keeper.sync();
    await vi.advanceTimersByTimeAsync(1000);
  };
  return Object.assign(e, { keeper, edit });
}
const kept = () => [...db.stored.values()].map(nameOf).sort();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  db = fakeIndexedDb();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("indexedDB", db.indexedDB);
  vi.stubGlobal("IDBKeyRange", { bound: (lo: string, hi: string) => ({ lo, hi }) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the crash-recovery draft", () => {
  it("is written soon after an edit, offered after a crash and gone once the editor closes", async () => {
    const a = editor();
    await a.keeper.offer();
    expect(a.shown).toBeNull();
    await a.edit("one");
    expect(kept()).toEqual(["one"]);
    const b = editor();
    await b.keeper.offer();
    expect(b.shown).toBe("one");
    b.mine = "one";
    await b.keeper.answer(true);
    expect(b.shown).toBeNull();
    expect(kept()).toEqual(["one"]);
    await b.keeper.stop();
    expect(kept()).toEqual([]);
  });

  it("stays when the editor closes, saves or reopens without an answer", async () => {
    db.stored.set(KEY, work("lost", 5));
    for (const leave of [(e: ReturnType<typeof editor>) => e.keeper.stop(), (e: ReturnType<typeof editor>) => e.edit(null), (e: ReturnType<typeof editor>) => e.keeper.forget()]) {
      const e = editor();
      await e.keeper.offer();
      expect(e.shown).toBe("lost");
      await leave(e);
      expect(kept()).toEqual(["lost"]);
    }
  });

  it("stays when the editor closes before the stored draft was read", async () => {
    db.stored.set(KEY, work("lost", 5));
    const e = editor();
    const reading = e.keeper.offer();
    void e.keeper.stop();
    e.closed = true;
    await reading;
    await vi.advanceTimersByTimeAsync(2000);
    expect(e.shown).toBeNull();
    expect(e.doc.draftHold).toBe(true);
    expect(kept()).toEqual(["lost"]);
  });

  it("goes once it is discarded", async () => {
    db.stored.set(KEY, work("lost", 5));
    const e = editor();
    await e.keeper.offer();
    await e.keeper.answer(false);
    expect(e.shown).toBeNull();
    expect(kept()).toEqual([]);
  });

  it("is moved aside, not overwritten, when editing goes on without an answer", async () => {
    db.stored.set(KEY, work("lost", 5));
    const a = editor();
    await a.keeper.offer();
    await a.edit("new");
    await a.edit("newer");
    expect(kept()).toEqual(["lost", "newer"]);
    expect(nameOf(db.stored.get(KEY))).toBe("newer");
    // A second crash: the newest is offered first, then the one from before it.
    const b = editor();
    await b.keeper.offer();
    expect(b.shown).toBe("newer");
    await b.keeper.answer(false);
    expect(b.shown).toBe("lost");
    expect(kept()).toEqual(["lost"]);
    b.mine = "lost";
    await b.keeper.answer(true);
    expect(b.shown).toBeNull();
    // Its work is the editor's own now: one copy, under the usual key.
    expect([...db.stored.keys()]).toEqual([KEY]);
    expect(kept()).toEqual(["lost"]);
  });

  it("keeps this session's work when the older draft is discarded, and the older one when this session's is", async () => {
    db.stored.set(KEY, work("lost", 5));
    const a = editor();
    await a.keeper.offer();
    a.mine = "new";
    // The write that moves the draft aside is still under way when Discard is pressed.
    a.keeper.sync(true);
    await a.keeper.answer(false);
    expect(kept()).toEqual(["new"]);

    db.stored.set(KEY, work("lost", 5));
    const b = editor();
    await b.keeper.offer();
    await b.edit("new");
    await b.keeper.stop();
    expect(kept()).toEqual(["lost"]);
  });

  it("never replaces an unanswered draft it couldn't move aside", async () => {
    db.stored.set(KEY, work("lost", 5));
    const e = editor();
    await e.keeper.offer();
    db.fail.writes = true;
    await e.edit("new");
    expect(kept()).toEqual(["lost"]);
    db.fail.writes = false;
    await e.edit("new");
    expect(kept()).toEqual(["lost", "new"]);
  });

  it("follows a new map to its id: the first save removes its own draft, not one left behind", async () => {
    const slotKey = "main|me|new:globe";
    db.stored.set(slotKey, work("lost", 5));
    const e = editor(slotKey);
    await e.keeper.offer();
    await e.edit("first map");
    void e.keeper.forget();
    e.key = KEY;
    await e.edit("more");
    expect(kept()).toEqual(["lost", "more"]);
    expect(nameOf(db.stored.get(KEY))).toBe("more");
  });

  it("leaves other maps' drafts alone and drops the ones past their time", async () => {
    db.stored.set("main|me|region:ab", work("other", 5));
    db.stored.set(KEY, work("ancient", 60 * 24 * 40));
    const e = editor();
    await e.keeper.offer();
    expect(e.shown).toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    expect(kept()).toEqual(["other"]);
  });
});
