/**
 * The Maps tab (`#regions`): every saved map in a folder tree (or the Grid view's tiles) beside a detail pane with the
 * picked map's or folder's actions, or an overview when nothing is picked; the actions on a map (edit, rename,
 * duplicate, delete, preview, embed code), and the selection bar's actions on several (move, recolour, combine, edit
 * together, delete). Each action that writes is one commit. The toolbar, thumbnails, badges, overview, address and
 * keys live in their own maps-*.ts / map-*.ts modules. This file loads the list and wires the tab up (initRegions);
 * its parts live in regions-*.ts (state, store, card, dnd, rows, render, open, actions, bulk).
 */
import { serialize } from "../shared/json.ts";
import { resolveLinked } from "../shared/combine.ts";
import { onPinsChange } from "./pins.ts";
import { onRoutesChange } from "./routes.ts";
import { initCategories, loadCategories, newCategory } from "./categories.ts";
import { $ } from "./dom.ts";
import { loadParsed, pool, stamp } from "./helpers.ts";
import { hasPendingSaves } from "./optimistic.ts";
import { selectionBar } from "./bulk.ts";
import { alertBox } from "./region-dialogs.ts";
import { initComments, loadComments, onCommentsChange } from "./comments.ts";
import { initSuggestions, loadSuggestions } from "./suggestions.ts";
import { OWNER_ID, canEdit, ownerOf } from "./session.ts";
import { initToolbar } from "./maps-toolbar.ts";
import { addressLoaded, followAddress } from "./maps-address.ts";
import { endsLongPress, listKeys, pageKeys } from "./maps-keys.ts";
import { bar, deps, entries, picked, setBar, setDeps, setDragging, setEntries, setLoadedOnce } from "./regions-state.ts";
import { MAX_COMMIT_LOOKUPS, parsed, parseRegion, type RegionEntry, type RegionsDeps } from "./regions-store.ts";
import { metaText, regionWhy } from "./regions-card.ts";
import { pick, pickFromAddress, ui } from "./regions-rows.ts";
import { collapseAll, renderRegions } from "./regions-render.ts";
import { edit, reviewSuggestion } from "./regions-open.ts";
import { editTogether, keepPicked, openCombine } from "./regions-actions.ts";
import { bulkColour, bulkDelete, bulkMove, bulkWhy, byIds, clearSelection, domOrder, removeByKey, sel, selChanged, showKeys, tickFolder } from "./regions-bulk.ts";

/** Every part of the Maps tab that other screens use, from the regions-*.ts modules it is split into. */
export type { RegionEntry, RegionsDeps } from "./regions-store.ts";
export { regionEntries, regionPath } from "./regions-store.ts";
export { item } from "./regions-card.ts";
export { pick } from "./regions-rows.ts";
export { filterable, renderRegions, watchEditing } from "./regions-render.ts";
export { editorOpening, newRegion, openRegionById, regionDisplayName } from "./regions-open.ts";
export { editTogether, openCombine, regionFeatures } from "./regions-actions.ts";
export { dropSelection } from "./regions-bulk.ts";

/** The warp tool imports these two from here (the editor imports them from helpers.ts and shared/json.ts). */
export { stamp, serialize };

/** Bumped by every loadRegions: an older load that finishes after a newer one has started is dropped. */
let loadSeq = 0;

export async function loadRegions(): Promise<void> {
  const mine = ++loadSeq;
  const gh = deps.gh();
  // One listing request per folder level, however many regions there are (the contents API stops at 1,000).
  // Categories are optional: if the file can't be read, regions just show uncategorized. Read alongside the regions.
  const categoriesDone = loadCategories().catch(() => {});
  const files = (await gh.listTree("content/regions")).filter((f) => f.type === "file" && f.name.endsWith(".json"));
  const loaded: RegionEntry[] = await loadParsed(gh, "content/regions", files, parsed, parseRegion, "This file isn't a valid map (broken JSON or wrong shape).");
  if (mine !== loadSeq) return;
  // Linked combined regions show their linked regions as they are now (the file holds a snapshot from its last save).
  const byId = new Map(loaded.map((e) => [e.id, e]));
  for (const e of loaded) {
    if (!e.feature?.properties.linked) continue;
    // One of them didn't download: it isn't missing, so the map stays as its file has it.
    if (e.feature.properties.linked.some((id) => byId.get(id)?.unread)) continue;
    const r = resolveLinked(e.feature, (id) => byId.get(id)?.feature ?? undefined);
    e.linkMissing = r.missing;
    if (r.feature) e.feature = r.feature;
  }
  if (!hasPendingSaves()) {
    setEntries(loaded);
    // The list has loaded with the new ids: a renamed region no longer needs holding on to.
    for (const id of keepPicked) if (byId.has(id)) keepPicked.delete(id);
  }
  // The cards show a badge for pending suggestions, so draw them again once those have arrived (they may come after the first draw).
  void loadSuggestions().then(() => {
    if (!hasPendingSaves()) renderRegions();
  });
  // Cards also show how many comments are open on a region: one read of the comment list per page load.
  void loadComments();
  await categoriesDone;
  // A change is still being saved: this read may predate it. The save reloads when it's done.
  if (hasPendingSaves() || mine !== loadSeq) return;
  setLoadedOnce(true);
  renderRegions();
  // An address that names a map (#regions/<id>) picks it now that it's loaded.
  addressLoaded();
  // Who saved a region last and when is in the file (the admin API requires it). Only older files without it need a commit lookup.
  const old = entries.filter((e) => !e.feature?.properties.updated).slice(0, MAX_COMMIT_LOOKUPS);
  void pool(old, 4, async (e) => {
    try {
      e.commit = await gh.lastCommit(e.path);
    } catch {
      return;
    }
    const el = document.querySelector<HTMLElement>(`[data-region-meta="${CSS.escape(e.id)}"]`);
    if (el) el.textContent = metaText(e);
  });
}

export function initRegions(d: RegionsDeps): void {
  setDeps(d);
  initComments(() => d.gh());
  onCommentsChange(() => renderRegions());
  // The rows and cards count each region's own pins, and its thumbnail draws them: redraw (once a frame) when pins change.
  let pinsRaf = 0;
  onPinsChange(() => {
    if (!pinsRaf && entries.length)
      pinsRaf = requestAnimationFrame(() => {
        pinsRaf = 0;
        renderRegions();
      });
  });
  onRoutesChange(() => {
    if (!pinsRaf && entries.length)
      pinsRaf = requestAnimationFrame(() => {
        pinsRaf = 0;
        renderRegions();
      });
  });
  setBar(selectionBar(
    sel,
    "map",
    [
      { text: "Move to…", action: "bulk-move", why: bulkWhy.move, run: bulkMove },
      { text: "Recolour…", action: "bulk-colour", why: bulkWhy.colour, run: bulkColour },
      // Both open something of their own (the Combine dialog, the editor), so the ticks are let go.
      { text: "Combine…", action: "bulk-combine", why: bulkWhy.combine, run: (ids) => (clearSelection(), openCombine(ids)) },
      { text: "Edit together", action: "bulk-together", why: bulkWhy.together, run: (ids) => (clearSelection(), editTogether(byIds(ids))) },
      { text: "Delete…", action: "bulk-delete", why: bulkWhy.delete, run: bulkDelete, danger: true },
    ],
    domOrder,
    selChanged,
    clearSelection,
  ));
  document.body.append(bar!.el);
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && sel.on && !document.querySelector("dialog[open], [popover]:popover-open") && !ev.defaultPrevented) {
      clearSelection();
      // This Esc was the selection's: the next one closes the details (the listener below skips a handled key).
      ev.preventDefault();
    }
  });
  const editById = (id: string) => {
    const e = entries.find((x) => x.id === id);
    if (e?.feature && canEdit(e.feature) && !regionWhy(e, e.feature).noEdit) edit(e);
    else pickFromAddress(id, false);
  };
  // A map's row or tile: while maps are ticked a click ticks it; otherwise it shows the map in the pane, and a double click edits it.
  const onClick = (ev: MouseEvent) => {
    const t = ev.target as HTMLElement;
    const c = t.closest<HTMLElement>(".rrow[data-region], .r-tile[data-region]");
    if (endsLongPress() || !c || t.closest("input, select, label, a, [popover], .rrow-acts")) return;
    const id = c.dataset.region ?? "";
    if (sel.on) {
      if (c.classList.contains("broken")) return;
      sel.toggle(id);
      return selChanged();
    }
    if (ev.detail >= 2) return editById(id);
    pick({ kind: "region", id }, true);
  };
  const keys = { edit: editById, tick: (id: string) => (sel.toggle(id, true), selChanged()), tickFolder };
  for (const root of [$("#r-tree"), $("#r-grid")]) {
    root.addEventListener("click", onClick);
    listKeys(root, keys);
  }
  $("#r-collapse").addEventListener("click", collapseAll);
  pageKeys({ remove: removeByKey, help: showKeys });
  // Escape lets the picked map or folder go when nothing else is open: the sheet closes on phones and tablets, and the
  // pane goes back to the overview on a desktop (where it has no Close button). Not while typing in a field.
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape" || ev.defaultPrevented || sel.on || !picked || document.querySelector("dialog[open], [popover]:popover-open") || $("#tab-regions").hidden) return;
    if ((ev.target as HTMLElement | null)?.closest?.("input, select, textarea")) return;
    pick(null);
  });
  initSuggestions({
    gh: d.gh,
    review: (s) => void reviewSuggestion(s).catch((e: Error) => alertBox("Couldn't open the suggestion", e.message)),
    changed: () => void (hasPendingSaves() || renderRegions()),
  });
  ui.search().addEventListener("input", renderRegions);
  ui.slot().addEventListener("change", renderRegions);
  ui.sort().addEventListener("change", renderRegions);
  ui.creator().addEventListener("change", renderRegions);
  initToolbar(renderRegions);
  $("#r-new-category").addEventListener("click", () => newCategory());
  for (const b of document.querySelectorAll<HTMLButtonElement>("#regions-empty .r-new")) b.addEventListener("click", () => $<HTMLButtonElement>("#r-new")?.click());
  // Region rows can be dragged onto a folder (one listener for all rows: the list is rebuilt on every change).
  const list = $("#r-tree");
  list.addEventListener("dragstart", (ev) => {
    const card = (ev.target as HTMLElement).closest<HTMLElement>(".rrow[draggable='true']");
    if (!card || !card.dataset.region) return;
    setDragging({ kind: "region", id: card.dataset.region });
    ev.dataTransfer?.setData("text/plain", `region:${card.dataset.region}`);
  });
  list.addEventListener("dragend", () => void setDragging(null));
  followAddress({ pick: pickFromAddress, picked: () => (picked?.kind === "region" ? picked.id : null) });
  initCategories({ gh: d.gh, render: renderRegions, regionOwner: (id) => { const e = entries.find((x) => x.id === id); return e ? (e.feature ? ownerOf(e.feature) : OWNER_ID) : null; }, regionIds: () => new Set(entries.map((e) => e.id)) });
}
