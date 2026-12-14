/**
 * What the pin and route stores (pins.ts, routes.ts) share: each item is one file, content/<noun>s/<id>.json, and every
 * save is one commit under the same permissions. A store holds its items in memory and loads, saves, moves and deletes
 * them; what differs between pins and routes (their shape, rules and wording) is passed in.
 */
import { serialize } from "../shared/json.ts";
import { safeLink } from "../shared/pins.ts";
import { slugify } from "../shared/region.ts";
import type { Account } from "../shared/access.ts";
import type { GitHub } from "./github.ts";
import { hasPendingSaves, optimistic } from "./optimistic.ts";
import { loadParsed, stamp, type Parsed } from "./helpers.ts";
import { account, can, canDelete, canEdit, refusal } from "./session.ts";
import { blockedList, entriesFor, nameOf as nameOfMany, saveInBatches } from "./bulk.ts";

interface StoredFeature {
  id: string;
  properties: { slot: string; name: string; region: string; link?: string; createdBy?: Account; created?: string; updatedBy?: Account; updated?: string };
}

export interface FeatureEntry<F> {
  id: string;
  path: string;
  /** Blob SHA when loaded, to notice concurrent edits. */
  sha: string;
  feature: F | null;
  problem?: string;
}

export interface FeatureStoreOptions<F> {
  /** "pin" or "route": the folder (content/<noun>s), the fallback id and the wording of messages. */
  noun: string;
  /** How the save of a new one is named: "Place" (a pin), "Draw" (a route). */
  createVerb: string;
  gh: () => GitHub;
  /** Whether a parsed JSON object has the feature's shape (type, geometry, properties). */
  isShape: (feature: F) => boolean;
  /** The save rules; the first problem is shown. */
  check: (feature: F) => string[];
  idPattern: RegExp;
  path: (id: string) => string;
  /** What a map (region) is called in a save's name. */
  mapTitle: (regionId: string) => string;
}

const PER_COMMIT = 16;

export function featureStore<F extends StoredFeature>({ noun, createVerb, gh: client, isShape, check, idPattern, path: pathOf, mapTitle }: FeatureStoreOptions<F>) {
  type Entry = FeatureEntry<F>;
  let entries: Entry[] = [];
  /** Items with a save still being committed (id → count). */
  const inFlight = new Map<string, number>();
  const parsed = new Map<string, Parsed<F>>();
  const entryOf = (id: string | null) => entries.find((e) => e.id === id);

  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const fn of [...listeners]) fn();
  };

  /* ── Loading ── */

  const parse = (text: string): Parsed<F> => {
    const feature = JSON.parse(text) as F;
    if (!isShape(feature)) throw new Error(`not a ${noun}`);
    return { feature, problem: check(feature)[0] };
  };

  async function load(): Promise<void> {
    const gh = client();
    const files = (await gh.listTree(`content/${noun}s`)).filter((f) => f.type === "file" && f.name.endsWith(".json"));
    const loaded: Entry[] = await loadParsed(gh, files, parsed, parse, `This file isn't a valid ${noun} (broken JSON or wrong shape).`);
    // A save is still on its way: this read may predate it. The save reloads when it's done.
    if (hasPendingSaves()) return;
    entries = loaded;
    notify();
  }

  /* ── Saving one ── */

  /** A free id made from a name (<id>-2, <id>-3… when it is taken). */
  function freshId(name: string): string {
    const base = slugify(name).slice(0, 56) || noun;
    let id = base;
    for (let i = 2; entries.some((e) => e.id === id); i++) id = `${base}-${i}`;
    return id;
  }

  /**
   * The checks every save makes, then the file to write: the feature trimmed, with a fresh id when it is new, stamped
   * and checked against the save rules. Returns why it can't be saved instead when it can't.
   */
  function prepare(source: F, isNew: boolean): { f: F; path: string; text: string; label: string } | string {
    const me = account();
    const now = stamp();
    const f: F = structuredClone(source);
    f.properties.name = f.properties.name.trim();
    if (!f.properties.name) return `Give the ${noun} a name.`;
    if (f.properties.link && !safeLink(f.properties.link)) return "The link must be a full https:// address.";
    if (f.properties.link) f.properties.link = safeLink(f.properties.link)!;
    const before = isNew ? null : (entryOf(f.id)?.feature ?? null);
    if (isNew) f.id = freshId(f.properties.name);
    if (!idPattern.test(f.id)) return "Couldn't make an id from that name.";
    f.properties.updatedBy = me;
    f.properties.updated = now;
    if (isNew) {
      f.properties.createdBy = me;
      f.properties.created = now;
    }
    const problems = check(f);
    if (problems.length) return problems[0].replace(new RegExp(`^${noun} "[^"]*": `), "");
    const path = pathOf(f.id);
    const text = serialize(f);
    const why = refusal({ path, before: before ? serialize(before) : null, after: text });
    if (why) return why;
    return { f, path, text, label: `${isNew ? createVerb : "Update"} ${noun} "${f.properties.name}"` };
  }

  /**
   * Saves one: the save checks, one commit, and it shows at once. Resolves once the commit is done: with why it couldn't
   * be saved (refused, or the commit failed and the change was undone), or null when it was saved. `saved` gets the
   * feature as it was saved, with its id, and only when the commit succeeded.
   */
  async function save(draft: F, isNew: boolean, saved?: (f: F) => void): Promise<string | null> {
    const prepared = prepare(draft, isNew);
    if (typeof prepared === "string") return prepared;
    const { f, path, text, label } = prepared;
    const gh = client();
    const baseSha = entryOf(f.id)?.sha;
    // A second save of the same one while the first is still being committed would find the file changed (by us).
    const followsOwnSave = (inFlight.get(f.id) ?? 0) > 0;
    inFlight.set(f.id, (inFlight.get(f.id) ?? 0) + 1);
    const why = await optimistic<Entry[]>({
      label,
      apply: () => {
        const before = entries;
        const entry: Entry = { id: f.id, path, sha: baseSha ?? "", feature: f };
        entries = isNew ? [...entries, entry].sort((a, b) => a.id.localeCompare(b.id)) : entries.map((x) => (x.id === f.id ? entry : x));
        return before;
      },
      undo: (before) => void (entries = before),
      render: notify,
      commit: async () => {
        try {
          if (!isNew && baseSha && !followsOwnSave && (await gh.fileSha(path)) !== baseSha) throw new Error(`"${f.properties.name}" was changed by someone else since you opened it. Close it and open it again.`);
          if (isNew && (await gh.fileSha(path)) !== null) throw new Error(`A ${noun} with the id "${f.id}" already exists. Try a different name.`);
          return await gh.commit(`${label} on slot "${f.properties.slot}"`, async () => [{ path, content: text }]);
        } finally {
          const n = (inFlight.get(f.id) ?? 1) - 1;
          if (n > 0) inFlight.set(f.id, n);
          else inFlight.delete(f.id);
        }
      },
    });
    if (!why) saved?.(f);
    return why;
  }

  /** Deletes a saved one (the caller has already asked the person). Resolves once done: why not, or null when deleted. */
  async function deleteById(id: string): Promise<string | null> {
    const e = entryOf(id);
    if (!e?.feature) return `That ${noun} is already gone.`;
    const why = refusal({ path: e.path, before: serialize(e.feature), after: null });
    if (why) return why;
    const label = `Delete ${noun} "${e.feature.properties.name}"`;
    return optimistic<Entry[]>({
      label,
      apply: () => {
        const before = entries;
        entries = entries.filter((x) => x.id !== e.id);
        return before;
      },
      undo: (before) => void (entries = before),
      render: notify,
      commit: () => client().commit(label, async () => [{ path: e.path, content: "", delete: true }]),
    });
  }

  /* ── Several at once ── */

  const byIds = (ids: string[]): Entry[] => entriesFor(ids, entryOf);
  const nameOf = (part: Entry[]) => nameOfMany(part, noun, (e) => `"${e.feature!.properties.name}"`);
  const blocked = (ids: string[], ok: (f: F) => boolean): string[] =>
    ids.filter((id) => {
      const f = entryOf(id)?.feature;
      return !f || !ok(f);
    });
  const batches = {
    entries: { get: () => entries, set: (next: Entry[]) => void (entries = next) },
    gh: client,
    render: notify,
  };

  return {
    entries: (): Entry[] => entries,
    /** The saved ones that belong to the map (region) `regionId`: its own. */
    own: (regionId: string): (Entry & { feature: F })[] => entries.filter((e): e is Entry & { feature: F } => !!e.feature && e.feature.properties.region === regionId),
    /** Calls `fn` whenever the items in memory change (loaded, saved, deleted or put back). Returns a function to stop. */
    onChange(fn: () => void): () => void {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    load,
    save,
    deleteById,
    /** Why these can't be moved to another map, or deleted ("" when they can). */
    why: {
      move: (ids: string[]): string => (!can("regions") ? `You don't have permission to change ${noun}s.` : blockedList(noun, "change", blocked(ids, canEdit))),
      delete: (ids: string[]): string => blockedList(noun, "delete", blocked(ids, canDelete)),
    },
    /** Moves them to the map (region) `region`: batched saves, shown at once. */
    moveToRegion: (ids: string[], region: string): Promise<void> =>
      saveInBatches<F, Entry>({
        ...batches,
        all: byIds(ids),
        size: PER_COMMIT,
        label: (part) => `Move ${nameOf(part)} to the map ${mapTitle(region)}`,
        change: (f) => ({ ...f, properties: { ...f.properties, region, updatedBy: account(), updated: stamp() } }),
        verb: "move",
      }),
    /** Deletes them (the caller has asked first): batched saves, shown at once. */
    deleteMany: (ids: string[]): Promise<void> =>
      saveInBatches<F, Entry>({ ...batches, all: byIds(ids), size: PER_COMMIT, label: (part) => `Delete ${nameOf(part)}`, change: null, verb: "delete" }),
  };
}
