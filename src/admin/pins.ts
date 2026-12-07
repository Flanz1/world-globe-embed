/**
 * Map pins on the admin page: places (cities, ruins, battle sites…) that belong to a map (a region file). Each pin is
 * one file, content/pins/<id>.json, and every save is one commit. This holds the pins in memory and saves, moves and
 * deletes them for the screens that show them (the region editor's Pin tool and Pins list, the Regions tab, Health).
 * Embeds draw them (see viewer/pins.ts).
 */
import { serialize } from "../shared/json.ts";
import { PIN_ID, checkPin, isPinKind, pinPath, safeLink, type PinFeature } from "../shared/pins.ts";
import type { RegionFeature } from "../shared/region.ts";
import { slugify } from "../shared/region.ts";
import type { GitHub } from "./github.ts";
import { hasPendingSaves, optimistic } from "./optimistic.ts";
import { loadParsed, stamp, type Parsed } from "./helpers.ts";
import { account, can, canDelete, canEdit, refusal } from "./session.ts";
import { blockedList, entriesFor, nameOf as nameOfMany, saveInBatches } from "./bulk.ts";

export interface PinsDeps {
  gh: () => GitHub;
  /** The saved regions (maps), for their names. */
  regions?: () => RegionFeature[];
}

export interface PinEntry {
  id: string;
  path: string;
  /** Blob SHA when loaded, to notice concurrent edits. */
  sha: string;
  feature: PinFeature | null;
  problem?: string;
}

let deps: PinsDeps;
let entries: PinEntry[] = [];
/** Pins with a save still being committed (id → count). */
const inFlight = new Map<string, number>();
const parsed = new Map<string, Parsed<PinFeature>>();

const parsePin = (text: string): Parsed<PinFeature> => {
  const feature = JSON.parse(text) as PinFeature;
  if (feature?.type !== "Feature" || feature.geometry?.type !== "Point" || !feature.properties || !isPinKind(feature.properties.kind)) throw new Error("not a pin");
  return { feature, problem: checkPin(feature)[0] };
};

export const pinEntries = (): PinEntry[] => entries;
const entryOf = (id: string | null) => entries.find((e) => e.id === id);

/** The saved pins that belong to the map (region) `regionId`: its own pins. */
export const ownPins = (regionId: string): (PinEntry & { feature: PinFeature })[] =>
  entries.filter((e): e is PinEntry & { feature: PinFeature } => !!e.feature && e.feature.properties.region === regionId);

/** Other screens (the region editor) that show pins and want to know when the list changed. */
const listeners = new Set<() => void>();
/** Calls `fn` whenever the pins in memory change (loaded, saved, deleted or put back). Returns a function to stop. */
export function onPinsChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
const notify = (): void => {
  for (const fn of [...listeners]) fn();
};

/* ── Loading ── */

export async function loadPins(): Promise<void> {
  const gh = deps.gh();
  const files = (await gh.listTree("content/pins")).filter((f) => f.type === "file" && f.name.endsWith(".json"));
  const loaded: PinEntry[] = await loadParsed(gh, files, parsed, parsePin, "This file isn't a valid pin (broken JSON or wrong shape).");
  // A change is still being saved: this read may predate it. The save reloads when it's done.
  if (hasPendingSaves()) return;
  entries = loaded;
  notify();
}

/* ── Saving one pin ── */

/** A free pin id made from a name (pin-2, pin-3… when it is taken). */
function freshId(name: string): string {
  const base = slugify(name).slice(0, 56) || "pin";
  let id = base;
  for (let i = 2; entries.some((e) => e.id === id); i++) id = `${base}-${i}`;
  return id;
}

interface PinSave {
  f: PinFeature;
  path: string;
  text: string;
  label: string;
}

/**
 * The checks every save of a pin makes, then the file to write: the pin trimmed, with a fresh id when it is new, stamped
 * and checked against the save rules. Returns why it can't be saved instead when it can't.
 */
function preparePin(source: PinFeature, isNew: boolean): PinSave | string {
  const me = account();
  const now = stamp();
  const f: PinFeature = structuredClone(source);
  f.properties.name = f.properties.name.trim();
  if (!f.properties.name) return "Give the pin a name.";
  if (f.properties.link && !safeLink(f.properties.link)) return "The link must be a full https:// address.";
  if (f.properties.link) f.properties.link = safeLink(f.properties.link)!;
  const before = isNew ? null : (entryOf(f.id)?.feature ?? null);
  if (isNew) f.id = freshId(f.properties.name);
  if (!PIN_ID.test(f.id)) return "Couldn't make an id from that name.";
  f.properties.updatedBy = me;
  f.properties.updated = now;
  if (isNew) {
    f.properties.createdBy = me;
    f.properties.created = now;
  }
  const problems = checkPin(f);
  if (problems.length) return problems[0].replace(/^pin "[^"]*": /, "");
  const path = pinPath(f.id);
  const text = serialize(f);
  const why = refusal({ path, before: before ? serialize(before) : null, after: text });
  if (why) return why;
  return { f, path, text, label: isNew ? `Place pin "${f.properties.name}"` : `Update pin "${f.properties.name}"` };
}

/** Shows the pin at once and saves it as one commit. Resolves with why it wasn't saved, or null when it was. */
function commitPin({ f, path, text, label }: PinSave, isNew: boolean): Promise<string | null> {
  const gh = deps.gh();
  const baseSha = entryOf(f.id)?.sha;
  // A second save of the same pin while the first is still being committed would find the file changed (by us).
  const followsOwnSave = (inFlight.get(f.id) ?? 0) > 0;
  inFlight.set(f.id, (inFlight.get(f.id) ?? 0) + 1);
  return optimistic<PinEntry[]>({
    label,
    apply: () => {
      const before = entries;
      const entry: PinEntry = { id: f.id, path, sha: baseSha ?? "", feature: f };
      entries = isNew ? [...entries, entry].sort((a, b) => a.id.localeCompare(b.id)) : entries.map((x) => (x.id === f.id ? entry : x));
      return before;
    },
    undo: (before) => void (entries = before),
    render: notify,
    commit: async () => {
      try {
        if (!isNew && baseSha && !followsOwnSave) {
          if ((await gh.fileSha(path)) !== baseSha) throw new Error(`"${f.properties.name}" was changed by someone else since you opened it. Close it and open it again.`);
        }
        if (isNew && (await gh.fileSha(path)) !== null) throw new Error(`A pin with the id "${f.id}" already exists. Try a different name.`);
        return await gh.commit(`${label} on slot "${f.properties.slot}"`, async () => [{ path, content: text }]);
      } finally {
        const n = (inFlight.get(f.id) ?? 1) - 1;
        if (n > 0) inFlight.set(f.id, n);
        else inFlight.delete(f.id);
      }
    },
  });
}

/**
 * Saves a pin (the region editor's Pin tool): the save checks, one commit per pin, and it shows at once. Resolves once
 * the commit is done: with why it couldn't be saved (refused, or the commit failed and the change was undone), or null
 * when it was saved.
 */
export async function savePinFrom(draft: PinFeature, isNew: boolean): Promise<string | null> {
  const prepared = preparePin(draft, isNew);
  if (typeof prepared === "string") return prepared;
  return commitPin(prepared, isNew);
}

/** Deletes a saved pin (the caller has already asked the person). Resolves once done: why not, or null when deleted. */
export async function deletePinById(id: string): Promise<string | null> {
  const e = entryOf(id);
  if (!e?.feature) return "That pin is already gone.";
  const why = refusal({ path: e.path, before: serialize(e.feature), after: null });
  if (why) return why;
  const name = e.feature.properties.name;
  return optimistic<PinEntry[]>({
    label: `Delete pin "${name}"`,
    apply: () => {
      const before = entries;
      entries = entries.filter((x) => x.id !== e.id);
      return before;
    },
    undo: (before) => void (entries = before),
    render: notify,
    commit: () => deps.gh().commit(`Delete pin "${name}"`, async () => [{ path: e.path, content: "", delete: true }]),
  });
}

/* ── Several pins at once (the region editor's Pins list) ── */

const byIds = (ids: string[]): PinEntry[] => entriesFor(ids, entryOf);
const PER_COMMIT = 16;
const nameOf = (part: PinEntry[]) => nameOfMany(part, "pin", (e) => `"${e.feature!.properties.name}"`);
/** A map's (region's) name as typed, or undefined when it has none or isn't loaded. */
export const mapNameOf = (id: string): string | undefined => deps?.regions?.().find((r) => r.id === id)?.properties.name?.trim() || undefined;
const regionTitleOf = (id: string): string => mapNameOf(id) || id;

/** Why these pins can't be moved to another map, or deleted ("" when they can). */
export const pinsWhy = {
  move: (ids: string[]): string =>
    !can("regions") ? "You don't have permission to change pins." : blockedList("pin", "change", ids.filter((id) => { const f = entryOf(id)?.feature; return !f || !canEdit(f); })),
  delete: (ids: string[]): string => blockedList("pin", "delete", ids.filter((id) => { const f = entryOf(id)?.feature; return !f || !canDelete(f); })),
};

const batches = {
  entries: { get: () => entries, set: (next: PinEntry[]) => void (entries = next) },
  gh: () => deps.gh(),
  render: notify,
};

/** Moves pins to the map (region) `region`: batched saves, shown at once. */
export const movePinsToRegion = (ids: string[], region: string): Promise<void> =>
  saveInBatches<PinFeature, PinEntry>({
    ...batches,
    all: byIds(ids),
    size: PER_COMMIT,
    label: (part) => `Move ${nameOf(part)} to the map ${regionTitleOf(region)}`,
    change: (f) => ({ ...f, properties: { ...f.properties, region, updatedBy: account(), updated: stamp() } }),
    verb: "move",
  });

/** Deletes pins (the caller has asked first): batched saves, shown at once. */
export const deletePins = (ids: string[]): Promise<void> =>
  saveInBatches<PinFeature, PinEntry>({ ...batches, all: byIds(ids), size: PER_COMMIT, label: (part) => `Delete ${nameOf(part)}`, change: null, verb: "delete" });

export function initPins(d: PinsDeps): void {
  deps = d;
}
