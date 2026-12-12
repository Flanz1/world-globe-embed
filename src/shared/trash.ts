/**
 * The trash for deleted regions, map pins and routes. Nothing extra is stored: a delete is a commit that removes the
 * file, so the repository's save log already knows what was deleted, when and by whom, and the file as it was
 * is in the commit before. A deleted item stays in the "Recently deleted" list for TRASH_DAYS days and can be
 * restored (a normal save that puts the file back); after that it just drops off the list. A region deleted together
 * with its own pins and routes (one save) is one item: its `pins` (pins and routes) come back with it.
 */
import { GROUPS_MAX, GROUP_NAME_MAX, GROUP_REGIONS_MAX, groupRegionIds, regionGroups, type LayerGroup } from "./groups.ts";
import type { HistoryEntry } from "./history.ts";
import { ID_PATTERN } from "./ids.ts";

export const TRASH_DAYS = 3;
const DAY = 86_400_000;

export interface TrashItem {
  kind: "region" | "pin" | "route";
  id: string;
  path: string;
  /** The save that deleted it, and the save before that, which still has the file. */
  sha: string;
  parent: string;
  deletedBy: string;
  deletedAt: string;
  /** ISO time after which it leaves the list. */
  expires: string;
  /**
   * A region only: the pins and routes deleted in the same save, which come back with it. When that save deleted several
   * regions, each region lists all of them, and a restore puts back only the ones whose `region` is this region.
   */
  pins?: TrashItem[];
}

/** The oldest delete that is still in the trash at `now`, as an ISO time for the save log's `since`. */
export const trashSince = (now: number): string => new Date(now - TRASH_DAYS * DAY).toISOString().replace(/\.\d+Z$/, "Z");

const FILE = /^content\/(regions|pins|routes)\/([a-z0-9][a-z0-9-]{0,63})\.json$/;

/**
 * What is in the trash: the files deleted within the last TRASH_DAYS days that are still gone.
 * `entries` is the save log with `files`, newest first. A file that was saved again after its delete (a new
 * region with the same id) isn't in the trash, and neither is one a rename moved (the same save adds another file).
 */
export function trashItems(entries: readonly HistoryEntry[], now: number, exists: (path: string) => boolean = () => false): TrashItem[] {
  const seen = new Set<string>();
  const out: TrashItem[] = [];
  for (const e of entries) {
    const at = Date.parse(e.date);
    const files = e.files ?? [];
    for (const f of files) {
      const m = FILE.exec(f.path);
      if (!m || seen.has(f.path)) continue;
      seen.add(f.path);
      if (f.status !== "removed" || !e.parent || !(at >= now - TRASH_DAYS * DAY) || exists(f.path)) continue;
      // A rename adds the new file; another file of the kind that was only modified in the same save doesn't make it one.
      if (files.some((g) => (g.status === "added" || g.status === "renamed") && FILE.exec(g.path)?.[1] === m[1])) continue;
      out.push({ kind: m[1] === "pins" ? "pin" : m[1] === "routes" ? "route" : "region", id: m[2], path: f.path, sha: e.sha, parent: e.parent, deletedBy: e.author.login, deletedAt: e.date, expires: new Date(at + TRASH_DAYS * DAY).toISOString() });
    }
  }
  // Pins and routes deleted in the same save as a region went with it (a region's delete takes its own): they are listed under it.
  const regionSaves = new Set(out.filter((i) => i.kind === "region").map((i) => i.sha));
  const along = out.filter((i) => i.kind !== "region" && regionSaves.has(i.sha));
  return out
    .filter((i) => !along.includes(i))
    .map((i) => {
      const pins = i.kind === "region" ? along.filter((p) => p.sha === i.sha) : [];
      return pins.length ? { ...i, pins } : i;
    });
}

/** "2 days 4 hours", "5 hours" or "under an hour": how long until `expires`. */
export function timeLeft(expires: string, now: number): string {
  const ms = Date.parse(expires) - now;
  if (!(ms > 0)) return "expired";
  const h = Math.floor(ms / 3_600_000);
  const d = Math.floor(h / 24);
  if (d) return `${d} day${d === 1 ? "" : "s"}${h % 24 ? ` ${h % 24} hour${h % 24 === 1 ? "" : "s"}` : ""}`;
  return h ? `${h} hour${h === 1 ? "" : "s"}` : "under an hour";
}

/**
 * A pin or route file from before pin maps became maps names its pin map (`pinMap`) instead of the map it belongs to
 * (`region`). Restoring one turns `pinMap` into `region` with the same id (the migration turned every pin map into a map
 * of that id), in the same place among the properties, when that map exists (`mapExists`); otherwise it can't come back,
 * and the reason says so. Any other file is returned as it is.
 */
export function convertOldPin(f: { properties?: Record<string, unknown> } & Record<string, unknown>, mapExists: (id: string) => boolean, what: "pin" | "route" = "pin"): { file: typeof f } | { why: string } {
  const p = f.properties;
  const old = p?.pinMap;
  if (!p || old === undefined) return { file: f };
  if (typeof old !== "string" || !old) return { why: `This ${what} is from before pin maps became maps and names no map it could belong to.` };
  if (typeof p.region === "string" && p.region) {
    const { pinMap: _drop, ...rest } = p;
    void _drop;
    return { file: { ...f, properties: rest } };
  }
  if (!mapExists(old)) return { why: `This ${what} is from before pin maps became maps. It was in the pin map "${old}", and there is no map with that id to put it on. Make a map called "${old}" first (or ask someone to), then restore it.` };
  return { file: { ...f, properties: Object.fromEntries(Object.entries(p).map(([k, v]) => (k === "pinMap" ? ["region", v] : [k, v]))) } };
}

/** A route file from before pin maps became maps: converted like a pin (see convertOldPin). */
export const convertOldRoute = (f: { properties?: Record<string, unknown> } & Record<string, unknown>, mapExists: (id: string) => boolean) => convertOldPin(f, mapExists, "route");

const MAP_ID = ID_PATTERN;

/**
 * A region file from before pin maps became maps can show pin maps on its embed: `pinGroups` (named groups of pin map
 * ids, each one switch; `on` missing means shown), or the older `pinMaps` (one group per pin map), with `pinLegends`
 * (its own legend words per pin map). Restoring one does what the migration did: every pin map it names that is now a
 * map (`mapName` gives its name; undefined when there is no map with that id) joins its layer groups, a pin group
 * becoming a layer group of the same name; the rest is dropped. `pinLegends` is dropped too (a map's legend words are
 * its own now, `pinLegend`). `dropped` says, in plain words, what didn't come back; empty when nothing was lost.
 * A region without these fields is returned as it is.
 */
export function convertOldRegion(f: { properties?: Record<string, unknown> } & Record<string, unknown>, mapName: (id: string) => string | undefined): { file: typeof f; dropped: string[] } {
  const p = f.properties;
  if (!p || (p.pinGroups === undefined && p.pinMaps === undefined && p.pinLegends === undefined)) return { file: f, dropped: [] };
  const { pinGroups, pinMaps, pinLegends, ...rest } = p as Record<string, unknown> & { pinGroups?: unknown; pinMaps?: unknown; pinLegends?: unknown };
  const dropped: string[] = [];
  const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && MAP_ID.test(x)) : []);
  // The pin groups it had, newest form first: pinGroups, else one group per entry of pinMaps.
  const old: { name: string; maps: string[]; on: boolean }[] = Array.isArray(pinGroups)
    ? pinGroups.flatMap((g) => {
        const x = g as { name?: unknown; pinMaps?: unknown; on?: unknown } | null;
        if (!x || typeof x !== "object") return [];
        return [{ name: typeof x.name === "string" ? x.name.trim().slice(0, GROUP_NAME_MAX) : "", maps: ids(x.pinMaps), on: x.on !== false }];
      })
    : ids(pinMaps).map((id) => ({ name: "", maps: [id], on: true }));
  // The layer groups it already has (the older under list counts as groups too), to add to.
  const groups: LayerGroup[] = regionGroups(rest as Parameters<typeof regionGroups>[0], (id) => mapName(id) ?? id).map((g) => ({ ...g, regions: [...g.regions] }));
  const taken = new Set(groupRegionIds(groups));
  let count = taken.size;
  for (const g of old) {
    const keep: string[] = [];
    for (const id of g.maps) {
      if (taken.has(id) || id === f.id) continue;
      const name = mapName(id);
      if (name === undefined) {
        dropped.push(`the pin map "${id}" (there is no map with that id)`);
        continue;
      }
      if (count >= GROUP_REGIONS_MAX) {
        dropped.push(`the pin map "${id}" (the layer groups are full: at most ${GROUP_REGIONS_MAX} maps)`);
        continue;
      }
      keep.push(id);
      taken.add(id);
      count++;
    }
    if (!keep.length) continue;
    if (groups.length >= GROUPS_MAX) {
      dropped.push(...keep.map((id) => `the pin map "${id}" (the map already has ${GROUPS_MAX} layer groups)`));
      continue;
    }
    const name = g.name || (mapName(keep[0]) ?? keep[0]).trim().slice(0, GROUP_NAME_MAX) || keep[0];
    groups.push({ name, regions: keep.map((id) => ({ id })), on: g.on });
  }
  if (pinLegends && typeof pinLegends === "object" && Object.keys(pinLegends).length) dropped.push("its own legend words for pin maps (each map has its own legend words now)");
  const props: Record<string, unknown> = { ...rest };
  delete props.under;
  delete props.underTitle;
  if (groups.length) props.layerGroups = groups;
  else delete props.layerGroups;
  return { file: { ...f, properties: props }, dropped };
}
