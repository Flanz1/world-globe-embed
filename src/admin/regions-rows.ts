/** The Maps tab's list (map rows, Grid tiles, folders) and the detail pane beside it: picking, the folder pane, the overview. */
import { polygonsOf } from "../shared/geo.ts";
import type { PinFeature } from "../shared/pins.ts";
import { ownPins } from "./pins.ts";
import { ownRoutes } from "./routes.ts";
import type { RouteFeature } from "../shared/routes.ts";
import { categories, canAddCategory, moveFolder, newCategory, remove as removeCategory, rename as renameCategory, shift as shiftCategory } from "./categories.ts";
import { $, folderIcon, h, inspBtn, inspHead } from "./dom.ts";
import { datesBadge, eraOrder, markEra } from "./region-eras.ts";
import { plural } from "./helpers.ts";
import { creatorChoices } from "./region-filter.ts";
import { cardBox, groupBox } from "./bulk.ts";
import { notLiveBadge } from "./live.ts";
import { pendingFor } from "./suggestions.ts";
import { can, canEdit, currentUser } from "./session.ts";
import { pathName, pinFirst, placements, withDescendants, type Category } from "../shared/categories.ts";
import { mapThumb } from "./map-thumb.ts";
import { addLooks, lookBadges, lookOf, noLook } from "./map-badges.ts";
import { overviewPane } from "./maps-overview.ts";
import { pickedChanged } from "./maps-address.ts";
import { deps, entries, healthNow, loadedOnce, picked, setDragging, setPicked, shownNow } from "./regions-state.ts";
import type { RegionEntry } from "./regions-store.ts";
import { collapsed, dropTarget, finePointer, pinnable, saveCollapsed, setFolderOpen, toggleFolder, UNCATEGORIZED } from "./regions-dnd.ts";
import { calOf, card, creatorName, regionMore, regionWhy } from "./regions-card.ts";
import { filterable, homeOf, renderRegions } from "./regions-render.ts";
import { edit, regionTitle } from "./regions-open.ts";
import { keepPicked } from "./regions-actions.ts";
import { domOrder, sel, selChanged } from "./regions-bulk.ts";

/* ── The list (a tree of folders and map rows, or the Grid view's tiles) and the detail pane beside it ── */

/** Per folder on screen: what its pane needs (rebuilt with the list). */
export const folderInfo = new Map<string, { k: Category | null; title: string; members: RegionEntry[]; subs: number; total: number; pos: { first: boolean; last: boolean } }>();

/**
 * Shows a region or folder in the detail pane (null: the overview; on phones that closes the sheet). Only the pane and
 * the rows' "picked" marks change: the list itself isn't drawn again. `focus` moves focus into the pane on phones and
 * tablets (where it is a sheet over the list).
 */
export function pick(next: typeof picked, focus = false): void {
  setPicked(next);
  markPicked();
  renderInspector();
  pickedChanged(picked?.kind === "region" ? picked.id : null);
  if (focus && window.matchMedia("(max-width: 860px)").matches) $("#r-inspector").querySelector<HTMLElement>(".r-insp-title")?.focus();
}

/** The rows and tiles show which map or folder is picked. */
export function markPicked(): void {
  for (const el of document.querySelectorAll<HTMLElement>("#regions .picked")) el.classList.remove("picked");
  for (const b of document.querySelectorAll<HTMLElement>('#regions [aria-pressed="true"][data-pick], #regions [aria-pressed="true"][data-pick-folder]')) b.setAttribute("aria-pressed", "false");
  if (!picked) return;
  const q = picked.kind === "region" ? `[data-pick="${CSS.escape(picked.id)}"]` : `[data-pick-folder="${CSS.escape(picked.id)}"]`;
  for (const b of document.querySelectorAll<HTMLElement>(`#regions ${q}`)) {
    b.setAttribute("aria-pressed", "true");
    (b.closest(".rrow, .r-tile, .rfolder-head") as HTMLElement | null)?.classList.add("picked");
  }
}

/** Picks map `id` from the address (main.ts, Back, a reload) and brings its row into view. False if it isn't loaded. */
export function pickFromAddress(id: string | null, reveal: boolean): boolean {
  if (id === null) {
    pick(null);
    return true;
  }
  if (!entries.some((e) => e.id === id)) return false;
  if (reveal) openFoldersOf(id);
  pick({ kind: "region", id });
  // The row in the List view, or the tile in the Grid view (the hidden view is built too).
  if (reveal) requestAnimationFrame(() => [...document.querySelectorAll<HTMLElement>(`#regions :is(.rrow, .r-tile)[data-region="${CSS.escape(id)}"]`)].find((el) => el.offsetParent)?.scrollIntoView({ block: "center" }));
  return true;
}

/** Opens the folders a map sits in (remembered like the arrows), so its row can be seen. */
function openFoldersOf(id: string): void {
  const cats = categories();
  let at = placements(cats).get(id) ?? null;
  let changed = false;
  while (at) {
    if (collapsed.delete(at)) changed = true;
    at = cats.categories.find((k) => k.id === at)?.parent ?? null;
  }
  if (!placements(cats).has(id) && collapsed.delete(UNCATEGORIZED)) changed = true;
  if (changed) {
    saveCollapsed();
    renderRegions();
  }
}

/** The pins that belong to the region (its own pins), on its slot. */
export const pinsOf = (id: string): PinFeature[] => ownPins(id).map((x) => x.feature);

/** A pin or route: what a map holds besides its parts, and what goes with it when it is renamed, deleted or restored. */
export type Held = PinFeature | RouteFeature;
/** The region's own pins and routes, as files. */
export const heldOf = (id: string): { path: string; feature: Held }[] => [...ownPins(id), ...ownRoutes(id)].map((x) => ({ path: x.path, feature: x.feature }));

/** The routes that belong to the region (its own routes). */
export const routesOf = (id: string): RouteFeature[] => ownRoutes(id).map((x) => x.feature);

/** Why there is nothing to show of a map: its download failed, or its file is broken. */
const notRead = (e: RegionEntry): string => (e.unread ? "didn't load" : "can't be read");

/** "3 parts · 5 pins · 2 routes": what the region holds, leaving out a count of none ("no parts or pins" when it holds nothing). */
const countsText = (e: RegionEntry): string => {
  if (!e.feature) return notRead(e);
  const n = polygonsOf(e.feature.geometry).length;
  const k = pinsOf(e.id).length;
  const r = routesOf(e.id).length;
  return [n ? plural(n, "part") : "", k ? plural(k, "pin") : "", r ? plural(r, "route") : ""].filter(Boolean).join(" · ") || "no parts or pins";
};

/** The pane's Shows fact: parts, pins and routes, always all three ("no parts · 2 pins · no routes"), as the mockup words it. */
export const showsText = (e: RegionEntry): string => {
  if (!e.feature) return notRead(e);
  const n = polygonsOf(e.feature.geometry).length;
  const k = pinsOf(e.id).length;
  const r = routesOf(e.id).length;
  return [n ? plural(n, "part") : "no parts", k ? plural(k, "pin") : "no pins", r ? plural(r, "route") : "no routes"].join(" · ");
};

/** The map's outline (or pins) in its own colour. */
export const thumbOf = (e: RegionEntry, cls = ""): SVGSVGElement => mapThumb({ id: e.id, sha: e.sha, feature: e.feature, pins: pinsOf(e.id), cls });

/** What needs a look on this map (badges). */
export const lookFor = (e: RegionEntry) => lookOf(e.id, healthNow, !!e.feature && canEdit(e.feature));

/** Edit and More… on a row, shown on hover or keyboard focus. They take no Tab stop: Enter on the row edits, and the pane has both. */
function rowActs(e: RegionEntry): HTMLElement | null {
  const f = e.feature;
  if (!f) return null;
  const { noEdit, noDelete } = regionWhy(e, f);
  const more = h("button", { type: "button", className: "text tiny rrow-more", textContent: "More…", tabIndex: -1, ariaLabel: `More actions for ${regionTitle(e)}`, dataset: { action: "row-more" } });
  // The menu is built when it's first opened: 115 rows don't need 115 menus.
  more.addEventListener("click", () => {
    const slot = deps.slots().slots[f.properties.slot];
    const menu = regionMore(e, f, deps.maps().find((m) => m.id === (slot?.map ?? f.properties.map)), noEdit, noDelete);
    more.replaceWith(menu);
    const b = menu.querySelector<HTMLButtonElement>("button[data-action=more]")!;
    b.tabIndex = -1;
    b.classList.add("tiny", "rrow-more");
    b.click();
  });
  return h(
    "span",
    { className: "rrow-acts" },
    canEdit(f) && !noEdit ? h("button", { type: "button", className: "tonal tiny rrow-edit", textContent: "Edit", tabIndex: -1, title: "Edit this map (Enter, or double-click the row)", dataset: { action: "row-edit" }, onclick: () => edit(e) }) : null,
    more,
  );
}

/** One region in the list: checkbox, outline, name, badges, counts; Edit and More… on hover. Picking it shows it in the pane. */
export function row(e: RegionEntry, k: Category | null): HTMLElement {
  const on = picked?.kind === "region" && picked.id === e.id;
  const pinnedHere = !!k?.pinned?.includes(e.id);
  const el = h(
    "div",
    {
      className: `rrow${e.feature ? "" : " broken"}${sel.has(e.id) ? " selected" : ""}${on ? " picked" : ""}`,
      dataset: { region: e.id, creator: creatorName(e) },
      draggable: finePointer() && !sel.on && !!e.feature && can("regions") && !!categories().categories.length,
    },
    e.feature ? cardBox(sel, e.id, domOrder, selChanged, "rrow-sel") : h("span", { className: "rrow-sel" }),
    h(
      "button",
      { type: "button", className: "rrow-pick", ariaPressed: String(on), dataset: { pick: e.id }, title: e.feature && canEdit(e.feature) ? "Show this map's details (Enter or double-click edits it)" : "Show this map's details and actions" },
      thumbOf(e),
      h("span", { className: "rrow-name", textContent: regionTitle(e), title: regionTitle(e) === e.id ? "" : `${regionTitle(e)} (${e.id})` }),
      pinnedHere ? h("span", { className: "badge rrow-pin", title: "Pinned to the top of this folder", textContent: "pinned" }) : null,
      e.problem || !e.feature ? h("span", { className: "badge error", textContent: e.feature ? "invalid shape" : notRead(e) }) : null,
      rowSlotBadge(e),
      datesBadge(e, calOf(e)),
      notLiveBadge("region", e.id),
      ...lookBadges(lookFor(e), healthNow.get(e.id)),
      h("span", { className: "rrow-meta", textContent: e.feature ? countsText(e) : "" }),
    ),
    rowActs(e),
  );
  markEra(el, e, entries);
  return el;
}

/** A map as a tile (the Grid view): checkbox, a big outline, name, counts and badges. */
export function tile(e: RegionEntry): HTMLElement {
  const on = picked?.kind === "region" && picked.id === e.id;
  return h(
    "div",
    { className: `r-tile${e.feature ? "" : " broken"}${sel.has(e.id) ? " selected" : ""}${on ? " picked" : ""}`, dataset: { region: e.id } },
    e.feature ? cardBox(sel, e.id, domOrder, selChanged, "r-tile-sel") : null,
    h(
      "button",
      { type: "button", className: "r-tile-pick", ariaPressed: String(on), dataset: { pick: e.id }, title: "Show this map's details (Enter or double-click edits it)" },
      h("span", { className: "r-tile-view" }, thumbOf(e, "big")),
      h("span", { className: "r-tile-name", textContent: regionTitle(e) }),
      h("span", { className: "r-tile-meta" }, h("span", { className: "muted small", textContent: countsText(e) }), ...lookBadges(lookFor(e), healthNow.get(e.id))),
    ),
  );
}

/** A row's short warning when the slot's map changed under the region or the slot is gone (the card says more). */
function rowSlotBadge(e: RegionEntry): HTMLElement | null {
  const p = e.feature?.properties;
  if (!p) return null;
  const slot = deps.slots().slots[p.slot];
  if (!slot) return h("span", { className: "badge error", textContent: "slot missing", title: `Slot "${p.slot}" doesn't exist any more.` });
  if (slot.map === p.map) return null;
  return h("span", { className: "badge warn", textContent: "different base map", title: `Drawn on base map "${p.map}"; the slot now shows "${slot.map}".` });
}

/** The maps shown in folder `k` and every folder inside it (null: the maps in no folder). */
export function shownInside(k: Category | null): RegionEntry[] {
  const home = homeOf();
  if (!k) {
    const known = new Set(categories().categories.map((c) => c.id));
    return shownNow.filter((e) => !known.has(home(e.id) ?? ""));
  }
  const ids = withDescendants(categories(), k.id);
  return shownNow.filter((e) => ids.has(home(e.id) ?? ""));
}

/** A folder in the list: open/close arrow, then its name (picking it shows its actions in the pane), what needs a look in it and its count. */
export function folder(id: string, title: string, members: RegionEntry[], k: Category | null, pos: { first: boolean; last: boolean }, forceOpen: boolean, inner: HTMLElement[] = [], total = members.length): HTMLElement {
  const el = h("section", { className: "rfolder", dataset: { category: id } });
  const edit = !!k && canAddCategory();
  const on = picked?.kind === "folder" && picked.id === id;
  folderInfo.set(id, { k, title, members, subs: inner.length, total, pos });
  const look = shownInside(k).reduce((l, e) => addLooks(l, lookFor(e)), noLook());
  const head = h(
    "div",
    { className: `rfolder-head${on ? " picked" : ""}`, draggable: finePointer() && edit && !sel.on },
    sel.on ? groupBox(sel, shownInside(k).filter((m) => m.feature).map((m) => m.id), `Select all maps in ${title}`, selChanged) : null,
    h("button", { type: "button", className: "rfolder-toggle", onclick: () => toggleFolder(id, el), ariaExpanded: "true", ariaLabel: `Open or close ${title}`, title: "Open or close this folder" }, h("span", { className: "rfolder-arrow", ariaHidden: "true" })),
    h(
      "button",
      { type: "button", className: "rfolder-pick", ariaPressed: String(on), ariaExpanded: "true", dataset: { pickFolder: id }, title: "Show this folder's actions", onclick: () => pick({ kind: "folder", id }, true) },
      folderIcon(),
      h("span", { className: "rfolder-name", textContent: title }),
      ...lookBadges(look),
      h("span", { className: "rcount", textContent: String(total), title: `${total} map${total === 1 ? "" : "s"}` }),
    ),
  );
  if (k) {
    head.addEventListener("dragstart", (ev) => {
      ev.stopPropagation();
      setDragging({ kind: "folder", id: k.id });
      ev.dataTransfer?.setData("text/plain", `folder:${k.id}`);
    });
    head.addEventListener("dragend", () => void setDragging(null));
  }
  dropTarget(head, k ? id : null);
  const empty = !members.length && !inner.length;
  const ordered = k ? pinFirst(k, members) : members;
  el.append(head, h("div", { className: "rfolder-body" }, ...eraOrder(ordered).map((e) => row(e, k)), ...inner, ...(empty ? [h("p", { className: "muted small rfolder-empty", textContent: k ? "Empty. Drag a map here, or use a map's Folder menu." : "" })] : [])));
  setFolderOpen(el, forceOpen || !collapsed.has(id));
  return el;
}

/** A map as a small tile in a folder's pane: picking it shows the map. */
const miniTile = (e: RegionEntry): HTMLElement =>
  h(
    "button",
    { type: "button", className: "r-mini", dataset: { mini: e.id, action: "pick-map" }, title: `Show ${regionTitle(e)}`, onclick: () => pick({ kind: "region", id: e.id }, true) },
    thumbOf(e, "big"),
    h("span", { className: "r-mini-name", textContent: regionTitle(e) }),
    h("span", { className: "muted small", textContent: countsText(e) }),
  );

/** A folder's actions (two columns, Delete last) and the maps directly in it, as tiles. */
function folderInspector(id: string): HTMLElement | null {
  const f = folderInfo.get(id);
  if (!f) return null;
  const { k, title, members, subs, total, pos } = f;
  const noEdit = k && !canAddCategory() ? "You don't have permission to change folders." : "";
  const noOrder = canAddCategory() ? "" : "You don't have permission to reorder folders.";
  const path = k ? pathName(categories(), k.id) : title;
  const summary = `${path === title ? "" : `${path.replace(/ › [^›]*$/, "")} › ${title} · `}${total} map${total === 1 ? "" : "s"}${subs ? `, ${subs} subfolder${subs === 1 ? "" : "s"}` : k ? ", no subfolders" : ""}`;
  const noNew = can("regions") ? "" : "You don't have permission to create maps.";
  return h(
    "div",
    { className: "r-insp-body", dataset: { inspFolder: id } },
    inspHead(folderIcon(), title, String(total), () => pick(null)),
    h("p", { className: "muted small r-insp-sub", textContent: summary }),
    k
      ? h(
          "div",
          { className: "r-insp-actions" },
          inspBtn("New map here", "new-here", () => $<HTMLButtonElement>("#r-new")?.click(), noNew, "tonal"),
          inspBtn("+ Subfolder", "subfolder", () => newCategory(k.id), canAddCategory() ? "" : "You don't have permission to create folders."),
          inspBtn("Rename…", "rename", () => renameCategory(k), noEdit),
          inspBtn("Move to…", "move", () => moveFolder(k), noEdit),
          inspBtn("↑ Move up", "up", () => void shiftCategory(k, -1), pos.first ? "Already first" : noOrder),
          inspBtn("↓ Move down", "down", () => void shiftCategory(k, 1), pos.last ? "Already last" : noOrder),
          inspBtn("Delete folder…", "delete", () => void removeCategory(k), noEdit, "ghost danger"),
        )
      : h("p", { className: "muted small", textContent: "Maps that aren't in a folder. Move them into one with a map's Folder menu, by ticking them and Move to…, or by dragging." }),
    members.length ? h("h4", { className: "r-insp-h", textContent: k ? "Maps in this folder" : "Maps" }) : null,
    members.length ? h("div", { className: "r-tiles" }, ...(k ? pinFirst(k, members) : members).map(miniTile)) : null,
  );
}

/** A map's pane: a large thumbnail, its name, Edit map first, then its facts, the rest of its details and its recent saves. */
function regionInspector(id: string): HTMLElement | null {
  const e = entries.find((x) => x.id === id);
  if (!e) return null;
  const home = placements(categories()).get(e.id);
  const k = categories().categories.find((x) => x.id === home) ?? null;
  const c = card(e);
  if (k && e.feature) {
    const members = entries.filter((x) => placements(categories()).get(x.id) === k.id);
    pinnable(c, e, k, pinFirst(k, members));
  }
  // The thumbnail leads, with the pin buttons on its corner; then the name, then the card (actions first).
  const thumb = c.querySelector<HTMLElement>(":scope > .rthumb");
  // It carries the map's id like the card, so the pin buttons on its corner are still "in" the map ([data-region] …).
  const wrap = thumb ? h("div", { className: "r-insp-thumb", dataset: { region: e.id } }) : null;
  if (thumb && wrap) {
    wrap.append(thumb);
    const bar = c.querySelector(":scope > .rpin-bar");
    if (bar) wrap.append(bar);
  }
  return h("div", { className: "r-insp-body", dataset: { inspRegion: id } }, wrap, inspHead(thumbOf(e), regionTitle(e), null, () => pick(null)), c);
}

export function renderInspector(): void {
  const box = $("#r-inspector");
  const body = !picked ? null : picked.kind === "folder" ? folderInspector(picked.id) : regionInspector(picked.id);
  // The picked thing is gone (deleted, or filtered out of the list): nothing to show.
  // A region whose id just changed stays picked until the reload brings it under its new id (the pins or routes may load
  // first and redraw before the regions do). That hold ends as soon as the region is shown, loaded or deleted.
  if (picked?.kind === "region" && body) keepPicked.delete(picked.id);
  if (picked && !body && !(picked.kind === "region" && keepPicked.has(picked.id))) {
    setPicked(null);
    pickedChanged(null);
  }
  const keepScroll = body && box.firstElementChild?.getAttribute("data-insp-region") === picked?.id ? box.scrollTop : 0;
  box.replaceChildren(body ?? (loadedOnce ? overview() : h("p", { className: "muted r-insp-empty", textContent: "Loading…" })));
  box.scrollTop = keepScroll;
  box.classList.toggle("open", !!body);
}

/** The pane when nothing is picked. */
function overview(): HTMLElement {
  const me = currentUser();
  return overviewPane({
    entries,
    slot: ui.slot().value,
    slots: deps.slots(),
    folders: categories().categories.length,
    health: healthNow,
    suggestions: entries.reduce((n, e) => n + (e.feature && canEdit(e.feature) && me ? pendingFor(e.id) : 0), 0),
    pins: pinsOf,
    routes: (id) => routesOf(id).length,
    title: regionTitle,
    pick: (id) => pickFromAddress(id, true),
  });
}

export const ui = {
  search: () => $<HTMLInputElement>("#r-search"),
  slot: () => $<HTMLSelectElement>("#r-slot"),
  sort: () => $<HTMLSelectElement>("#r-sort"),
  creator: () => $<HTMLSelectElement>("#r-creator"),
};

/** Creator filter: anyone, me, or one person (by account id). */
export function creatorOptions(): void {
  const sel = ui.creator();
  const keep = sel.value;
  const me = currentUser();
  const opts = creatorChoices(entries.filter((e) => e.feature).map(filterable), me?.id);
  sel.replaceChildren(
    h("option", { value: "", textContent: "Anyone" }),
    h("option", { value: "me", textContent: "Me" }),
    ...opts.map(([id, name]) => h("option", { value: String(id), textContent: name })),
  );
  sel.value = [...sel.options].some((o) => o.value === keep) ? keep : "";
}
