/** The Maps tab's selection: ticking several maps and the selection bar's move, recolour and delete; renaming a map. */
import { serialize } from "../shared/json.ts";
import { polygonsOf } from "../shared/geo.ts";
import { NAME_MAX, nameFromId, REGION_COLOR, type RegionFeature } from "../shared/region.ts";
import { ownPins } from "./pins.ts";
import { ownRoutes } from "./routes.ts";
import { categories, moveRegions } from "./categories.ts";
import { $, h } from "./dom.ts";
import { plural, stamp } from "./helpers.ts";
import { optimistic } from "./optimistic.ts";
import { Selection, blockedList, bulkDeleteDialog, bulkMoveDialog, entriesFor, nameOf as nameOfMany, refreshBoxes, saveInBatches, screenOrder } from "./bulk.ts";
import { modal, nameDialog } from "./region-dialogs.ts";
import { usageWarning } from "./usage.ts";
import { account, can, canDelete, canEdit, currentUser, refusal } from "./session.ts";
import { pathName, regionsPerCommit } from "../shared/categories.ts";
import { viewMode } from "./maps-toolbar.ts";
import { openShortcuts } from "./shortcuts-help.ts";
import { bar, deps, entries, picked, setEntries } from "./regions-state.ts";
import type { RegionEntry } from "./regions-store.ts";
import { regionWhy } from "./regions-card.ts";
import { folderInfo, heldOf, shownInside } from "./regions-rows.ts";
import { renderRegions } from "./regions-render.ts";
import { del, heldCount, keepPicked, pinsDeleteProblem, togetherProblem } from "./regions-actions.ts";

/* ── Bulk actions: tick several region cards, then move, recolour or delete them together ── */

/*
 * One way to select: every row has a checkbox (shown on hover, keyboard focus, or a long press on touch). Ticking one
 * opens the selection bar; Done (or Esc, or unticking the last one) closes it. While maps are ticked a click on a row
 * ticks it too, and the folders get a box that ticks everything in them.
 */
export const sel = new Selection();
/** After a tick: the boxes and the bar follow. Starting or ending a selection draws the list again (folder boxes, row clicks). */
export const selChanged = (): void => {
  const was = sel.on;
  sel.on = sel.ids.size > 0;
  if (was !== sel.on) return renderRegions();
  refreshBoxes($("#regions"), sel);
  bar?.update();
};
export const clearSelection = (): void => {
  sel.setMode(false);
  renderRegions();
};
/** Leaving the Maps tab lets the ticks go: the selection bar sits on the page itself and would stay over the other tabs. */
export const dropSelection = (): void => void (sel.on && clearSelection());
/** The ids of the maps on screen, top to bottom, in the view that is showing (for "select all shown" and shift+click ranges). */
export const domOrder = (): string[] => screenOrder(() => document, viewMode() === "grid" ? "#r-grid .r-tile[data-region]:not(.broken)" : "#r-tree .rrow[data-region]:not(.broken)", "region")();
export const byIds = (ids: string[]): RegionEntry[] => entriesFor(ids, (id) => entries.find((x) => x.id === id));
export const perCommit = (): number => regionsPerCommit(!!currentUser()?.owner);
const nameOf = (part: RegionEntry[]) => nameOfMany(part, "map", (e) => e.id);

const hex6 = (c: string) => (/^#[0-9a-f]{3}$/i.test(c) ? `#${[...c.slice(1)].map((x) => x + x).join("")}` : c).toLowerCase();
/** `f` saved now by the person (updatedBy, updated). `fillCreator`: the repository owner saving a region from before owners existed becomes its creator. */
export const stampedBy = (f: RegionFeature, properties: RegionFeature["properties"], fillCreator: boolean): RegionFeature => {
  const stamped = { ...properties, updatedBy: account(), updated: stamp() };
  if (fillCreator && !stamped.createdBy) stamped.createdBy = account();
  return { ...f, properties: stamped };
};

const withColour = (f: RegionFeature, color: string): RegionFeature => stampedBy(f, { ...f.properties, color }, !!currentUser()?.owner);

/** The region with a new display name (or none): the id and everything else stay. The name goes first, as the editor writes it. */
const withName = (f: RegionFeature, name: string): RegionFeature => {
  const rest = { ...f.properties };
  delete rest.name;
  return stampedBy(f, { ...(name ? { name } : {}), ...rest } as RegionFeature["properties"], !!currentUser()?.owner);
};

/** More… → Rename…: only the display name changes (one small save, no editor); the id and every embed link stay as they are. */
export function renameRegion(e: RegionEntry): void {
  const f = e.feature;
  if (!f) return;
  nameDialog({
    title: "Rename map",
    label: "Name",
    initial: f.properties.name?.trim() ?? "",
    placeholder: nameFromId(e.id),
    max: NAME_MAX,
    allowEmpty: true,
    note: `Only the name changes. The id (${e.id}) and the embed links stay the same. Leave it empty to show the id as a name.`,
    then: (name) => void saveName(e, name),
  });
}

async function saveName(e: RegionEntry, name: string): Promise<void> {
  const message = name ? `Rename map ${e.id} to "${name}"` : `Clear the name of map ${e.id}`;
  await optimistic({
    label: message,
    check: () => refusal({ path: e.path, before: serialize(e.feature!), after: serialize(withName(e.feature!, name)) }),
    apply: () => {
      const before = entries;
      setEntries(entries.map((x) => (x.id === e.id && x.feature ? { ...x, feature: withName(x.feature, name) } : x)));
      return before;
    },
    undo: (before) => void setEntries(before),
    render: renderRegions,
    commit: () =>
      deps.gh().commit(message, async () => [{ path: e.path, content: serialize(withName(JSON.parse((await deps.gh().readFile(e.path)).text) as RegionFeature, name)) }]),
  });
}

export const bulkWhy = {
  combine: (ids: string[]) => (!can("regions") ? "You don't have permission to create maps." : byIds(ids).filter((e) => !e.problem && polygonsOf(e.feature!.geometry).length).length < 2 ? "Tick at least two maps that have parts." : ""),
  together: (ids: string[]) => togetherProblem(byIds(ids)),
  move: () => (!can("regions") ? "You don't have permission to create maps." : categories().categories.length ? "" : "There are no folders yet: add one with + Folder first."),
  colour: (ids: string[]) =>
    blockedList("map", "change the colour of", ids.filter((id) => { const f = byIds([id])[0]?.feature; return !f || !!f.properties.linked || !canEdit(f); })),
  delete: (ids: string[]) => {
    const no = blockedList("map", "delete", ids.filter((id) => { const f = byIds([id])[0]?.feature; return !f || !canDelete(f); }));
    if (no) return no;
    // Their own pins and routes go with them: one that this person may not delete blocks its region.
    const held = ids.map((id) => pinsDeleteProblem(id, heldOf(id), perCommit() - 1)).find(Boolean);
    return held ?? "";
  },
};

export function bulkMove(ids: string[]): void {
  const cats = categories().categories;
  bulkMoveDialog({ title: "Move to folder", ids, noun: "map", where: "folder", field: "bulk-folder", none: "Uncategorized (no folder)", options: cats.map((k) => [k.id, pathName(categories(), k.id)]), perSave: 24, run: (folder) => void moveRegions(ids, folder || null) });
}

export function bulkColour(ids: string[]): void {
  const m = modal("Change colour");
  const first = byIds(ids)[0]?.feature?.properties.color;
  const input = h("input", { type: "color", value: hex6(typeof first === "string" && REGION_COLOR.test(first) ? first : "#888888"), ariaLabel: "New colour", dataset: { field: "bulk-colour" } });
  const go = h("button", { type: "button", textContent: `Change ${plural(ids.length, "map")}`, dataset: { action: "confirm-bulk-colour" } });
  go.addEventListener("click", () => {
    m.close();
    void recolour(ids, input.value.toLowerCase());
  });
  m.body.append(h("p", { className: "muted small", textContent: `Sets the main colour of ${plural(ids.length, "map")} in one save. Parts that have their own colour keep it.` }), h("label", {}, "Colour ", input));
  m.foot.append(h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: m.close }), go);
  input.focus();
}

const batches = {
  entries: { get: () => entries, set: (next: RegionEntry[]) => void setEntries(next) },
  gh: () => deps.gh(),
  render: renderRegions,
};

const recolour = (ids: string[], color: string): Promise<void> =>
  saveInBatches<RegionFeature, RegionEntry>({ ...batches, all: byIds(ids), size: perCommit(), label: (part) => `Change colour of ${nameOf(part)} to ${color}`, change: (f) => withColour(f, color), verb: "change the colour of" });

export function bulkDelete(ids: string[]): void {
  const held = ids.flatMap((id) => heldOf(id));
  bulkDeleteDialog({ ids, noun: "map", perSave: perCommit(), effect: `They fall back to the plain globe with a small “Map not found” note.${held.length ? ` The ${heldCount(held)} on them ${held.length === 1 ? "is" : "are"} deleted with them.` : ""}`, run: removeMany, extra: usageWarning("region", ids, "Their embeds fall back to the plain globe. You can still go ahead.") });
}

/** Space on a folder: tick every map in it (all ticked already: untick them), as a folder's checkbox does while ticking. */
export function tickFolder(id: string): void {
  const f = folderInfo.get(id);
  if (!f) return;
  const ids = shownInside(f.k).filter((m) => m.feature).map((m) => m.id);
  if (!ids.length) return;
  sel.setMany(ids, !ids.every((x) => sel.has(x)));
  selChanged();
}

/** The Delete key: the selection bar's Delete when maps are ticked, else the map in focus, else the picked map. Always through the confirm dialog. */
export function removeByKey(t: { map: string | null; folder: boolean }): void {
  if (sel.ids.size) {
    const ids = [...sel.ids];
    if (!bulkWhy.delete(ids)) bulkDelete(ids);
    return;
  }
  if (t.folder) return;
  const id = t.map ?? (picked?.kind === "region" ? picked.id : "");
  const e = entries.find((x) => x.id === id);
  if (e?.feature && !regionWhy(e, e.feature).noDelete) del(e);
}

/** `?` and the ⋮ menu's Keyboard shortcuts…. */
export const showKeys = (): void => openShortcuts(() => document.querySelector<HTMLElement>('#r-more button[data-action="more"]'));

/** Deleting regions takes their own pins and routes along, in the same save. */
const removeMany = (ids: string[]): Promise<void> => {
  for (const id of ids) keepPicked.delete(id);
  return saveInBatches<RegionFeature, RegionEntry>({
    ...batches,
    all: byIds(ids),
    size: perCommit(),
    label: (part) => `Delete ${nameOf(part)}${part.some((e) => ownPins(e.id).length) ? (part.some((e) => ownRoutes(e.id).length) ? " and their pins and routes" : " and their pins") : part.some((e) => ownRoutes(e.id).length) ? " and their routes" : ""}`,
    change: null,
    verb: "delete",
    along: (e) => heldOf(e.id).map((x) => ({ path: x.path, text: serialize(x.feature) })),
  });
}
