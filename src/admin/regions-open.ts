/** The Maps tab's ways into the editor: edit, suggest changes, review a suggestion, a new map, and opening a map by id. */
import { moveSuggestion, movedNote } from "../shared/align-history.ts";
import { flatUnder, regionGroups } from "../shared/groups.ts";
import type { RegionFeature } from "../shared/region.ts";
import type { LegendsByMap } from "../shared/pins.ts";
import { regionPinShow } from "./preview-pins.ts";
import { categories, moveRegions } from "./categories.ts";
import type { EditorOptions } from "./editor/editor.ts";
import type { SpotFocus } from "./editor/spot.ts";
import type { OverlayMeta } from "./editor/overlay-filter.ts";
import type { SuggestionSummary } from "./github.ts";
import { alertBox, confirmBox } from "./region-dialogs.ts";
import { declineSuggestion, loadSuggestions, markAccepted } from "./suggestions.ts";
import { can, canEdit, currentUser, ownerOf } from "./session.ts";
import { pathName, placements, withDescendants } from "../shared/categories.ts";
import { currentRoute, navigate, routeHash } from "./router.ts";
import { deps, entries } from "./regions-state.ts";
import type { RegionEntry } from "./regions-store.ts";
import { pick, pickFromAddress } from "./regions-rows.ts";
import { filterable } from "./regions-render.ts";
import { editLinked } from "./regions-actions.ts";

/* ── Actions ── */

export function others(e?: RegionEntry) {
  return entries.filter((x) => x !== e && x.feature).map((x) => x.feature!);
}

/** What the editor's "Other regions" panel needs to know about the other regions: who made them, which folder they're in. */
function overlayMeta(): EditorOptions["neighbourMeta"] {
  const home = placements(categories());
  const meta = new Map<string, OverlayMeta>();
  for (const e of entries) if (e.feature) meta.set(e.id, { ...filterable(e), categoryId: home.get(e.id) ?? null });
  return { meta, categories: categories().categories.map((k) => ({ id: k.id, name: pathName(categories(), k.id), within: [...withDescendants(categories(), k.id)] })), meId: currentUser()?.id };
}

/** Opens a region from the Activity or Health tab: in the editor when the person may edit it (centred on `spot`, a gap or sliver from the Health tab, if given), else the Regions tab shows it. False if it no longer exists. */
export function openRegionById(id: string, spot?: SpotFocus): boolean {
  const e = entries.find((x) => x.id === id);
  if (!e) return false;
  if (e.feature && canEdit(e.feature)) edit(e, false, spot);
  else {
    // The Maps tab with the map picked (its address shows the tab), scrolled into view.
    if (currentRoute().tab !== "regions" || currentRoute().parts[0] !== id) navigate(routeHash("regions", id));
    pickFromAddress(id, true);
  }
  return true;
}

/** A region's display name, or null when there is no such region (any more). */
export function regionDisplayName(id: string): string | null {
  const e = entries.find((x) => x.id === id);
  return e ? regionTitle(e) : null;
}

/**
 * The pins a region's preview shows, as its embed does at first: its own and those of its layers that start shown (the
 * preview draws no layers, so there are no switches to turn the others on), with their maps' legend words.
 */
export function previewPins(id: string, p: RegionFeature["properties"]): [show: string, legends: LegendsByMap | undefined] {
  const layers = flatUnder(regionGroups(p)).filter((u) => u.on && u.id !== id).map((u) => u.id);
  const legends: LegendsByMap = {};
  for (const r of [id, ...layers]) {
    const l = r === id ? p.pinLegend : entries.find((x) => x.id === r)?.feature?.properties.pinLegend;
    if (l) legends[r] = l;
  }
  return [regionPinShow(p.slot, [id], layers), Object.keys(legends).length ? legends : undefined];
}

/** What a region is called in lists: its name as typed, else its id (an older region without a name looks as it always did). */
export const regionTitle = (e: RegionEntry): string => e.feature?.properties.name?.trim() || e.id;

/** Where the person is, as far as an editor still loading cares: the tab, or the whole address when it already is the editor's. */
function place(): string {
  const { tab, parts } = currentRoute();
  if (parts[1] === "edit") return location.hash;
  // The page's own address and #pins show the Maps tab too: picking a row there must not count as leaving.
  return !tab || tab === "pins" ? "regions" : tab;
}

let asked = 0;
let opening: Promise<void> | null = null;
/** While the editor is being fetched: settles once the one asked for last is open (or isn't going to be). Else null. */
export const editorOpening = (): Promise<void> | null => opening;

/**
 * Opens the editor with what every way in passes: the services, the creator info of the other regions and the ids already
 * in use (unless `takenIds` says otherwise). The editor is a chunk of its own, fetched the first time: only the last
 * request made meanwhile opens (a double click opens one editor), and none if the person has gone elsewhere.
 */
export function openIn(o: Omit<EditorOptions, "gh" | "maps" | "slots" | "neighbourMeta" | "takenIds" | "afterCommit"> & { takenIds?: Set<string>; afterCommit?: EditorOptions["afterCommit"] }): Promise<void> {
  const mine = ++asked;
  const from = place();
  const done = import("./editor/editor.ts").then(
    ({ openEditor }) => {
      if (mine !== asked || place() !== from) return;
      openEditor({ gh: deps.gh(), maps: deps.maps(), slots: deps.slots(), neighbourMeta: overlayMeta(), takenIds: new Set(entries.map((x) => x.id)), afterCommit: deps.afterCommit, ...o });
    },
    // A lost connection, or the site was redeployed since this page loaded and the old chunk is gone.
    () => {
      if (mine !== asked || place() !== from) return;
      alertBox("Couldn't open the editor", "Check your connection, then reload the page and try again.");
    },
  ).finally(() => {
    if (opening === done) opening = null;
  });
  return (opening = done);
}

/**
 * Fetches the editor in the background, for people who can edit, once the page has loaded. The first Edit then opens at
 * once, also after the site was redeployed meanwhile and the chunk this page would ask for is gone.
 */
export function warmEditor(): void {
  if (!can("regions") && !can("editOthers")) return;
  // Quietly: if it fails, openIn fetches it again and says so.
  const load = () => void import("./editor/editor.ts").catch(() => {});
  if (typeof requestIdleCallback === "function") requestIdleCallback(load, { timeout: 10_000 });
  else setTimeout(load, 2000);
}

export function edit(e: RegionEntry, comments = false, spot?: SpotFocus): void {
  if (!e.feature || !canEdit(e.feature)) return;
  if (e.feature.properties.linked) return editLinked(e);
  openIn({ ...(comments ? { openComments: true } : {}), ...(spot ? { spot } : {}), feature: e.feature, sha: e.sha, isNew: false, neighbours: others(e) });
}

/** Someone who can't edit this region changes it in the editor and sends the result to the people who can. */
export function suggest(e: RegionEntry): void {
  if (!e.feature || !can("regions") || e.feature.properties.linked) return;
  const region = e.id;
  openIn({
    feature: e.feature,
    sha: e.sha,
    isNew: false,
    neighbours: others(e),
    suggest: {
      kind: "propose",
      send: async (feature, note) => {
        await deps.gh().suggest(region, feature, note);
        await loadSuggestions();
      },
    },
  });
}

/** The editor on someone's suggestion, the current region drawn beside it; accepting saves it as the reviewer. */
export async function reviewSuggestion(s: SuggestionSummary): Promise<void> {
  const e = entries.find((x) => x.id === s.region);
  if (!e?.feature || e.feature.properties.linked) {
    if (await confirmBox("Map gone", `"${s.region}" doesn't exist as an editable map any more. Decline ${s.by.login}'s suggestion?`, "Decline", "Keep")) await declineSuggestion(s);
    return;
  }
  // The list may be older than this: from here on it is about the version that was fetched, which is the one they see.
  const full = await deps.gh().suggestion(s.id);
  const cur = e.feature.properties;
  // Sent before the map's image was replaced: the suggestion is still in the old image's frame, the current map is not.
  const mv = moveSuggestion(full.feature, full.at, deps.maps());
  const rest: Record<string, unknown> = { ...mv.feature.properties };
  delete rest.createdBy;
  delete rest.created;
  // Who created the region doesn't change by accepting a suggestion.
  const feature: RegionFeature = { ...mv.feature, properties: { ...(rest as unknown as RegionFeature["properties"]), ...(cur.createdBy ? { createdBy: cur.createdBy } : {}), ...(cur.created ? { created: cur.created } : {}) } };
  await openIn({
    feature,
    sha: e.sha,
    isNew: false,
    neighbours: others(e),
    suggest: {
      kind: "review",
      by: s.by.login,
      note: full.note,
      warning: [full.base === e.sha ? "" : "The map has changed since this was sent: accepting replaces the current version.", movedNote(mv)].filter(Boolean).join(" "),
      current: e.feature,
      commitMessage: `Accept ${s.by.login}'s suggestion for map ${s.region}`,
      accepted: () => markAccepted(full),
      decline: () => declineSuggestion(full),
    },
  });
}

/** A new map on `slot`, opened in the editor. Once it is saved it goes into `folder` (the folder picked when it was started). */
export function newRegion(slot: string, folder: string | null = null): void {
  if (!deps.slots().slots[slot] || !can("regions")) return;
  const before = new Set(entries.map((e) => e.id));
  let filed = !folder;
  openIn({
    slot,
    sha: null,
    isNew: true,
    neighbours: others(),
    afterCommit: async (sha) => {
      await deps.afterCommit(sha);
      if (filed) return;
      const made = entries.find((e) => !before.has(e.id) && e.feature && ownerOf(e.feature) === currentUser()?.id);
      if (!made || !categories().categories.some((k) => k.id === folder)) return;
      filed = true;
      await moveRegions([made.id], folder);
      pick({ kind: "region", id: made.id });
    },
  });
}
