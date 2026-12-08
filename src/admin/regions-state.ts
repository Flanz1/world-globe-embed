/**
 * The Maps tab's shared state: the module-level variables that more than one part of the tab assigns or reads. Read
 * them by name (an import is a live binding); assign them only through their setters. Touches no DOM when loaded.
 */
import type { HealthIssue } from "../shared/health.ts";
import type { selectionBar } from "./bulk.ts";
import type { RegionEntry, RegionsDeps } from "./regions-store.ts";

export let deps: RegionsDeps;
export let entries: RegionEntry[] = [];

/** What the detail pane shows: a region, a folder (UNCATEGORIZED for regions in no folder), or nothing (the overview). */
export let picked: { kind: "region" | "folder"; id: string } | null = null;
/** The health findings per map, worked out once per draw of the list (map-badges.ts caches them). */
export let healthNow = new Map<string, HealthIssue[]>();
/** The maps the list shows now (after search and filters), for the folders' roll-up badges. */
export let shownNow: RegionEntry[] = [];

/** What is being dragged: a region card or a folder header. (dataTransfer can't be read while dragging over, so it's kept here.) */
export let dragging: { kind: "region" | "folder"; id: string } | null = null;

/** Whether the maps have been read at least once (until then the pane says Loading…). */
export let loadedOnce = false;

export let bar: ReturnType<typeof selectionBar> | undefined;

export function setDeps(v: RegionsDeps): void {
  deps = v;
}
export function setEntries(v: RegionEntry[]): void {
  entries = v;
}
export function setPicked(v: typeof picked): void {
  picked = v;
}
export function setHealthNow(v: Map<string, HealthIssue[]>): void {
  healthNow = v;
}
export function setShownNow(v: RegionEntry[]): void {
  shownNow = v;
}
export function setDragging(v: typeof dragging): void {
  dragging = v;
}
export function setLoadedOnce(v: boolean): void {
  loadedOnce = v;
}
export function setBar(v: typeof bar): void {
  bar = v;
}
