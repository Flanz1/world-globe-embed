/** The Maps tab's map card (the detail pane's body): its thumbnail, facts, buttons and More… menu. */
import { geometryBounds, polygonsOf, vertexCount } from "../shared/geo.ts";
import { paintSpec } from "../shared/raster.ts";
import { flatFit, migrateZoneColours, normalizePartLegend, pinsBounds, regionData, type RegionFeature } from "../shared/region.ts";
import { pinColor, type PinFeature } from "../shared/pins.ts";
import { linesOf, lineStyle, routeColor, type RouteFeature } from "../shared/routes.ts";
import { paintSpecOf, regionClashes } from "../shared/region-paint.ts";
import type { MapMeta } from "../shared/types.ts";
import { categories, moveRegions } from "./categories.ts";
import { h, swatch } from "./dom.ts";
import { datesBadge, eraLine } from "./region-eras.ts";
import { safeColor } from "./helpers.ts";
import { loadMapImage } from "./images.ts";
import { openHistory } from "./region-history.ts";
import { openEmbedDialog, openRegionPreview } from "./region-dialogs.ts";
import { notLiveBadge } from "./live.ts";
import { usageLine } from "./usage.ts";
import { openCountFor } from "./comments.ts";
import { OWNER_ID, can, canDelete, canEdit, canTransfer, currentUser, ownerOf } from "./session.ts";
import { pathName, placements } from "../shared/categories.ts";
import { moreMenu, type MoreItem } from "./more-menu.ts";
import { lookBadges, lookOf } from "./map-badges.ts";
import { recentSaves } from "./map-saves.ts";
import { deps, entries, healthNow } from "./regions-state.ts";
import type { RegionEntry } from "./regions-store.ts";
import { pinsOf, routesOf, showsText } from "./regions-rows.ts";
import { labelsText, setEditingBadge } from "./regions-render.ts";
import { edit, previewPins, regionDisplayName, regionTitle, suggest } from "./regions-open.ts";
import { changeId, del, duplicate, linkedNoRename, linkProblem, renamedNotes, transfer } from "./regions-actions.ts";
import { renameRegion } from "./regions-bulk.ts";

/** The timeline of the region's slot (its calendar writes the region's dates), when it has one. */
export const calOf = (e: RegionEntry) => (e.feature ? deps.slots().slots[e.feature.properties.slot]?.timeline : undefined);
const fmtDate = (s: string | undefined) => (s ? new Date(s).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");

/** The Updated fact: who saved it last and when ("" when unknown). */
export function metaText(e: RegionEntry): string {
  const p = e.feature?.properties;
  const date = e.commit?.date || p?.updated;
  const by = p?.updatedBy?.login ?? e.commit?.author;
  return [by, date ? fmtDate(date) : ""].filter(Boolean).join(" · ") || "Not known";
}

/** The creator's login; regions from before owners existed belong to the repository owner. */
export function creatorName(e: RegionEntry): string {
  const c = e.feature?.properties.createdBy;
  if (c?.login) return c.login;
  const me = currentUser();
  return me?.id === OWNER_ID ? me.login : "the owner";
}

/** Region outline and its own pins and routes over its slot's 1024 map, cropped to the region (a map with no parts: to its pins and routes) with a margin. */
function thumbnail(f: RegionFeature, map: MapMeta | undefined, pins: PinFeature[] = [], routes: RouteFeature[] = []): HTMLCanvasElement {
  const W = 336;
  const H = 192;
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

export function card(e: RegionEntry): HTMLElement {
  const slots = deps.slots().slots;
  const maps = deps.maps();
  if (!e.feature) {
    // A download that failed says nothing about the file, so there the way out is to load again, not to delete it.
    const way = e.unread
      ? h("button", { type: "button", className: "ghost", textContent: "Try again", dataset: { action: "reload" }, onclick: () => deps.reload() })
      : h("button", { type: "button", className: "ghost", textContent: "Delete", disabled: !canDelete(null), onclick: () => del(e) });
    return h(
      "div",
      { className: "rcard broken", dataset: { region: e.id } },
      h("div", {}, h("strong", { textContent: e.id }), " ", h("span", { className: "badge error", textContent: e.unread ? "Didn't load" : "Can't be read" })),
      h("p", { className: "error small", textContent: e.problem ?? "" }),
      h("div", { className: "actions" }, way),
    );
  }
  const f = e.feature;
  const p = f.properties;
  const slot = slots[p.slot];
  const map = maps.find((m) => m.id === (slot?.map ?? p.map));
  const differs = !!slot && slot.map !== p.map;
  const linked = p.linked ?? null;
  const { noEdit, noDelete } = regionWhy(e, f);
  const look = lookOf(e.id, healthNow, canEdit(f));
  const n = vertexCount(f.geometry);
  const fact = (k: string, ...v: (Node | string | null)[]) => [h("dt", { textContent: k }), h("dd", {}, ...v)];
  const slotName = slot?.title && slot.title !== p.slot ? `${slot.title} (${p.slot})` : p.slot;
  return h(
    "div",
    { className: "rcard", dataset: { region: e.id }, title: "" },
    thumbnail(f, map, pinsOf(e.id), routesOf(e.id)),
    h(
      "div",
      { className: "actions" },
      ...editButtons(e, f, noEdit, regionBtn),
      h("button", { type: "button", className: "ghost", textContent: "Embed code…", title: "Choose what to show and copy the embed code", dataset: { action: "embed" }, onclick: () => openEmbedDialog({ region: { id: e.id, name: regionTitle(e), label: p.label, hasLegend: !!p.legend?.length, hasParts: polygonsOf(f.geometry).length > 0 }, slot: p.slot, slotTitle: slot?.title ?? map?.name ?? p.slot }) }),
      regionBtn("Preview", () => slot && openRegionPreview(regionData(f), slot, slot.title ?? map?.name ?? p.slot, ...previewPins(e.id, p))),
      regionMore(e, f, map, noEdit, noDelete),
    ),
    h(
      "div",
      { className: "rinfo" },
      h("div", { className: "rname-line" }, swatch(safeColor(p.color)), h("strong", { className: "rname", textContent: regionTitle(e), title: e.id }), notLiveBadge("region", e.id), ...lookBadges(look, healthNow.get(e.id))),
      linked
        ? h(
            "div",
            { className: "small rlinked" },
            h("span", { className: "badge", textContent: "linked", title: "A linked combined map: it's made of these maps as they are now. Editing it edits them; editing them changes it." }),
            ` ${linked.join(", ")}`,
            e.linkMissing?.length ? h("span", { className: "badge warn", textContent: `missing: ${e.linkMissing.join(", ")}` }) : null,
          )
        : null,
      eraLine(e, entries, calOf(e)),
      (() => {
        const b = h("div", { className: "small rediting", dataset: { editingFor: e.id }, role: "status" });
        setEditingBadge(b, e.id);
        return b;
      })(),
      h(
        "dl",
        { className: "r-facts" },
        ...fact("Folder", categorySelect(e) ?? h("span", { className: "muted", textContent: "No folders yet" })),
        ...fact("Shows", showsText(e)),
        ...fact("Slot", slotName, !slot ? h("span", { className: "badge error", textContent: "slot missing" }) : null, differs ? h("span", { className: "badge warn", textContent: "drawn on a different base map", title: `Drawn on base map "${p.map}"; the slot now shows "${slot!.map}".` }) : null),
        ...fact("Id", h("code", { className: "r-id", textContent: e.id })),
        ...fact("Created", h("span", { className: "rcreator", textContent: creatorName(e), title: "Created by" }), p.created ? ` · ${fmtDate(p.created)}` : ""),
        ...fact("Updated", h("span", { dataset: { regionMeta: e.id }, textContent: metaText(e) })),
      ),
      labelsText(p) ? h("div", { className: "muted small rlabels", title: "Part labels", textContent: labelsText(p) }) : null,
      n || p.legend?.length || datesBadge(e, calOf(e)) || e.problem
        ? h(
            "div",
            { className: "muted small" },
            [n ? `${n} ${n === 1 ? "vertex" : "vertices"}` : "", p.legend?.length ? `${p.legend.length + 1} colours` : ""].filter(Boolean).join(" · "),
            datesBadge(e, calOf(e)),
            e.problem ? h("span", { className: "badge error", textContent: "invalid shape", title: e.problem }) : null,
          )
        : null,
      usageLine("region", e.id),
      renamedNotes.has(e.id) ? h("div", { className: "small warn", role: "status", ariaLive: "polite", dataset: { renamed: e.id }, textContent: renamedNotes.get(e.id) }) : null,
      !canEdit(f) || !openCountFor(e.id) || linked ? null : h("button", { type: "button", className: "text small r-comments", textContent: `${openCountFor(e.id)} comment${openCountFor(e.id) > 1 ? "s" : ""}`, title: "Open the editor on the comments", dataset: { action: "comments", region: e.id }, onclick: () => edit(e, true) }),
    ),
    linked ? null : recentSaves(deps.gh(), e.path, e.sha, () => openHistory({ gh: deps.gh(), id: e.id, path: e.path, feature: f, map, maps, noRestore: noEdit, act: deps.act, mapName: (id) => regionDisplayName(id) ?? undefined })),
  );
}

type Btn = (text: string, onclick: () => void, cls?: string, why?: string) => HTMLButtonElement;

/** Edit (or Suggest changes, for people who may not edit it): on the region's card and in its folder's list. */
function editButtons(e: RegionEntry, f: RegionFeature, noEdit: string, btn: Btn): (HTMLElement | null)[] {
  const linked = !!f.properties.linked;
  return [
    canEdit(f) || !can("regions") || linked ? editBtn(btn("Edit map", () => edit(e), "tonal", noEdit)) : null,
    !canEdit(f) && !linked && can("regions") ? btn("Suggest changes", () => suggest(e), "tonal", "") : null,
  ];
}

/** Edit keeps its old data-action ("edit") under its new label. */
const editBtn = (b: HTMLButtonElement): HTMLButtonElement => ((b.dataset.action = "edit"), b);

/** Why someone may not edit / delete this region ("" when they may). */
export function regionWhy(e: RegionEntry, f: RegionFeature): { noEdit: string; noDelete: string } {
  const someoneElse = ownerOf(f) !== currentUser()?.id;
  const linkBlock = f.properties.linked ? linkProblem(e) : "";
  return {
    noEdit: linkBlock ? linkBlock : canEdit(f) ? "" : someoneElse ? `${creatorName(e)} created this map, and you can't edit other people's maps.` : "You don't have permission to edit maps.",
    noDelete: canDelete(f) ? "" : someoneElse ? `${creatorName(e)} created this map, and you can't delete other people's maps.` : "You don't have permission to delete maps.",
  };
}

/** The region's More… menu (the same on its card and in its folder's list). */
export function regionMore(e: RegionEntry, f: RegionFeature, map: MapMeta | undefined, noEdit: string, noDelete: string): HTMLElement {
  const linked = f.properties.linked ?? null;
  const noCreate = can("regions") ? "" : "You don't have permission to create maps.";
  return moreMenu(`More actions for ${e.id}`, [
    // Editors who can edit it themselves can still send a suggestion for somebody else to accept (same name as everywhere).
    canEdit(f) && can("regions") && !linked ? item("Suggest changes", () => suggest(e), "", "Draw changes and send them for somebody else to accept or decline") : null,
    item("Rename…", () => renameRegion(e), canEdit(f) ? "" : noEdit, "Change the name shown for this map. The id and embed links stay the same"),
    item("Change id…", () => changeId(e), linkedNoRename(e, f), "Change the id that embed links use"),
    item("Duplicate", () => duplicate(e), noCreate),
    item("History", () => openHistory({ gh: deps.gh(), id: e.id, path: e.path, feature: f, map, maps: deps.maps(), noRestore: noEdit, act: deps.act, mapName: (id) => regionDisplayName(id) ?? undefined }), linked ? "A linked map has no history of its own: open the maps it combines." : ""),
    canTransfer() ? item("Transfer", () => transfer(e, f), "") : null,
    item("Delete", () => del(e), noDelete, "Shortcut: the Delete key", true),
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
  return h("span", { className: "rcat" }, sel);
}
