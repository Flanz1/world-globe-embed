/**
 * Routes on the admin page: lines (roads, trade routes, rivers, sea lanes, army marches, pilgrim paths) that belong to a
 * map (a region file), like its pins. Each route is one file, content/routes/<id>.json, and every save is one commit
 * (same permissions as pins). This holds the routes in memory and saves, moves and deletes them for the screens that
 * show them (the region editor's Route tool and Routes list, the Regions tab, Health). Embeds draw them (viewer/routes.ts).
 */
import { serialize } from "../shared/json.ts";
import { safeLink } from "../shared/pins.ts";
import { slugify } from "../shared/region.ts";
import { ROUTE_ID, checkRoute, isRouteKind, routePath, type RouteFeature } from "../shared/routes.ts";
import type { GitHub } from "./github.ts";
import { hasPendingSaves, optimistic } from "./optimistic.ts";
import { loadParsed, stamp, type Parsed } from "./helpers.ts";
import { account, can, canDelete, canEdit, refusal } from "./session.ts";
import { blockedList, entriesFor, nameOf as nameOfMany, saveInBatches } from "./bulk.ts";
import { mapNameOf } from "./pins.ts";

export interface RoutesDeps {
  gh: () => GitHub;
}

export interface RouteEntry {
  id: string;
  path: string;
  /** Blob SHA when loaded, to notice concurrent edits. */
  sha: string;
  feature: RouteFeature | null;
  problem?: string;
}

let deps: RoutesDeps;
let entries: RouteEntry[] = [];
/** Routes with a save still being committed (id → count). */
const inFlight = new Map<string, number>();
const parsed = new Map<string, Parsed<RouteFeature>>();

const parseRoute = (text: string): Parsed<RouteFeature> => {
  const feature = JSON.parse(text) as RouteFeature;
  if (feature?.type !== "Feature" || !feature.properties || !feature.geometry || !isRouteKind(feature.properties.kind) || !/^(Multi)?LineString$/.test(feature.geometry.type)) throw new Error("not a route");
  return { feature, problem: checkRoute(feature)[0] };
};

export const routeEntries = (): RouteEntry[] => entries;
const entryOf = (id: string | null) => entries.find((e) => e.id === id);

/** The saved routes that belong to the map (region) `regionId`: its own routes. */
export const ownRoutes = (regionId: string): (RouteEntry & { feature: RouteFeature })[] =>
  entries.filter((e): e is RouteEntry & { feature: RouteFeature } => !!e.feature && e.feature.properties.region === regionId);

const listeners = new Set<() => void>();
/** Calls `fn` whenever the routes in memory change (loaded, saved, deleted or put back). Returns a function to stop. */
export function onRoutesChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
const notify = (): void => {
  for (const fn of [...listeners]) fn();
};

/* ── Loading ── */

export async function loadRoutes(): Promise<void> {
  const gh = deps.gh();
  const files = (await gh.listTree("content/routes")).filter((f) => f.type === "file" && f.name.endsWith(".json"));
  const loaded: RouteEntry[] = await loadParsed(gh, files, parsed, parseRoute, "This file isn't a valid route (broken JSON or wrong shape).");
  // A save is still on its way: this read may predate it. The save reloads when it's done.
  if (hasPendingSaves()) return;
  entries = loaded;
  notify();
}

/* ── Saving one route ── */

/** A free route id made from a name (route-2, route-3… when it is taken). */
function freshId(name: string): string {
  const base = slugify(name).slice(0, 56) || "route";
  let id = base;
  for (let i = 2; entries.some((e) => e.id === id); i++) id = `${base}-${i}`;
  return id;
}

interface RouteSave {
  f: RouteFeature;
  path: string;
  text: string;
  label: string;
}

/** The checks every save of a route makes, then the file to write (or why it can't be saved). */
function prepareRoute(source: RouteFeature, isNew: boolean): RouteSave | string {
  const me = account();
  const now = stamp();
  const f: RouteFeature = structuredClone(source);
  f.properties.name = f.properties.name.trim();
  if (!f.properties.name) return "Give the route a name.";
  if (f.properties.link && !safeLink(f.properties.link)) return "The link must be a full https:// address.";
  if (f.properties.link) f.properties.link = safeLink(f.properties.link)!;
  const before = isNew ? null : (entryOf(f.id)?.feature ?? null);
  if (isNew) f.id = freshId(f.properties.name);
  if (!ROUTE_ID.test(f.id)) return "Couldn't make an id from that name.";
  f.properties.updatedBy = me;
  f.properties.updated = now;
  if (isNew) {
    f.properties.createdBy = me;
    f.properties.created = now;
  }
  const problems = checkRoute(f);
  if (problems.length) return problems[0].replace(/^route "[^"]*": /, "");
  const path = routePath(f.id);
  const text = serialize(f);
  const why = refusal({ path, before: before ? serialize(before) : null, after: text });
  if (why) return why;
  return { f, path, text, label: isNew ? `Draw route "${f.properties.name}"` : `Update route "${f.properties.name}"` };
}

/**
 * Saves a route (the region editor's Route tool): the save checks, one commit per route, and it shows at once. Resolves
 * once the commit is done: with why it couldn't be saved (refused, or the commit failed and the change was undone), or
 * null when it was saved. `saved` gets the route as it was saved, with its id, and only when the commit succeeded.
 */
export async function saveRouteFrom(draft: RouteFeature, isNew: boolean, saved?: (f: RouteFeature) => void): Promise<string | null> {
  const prepared = prepareRoute(draft, isNew);
  if (typeof prepared === "string") return prepared;
  const { f, path, text, label } = prepared;
  const gh = deps.gh();
  const baseSha = entryOf(f.id)?.sha;
  const followsOwnSave = (inFlight.get(f.id) ?? 0) > 0;
  inFlight.set(f.id, (inFlight.get(f.id) ?? 0) + 1);
  const why = await optimistic<RouteEntry[]>({
    label,
    apply: () => {
      const before = entries;
      const entry: RouteEntry = { id: f.id, path, sha: baseSha ?? "", feature: f };
      entries = isNew ? [...entries, entry].sort((a, b) => a.id.localeCompare(b.id)) : entries.map((x) => (x.id === f.id ? entry : x));
      return before;
    },
    undo: (before) => void (entries = before),
    render: notify,
    commit: async () => {
      try {
        if (!isNew && baseSha && !followsOwnSave && (await gh.fileSha(path)) !== baseSha) throw new Error(`"${f.properties.name}" was changed by someone else since you opened it. Close it and open it again.`);
        if (isNew && (await gh.fileSha(path)) !== null) throw new Error(`A route with the id "${f.id}" already exists. Try a different name.`);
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

/** Deletes a saved route (the caller has already asked the person). Resolves once done: why not, or null when deleted. */
export async function deleteRouteById(id: string): Promise<string | null> {
  const e = entryOf(id);
  if (!e?.feature) return "That route is already gone.";
  const why = refusal({ path: e.path, before: serialize(e.feature), after: null });
  if (why) return why;
  const name = e.feature.properties.name;
  return optimistic<RouteEntry[]>({
    label: `Delete route "${name}"`,
    apply: () => {
      const before = entries;
      entries = entries.filter((x) => x.id !== e.id);
      return before;
    },
    undo: (before) => void (entries = before),
    render: notify,
    commit: () => deps.gh().commit(`Delete route "${name}"`, async () => [{ path: e.path, content: "", delete: true }]),
  });
}

/* ── Several routes at once (the region editor's Routes list) ── */

const byIds = (ids: string[]): RouteEntry[] => entriesFor(ids, entryOf);
const PER_COMMIT = 16;
const nameOf = (part: RouteEntry[]) => nameOfMany(part, "route", (e) => `"${e.feature!.properties.name}"`);
const blocked = (ids: string[], ok: (f: RouteFeature) => boolean): string[] =>
  ids.filter((id) => {
    const f = entryOf(id)?.feature;
    return !f || !ok(f);
  });

/** Why these routes can't be moved to another map, or deleted ("" when they can). */
export const routesWhy = {
  move: (ids: string[]): string => (!can("regions") ? "You don't have permission to change routes." : blockedList("route", "change", blocked(ids, canEdit))),
  delete: (ids: string[]): string => blockedList("route", "delete", blocked(ids, canDelete)),
};

const batches = {
  entries: { get: () => entries, set: (next: RouteEntry[]) => void (entries = next) },
  gh: () => deps.gh(),
  render: notify,
};

/** Moves routes to the map (region) `region`: batched saves, shown at once. */
export const moveRoutesToRegion = (ids: string[], region: string): Promise<void> =>
  saveInBatches<RouteFeature, RouteEntry>({
    ...batches,
    all: byIds(ids),
    size: PER_COMMIT,
    label: (part) => `Move ${nameOf(part)} to the map ${mapNameOf(region) || region}`,
    change: (f) => ({ ...f, properties: { ...f.properties, region, updatedBy: account(), updated: stamp() } }),
    verb: "move",
  });

/** Deletes routes (the caller has asked first): batched saves, shown at once. */
export const deleteRoutes = (ids: string[]): Promise<void> =>
  saveInBatches<RouteFeature, RouteEntry>({ ...batches, all: byIds(ids), size: PER_COMMIT, label: (part) => `Delete ${nameOf(part)}`, change: null, verb: "delete" });

export function initRoutes(d: RoutesDeps): void {
  deps = d;
}
