/** The Maps tab's list drawing: who is editing which map, the folder tree and Grid groups, filters and renderRegions. */
import type { RegionFeature } from "../shared/region.ts";
import { categories, canAddCategory, newCategory } from "./categories.ts";
import { $, h } from "./dom.ts";
import { eraOrder } from "./region-eras.ts";
import { plural } from "./helpers.ts";
import { joinNames } from "./editor/presence.ts";
import { connectEditing } from "./editing.ts";
import type { Editing } from "./github.ts";
import { compareBy, creatorId, matchesQuery, type Filterable } from "./region-filter.ts";
import { openTrash } from "./trash.ts";
import { OWNER_ID, can, currentUser, ownerOf } from "./session.ts";
import { childrenOf, pathName, pinFirst, placements, type Category } from "../shared/categories.ts";
import { healthByMap, needsLook } from "./map-badges.ts";
import { isNarrow, noticesOnly, renderMoreMenu, renderNewMap, showFilterCount, viewMode } from "./maps-toolbar.ts";
import { holdFocus } from "./maps-keys.ts";
import { bar, deps, entries, loadedOnce, picked, setHealthNow, setShownNow } from "./regions-state.ts";
import type { RegionEntry } from "./regions-store.ts";
import { collapsed, COLLAPSED_KEY, finePointer, saveCollapsed, UNCATEGORIZED } from "./regions-dnd.ts";
import { creatorName } from "./regions-card.ts";
import { creatorOptions, folder, folderInfo, lookFor, markPicked, renderInspector, row, tile, ui } from "./regions-rows.ts";
import { newRegion, regionTitle } from "./regions-open.ts";
import { sel, showKeys } from "./regions-bulk.ts";
import { tryStorage } from "../shared/storage.ts";

/** A phone visit that has never opened or closed a folder: the page starts with every folder shut, so a long list is short. */
let collapseOnFirstVisit = tryStorage(() => localStorage.getItem(COLLAPSED_KEY) === null && window.matchMedia("(max-width: 720px)").matches, false);

/* ── Who has a region open in an editor (live while the Regions tab is showing: editing.ts) ── */
let editingNow: Editing[] = [];
let editingLink: { stop: () => void } | null = null;

function editorsOf(id: string): string[] {
  const names: string[] = [];
  for (const e of editingNow) if (e.id !== currentUser()?.id && e.regions.includes(id) && !names.includes(e.login)) names.push(e.login);
  return names;
}

function gotEditing(next: Editing[]): void {
  const key = (l: Editing[]) => JSON.stringify(l.map((e) => [e.id, e.regions]).sort());
  const changed = key(next) !== key(editingNow);
  editingNow = next;
  if (changed) for (const el of document.querySelectorAll<HTMLElement>("[data-editing-for]")) setEditingBadge(el, el.dataset.editingFor!);
}

export function setEditingBadge(el: HTMLElement, id: string): void {
  const names = editorsOf(id);
  el.textContent = names.length ? `✎ ${joinNames(names)} ${names.length === 1 ? "is" : "are"} editing this` : "";
  el.hidden = !names.length;
}

/** Starts or stops listening: only while the Regions tab is on screen. */
export function watchEditing(on: boolean): void {
  if (!on) {
    editingLink?.stop();
    editingLink = null;
    return;
  }
  editingLink ??= connectEditing(deps.gh(), () => [], gotEditing);
}

/** What a folder is made of when the tree is built (see folderNodes). */
interface FolderNode {
  id: string;
  title: string;
  /** Null for the "Uncategorized" pseudo-folder. */
  k: Category | null;
  members: RegionEntry[];
  /** The folders inside it, built. */
  kids: HTMLElement[];
  /** Regions in it and in the folders inside it. */
  total: number;
  pos: { first: boolean; last: boolean };
}

/** Which folder a region sits in: its own, or (an era that isn't in a folder of its own) its base's. */
export function homeOf(): (id: string) => string | undefined {
  const placed = placements(categories());
  const baseOf = new Map(entries.flatMap((x) => (x.feature?.properties.eraOf ? [[x.id, x.feature.properties.eraOf] as const] : [])));
  return (id) => placed.get(id) ?? placed.get(baseOf.get(id) ?? "");
}

/**
 * `shown` sorted into the folder tree: folders in their saved order (each with the folders inside it), then whatever isn't in
 * one (regions whose folder is gone count as uncategorized). `make` builds one folder. While filtering, folders with nothing to
 * show stay out of the way.
 */
function folderNodes(shown: RegionEntry[], filtering: boolean, make: (n: FolderNode) => HTMLElement): HTMLElement[] {
  const cats = categories();
  const home = homeOf();
  const known = new Set(cats.categories.map((k) => k.id));
  const tree = (parent: string | null): { el: HTMLElement; total: number }[] => {
    const sibs = childrenOf(cats, parent);
    return sibs
      .map((k, i) => {
        const members = shown.filter((e) => home(e.id) === k.id);
        const kids = tree(k.id);
        const total = members.length + kids.reduce((n, x) => n + x.total, 0);
        return { k, i, members, kids, total };
      })
      .filter(({ total }) => !filtering || total)
      .map(({ k, i, members, kids, total }) => ({ el: make({ id: k.id, title: k.name, k, members, kids: kids.map((x) => x.el), total, pos: { first: i === 0, last: i === sibs.length - 1 } }), total }));
  };
  const out = tree(null).map((x) => x.el);
  const rest = shown.filter((e) => !known.has(home(e.id) ?? ""));
  if (rest.length) out.push(make({ id: UNCATEGORIZED, title: "Uncategorized", k: null, members: rest, kids: [], total: rest.length, pos: { first: true, last: true } }));
  return out;
}

/** The Grid view: one group per folder that has maps to show (its full path as the heading), in tree order. */
function gridGroups(shown: RegionEntry[]): HTMLElement[] {
  const cats = categories();
  const home = homeOf();
  const known = new Set(cats.categories.map((k) => k.id));
  const group = (id: string, title: string, members: RegionEntry[]) =>
    h("section", { className: "r-grid-group", dataset: { category: id } }, title ? h("h3", { className: "r-grid-h", textContent: title }, h("span", { className: "rcount", textContent: String(members.length) })) : null, h("div", { className: "r-grid-tiles" }, ...eraOrder(members).map(tile)));
  if (!cats.categories.length) return [group("", "", shown)];
  const out: HTMLElement[] = [];
  const walk = (parent: string | null) => {
    for (const k of childrenOf(cats, parent)) {
      const members = shown.filter((e) => home(e.id) === k.id);
      if (members.length) out.push(group(k.id, pathName(cats, k.id), pinFirst(k, members)));
      walk(k.id);
    }
  };
  walk(null);
  const rest = shown.filter((e) => !known.has(home(e.id) ?? ""));
  if (rest.length) out.push(group(UNCATEGORIZED, "Uncategorized", rest));
  return out;
}

/** The slug and title of every slot, for New map and the Slot filter. */
const slotChoices = (): [string, string][] => Object.entries(deps.slots().slots).map(([slug, s]) => [slug, s.title ?? slug]);

export function renderRegions(): void {
  const slotSel = ui.slot();
  const slots = slotChoices();
  const keep = slotSel.value;
  slotSel.replaceChildren(h("option", { value: "", textContent: "All slots" }), ...slots.map(([s, t]) => h("option", { value: s, textContent: t === s ? s : `${t} (${s})`, selected: s === keep })));
  // The Slot filter joins the row only when there is more than one slot.
  $("#r-slot-l").hidden = slots.length < 2;
  if (slots.length < 2) slotSel.value = "";
  creatorOptions();
  const noNew = can("regions") ? "" : "You don't have permission to create maps.";
  renderNewMap(slots, noNew, (slug) => newRegion(slug, folderForNew()));
  for (const b of document.querySelectorAll<HTMLButtonElement>("#regions-empty .r-new")) {
    b.disabled = !!noNew;
    b.title = noNew;
  }

  const q = ui.search().value.trim().toLowerCase();
  const slot = slotSel.value;
  const sort = ui.sort().value;
  const who = ui.creator().value;
  const whoId = creatorId(who, currentUser()?.id);
  const notices = noticesOnly();
  setHealthNow(healthByMap(entries, categories(), deps.slots()));
  const shown = entries
    .filter((e) => !slot || e.feature?.properties.slot === slot)
    .filter((e) => whoId == null || (!!e.feature && ownerOf(e.feature) === whoId))
    .filter((e) => matchesQuery(q, filterable(e)))
    .filter((e) => !notices || needsLook(lookFor(e)))
    .sort((a, b) => compareBy(sort, filterable(a), filterable(b)));
  setShownNow(shown);
  showFilterCount((whoId != null ? 1 : 0) + (notices ? 1 : 0));
  $("#regions-empty").hidden = !loadedOnce || entries.length > 0;
  sel.keepOnly(new Set(entries.map((e) => e.id)));
  sel.on = sel.ids.size > 0;
  const cats = categories().categories;
  if (collapseOnFirstVisit && cats.length) {
    // A phone's first visit: every folder starts shut except the first one and the first folder inside it, so the
    // screen opens on a dozen maps rather than on one long list or two closed folders.
    collapseOnFirstVisit = false;
    const open = new Set<string>();
    for (let k = childrenOf(categories(), null)[0]; k && open.size < 2; k = childrenOf(categories(), k.id)[0]) open.add(k.id);
    for (const k of cats) if (!open.has(k.id)) collapsed.add(k.id);
    collapsed.add(UNCATEGORIZED);
    saveCollapsed();
  }
  $<HTMLButtonElement>("#r-new-category").disabled = !canAddCategory();
  $<HTMLButtonElement>("#r-new-category").title = canAddCategory() ? "Add a folder to sort maps into" : "You don't have permission to create folders.";
  const filtering = !!(q || slot || whoId != null || notices);
  const grid = viewMode() === "grid";
  folderInfo.clear();
  let out: HTMLElement[];
  if (entries.length && !shown.length) out = [h("p", { className: "muted r-none", textContent: "No maps match." }, " ", h("button", { type: "button", className: "text", textContent: "Clear search and filters", dataset: { action: "clear-filters" }, onclick: clearFilters }))];
  else if (!cats.length) out = eraOrder(shown).map((e) => row(e, null));
  else out = folderNodes(shown, filtering, ({ id, title, k, members, kids, total, pos }) => folder(id, title, members, k, pos, filtering, kids, total));
  // The tree is built in both views (the folder pane reads what it found); only one is shown.
  const keepFocus = holdFocus([$("#r-tree"), $("#r-grid")]);
  $("#r-tree").replaceChildren(...out);
  // Folders show even before the first map exists (a folder just added with + Folder).
  const bare = !entries.length && !cats.length;
  $("#r-tree").hidden = grid || bare;
  $("#r-grid").hidden = !grid || bare;
  $("#r-grid").replaceChildren(...(grid && shown.length ? gridGroups(shown) : grid ? out : []));
  keepFocus();
  $("#r-tree").classList.toggle("selecting", sel.on);
  $("#r-grid").classList.toggle("selecting", sel.on);
  $("#r-summary").textContent = !entries.length
    ? ""
    : `${shown.length === entries.length ? "" : `${shown.length} of `}${plural(entries.length, "map")}${cats.length ? ` in ${plural(cats.length, "folder")}` : ""}`;
  const coll = $<HTMLButtonElement>("#r-collapse");
  coll.hidden = !cats.length || grid;
  coll.textContent = allClosed() ? "Expand all" : "Collapse all";
  if (entries.length || loadedOnce) $("#r-split").hidden = false;
  $(".r-listhead").hidden = !entries.length;
  renderMoreMenu([
    isNarrow() ? { text: "+ Folder", action: "new-folder", onclick: () => newCategory(), why: canAddCategory() ? "" : "You don't have permission to create folders." } : null,
    { text: "Recently deleted…", action: "trash", onclick: () => openTrash({ gh: deps.gh(), act: deps.act }), hint: "Maps, pins and routes deleted in the last 3 days, with a Restore button" },
    cats.length ? { text: allClosed() ? "Expand all" : "Collapse all", action: "collapse-all", onclick: collapseAll } : null,
    // Keys are for a keyboard: touch screens don't get the entry.
    finePointer() ? { text: "Keyboard shortcuts…", action: "keys", onclick: showKeys, hint: "The keys that work on this screen (?)" } : null,
  ]);
  renderInspector();
  markPicked();
  bar?.update();
}

/** Search, filters and sort as they were when the page opened. */
function clearFilters(): void {
  ui.search().value = "";
  ui.creator().value = "";
  ui.slot().value = "";
  $<HTMLInputElement>("#r-notices").checked = false;
  renderRegions();
}

/** The folder a new map goes in: the picked folder, else the picked map's folder, else none. */
function folderForNew(): string | null {
  if (picked?.kind === "folder") return picked.id === UNCATEGORIZED ? null : picked.id;
  if (picked?.kind === "region") return placements(categories()).get(picked.id) ?? null;
  return null;
}

const allClosed = (): boolean => {
  const cats = categories().categories;
  return !!cats.length && cats.every((k) => collapsed.has(k.id));
};

/** Collapse all / Expand all (remembered like the folders' own arrows). */
export function collapseAll(): void {
  const cats = categories().categories;
  const shut = !allClosed();
  for (const k of cats) {
    if (shut) collapsed.add(k.id);
    else collapsed.delete(k.id);
  }
  if (shut) collapsed.add(UNCATEGORIZED);
  else collapsed.delete(UNCATEGORIZED);
  saveCollapsed();
  renderRegions();
}

/** What the search, creator filter and sorting see of a region (shared with the editor's overlay panel). */
export function filterable(e: RegionEntry): Filterable {
  const p = e.feature?.properties;
  return {
    id: e.id,
    name: regionTitle(e),
    labels: [p?.name, labelsText(p)].filter(Boolean).join(" · "),
    creator: creatorName(e),
    creatorId: e.feature ? ownerOf(e.feature) : OWNER_ID,
    updated: e.commit?.date || p?.updated || "",
    created: p?.created || "",
  };
}

/** The part labels (or, for an older region, its name), for the card and the search. */
export function labelsText(p: RegionFeature["properties"] | undefined): string {
  if (!p) return "";
  const labels = Array.isArray(p.partLabels) ? p.partLabels.filter((t) => typeof t === "string" && t.trim()) : [];
  return labels.length ? labels.join(" · ") : (p.name ?? "");
}
