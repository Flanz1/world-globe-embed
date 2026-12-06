/**
 * The Regions tab: every saved region as a card with a thumbnail, and the actions on it (edit, rename,
 * duplicate, delete, preview, copy embed code), and combining several regions into a new one. Each
 * action that writes is one commit.
 */
import { flatUnder, regionGroups } from "../shared/groups.ts";
import { serialize } from "../shared/json.ts";
import { LINKED_MAX, baseKey, combineRegions, combinedName, regionBases, resolveLinked, type RegionBase } from "../shared/combine.ts";
import { checkGeometry, geometryBounds, polygonsOf, vertexCount } from "../shared/geo.ts";
import { paintSpec } from "../shared/raster.ts";
import { NAME_MAX, nameFromId, REGION_COLOR, REGION_ID, copyId, randomId, slugify, uniqueId, flatFit, migrateZoneColours, normalizePartLegend, pinsBounds, regionData, type RegionFeature } from "../shared/region.ts";
import { pinColor, type PinFeature, type LegendsByMap } from "../shared/pins.ts";
import { onPinsChange, ownPins } from "./pins.ts";
import { onRoutesChange, ownRoutes } from "./routes.ts";
import { linesOf, lineStyle, routeColor, type RouteFeature } from "../shared/routes.ts";
import { regionPinShow } from "./preview-pins.ts";
import { paintSpecOf, regionClashes } from "../shared/region-paint.ts";
import type { MapMeta, SlotsFile } from "../shared/types.ts";
import { categories, canAddCategory, initCategories, loadCategories, moveFolder, moveFolderTo, moveRegions, newCategory, pin as pinRegion, reorderPin, remove as removeCategory, rename as renameCategory, shift as shiftCategory } from "./categories.ts";
import { $, SITE, copyText, folderIcon, h, inspBtn, inspHead, svg, swatch } from "./dom.ts";
import { datesBadge, eraLine, eraOrder, markEra } from "./region-eras.ts";
import { loadParsed, plural, pool, safeColor, stamp, type Parsed } from "./helpers.ts";
import { hasPendingSaves, optimistic } from "./optimistic.ts";
import { openEditor, type EditorOptions } from "./editor/editor.ts";
import type { SpotFocus } from "./editor/spot.ts";
import { joinNames } from "./editor/presence.ts";
import { connectEditing } from "./editing.ts";
import { MAX_LIVE } from "./editor/live.ts";
import type { OverlayMeta } from "./editor/overlay-filter.ts";
import type { Editing, FileChange, FileCommit, GitHub, SuggestionSummary } from "./github.ts";
import { loadMapImage } from "./images.ts";
import { compareBy, creatorChoices, creatorId, matchesQuery, type Filterable } from "./region-filter.ts";
import { openHistory } from "./region-history.ts";
import { openTrash, restoredFile } from "./trash.ts";
import { showSnackbar } from "./snackbar.ts";
import { Selection, blockedList, bulkDeleteDialog, bulkMoveDialog, cardBox, entriesFor, groupBox, nameOf as nameOfMany, refreshBoxes, saveInBatches, screenOrder, selectionBar } from "./bulk.ts";
import { alertBox, confirmBox, modal, nameDialog, openDelete, openEmbedDialog, openRegionPreview } from "./region-dialogs.ts";
import { notLiveBadge } from "./live.ts";
import { usageLine, usageWarning } from "./usage.ts";
import { initComments, loadComments, onCommentsChange, openCountFor } from "./comments.ts";
import { declineSuggestion, initSuggestions, loadSuggestions, markAccepted, pendingFor } from "./suggestions.ts";
import { OWNER_ID, account, can, canDelete, canEdit, canTransfer, currentUser, ownerOf, refusal } from "./session.ts";
import type { AccessFile, Account } from "../shared/access.ts";
import { newIdProblem, renameInCategories, renameInPin, renameInRegion } from "../shared/rename.ts";
import { CATEGORIES_PATH, childrenOf, moveTargets, pathName, pinFirst, placements, regionsPerCommit, serializeCategories, withDescendants, type Category, type CategoriesFile } from "../shared/categories.ts";
import { moreMenu, type MoreItem } from "./more-menu.ts";

export interface RegionEntry {
  id: string;
  path: string;
  /** Blob SHA when loaded, to notice concurrent edits. */
  sha: string;
  feature: RegionFeature | null;
  /** Why the file can't be used, if it can't. */
  problem?: string;
  /** A linked combined region: the linked ids that have no usable region. (`feature` is rebuilt from the linked regions.) */
  linkMissing?: string[];
  commit?: FileCommit | null;
}

export interface RegionsDeps {
  gh: () => GitHub;
  maps: () => MapMeta[];
  slots: () => SlotsFile;
  act: (label: string, fn: () => Promise<string>) => Promise<void>;
  /** After a commit made outside act() (the editor): status, run polling and a reload. */
  afterCommit: (sha: string) => Promise<void>;
}

export const regionPath = (id: string) => `content/regions/${id}.json`;
/** Other screens (the editor, the warp tool) import these two from here. */
export { stamp, serialize };

let deps: RegionsDeps;
let entries: RegionEntry[] = [];

/** The regions as loaded (the Health tab and the warp tool read them). */
export const regionEntries = (): RegionEntry[] => entries;

/** Parsed region files by blob SHA: a blob never changes, so a reload after a save only reads the file that changed. */
const parsed = new Map<string, Parsed<RegionFeature>>();
/** Regions with no `updated` stamp (saved before it existed) get their last commit looked up, up to this many per load. */
const MAX_COMMIT_LOOKUPS = 24;

const parseRegion = (text: string): Parsed<RegionFeature> => {
  const feature = JSON.parse(text) as RegionFeature;
  if (feature?.type !== "Feature" || !feature.geometry || !feature.properties) throw new Error("not a map");
  return { feature, problem: checkGeometry(feature.geometry)[0] };
};

export async function loadRegions(): Promise<void> {
  const gh = deps.gh();
  // One listing request per folder level, however many regions there are (the contents API stops at 1,000).
  // Categories are optional: if the file can't be read, regions just show uncategorized. Read alongside the regions.
  const categoriesDone = loadCategories().catch(() => {});
  const files = (await gh.listTree("content/regions")).filter((f) => f.type === "file" && f.name.endsWith(".json"));
  const loaded: RegionEntry[] = await loadParsed(gh, files, parsed, parseRegion, "This file isn't a valid map (broken JSON or wrong shape).");
  // Linked combined regions show their linked regions as they are now (the file holds a snapshot from its last save).
  const byId = new Map(loaded.map((e) => [e.id, e]));
  for (const e of loaded) {
    if (!e.feature?.properties.linked) continue;
    const r = resolveLinked(e.feature, (id) => byId.get(id)?.feature ?? undefined);
    e.linkMissing = r.missing;
    if (r.feature) e.feature = r.feature;
  }
  if (!hasPendingSaves()) {
    entries = loaded;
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
  if (hasPendingSaves()) return;
  renderRegions();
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

const fmtDate = (s: string | undefined) => (s ? new Date(s).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");

function metaText(e: RegionEntry): string {
  const p = e.feature?.properties;
  const date = e.commit?.date || p?.updated;
  const by = p?.updatedBy?.login ?? e.commit?.author;
  const made = `Created by ${creatorName(e)}${p?.created ? ` on ${fmtDate(p.created)}` : ""}`;
  return [made, date ? `updated ${fmtDate(date)}${by ? ` by ${by}` : ""}` : ""].filter(Boolean).join(" · ");
}

/** The creator's login; regions from before owners existed belong to the repository owner. */
function creatorName(e: RegionEntry): string {
  const c = e.feature?.properties.createdBy;
  if (c?.login) return c.login;
  const me = currentUser();
  return me?.id === OWNER_ID ? me.login : "the owner";
}

/** Region outline and its own pins and routes over its slot's 1024 map, cropped to the region (a map with no parts: to its pins and routes) with a margin. */
function thumbnail(f: RegionFeature, map: MapMeta | undefined, pins: PinFeature[] = [], routes: RouteFeature[] = []): HTMLCanvasElement {
  const W = 168;
  const H = 96;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const c = h("canvas", { className: "rthumb", width: W * dpr, height: H * dpr, ariaHidden: "true" });
  let spec: ReturnType<typeof paintSpecOf> | undefined;
  const draw = (img: HTMLImageElement | null) => {
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const aspect = map?.aspect ?? 2;
    const ky = 2 / aspect;
    const at = [...pins.map((p) => p.geometry.coordinates), ...routes.flatMap((r) => linesOf(r.geometry).flat())];
    const v = flatFit(polygonsOf(f.geometry).length ? geometryBounds(f.geometry) : at.length ? pinsBounds(at) : [-180, -90, 180, 90], aspect, W, H);
    const x = (lon: number) => (lon - v.cx) * v.k + W / 2;
    const y = (lat: number) => (v.cy - lat) * v.k * ky + H / 2;
    const offs = [-360, 0, 360];
    if (img) for (const o of offs) g.drawImage(img, x(-180 + o), y(90), 360 * v.k, 180 * v.k * ky);
    const p = f.properties;
    const legend = Array.isArray(p.legend) ? p.legend.map((e) => ({ label: "", color: safeColor(e?.color) })) : [];
    const n = polygonsOf(f.geometry).length;
    spec ??= paintSpecOf(
      {
        color: safeColor(p.color),
        legend,
        parts: migrateZoneColours(normalizePartLegend(Array.isArray(p.partLegend) ? p.partLegend : undefined, n, legend.length), Array.isArray(p.partContested) ? p.partContested : undefined),
        geometry: f.geometry,
      },
      regionClashes(polygonsOf(f.geometry)),
    );
    paintSpec(g, spec, x, y, offs, { fillOpacity: 0.3, lineWidth: 1.5 }, { w: W, h: H });
    // The map's own routes (a thin line each, in the route's colour), then its pins on top: a small dot each, in the pin's colour.
    for (const r of routes) {
      g.save();
      g.strokeStyle = routeColor(r.properties);
      g.lineWidth = Math.max(1, lineStyle(r.properties.kind, 1.5).width * 0.8);
      g.lineJoin = "round";
      g.lineCap = "round";
      for (const o of offs)
        for (const l of linesOf(r.geometry)) {
          g.beginPath();
          let prev: number | null = null;
          l.forEach(([lon, lat], i) => {
            // Continuous across ±180, the short way.
            const ln: number = prev === null ? lon : lon + 360 * Math.round((prev - lon) / 360);
            prev = ln;
            if (i) g.lineTo(x(ln + o), y(lat));
            else g.moveTo(x(ln + o), y(lat));
          });
          g.stroke();
        }
      g.restore();
    }
    for (const pin of pins)
      for (const o of offs) {
        const [lon, lat] = pin.geometry.coordinates;
        const px = x(lon + o);
        if (px < -4 || px > W + 4) continue;
        g.beginPath();
        g.arc(px, y(lat), 3.5, 0, Math.PI * 2);
        g.fillStyle = pinColor(pin.properties);
        g.fill();
        g.lineWidth = 1.2;
        g.strokeStyle = "rgba(255,255,255,.9)";
        g.stroke();
      }
  };
  draw(null);
  if (map) void loadMapImage(map, 1024).then(draw, () => {});
  return c;
}

function card(e: RegionEntry): HTMLElement {
  const slots = deps.slots().slots;
  const maps = deps.maps();
  if (!e.feature) {
    return h(
      "div",
      { className: "rcard broken", dataset: { region: e.id } },
      h("div", {}, h("strong", { textContent: e.id }), " ", h("span", { className: "badge error", textContent: "Can't be read" })),
      h("p", { className: "error small", textContent: e.problem ?? "" }),
      h("div", { className: "actions" }, h("button", { type: "button", className: "ghost", textContent: "Delete", disabled: !canDelete(null), onclick: () => del(e) })),
    );
  }
  const f = e.feature;
  const p = f.properties;
  const slot = slots[p.slot];
  const map = maps.find((m) => m.id === (slot?.map ?? p.map));
  const differs = !!slot && slot.map !== p.map;
  const btn = regionBtn;
  const linked = p.linked ?? null;
  const { noEdit, noDelete } = regionWhy(e, f);
  return h(
    "div",
    { className: "rcard", dataset: { region: e.id }, title: "" },
    thumbnail(f, map, pinsOf(e.id), routesOf(e.id)),
    h(
      "div",
      { className: "rinfo" },
      h("div", {}, swatch(safeColor(p.color)), h("strong", { className: "rname", textContent: regionTitle(e), title: e.id }), " ", h("span", { className: "badge rcreator", textContent: creatorName(e), title: "Created by" }), notLiveBadge("region", e.id)),
      linked
        ? h(
            "div",
            { className: "small rlinked" },
            h("span", { className: "badge", textContent: "linked", title: "A linked combined map: it's made of these maps as they are now. Editing it edits them; editing them changes it." }),
            ` ${linked.join(", ")}`,
            e.linkMissing?.length ? h("span", { className: "badge warn", textContent: `missing: ${e.linkMissing.join(", ")}` }) : null,
          )
        : null,
      eraLine(e, entries),
      (() => {
        const b = h("div", { className: "small rediting", dataset: { editingFor: e.id }, role: "status" });
        setEditingBadge(b, e.id);
        return b;
      })(),
      labelsText(p) ? h("div", { className: "muted small rlabels", textContent: labelsText(p) }) : null,
      h(
        "div",
        { className: "muted small" },
        `Slot ${p.slot} · ${countsText(e)}${vertexCount(f.geometry) ? ` · ${vertexCount(f.geometry)} vertices` : ""}${p.legend?.length ? ` · ${p.legend.length + 1} colours` : ""}`,
        datesBadge(e),
        !slot ? h("span", { className: "badge error", textContent: "slot missing" }) : null,
        differs ? h("span", { className: "badge warn", textContent: "drawn on a different base map", title: `Drawn on base map "${p.map}"; the slot now shows "${slot!.map}".` }) : null,
        e.problem ? h("span", { className: "badge error", textContent: "invalid shape", title: e.problem }) : null,
      ),
      usageLine("region", e.id),
      h("div", { className: "muted small", dataset: { regionMeta: e.id }, textContent: metaText(e) }),
      renamedNotes.has(e.id) ? h("div", { className: "small warn", role: "status", ariaLive: "polite", dataset: { renamed: e.id }, textContent: renamedNotes.get(e.id) }) : null,
      categorySelect(e),
    ),
    h(
      "div",
      { className: "actions" },
      ...editButtons(e, f, noEdit, btn),
      !canEdit(f) || !openCountFor(e.id) || linked ? null : h("button", { type: "button", className: "text small", textContent: `${openCountFor(e.id)} comment${openCountFor(e.id) > 1 ? "s" : ""}`, title: "Open the editor on the comments", dataset: { action: "comments", region: e.id }, onclick: () => edit(e, true) }),
      !canEdit(f) || !pendingFor(e.id) ? null : h("span", { className: "badge warn", textContent: `${pendingFor(e.id)} suggestion${pendingFor(e.id) > 1 ? "s" : ""}`, title: "Waiting in the list above the maps" }),
      btn("Preview", () => slot && openRegionPreview(regionData(f), slot, slot.title ?? map?.name ?? p.slot, ...previewPins(e.id, p))),
      h("button", { type: "button", className: "ghost", textContent: "Embed code…", title: "Choose what to show and copy the embed code", dataset: { action: "embed" }, onclick: () => openEmbedDialog({ region: { id: e.id, name: regionTitle(e), label: p.label, hasLegend: !!p.legend?.length, hasParts: polygonsOf(f.geometry).length > 0 }, slot: p.slot, slotTitle: slot?.title ?? map?.name ?? p.slot }) }),
      regionMore(e, f, map, noEdit, noDelete),
    ),
  );
}

type Btn = (text: string, onclick: () => void, cls?: string, why?: string) => HTMLButtonElement;

/** Edit (or Suggest changes, for people who may not edit it): on the region's card and in its folder's list. */
function editButtons(e: RegionEntry, f: RegionFeature, noEdit: string, btn: Btn): (HTMLElement | null)[] {
  const linked = !!f.properties.linked;
  return [
    canEdit(f) || !can("regions") || linked ? btn("Edit", () => edit(e), "tonal", noEdit) : null,
    !canEdit(f) && !linked && can("regions") ? btn("Suggest changes", () => suggest(e), "tonal", "") : null,
  ];
}

/** Why someone may not edit / delete this region ("" when they may). */
function regionWhy(e: RegionEntry, f: RegionFeature): { noEdit: string; noDelete: string } {
  const someoneElse = ownerOf(f) !== currentUser()?.id;
  const linkBlock = f.properties.linked ? linkProblem(e) : "";
  return {
    noEdit: linkBlock ? linkBlock : canEdit(f) ? "" : someoneElse ? `${creatorName(e)} created this map, and you can't edit other people's maps.` : "You don't have permission to edit maps.",
    noDelete: canDelete(f) ? "" : someoneElse ? `${creatorName(e)} created this map, and you can't delete other people's maps.` : "You don't have permission to delete maps.",
  };
}

/** The region's More… menu (the same on its card and in its folder's list). */
function regionMore(e: RegionEntry, f: RegionFeature, map: MapMeta | undefined, noEdit: string, noDelete: string): HTMLElement {
  const linked = f.properties.linked ?? null;
  const noCreate = can("regions") ? "" : "You don't have permission to create maps.";
  return moreMenu(`More actions for ${e.id}`, [
    // Editors who can edit it themselves can still send a suggestion for somebody else to accept (same name as everywhere).
    canEdit(f) && can("regions") && !linked ? item("Suggest changes", () => suggest(e), "", "Draw changes and send them for somebody else to accept or decline") : null,
    item("Rename…", () => renameRegion(e), canEdit(f) ? "" : noEdit, "Change the name shown for this map. The id and embed links stay the same"),
    item("Change id…", () => changeId(e), linkedNoRename(e, f), "Change the id that embed links use"),
    item("Duplicate", () => duplicate(e), noCreate),
    item("History", () => openHistory({ gh: deps.gh(), id: e.id, path: e.path, feature: f, map, noRestore: noEdit, act: deps.act }), linked ? "A linked map has no history of its own: open the maps it combines." : ""),
    canTransfer() ? item("Transfer", () => transfer(e, f), "") : null,
    item("Delete", () => del(e), noDelete, "", true),
  ], { data: { region: e.id } });
}

const regionBtn: Btn = (text, onclick, cls = "ghost", why = "") =>
  h("button", { type: "button", className: cls, textContent: text, onclick, disabled: !!why, title: why, dataset: { action: text.toLowerCase().replace(/\W+/g, "-") } });

export const item = (text: string, onclick: () => void, why = "", hint = "", danger = false): MoreItem => ({ text, onclick, why, hint, danger });

/** "Folder" dropdown on a card: only shown once folders exist. Moving needs the right to edit the region. */
function categorySelect(e: RegionEntry): HTMLElement | null {
  const cats = categories().categories;
  if (!cats.length) return null;
  const now = placements(categories()).get(e.id) ?? "";
  const ok = can("regions");
  const sel = h(
    "select",
    { ariaLabel: `Folder of ${e.id}`, disabled: !ok, title: ok ? "" : "You don't have permission to change folders.", dataset: { action: "category" } },
    h("option", { value: "", textContent: "Uncategorized", selected: !now || !cats.some((k) => k.id === now) }),
    ...cats.map((k) => h("option", { value: k.id, textContent: pathName(categories(), k.id), selected: k.id === now })),
  );
  sel.addEventListener("change", () => void moveRegions([e.id], sel.value || null));
  return h("label", { className: "small rcat" }, "Folder ", sel);
}

const COLLAPSED_KEY = "globe-admin-collapsed-folders";
const collapsed = new Set<string>(
  (() => {
    try {
      const v = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]") as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  })(),
);
const UNCATEGORIZED = "~uncategorized";
/** A phone visit that has never opened or closed a folder: the page starts with every folder shut, so a long list is short. */
let collapseOnFirstVisit = (() => {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === null && window.matchMedia("(max-width: 720px)").matches;
  } catch {
    return false;
  }
})();

function saveCollapsed(): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]));
  } catch {
    /* remembering is a convenience */
  }
}

function toggleFolder(id: string, el: HTMLElement): void {
  const open = collapsed.has(id);
  if (open) collapsed.delete(id);
  else collapsed.add(id);
  saveCollapsed();
  setFolderOpen(el, open);
}

function setFolderOpen(el: HTMLElement, open: boolean): void {
  el.classList.toggle("closed", !open);
  el.querySelector(".rfolder-toggle")?.setAttribute("aria-expanded", String(open));
  el.querySelector<HTMLElement>(".rfolder-body")!.hidden = !open;
}

/** What is being dragged: a region card or a folder header. (dataTransfer can't be read while dragging over, so it's kept here.) */
let dragging: { kind: "region" | "folder"; id: string } | null = null;

/** Whether the thing being dragged may be dropped on folder `target` (null = out to the top level / Uncategorized). */
function canDrop(target: string | null): boolean {
  if (!dragging) return false;
  const cats = categories();
  if (dragging.kind === "region") return (placements(cats).get(dragging.id) ?? null) !== target;
  const k = cats.categories.find((x) => x.id === dragging!.id);
  if (!k || !canAddCategory()) return false;
  if (target === null) return (k.parent ?? null) !== null;
  return withDescendants(cats, k.id).has(target) ? false : (k.parent ?? null) !== target && moveTargetIds(k.id).has(target);
}
const moveTargetIds = (id: string): Set<string> => new Set(moveTargets(categories(), id).map((k) => k.id));

function dropOn(target: string | null): void {
  const d = dragging;
  const ok = canDrop(target);
  dragging = null;
  if (!d || !ok) return;
  if (d.kind === "region") void moveRegions([d.id], target);
  else {
    const k = categories().categories.find((x) => x.id === d.id);
    if (k) void moveFolderTo(k, target);
  }
}

/** Makes `el` a drop target for regions and folders. */
function dropTarget(el: HTMLElement, target: string | null): void {
  el.addEventListener("dragover", (ev) => {
    if (!canDrop(target)) return;
    ev.preventDefault();
    el.classList.add("drop");
  });
  el.addEventListener("dragleave", (ev) => {
    if (!el.contains(ev.relatedTarget as Node | null)) el.classList.remove("drop");
  });
  el.addEventListener("drop", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    el.classList.remove("drop");
    dropOn(target);
  });
}

/**
 * Adds the pin controls to a region card inside a real folder: Pin / Unpin for everyone who may sort regions,
 * and, on a pinned card, ↑ ↓ (and dragging onto another pinned card) to change the order of the pins.
 */
function pinnable(el: HTMLElement, e: RegionEntry, k: Category, ordered: readonly RegionEntry[]): HTMLElement {
  const pins = ordered.filter((x) => k.pinned?.includes(x.id));
  const at = pins.findIndex((x) => x.id === e.id);
  const on = at >= 0;
  const ok = can("regions");
  const why = ok ? "" : "You don't have permission to change folders.";
  const icon = (text: string, title: string, action: string, onclick: () => void, off = "", cls = "") =>
    h("button", { type: "button", className: `ghost rpin-btn ${cls}`.trim(), textContent: text, title: off || title, ariaLabel: title, disabled: !!off, onclick, dataset: { action } });
  if (on) el.classList.add("pinned");
  el.classList.add("has-pin");
  // A pin icon in the card's top right corner (filled when pinned); a pinned card also has ↑ ↓ beside it.
  const pinIcon = svg(["M16 3l5 5-3 1-3.5 3.5.5 4.5-1.5 1.5L10 14l-6 6-1-1 6-6-4.5-4.5L6 7.5l4.5.5L14 4.5z"], { width: "18", height: "18", "aria-hidden": "true" }, { fill: on ? "currentColor" : "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linejoin": "round" });
  const pinBtn = h("button", {
    type: "button",
    className: `ghost rpin-btn rpin-toggle${on ? " on" : ""}`,
    title: why || (on ? "Unpin: take it off the top of this folder" : "Pin: keep it at the top of this folder"),
    ariaLabel: on ? "Unpin" : "Pin",
    ariaPressed: String(on),
    disabled: !!why,
    onclick: () => void pinRegion(k, e.id, !on),
    dataset: { action: on ? "unpin" : "pin" },
  });
  pinBtn.append(pinIcon);
  el.append(
    h(
      "div",
      { className: "rpin-bar" },
      ...(on
        ? [
            icon("↑", "Move this pin up", "pin-up", () => void reorderPin(k, e.id, pins[at - 1].id), why || (at === 0 ? "Already first" : "")),
            icon("↓", "Move this pin down", "pin-down", () => void reorderPin(k, e.id, pins[at + 1].id, true), why || (at === pins.length - 1 ? "Already last" : "")),
          ]
        : []),
      pinBtn,
    ),
  );
  if (on && ok) {
    // Dropping another pinned card here puts it just before this one.
    const can_drop = () => !!dragging && dragging.kind === "region" && dragging.id !== e.id && !!k.pinned?.includes(dragging.id) && pins.some((x) => x.id === dragging!.id);
    el.addEventListener("dragover", (ev) => {
      if (!can_drop()) return;
      ev.preventDefault();
      el.classList.add("drop");
    });
    el.addEventListener("dragleave", () => el.classList.remove("drop"));
    el.addEventListener("drop", (ev) => {
      if (!can_drop()) return;
      ev.preventDefault();
      ev.stopPropagation();
      el.classList.remove("drop");
      const d = dragging!;
      dragging = null;
      void reorderPin(k, d.id, e.id);
    });
  }
  return el;
}

/* ── The list (a tree of folders and region rows) and the inspector beside it ── */

/** What the inspector shows: a region, a folder (UNCATEGORIZED for regions in no folder), or nothing. */
let picked: { kind: "region" | "folder"; id: string } | null = null;
/** Per folder on screen: what its inspector needs (rebuilt with the list). */
const folderInfo = new Map<string, { k: Category | null; title: string; members: RegionEntry[]; subs: number; total: number; pos: { first: boolean; last: boolean } }>();

/** Shows a region or folder in the inspector (null closes it; on phones that closes the sheet). */
export function pick(next: typeof picked, focus = false): void {
  picked = next;
  renderRegions();
  // On phones and tablets the inspector is a sheet over the list: move focus into it. On desktop it sits beside the list.
  if (focus && window.matchMedia("(max-width: 860px)").matches) $("#r-inspector").querySelector<HTMLElement>(".r-insp-title")?.focus();
}


/** The pins that belong to the region (its own pins), on its slot. */
const pinsOf = (id: string): PinFeature[] => ownPins(id).map((x) => x.feature);

/** A pin or route: what a map holds besides its parts, and what goes with it when it is renamed, deleted or restored. */
type Held = PinFeature | RouteFeature;
/** The region's own pins and routes, as files. */
const heldOf = (id: string): { path: string; feature: Held }[] => [...ownPins(id), ...ownRoutes(id)].map((x) => ({ path: x.path, feature: x.feature }));

/** The routes that belong to the region (its own routes). */
const routesOf = (id: string): RouteFeature[] => ownRoutes(id).map((x) => x.feature);

/** "3 parts · 5 pins · 2 routes": what the region holds, leaving out a count of none ("no parts or pins" when it holds nothing). */
const countsText = (e: RegionEntry): string => {
  if (!e.feature) return "can't be read";
  const n = polygonsOf(e.feature.geometry).length;
  const k = pinsOf(e.id).length;
  const r = routesOf(e.id).length;
  return [n ? plural(n, "part") : "", k ? plural(k, "pin") : "", r ? plural(r, "route") : ""].filter(Boolean).join(" · ") || "no parts or pins";
};

/** A region's colour chip, or an invisible one when its file can't be read. */
const swatchOf = (e: RegionEntry) => swatch(e.feature ? safeColor(e.feature.properties.color) : "transparent");

/** One region in the list: swatch, name, parts. Picking it shows its card in the inspector; while selecting it ticks it. */
function row(e: RegionEntry, k: Category | null): HTMLElement {
  const on = picked?.kind === "region" && picked.id === e.id;
  const pinnedHere = !!k?.pinned?.includes(e.id);
  const el = h(
    "div",
    {
      className: `rrow${e.feature ? "" : " broken"}${sel.on && sel.has(e.id) ? " selected" : ""}${on ? " picked" : ""}`,
      dataset: { region: e.id, creator: creatorName(e) },
      draggable: !sel.on && !!e.feature && can("regions") && !!categories().categories.length,
    },
    sel.on && e.feature ? cardBox(sel, e.id, domOrder, refreshSelection, "rrow-sel") : null,
    h(
      "button",
      { type: "button", className: "rrow-pick", ariaPressed: String(on), dataset: { pick: e.id }, title: sel.on ? "Tick or untick this map" : "Show this map's details and actions" },
      swatchOf(e),
      h("span", { className: "rrow-name", textContent: regionTitle(e), title: regionTitle(e) === e.id ? "" : `${regionTitle(e)} (${e.id})` }),
      pinnedHere ? h("span", { className: "badge rrow-pin", title: "Pinned to the top of this folder", textContent: "pinned" }) : null,
      e.problem || !e.feature ? h("span", { className: "badge error", textContent: e.feature ? "invalid shape" : "can't be read" }) : null,
      rowSlotBadge(e),
      datesBadge(e),
      notLiveBadge("region", e.id),
      e.feature && canEdit(e.feature) && pendingFor(e.id) ? h("span", { className: "badge warn", textContent: `${pendingFor(e.id)} suggestion${pendingFor(e.id) > 1 ? "s" : ""}` }) : null,
      h("span", { className: "rrow-meta", textContent: e.feature ? countsText(e) : "" }),
    ),
  );
  markEra(el, e, entries);
  return el;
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

/** A folder in the list: open/close arrow, then its name (picking it shows its actions in the inspector) and count. */
function folder(id: string, title: string, members: RegionEntry[], k: Category | null, pos: { first: boolean; last: boolean }, forceOpen: boolean, inner: HTMLElement[] = [], total = members.length): HTMLElement {
  const el = h("section", { className: "rfolder", dataset: { category: id } });
  const edit = !!k && canAddCategory();
  const on = picked?.kind === "folder" && picked.id === id;
  folderInfo.set(id, { k, title, members, subs: inner.length, total, pos });
  const head = h(
    "div",
    { className: `rfolder-head${on ? " picked" : ""}`, draggable: edit && !sel.on },
    sel.on ? groupBox(sel, members.filter((m) => m.feature).map((m) => m.id), `Select all maps in ${title}`, refreshSelection) : null,
    h("button", { type: "button", className: "rfolder-toggle", onclick: () => toggleFolder(id, el), ariaExpanded: "true", ariaLabel: `Open or close ${title}`, title: "Open or close this folder" }, h("span", { className: "rfolder-arrow", ariaHidden: "true", textContent: "▾" })),
    h(
      "button",
      { type: "button", className: "rfolder-pick", ariaPressed: String(on), dataset: { pickFolder: id }, title: "Show this folder's actions", onclick: () => pick(on ? null : { kind: "folder", id }, !on) },
      folderIcon(),
      h("span", { className: "rfolder-name", textContent: title }),
      h("span", { className: "rcount", textContent: String(total), title: `${total} map${total === 1 ? "" : "s"}` }),
    ),
  );
  if (k) {
    head.addEventListener("dragstart", (ev) => {
      ev.stopPropagation();
      dragging = { kind: "folder", id: k.id };
      ev.dataTransfer?.setData("text/plain", `folder:${k.id}`);
    });
    head.addEventListener("dragend", () => void (dragging = null));
  }
  dropTarget(head, k ? id : null);
  const empty = !members.length && !inner.length;
  const ordered = k ? pinFirst(k, members) : members;
  el.append(head, h("div", { className: "rfolder-body" }, ...eraOrder(ordered).map((e) => row(e, k)), ...inner, ...(empty ? [h("p", { className: "muted small rfolder-empty", textContent: k ? "Empty. Drag a map here, or use a map's Folder menu." : "" })] : [])));
  setFolderOpen(el, forceOpen || !collapsed.has(id));
  return el;
}

/** A folder's actions and the regions directly in it. */
function folderInspector(id: string): HTMLElement | null {
  const f = folderInfo.get(id);
  if (!f) return null;
  const { k, title, members, subs, total, pos } = f;
  const noEdit = k && !canAddCategory() ? "You don't have permission to change folders." : "";
  const noOrder = canAddCategory() ? "" : "You don't have permission to reorder folders.";
  const path = k ? pathName(categories(), k.id) : title;
  const summary = `${path === title ? "" : `${path.replace(/ › [^›]*$/, "")} › ${title} · `}${total} map${total === 1 ? "" : "s"}${subs ? `, ${subs} subfolder${subs === 1 ? "" : "s"}` : k ? ", no subfolders" : ""}`;
  const rows = (k ? pinFirst(k, members) : members).map((e) => {
    const slot = e.feature ? deps.slots().slots[e.feature.properties.slot] : undefined;
    const map = e.feature ? deps.maps().find((m) => m.id === (slot?.map ?? e.feature!.properties.map)) : undefined;
    const why = e.feature ? regionWhy(e, e.feature) : null;
    return h(
      "div",
      { className: "r-mini", dataset: { mini: e.id } },
      h("button", { type: "button", className: "r-mini-name", title: "Show this map's details", onclick: () => pick({ kind: "region", id: e.id }, true) }, swatchOf(e), h("span", { textContent: regionTitle(e) })),
      ...(e.feature && why ? [...editButtons(e, e.feature, why.noEdit, regionBtn), regionMore(e, e.feature, map, why.noEdit, why.noDelete)] : [h("span", { className: "badge error", textContent: "can't be read" })]),
    );
  });
  return h(
    "div",
    { className: "r-insp-body", dataset: { inspFolder: id } },
    inspHead(folderIcon(), title, String(total), () => pick(null)),
    h("p", { className: "muted small r-insp-sub", textContent: summary }),
    k
      ? h(
          "div",
          { className: "r-insp-actions" },
          inspBtn("+ Subfolder", "subfolder", () => newCategory(k.id), canAddCategory() ? "" : "You don't have permission to create folders.", "tonal"),
          inspBtn("Rename", "rename", () => renameCategory(k), noEdit),
          inspBtn("↑ Move up", "up", () => void shiftCategory(k, -1), pos.first ? "Already first" : noOrder),
          inspBtn("↓ Move down", "down", () => void shiftCategory(k, 1), pos.last ? "Already last" : noOrder),
          inspBtn("Move to…", "move", () => moveFolder(k), noEdit),
          inspBtn("Delete", "delete", () => void removeCategory(k), noEdit, "ghost danger"),
        )
      : h("p", { className: "muted small", textContent: "Maps that aren't in a folder. Move them into one with a map's Folder menu, or by dragging." }),
    members.length ? h("h4", { className: "r-insp-h", textContent: k ? "Maps in this folder" : "Maps" }) : null,
    ...rows,
  );
}

/** A region's card (thumbnail, details and every action) in the inspector. */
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
  // Actions first, right under the title: the thumbnail and the long details come after them. The pin/move buttons
  // stay on the thumbnail's corner.
  const thumb = c.querySelector<HTMLElement>(":scope > .rthumb");
  if (thumb) {
    const wrap = h("div", { className: "r-insp-thumb" });
    thumb.replaceWith(wrap);
    wrap.append(thumb);
    const bar = c.querySelector(":scope > .rpin-bar");
    if (bar) wrap.append(bar);
  }
  const acts = c.querySelector(":scope > .actions");
  if (acts) c.prepend(acts);
  return h("div", { className: "r-insp-body", dataset: { inspRegion: id } }, inspHead(swatchOf(e), regionTitle(e), null, () => pick(null)), h("p", { className: "muted small r-insp-sub", textContent: `Id: ${e.id} · ${k ? `${pathName(categories(), k.id)} · ` : ""}${countsText(e)}` }), c);
}

function renderInspector(): void {
  const box = $("#r-inspector");
  const body = !picked ? null : picked.kind === "folder" ? folderInspector(picked.id) : regionInspector(picked.id);
  // The picked thing is gone (deleted, or filtered out of the list): nothing to show.
  // A region whose id just changed stays picked until the reload brings it under its new id (the pins or routes may load
  // first and redraw before the regions do). That hold ends as soon as the region is shown, loaded or deleted.
  if (picked?.kind === "region" && body) keepPicked.delete(picked.id);
  if (picked && !body && !(picked.kind === "region" && keepPicked.has(picked.id))) picked = null;
  box.replaceChildren(body ?? h("p", { className: "muted r-insp-empty", textContent: entries.length ? "Pick a folder or map to see its actions." : "" }));
  box.classList.toggle("open", !!body);
}

const ui = {
  search: () => $<HTMLInputElement>("#r-search"),
  slot: () => $<HTMLSelectElement>("#r-slot"),
  sort: () => $<HTMLSelectElement>("#r-sort"),
  creator: () => $<HTMLSelectElement>("#r-creator"),
};

/** Creator filter: anyone, me, or one person (by account id). */
function creatorOptions(): void {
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

function setEditingBadge(el: HTMLElement, id: string): void {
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

/**
 * `shown` sorted into the folder tree: folders in their saved order (each with the folders inside it), then whatever isn't in
 * one (regions whose folder is gone count as uncategorized). `make` builds one folder. While filtering, folders with nothing to
 * show stay out of the way.
 */
function folderNodes(shown: RegionEntry[], filtering: boolean, make: (n: FolderNode) => HTMLElement): HTMLElement[] {
  const cats = categories();
  const placed = placements(cats);
  // An era that isn't in a folder of its own sits in its base's, right under it.
  const baseOf = new Map(entries.flatMap((x) => (x.feature?.properties.eraOf ? [[x.id, x.feature.properties.eraOf] as const] : [])));
  const home = { get: (id: string) => placed.get(id) ?? placed.get(baseOf.get(id) ?? "") };
  const known = new Set(cats.categories.map((k) => k.id));
  const tree = (parent: string | null): { el: HTMLElement; total: number }[] => {
    const sibs = childrenOf(cats, parent);
    return sibs
      .map((k, i) => {
        const members = shown.filter((e) => home.get(e.id) === k.id);
        const kids = tree(k.id);
        const total = members.length + kids.reduce((n, x) => n + x.total, 0);
        return { k, i, members, kids, total };
      })
      .filter(({ total }) => !filtering || total)
      .map(({ k, i, members, kids, total }) => ({ el: make({ id: k.id, title: k.name, k, members, kids: kids.map((x) => x.el), total, pos: { first: i === 0, last: i === sibs.length - 1 } }), total }));
  };
  const out = tree(null).map((x) => x.el);
  const rest = shown.filter((e) => !known.has(home.get(e.id) ?? ""));
  if (rest.length) out.push(make({ id: UNCATEGORIZED, title: "Uncategorized", k: null, members: rest, kids: [], total: rest.length, pos: { first: true, last: true } }));
  return out;
}

export function renderRegions(): void {
  const slotSel = ui.slot();
  const newSel = $<HTMLSelectElement>("#r-new-slot");
  const slugs = Object.keys(deps.slots().slots);
  const keep = slotSel.value;
  slotSel.replaceChildren(h("option", { value: "", textContent: "All slots" }), ...slugs.map((s) => h("option", { value: s, textContent: s, selected: s === keep })));
  const keepNew = newSel.value;
  newSel.replaceChildren(...slugs.map((s) => h("option", { value: s, textContent: s, selected: s === keepNew })));

  creatorOptions();
  for (const b of document.querySelectorAll<HTMLButtonElement>(".r-new")) {
    b.disabled = !can("regions");
    b.title = can("regions") ? "" : "You don't have permission to create maps.";
  }
  $<HTMLButtonElement>("#r-combine").disabled = !can("regions");

  const q = ui.search().value.trim().toLowerCase();
  const slot = slotSel.value;
  const sort = ui.sort().value;
  const who = ui.creator().value;
  const whoId = creatorId(who, currentUser()?.id);
  const shown = entries
    .filter((e) => !slot || e.feature?.properties.slot === slot)
    .filter((e) => whoId == null || (!!e.feature && ownerOf(e.feature) === whoId))
    .filter((e) => matchesQuery(q, filterable(e)))
    .sort((a, b) => compareBy(sort, filterable(a), filterable(b)));
  $("#regions-empty").hidden = entries.length > 0;
  sel.keepOnly(new Set(entries.map((e) => e.id)));
  $("#r-select").hidden = !entries.length;
  $("#regions-tools").hidden = entries.length === 0;
  $("#regions-search").hidden = entries.length === 0;
  const cats = categories().categories;
  if (collapseOnFirstVisit && cats.length) {
    collapseOnFirstVisit = false;
    for (const k of cats) collapsed.add(k.id);
    collapsed.add(UNCATEGORIZED);
    saveCollapsed();
  }
  $<HTMLButtonElement>("#r-new-category").hidden = !entries.length;
  $<HTMLButtonElement>("#r-combine").hidden = !entries.length;
  $<HTMLButtonElement>("#r-new-category").disabled = !canAddCategory();
  $<HTMLButtonElement>("#r-new-category").title = canAddCategory() ? "Add a folder to sort maps into" : "You don't have permission to create folders.";
  const filtering = !!(q || slot || whoId != null);
  folderInfo.clear();
  let out: HTMLElement[];
  if (entries.length && !shown.length) out = [h("p", { className: "muted", textContent: "No maps match." })];
  else if (!cats.length) out = eraOrder(shown).map((e) => row(e, null));
  else out = folderNodes(shown, filtering, ({ id, title, k, members, kids, total, pos }) => folder(id, title, members, k, pos, filtering, kids, total));
  $("#r-tree").replaceChildren(...out);
  const nFolders = folderInfo.size - (folderInfo.has(UNCATEGORIZED) ? 1 : 0);
  $("#r-summary").textContent = !entries.length
    ? ""
    : `${shown.length === entries.length ? "" : `${shown.length} of `}${entries.length} map${entries.length === 1 ? "" : "s"}${cats.length ? ` in ${cats.length} folder${cats.length === 1 ? "" : "s"}` : ""} · pick ${nFolders ? "a folder or map" : "a map"} to see its actions`;
  const coll = $<HTMLButtonElement>("#r-collapse");
  coll.hidden = !cats.length;
  coll.textContent = cats.length && cats.every((k) => collapsed.has(k.id)) ? "Expand all" : "Collapse all";
  $("#r-split").hidden = !entries.length;
  // Phones: the toolbar keeps New region and + Folder; the rest go in More….
  const click = (sel: string) => () => $<HTMLButtonElement>(sel).click();
  $("#r-more").replaceChildren(
    moreMenu("More map actions", [
      item($("#r-select").getAttribute("aria-pressed") === "true" ? "Stop selecting" : "Select maps", click("#r-select"), entries.length ? "" : "There are no maps yet."),
      item("Combine maps…", click("#r-combine"), $<HTMLButtonElement>("#r-combine").disabled ? "You don't have permission to create maps." : entries.length ? "" : "There are no maps yet."),
      item("Recently deleted…", click("#r-trash")),
    ]),
  );
  renderInspector();
  bar?.update();
}

/** Collapse all / Expand all (remembered like the folders' own arrows). */
function collapseAll(): void {
  const cats = categories().categories;
  const shut = !cats.every((k) => collapsed.has(k.id));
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
    labels: [p?.name, labelsText(p)].filter(Boolean).join(" · "),
    creator: creatorName(e),
    creatorId: e.feature ? ownerOf(e.feature) : OWNER_ID,
    updated: e.commit?.date || p?.updated || "",
    created: p?.created || "",
  };
}

/** The part labels (or, for an older region, its name), for the card and the search. */
function labelsText(p: RegionFeature["properties"] | undefined): string {
  if (!p) return "";
  const labels = Array.isArray(p.partLabels) ? p.partLabels.filter((t) => typeof t === "string" && t.trim()) : [];
  return labels.length ? labels.join(" · ") : (p.name ?? "");
}

/* ── Actions ── */

function others(e?: RegionEntry) {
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
    location.hash = "#regions";
    pick({ kind: "region", id });
    document.querySelector(`#r-tree [data-region="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center" });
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
function previewPins(id: string, p: RegionFeature["properties"]): [show: string, legends: LegendsByMap | undefined] {
  const layers = flatUnder(regionGroups(p)).filter((u) => u.on && u.id !== id).map((u) => u.id);
  const legends: LegendsByMap = {};
  for (const r of [id, ...layers]) {
    const l = r === id ? p.pinLegend : entries.find((x) => x.id === r)?.feature?.properties.pinLegend;
    if (l) legends[r] = l;
  }
  return [regionPinShow(p.slot, [id], layers), Object.keys(legends).length ? legends : undefined];
}

/** What a region is called in lists: its name as typed, else its id (an older region without a name looks as it always did). */
const regionTitle = (e: RegionEntry): string => e.feature?.properties.name?.trim() || e.id;

/** Opens the editor with what every way in passes: the services, the creator info of the other regions and the ids already in use (unless `takenIds` says otherwise). */
function openIn(o: Omit<EditorOptions, "gh" | "maps" | "slots" | "neighbourMeta" | "takenIds" | "afterCommit"> & { takenIds?: Set<string> }): void {
  openEditor({ gh: deps.gh(), maps: deps.maps(), slots: deps.slots(), neighbourMeta: overlayMeta(), takenIds: new Set(entries.map((x) => x.id)), afterCommit: deps.afterCommit, ...o });
}

function edit(e: RegionEntry, comments = false, spot?: SpotFocus): void {
  if (!e.feature || !canEdit(e.feature)) return;
  if (e.feature.properties.linked) return editLinked(e);
  openIn({ ...(comments ? { openComments: true } : {}), ...(spot ? { spot } : {}), feature: e.feature, sha: e.sha, isNew: false, neighbours: others(e) });
}

/** Someone who can't edit this region changes it in the editor and sends the result to the people who can. */
function suggest(e: RegionEntry): void {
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
async function reviewSuggestion(s: SuggestionSummary): Promise<void> {
  const e = entries.find((x) => x.id === s.region);
  if (!e?.feature || e.feature.properties.linked) {
    if (await confirmBox("Map gone", `"${s.region}" doesn't exist as an editable map any more. Decline ${s.by.login}'s suggestion?`, "Decline", "Keep")) await declineSuggestion(s);
    return;
  }
  const full = await deps.gh().suggestion(s.id);
  const cur = e.feature.properties;
  const rest: Record<string, unknown> = { ...full.feature.properties };
  delete rest.createdBy;
  delete rest.created;
  // Who created the region doesn't change by accepting a suggestion.
  const feature: RegionFeature = { ...full.feature, properties: { ...(rest as unknown as RegionFeature["properties"]), ...(cur.createdBy ? { createdBy: cur.createdBy } : {}), ...(cur.created ? { created: cur.created } : {}) } };
  openIn({
    feature,
    sha: e.sha,
    isNew: false,
    neighbours: others(e),
    suggest: {
      kind: "review",
      by: s.by.login,
      note: s.note,
      warning: s.base === e.sha ? "" : "The map has changed since this was sent: accepting replaces the current version.",
      current: e.feature,
      commitMessage: `Accept ${s.by.login}'s suggestion for map ${s.region}`,
      accepted: () => markAccepted(s),
      decline: () => declineSuggestion(s),
    },
  });
}

export function newRegion(slot: string): void {
  if (!deps.slots().slots[slot] || !can("regions")) return;
  openIn({ slot, sha: null, isNew: true, neighbours: others() });
}

/* ── Change a region's id ── */

/** Cards of regions just given a new id carry a note about the old embeds until the page is reloaded. */
const renamedNotes = new Map<string, string>();
/** Ids just changed, whose region may not be in the list yet: the inspector keeps them picked until it is (or they are deleted). */
const keepPicked = new Set<string>();

/** Why the id can't be changed right now (null when it can). */
function linkedNoRename(e: RegionEntry, f: RegionFeature): string {
  if (!can("renameIds")) return "Only administrators can change a map's id.";
  if (!canEdit(f) || !canDelete(f)) return canEdit(f) ? "You can't delete other people's maps, and changing an id removes the old one." : "You can't change other people's maps.";
  if (pendingFor(e.id)) return "Decide the suggestions waiting for this map first: they would point at the old id.";
  return "";
}

function changeId(e: RegionEntry): void {
  const f = e.feature;
  if (!f) return;
  const gh = deps.gh();
  const owner = !!currentUser()?.owner;
  const taken = new Set(entries.map((x) => x.id));
  const refs = entries.filter((x) => x !== e && x.feature && renameInRegion(x.feature, e.id, e.id));
  // The pins and routes on it belong to it by id: they move to the new id in the same save.
  const pinRefs: { path: string; feature: Held }[] = heldOf(e.id);
  const nPins = ownPins(e.id).length;
  const nRoutes = pinRefs.length - nPins;
  const heldText = [nPins ? plural(nPins, "pin") : "", nRoutes ? plural(nRoutes, "route") : ""].filter(Boolean).join(" and ");
  const m = modal(`Change id of "${e.id}"`, "rename-dlg");
  const input = h("input", { type: "text", maxLength: 64, autocomplete: "off", spellcheck: false, value: e.id, ariaLabel: "New id", id: "rename-id", dataset: { role: "new-id" } });
  const err = h("p", { className: "error small", id: "rename-err", role: "status", dataset: { role: "rename-error" } });
  input.setAttribute("aria-describedby", "rename-err");
  const url = h("code", { className: "rename-url", dataset: { role: "new-url" } });
  const copied = h("span", { className: "muted small", role: "status", ariaLive: "polite" });
  const copy = h("button", {
    type: "button",
    className: "ghost",
    textContent: "Copy",
    onclick: () => copyText(url.textContent ?? "", copied),
  });
  const pathEl = h("div", { className: "rename-path" }, h("span", { className: "muted small", textContent: "New embed address" }), url, h("span", { className: "rename-copy" }, copy, copied));
  const ack = h("input", { type: "checkbox", name: "understand", id: "rename-ack" });
  const go = h("button", { type: "button", textContent: "Rename", disabled: true, dataset: { action: "rename-go" } });
  const callout = h(
    "div",
    { className: "rename-note", role: "note" },
    h("span", { className: "rename-note-icon", ariaHidden: "true", textContent: "⚠" }),
    h(
      "div",
      {},
      h("strong", { textContent: "Embeds that use the old id will stop working." }),
      " Anything that points at ",
      h("code", { textContent: e.id }),
      " (an iframe in an Obsidian note, a pasted link) shows the plain globe with a “Map not found” note until you change it to the new id.",
    ),
  );
  const usageNote = usageWarning("region", [e.id], "Change their embeds to the new id after renaming. You can still go ahead.");
  const limit = regionsPerCommit(owner) - 2;
  const tooMany =
    refs.length + pinRefs.length > limit
      ? `${[refs.length ? plural(refs.length, "other map") : "", heldText].filter(Boolean).join(" and ")} refer to it; one save can change at most ${limit}.${pinRefs.length ? " Move some of its pins or routes to another map first." : ""}`
      : "";
  const refsNote = refs.length
    ? h("p", { className: "muted small", dataset: { role: "rename-refs" } }, `${refs.length} other map${refs.length > 1 ? "s" : ""} refer${refs.length > 1 ? "" : "s"} to it and will be updated automatically: `, h("strong", { textContent: refs.map((x) => x.id).join(", ") }), ".")
    : null;
  const pinsNote = pinRefs.length ? h("p", { className: "muted small", dataset: { role: "rename-pins" }, textContent: `The ${heldText} on it ${pinRefs.length === 1 ? "moves" : "move"} to the new id in the same save.` }) : null;
  type Doc = RegionFeature | Held;
  /** The files the id change writes, given the region, the regions that refer to it and its pins as they are (before, null: a new file; after, null: deleted). */
  const rewrite = (id: string, cur: RegionFeature, referring: { path: string; feature: RegionFeature }[], pins: { path: string; feature: Held }[]) => {
    const out: { path: string; before: Doc | null; after: Doc | null }[] = [
      { path: regionPath(id), before: null, after: stampedBy({ ...cur, id }, cur.properties, owner) },
      { path: e.path, before: cur, after: null },
    ];
    for (const x of referring) {
      const r = renameInRegion(x.feature, e.id, id);
      if (r) out.push({ path: x.path, before: x.feature, after: stampedBy(r, r.properties, false) });
    }
    for (const x of pins) {
      const r = renameInPin(x.feature, e.id, id);
      if (r) out.push({ path: x.path, before: x.feature, after: { ...r, properties: { ...r.properties, updatedBy: account(), updated: stamp() } } as Held });
    }
    return out;
  };
  /** What the id change would write, for the permission check. */
  const plan = (id: string) =>
    rewrite(id, f, refs.map((x) => ({ path: x.path, feature: x.feature! })), pinRefs).map((d) => ({ path: d.path, before: d.before && serialize(d.before), after: d.after && serialize(d.after) }));
  const update = (): void => {
    const id = input.value.trim();
    let why = newIdProblem(id, e.id, taken, REGION_ID) ?? (tooMany || null);
    if (!why)
      for (const d of plan(id)) {
        const r = refusal(d);
        if (r) {
          why = d.path.startsWith("content/pins/")
            ? `${r} The pins on this map move with its id, so you can't change it: move that pin to another map first, or ask whoever placed it.`
            : d.path.startsWith("content/routes/")
              ? `${r} The routes on this map move with its id, so you can't change it: move that route to another map first, or ask whoever drew it.`
              : r;
          break;
        }
      }
    url.textContent = new URL(`v/${encodeURIComponent(f.properties.slot)}/?region=${encodeURIComponent(id || e.id)}`, SITE).href;
    copied.textContent = "";
    pathEl.hidden = !!(id === e.id || why);
    err.textContent = id === e.id ? "" : why ?? "";
    input.setAttribute("aria-invalid", id !== e.id && why ? "true" : "false");
    const reason = why ?? (ack.checked ? "" : "Tick the box to confirm you understand the old embed links will break.");
    go.disabled = !!reason;
    go.title = reason || "Change the id";
    if (id === e.id) go.title = "Type a new id first.";
  };
  input.addEventListener("input", update);
  ack.addEventListener("change", update);
  go.addEventListener("click", () => {
    const id = input.value.trim();
    m.close();
    const oldId = e.id;
    void deps.act(`Changing the id of ${oldId} to ${id}…`, async () => {
      const sha = await gh.commit(`Change map id ${oldId} to ${id}`, async () => {
        const cur = JSON.parse((await gh.readFile(e.path)).text) as RegionFeature;
        const referring: { path: string; feature: RegionFeature }[] = [];
        for (const x of refs) referring.push({ path: x.path, feature: JSON.parse((await gh.readFile(x.path)).text) as RegionFeature });
        const pins: { path: string; feature: Held }[] = [];
        for (const x of pinRefs) pins.push({ path: x.path, feature: JSON.parse((await gh.readFile(x.path)).text) as Held });
        return rewrite(id, cur, referring, pins).map((d): FileChange => (d.after ? { path: d.path, content: serialize(d.after) } : { path: d.path, content: "", delete: true }));
      });
      // The folder it sits in follows in a second save: the API only accepts a region in a folder once it exists.
      let last = sha;
      try {
        const fresh = JSON.parse(await gh.readText(CATEGORIES_PATH)) as CategoriesFile;
        if (renameInCategories(fresh, oldId, id)) {
          last = await gh.commit(`Move ${id} into its folder after the id change`, async () => {
            const c = renameInCategories(JSON.parse(await gh.readText(CATEGORIES_PATH)) as CategoriesFile, oldId, id);
            return c ? [{ path: CATEGORIES_PATH, content: serializeCategories(c) }] : [];
          });
        }
      } catch {
        /* no folders file, or it couldn't be updated: the region just shows as uncategorized */
      }
      keepPicked.add(id);
      renamedNotes.set(id, `Renamed from ${oldId}: update embeds that use the old id (v/${f.properties.slot}/?region=${oldId}).`);
      // The inspector follows the region to its new id.
      if (picked?.kind === "region" && picked.id === oldId) picked = { kind: "region", id };
      return last;
    });
  });
  m.body.append(
    h("p", { className: "muted small", textContent: "The id is what embed links use. Part labels don't change." }),
    h("label", { htmlFor: "rename-id" }, "New id", input),
    err,
    pathEl,
    callout,
    ...(usageNote ? [usageNote] : []),
    ...(refsNote ? [refsNote] : []),
    ...(pinsNote ? [pinsNote] : []),
    h("label", { className: "check", htmlFor: "rename-ack" }, ack, h("span", { textContent: "I understand the old embed links will break" })),
  );
  m.foot.append(h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: m.close }), go);
  update();
  input.focus();
  input.select();
}

function duplicate(e: RegionEntry): void {
  if (!e.feature || !can("regions")) return;
  const taken = new Set(entries.map((x) => x.id));
  const id = copyId(e.id, taken);
  const name = e.feature.properties.name?.trim();
  const feature: RegionFeature = { ...e.feature, id, ...(name ? { properties: { ...e.feature.properties, name: `${name} (copy)`.slice(0, NAME_MAX) } } : {}) };
  openIn({ feature, sha: null, isNew: true, neighbours: others(), takenIds: taken });
}

/**
 * "Combine regions": pick two or more regions; their areas, labels, colours and legends are
 * copied into one new region, opened in the editor unsaved. The originals stay as they are.
 */
export function openCombine(): void {
  // A map with no parts (it only holds pins) has nothing to combine.
  const usable = entries.filter((e) => e.feature && !e.problem && polygonsOf(e.feature.geometry).length).sort((a, b) => a.id.localeCompare(b.id));
  const m = modal("Combine maps", "combine-dlg");
  if (usable.length < 2) {
    m.body.append(h("p", { textContent: "You need at least two maps to combine." }));
    m.foot.append(h("button", { type: "button", textContent: "OK", onclick: m.close }));
    return;
  }
  /** Ticked regions in the order they were ticked: the first one's colour and settings lead. */
  const picked: RegionEntry[] = [];
  const taken = new Set(entries.map((x) => x.id));
  let nameTouched = false;
  let base: RegionBase | null = null;
  const nameIn = h("input", { type: "text", maxLength: NAME_MAX, autocomplete: "off", ariaLabel: "Name of the new map", name: "combine-name" });
  nameIn.addEventListener("input", () => ((nameTouched = true), update()));
  const idNote = h("p", { className: "muted small", dataset: { role: "combine-id" } });
  const autoId = randomId("region", taken);
  const baseBox = h("fieldset", { className: "combine-base", hidden: true });
  const out = h("div", { className: "combine-out", role: "status", ariaLive: "polite" });
  const go = h("button", { type: "button", textContent: "Combine", disabled: true, dataset: { action: "combine" } });
  const together = h("button", { type: "button", className: "ghost", textContent: "Edit together", disabled: true, dataset: { action: "edit-together" } });
  const togetherWhy = h("p", { className: "muted small combine-together" });
  const keepLinked = h("input", { type: "checkbox", checked: true, name: "keep-linked" });
  keepLinked.addEventListener("change", () => update());
  // Search, creator filter and sorting work like the Regions list; regions sit in their folders.
  const qIn = h("input", { type: "search", placeholder: "Name, id or creator", autocomplete: "off", ariaLabel: "Search maps", dataset: { role: "combine-search" } });
  const whoSel = h("select", { ariaLabel: "Created by", dataset: { role: "combine-creator" } });
  whoSel.append(
    h("option", { value: "", textContent: "Anyone" }),
    h("option", { value: "me", textContent: "Me" }),
    ...creatorChoices(usable.map(filterable), currentUser()?.id).map(([id, name]) => h("option", { value: String(id), textContent: name })),
  );
  const sortSel = h("select", { ariaLabel: "Sort maps", dataset: { role: "combine-sort" } });
  sortSel.append(...[["name", "Id"], ["updated", "Last updated"], ["created", "Newest first"], ["creator", "Creator"]].map(([v, t]) => h("option", { value: v, textContent: t })));
  const closed = new Set<string>();
  const list = h("div", { className: "combine-list" });

  const row = (e: RegionEntry): HTMLElement => {
    const p = e.feature!.properties;
    const box = h("input", { type: "checkbox", value: e.id, checked: picked.includes(e) });
    box.addEventListener("change", () => {
      const i = picked.indexOf(e);
      if (box.checked && i < 0) picked.push(e);
      if (!box.checked && i >= 0) picked.splice(i, 1);
      update();
    });
    return h("label", { className: "check" }, box, swatch(safeColor(p.color)), h("span", { textContent: e.id }), h("span", { className: "muted small", textContent: ` slot ${p.slot} · base map ${p.map}` }));
  };

  function renderList(): void {
    const q = qIn.value.trim().toLowerCase();
    const whoId = creatorId(whoSel.value, currentUser()?.id);
    const shown = usable
      .filter((e) => whoId == null || ownerOf(e.feature!) === whoId)
      .filter((e) => matchesQuery(q, filterable(e)))
      .sort((a, b) => compareBy(sortSel.value, filterable(a), filterable(b)));
    const filtering = !!(q || whoId != null);
    const group = (id: string, title: string, members: HTMLElement[], kids: HTMLElement[], total: number): HTMLElement => {
      const d = h("details", { className: "combine-folder", dataset: { category: id } });
      d.open = filtering || !closed.has(id);
      d.addEventListener("toggle", () => {
        if (filtering) return;
        if (d.open) closed.delete(id);
        else closed.add(id);
      });
      d.append(h("summary", {}, `${title} `, h("span", { className: "muted small", textContent: `(${total})` })), ...kids, ...members);
      return d;
    };
    let out: HTMLElement[];
    if (!shown.length) out = [h("p", { className: "muted small", textContent: "No maps match." })];
    else if (!categories().categories.length) out = shown.map(row);
    else out = folderNodes(shown, filtering, ({ id, title, members, kids, total }) => group(id, title, members.map(row), kids, total));
    list.replaceChildren(...out);
  }
  qIn.addEventListener("input", renderList);
  whoSel.addEventListener("change", renderList);
  sortSel.addEventListener("change", renderList);
  const filterRow = h("div", { className: "row combine-tools" }, h("label", { className: "grow" }, "Search ", qIn), h("label", {}, "Created by ", whoSel), h("label", {}, "Sort ", sortSel));
  renderList();

  function update(): void {
    const sources = picked.map((e) => e.feature!);
    const bases = regionBases(sources);
    if (!base || !bases.some((b) => baseKey(b) === baseKey(base!))) base = bases[0] ?? null;
    // Several bases: say so and let the user pick which one the new region goes on.
    baseBox.hidden = bases.length < 2;
    const maps = new Set(bases.map((b) => b.map));
    baseBox.replaceChildren(
      h("legend", { textContent: "Base map" }),
      h("p", {
        className: maps.size > 1 ? "warn small" : "muted small",
        textContent:
          maps.size > 1
            ? "These maps were drawn on different base maps. Pick the base map the new map goes on: areas from the other base maps are copied as they are and only line up if the base maps share the same layout."
            : "These maps are on different slots. Pick the slot the new map goes on.",
      }),
      ...bases.map((b) =>
        h(
          "label",
          { className: "check" },
          h("input", { type: "radio", name: "combine-base", checked: !!base && baseKey(b) === baseKey(base), onchange: () => ((base = b), update()) }),
          `Slot ${b.slot}, base map ${b.map}`,
          h("span", { className: "muted small", textContent: ` (${b.ids.join(", ")})` }),
        ),
      ),
    );
    if (!nameTouched) nameIn.value = sources.length ? combinedName(sources) : "";
    const id = slugify(nameIn.value) ? uniqueId(nameIn.value, taken) : autoId;
    idNote.textContent = sources.length ? `Id: ${id} · set when you save, then permanent` : "";
    const problems: string[] = [];
    if (sources.length < 2) problems.push("Tick at least two maps.");
    if (base && sources.length >= 2 && !deps.slots().slots[base.slot]) problems.push(`The slot "${base.slot}" doesn't exist any more.`);
    const r = sources.length >= 2 && base ? combineRegions(sources, { id: REGION_ID.test(id) ? id : "combined", base }) : null;
    if (r) problems.push(...r.errors);
    if (keepLinked.checked && sources.length >= 2) {
      const why = togetherProblem(picked, LINKED_MAX);
      if (why) problems.push(why);
    }
    go.disabled = problems.length > 0 || !r?.feature;
    go.textContent = keepLinked.checked ? "Combine linked" : "Combine";
    const why = togetherProblem(picked);
    together.disabled = !!why;
    together.title = why;
    togetherWhy.textContent = sources.length >= 2 ? (why || "Edit together: open these maps in one editor; saving writes the changes back to each of them.") : "";
    out.replaceChildren(
      ...problems.map((t) => h("p", { className: sources.length < 2 ? "muted small" : "error small", textContent: t })),
      ...(r?.notes ?? []).map((t) => h("p", { className: "warn small", textContent: t })),
      ...(r?.feature ? [h("p", { className: "muted small", textContent: `${polygonsOf(r.feature.geometry).length} parts · ${vertexCount(r.feature.geometry)} vertices · ${(r.feature.properties.legend?.length ?? 0) + 1} colour${r.feature.properties.legend?.length ? "s" : ""}. The originals are not changed.` })] : []),
    );
  }

  go.addEventListener("click", () => {
    const sources = picked.map((e) => e.feature!);
    const id = slugify(nameIn.value) ? uniqueId(nameIn.value, taken) : autoId;
    if (!base || go.disabled) return;
    const r = combineRegions(sources, { id, base });
    if (!r.feature) return;
    if (nameIn.value.trim()) r.feature.properties = { name: nameIn.value.trim().slice(0, NAME_MAX), ...r.feature.properties };
    r.feature.properties.map = deps.slots().slots[base.slot]?.map ?? base.map;
    m.close();
    if (keepLinked.checked) {
      r.feature.properties.linked = picked.map((e) => e.id);
      return editTogether(picked, { id, sha: null, feature: r.feature });
    }
    openIn({ feature: r.feature, sha: null, isNew: true, neighbours: others(), takenIds: taken });
  });

  together.addEventListener("click", () => {
    if (together.disabled) return;
    m.close();
    editTogether(picked);
  });

  m.body.append(
    h("p", {
      className: "small",
      textContent:
        "Tick the maps to combine. Combine makes one new map from them, which opens in the editor for you to check and save. Kept linked, it stays made of the originals: editing it edits them and editing them changes it. Unlinked, it's a separate copy. Edit together just opens the maps in one editor without making anything new. The first map you tick sets the main colour.",
    }),
    filterRow,
    list,
    h("label", {}, "New map name ", nameIn),
    idNote,
    h(
      "label",
      { className: "check", title: "The new map is made of the ticked maps as they are now: editing it edits them, and editing them changes it. Untick for a separate copy." },
      keepLinked,
      "Keep linked to the originals (edits go both ways)",
    ),
    baseBox,
    out,
    togetherWhy,
  );
  m.foot.append(h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: m.close }), together, go);
  update();
}

/** Why the picked regions can't be edited together, or "". */
function togetherProblem(picked: readonly RegionEntry[], max = MAX_LIVE): string {
  if (picked.length < 2) return "Tick at least two maps.";
  if (picked.length > max) return `At most ${max} maps can be ${max === LINKED_MAX ? "linked" : "edited together"}.`;
  const linkedOnes = picked.filter((e) => e.feature?.properties.linked).map((e) => e.id);
  if (linkedOnes.length) return `${linkedOnes.join(", ")} ${linkedOnes.length > 1 ? "are linked maps" : "is a linked map"}: tick the maps ${linkedOnes.length > 1 ? "they link" : "it links"} instead.`;
  const no = picked.filter((e) => !e.feature || !canEdit(e.feature)).map((e) => e.id);
  if (no.length) return `You can't edit ${no.join(", ")}, so ${no.length > 1 ? "they" : "it"} can't be edited together with the others.`;
  if (new Set(picked.map((e) => e.feature!.properties.slot)).size > 1) return "Only maps on the same slot can be edited together.";
  const slot = picked[0].feature!.properties.slot;
  if (!deps.slots().slots[slot]) return `The slot "${slot}" doesn't exist any more.`;
  return "";
}

/**
 * "Edit together": the picked regions open in one editor; each part remembers its region, and saving
 * writes every changed region back to its own file (one commit). Nothing new is created.
 */
export function editTogether(picked: readonly RegionEntry[], link?: NonNullable<EditorOptions["live"]>["link"]): void {
  if (picked.length >= 2 && togetherProblem(picked, link ? LINKED_MAX : MAX_LIVE)) return;
  if (!picked.length || picked.some((e) => !e.feature || !canEdit(e.feature))) return;
  const slot = picked[0].feature!.properties.slot;
  const pool = () =>
    entries.filter((e) => e.feature && !e.problem && !e.feature.properties.linked && e.feature.properties.slot === slot && canEdit(e.feature)).map((e) => ({ id: e.id, feature: e.feature!, sha: e.sha }));
  // Linked regions made of what's being edited would just repeat it as outlines.
  const neighboursFor = (ids: Set<string>) =>
    entries.filter((x) => x.feature && !ids.has(x.id) && x.id !== link?.id && !x.feature.properties.linked?.some((l) => ids.has(l))).map((x) => x.feature!);
  const sources = picked.map((e) => ({ id: e.id, feature: e.feature!, sha: e.sha }));
  openIn({
    feature: sources[0].feature,
    sha: sources[0].sha,
    isNew: false,
    neighbours: neighboursFor(new Set(sources.map((x) => x.id))),
    live: { sources, pool, neighboursFor, ...(link ? { link } : {}) },
  });
}

/** Why a linked region can't be edited (its linked regions are missing or not yours to edit), or "". */
function linkProblem(e: RegionEntry): string {
  const f = e.feature;
  if (!f || !canEdit(f)) return "";
  const ids = (f.properties.linked ?? []).filter((id) => !e.linkMissing?.includes(id));
  if (!ids.length) return "None of the maps this links exist any more.";
  const no = ids.filter((id) => {
    const x = entries.find((y) => y.id === id)?.feature;
    return !x || !canEdit(x);
  });
  return no.length ? `Editing this edits ${no.join(", ")}, which you can't edit.` : "";
}

/** Edit on a linked region: its linked regions open together, and saving also updates the linked region's file. */
function editLinked(e: RegionEntry): void {
  if (!e.feature || linkProblem(e)) return;
  const ids = (e.feature.properties.linked ?? []).filter((id) => !e.linkMissing?.includes(id));
  const picked = ids.map((id) => entries.find((x) => x.id === id)!).filter(Boolean);
  editTogether(picked, { id: e.id, sha: e.sha, feature: e.feature });
}

/**
 * "Transfer": changes who is recorded as a region's creator (and so who may edit and delete it as their own).
 * Shown to the owner and admins only; the admin API refuses anyone else. Only createdBy changes.
 */
async function transfer(e: RegionEntry, f: RegionFeature): Promise<void> {
  const people = new Map<number, Account>([[OWNER_ID, { id: OWNER_ID, login: currentUser()?.id === OWNER_ID ? currentUser()!.login : "the owner" }]]);
  try {
    const a = JSON.parse((await deps.gh().readFile("content/access.json")).text) as AccessFile;
    for (const u of a.users) people.set(u.id, { id: u.id, login: u.login });
  } catch {
    /* no access.json yet: only the owner and the region's creators can be chosen */
  }
  for (const x of entries) {
    const c = x.feature?.properties.createdBy;
    if (c) people.set(c.id, { id: c.id, login: c.login });
  }
  const now = ownerOf(f);
  const m = modal(`Transfer "${e.id}"`);
  const select = h("select", { ariaLabel: "New creator" });
  for (const u of [...people.values()].sort((a, b) => a.login.localeCompare(b.login)))
    select.append(h("option", { value: String(u.id), textContent: u.id === now ? `${u.login} (current)` : u.login }));
  select.value = String(now);
  const go = h("button", { type: "button", textContent: "Transfer", disabled: true });
  select.addEventListener("change", () => (go.disabled = Number(select.value) === now));
  m.body.append(
    h("p", {}, "Choose who created ", h("code", { textContent: e.id }), ". They become its owner: they can edit and delete it as their own. Nothing else about the map changes."),
    h("label", {}, "Creator", select),
  );
  go.addEventListener("click", () => {
    const to = people.get(Number(select.value));
    if (!to) return;
    m.close();
    void deps.act(`Transferring ${e.id} to ${to.login}…`, () =>
      deps.gh().commit(`Transfer map ${e.id} to ${to.login}`, async () => {
        const cur = await deps.gh().readFile(e.path);
        const r = JSON.parse(cur.text) as RegionFeature;
        r.properties.createdBy = to;
        r.properties.updatedBy = account();
        r.properties.updated = stamp();
        return [{ path: e.path, content: serialize(r) }];
      }),
    );
  });
  m.foot.append(h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: m.close }), go);
}

/** "2 pins and a route" style counts of what a map holds ("" for nothing). */
const heldCount = (held: { path: string }[]): string => {
  const p = held.filter((x) => x.path.startsWith("content/pins/")).length;
  const r = held.length - p;
  return [p ? plural(p, "pin") : "", r ? plural(r, "route") : ""].filter(Boolean).join(" and ");
};

/** Puts a region deleted a moment ago back, exactly as it was, with the pins and routes deleted along with it (the snackbar's Undo). */
function undoDelete(e: RegionEntry, pins: { path: string; feature: Held }[] = []): void {
  const feature = e.feature;
  if (!feature || entries.some((x) => x.id === e.id)) return;
  const text = restoredFile(serialize(feature));
  if (!text) return;
  const pinFiles = pins.flatMap((x) => {
    const t = restoredFile(serialize(x.feature));
    return t ? [{ path: x.path, content: t }] : [];
  });
  void optimistic({
    label: `Restore map ${e.id}`,
    check: () => refusal({ path: e.path, before: null, after: text }) ?? pinFiles.map((x) => refusal({ path: x.path, before: null, after: x.content })).find(Boolean) ?? null,
    apply: () => {
      const before = entries;
      if (!entries.some((x) => x.id === e.id)) entries = [...entries, e];
      return before;
    },
    undo: (before) => void (entries = before),
    render: renderRegions,
    commit: () => deps.gh().commit(`Restore map ${e.id}${pinFiles.length ? ` and ${heldCount(pinFiles)}` : ""}`, async () => [{ path: e.path, content: text }, ...pinFiles]),
  });
}

/**
 * Why the region can't be deleted together with its own pins and routes ("" when it can): a pin or route someone else
 * made that this person may not delete, or more files than one save may change.
 */
function pinsDeleteProblem(id: string, pins: { path: string; feature: Held }[], room: number): string {
  if (pins.length > room) return `"${id}" holds ${heldCount(pins)}, and they are deleted with it in one save, which can change at most ${room + 1} files. Move some of its pins or routes to another map first.`;
  for (const x of pins) {
    const why = refusal({ path: x.path, before: serialize(x.feature), after: null });
    const route = x.path.startsWith("content/routes/");
    if (why) return `"${id}" can't be deleted: its ${route ? "routes" : "pins"} go with it, and ${why.replace(/^You /, "you ")} Move that ${route ? "route" : "pin"} to another map first, or ask whoever ${route ? "drew" : "placed"} it to delete it.`;
  }
  return "";
}

function del(e: RegionEntry): void {
  // The region's own pins and routes go with it, in the same save (Restore puts them back together).
  const pins = heldOf(e.id);
  const blocked = pinsDeleteProblem(e.id, pins, perCommit() - 1);
  if (blocked) return alertBox("Can't delete map", blocked);
  openDelete(
    e.id,
    () => {
      void optimistic({
        label: `Delete map ${e.id}`,
        check: () => refusal({ path: e.path, before: e.feature ? serialize(e.feature) : "", after: null }) ?? (pinsDeleteProblem(e.id, pins, perCommit() - 1) || null),
        apply: () => {
          const before = entries;
          entries = entries.filter((x) => x.id !== e.id);
          keepPicked.delete(e.id);
          if (e.feature) showSnackbar(`Deleted map ${e.id}${pins.length ? ` and ${heldCount(pins)}` : ""}`, { label: "Undo", run: () => undoDelete(e, pins) });
          return before;
        },
        undo: (before) => void (entries = before),
        render: renderRegions,
        commit: () =>
          deps.gh().commit(`Delete map ${e.id}${pins.length ? ` and its ${heldCount(pins)}` : ""}`, async () => [
            { path: e.path, content: "", delete: true },
            ...pins.map((x) => ({ path: x.path, content: "", delete: true })),
          ]),
      });
    },
    usageWarning("region", [e.id], "Their embeds fall back to the plain globe. You can still go ahead."),
    ownPins(e.id).length,
    ownRoutes(e.id).length,
  );
}

/** The saved regions' features (for drawing their outlines elsewhere, e.g. behind the pins). */
export const regionFeatures = (): RegionFeature[] => entries.flatMap((e) => (e.feature ? [e.feature] : []));

/* ── Bulk actions: tick several region cards, then move, recolour or delete them together ── */

const sel = new Selection();
let bar: ReturnType<typeof selectionBar> | undefined;
const refreshSelection = (): void => {
  refreshBoxes($("#regions"), sel);
  bar?.update();
};
/** The ids of the region cards on screen, top to bottom (for "select all shown" and shift+click ranges). */
const domOrder = screenOrder(() => document, "#r-tree .rrow[data-region]:not(.broken)", "region");
const byIds = (ids: string[]): RegionEntry[] => entriesFor(ids, (id) => entries.find((x) => x.id === id));
const perCommit = (): number => regionsPerCommit(!!currentUser()?.owner);
const nameOf = (part: RegionEntry[]) => nameOfMany(part, "map", (e) => e.id);

function setSelecting(on: boolean): void {
  sel.setMode(on);
  const b = $("#r-select");
  b.setAttribute("aria-pressed", String(on));
  renderRegions();
}

const hex6 = (c: string) => (/^#[0-9a-f]{3}$/i.test(c) ? `#${[...c.slice(1)].map((x) => x + x).join("")}` : c).toLowerCase();
/** `f` saved now by the person (updatedBy, updated). `fillCreator`: the repository owner saving a region from before owners existed becomes its creator. */
const stampedBy = (f: RegionFeature, properties: RegionFeature["properties"], fillCreator: boolean): RegionFeature => {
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
function renameRegion(e: RegionEntry): void {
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
      entries = entries.map((x) => (x.id === e.id && x.feature ? { ...x, feature: withName(x.feature, name) } : x));
      return before;
    },
    undo: (before) => void (entries = before),
    render: renderRegions,
    commit: () =>
      deps.gh().commit(message, async () => [{ path: e.path, content: serialize(withName(JSON.parse((await deps.gh().readFile(e.path)).text) as RegionFeature, name)) }]),
  });
}

const bulkWhy = {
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

function bulkMove(ids: string[]): void {
  const cats = categories().categories;
  bulkMoveDialog({ title: "Move to folder", ids, noun: "map", where: "folder", field: "bulk-folder", none: "Uncategorized (no folder)", options: cats.map((k) => [k.id, pathName(categories(), k.id)]), perSave: 24, run: (folder) => void moveRegions(ids, folder || null) });
}

function bulkColour(ids: string[]): void {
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
  entries: { get: () => entries, set: (next: RegionEntry[]) => void (entries = next) },
  gh: () => deps.gh(),
  render: renderRegions,
};

const recolour = (ids: string[], color: string): Promise<void> =>
  saveInBatches<RegionFeature, RegionEntry>({ ...batches, all: byIds(ids), size: perCommit(), label: (part) => `Change colour of ${nameOf(part)} to ${color}`, change: (f) => withColour(f, color), verb: "change the colour of" });

function bulkDelete(ids: string[]): void {
  const held = ids.flatMap((id) => heldOf(id));
  bulkDeleteDialog({ ids, noun: "map", perSave: perCommit(), effect: `They fall back to the plain globe with a small “Map not found” note.${held.length ? ` The ${heldCount(held)} on them ${held.length === 1 ? "is" : "are"} deleted with them.` : ""}`, run: removeMany, extra: usageWarning("region", ids, "Their embeds fall back to the plain globe. You can still go ahead.") });
}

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

export function initRegions(d: RegionsDeps): void {
  deps = d;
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
  bar = selectionBar(
    sel,
    "map",
    [
      { text: "Move to folder…", action: "bulk-move", why: bulkWhy.move, run: bulkMove },
      { text: "Change colour…", action: "bulk-colour", why: bulkWhy.colour, run: bulkColour },
      { text: "Delete…", action: "bulk-delete", why: bulkWhy.delete, run: bulkDelete, danger: true },
    ],
    domOrder,
    refreshSelection,
    () => setSelecting(false),
  );
  document.body.append(bar.el);
  $("#r-select").addEventListener("click", () => setSelecting(!sel.on));
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && sel.on && !document.querySelector("dialog[open]") && !ev.defaultPrevented) setSelecting(false);
  });
  // A region row: while selecting, a click ticks it; otherwise it shows the region in the inspector (a second click closes it).
  $("#r-tree").addEventListener("click", (ev) => {
    const t = ev.target as HTMLElement;
    const c = t.closest<HTMLElement>(".rrow[data-region]");
    if (!c || t.closest("input, select, label, a, [popover]")) return;
    const id = c.dataset.region ?? "";
    if (sel.on) {
      if (c.classList.contains("broken")) return;
      sel.toggle(id);
      refreshSelection();
      return;
    }
    const on = picked?.kind === "region" && picked.id === id;
    pick(on ? null : { kind: "region", id }, !on);
  });
  $("#r-collapse").addEventListener("click", collapseAll);
  // Escape closes the inspector sheet (phones and tablets) when nothing else is open.
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape" || ev.defaultPrevented || sel.on || !picked || document.querySelector("dialog[open], [popover]:popover-open") || $("#tab-regions").hidden) return;
    if (window.matchMedia("(max-width: 860px)").matches) pick(null);
  });
  initSuggestions({ gh: d.gh, review: (s) => void reviewSuggestion(s).catch((e: Error) => alertBox("Couldn't open the suggestion", e.message)) });
  ui.search().addEventListener("input", renderRegions);
  ui.slot().addEventListener("change", renderRegions);
  ui.sort().addEventListener("change", renderRegions);
  ui.creator().addEventListener("change", renderRegions);
  $("#r-combine").addEventListener("click", openCombine);
  $("#r-new-category").addEventListener("click", () => newCategory());
  $("#r-trash").addEventListener("click", () => openTrash({ gh: d.gh(), act: d.act }));
  // Region rows can be dragged onto a folder (one listener for all rows: the list is rebuilt on every change).
  const list = $("#r-tree");
  list.addEventListener("dragstart", (ev) => {
    const card = (ev.target as HTMLElement).closest<HTMLElement>(".rrow[draggable='true']");
    if (!card || !card.dataset.region) return;
    dragging = { kind: "region", id: card.dataset.region };
    ev.dataTransfer?.setData("text/plain", `region:${card.dataset.region}`);
  });
  list.addEventListener("dragend", () => void (dragging = null));
  initCategories({ gh: d.gh, render: renderRegions, regionOwner: (id) => { const e = entries.find((x) => x.id === id); return e ? (e.feature ? ownerOf(e.feature) : OWNER_ID) : null; }, regionIds: () => new Set(entries.map((e) => e.id)) });
  for (const b of document.querySelectorAll<HTMLButtonElement>(".r-new")) b.addEventListener("click", () => newRegion($<HTMLSelectElement>("#r-new-slot").value));
}
