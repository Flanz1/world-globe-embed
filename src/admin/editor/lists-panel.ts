/** The inspector's Pins and Routes tabs: this map's own pins and routes listed (search, Select to tick several, Move to another map…, Delete…), with their badges and empty states. */
import { h } from "../dom.ts";
import { legendDialog } from "../legend-names.ts";
import { Selection, bulkDeleteDialog, bulkMoveDialog } from "../bulk.ts";
import { deletePins, movePinsToRegion, ownPins, pinsWhy } from "../pins.ts";
import { deleteRoutes, moveRoutesToRegion, ownRoutes, routesWhy } from "../routes.ts";
import { pinIcon, inkFor } from "../../shared/pin-icons.ts";
import { kindInfo, pinColor, type PinFeature } from "../../shared/pins.ts";
import { linesOf, routeColor, routeKindInfo, type RouteFeature } from "../../shared/routes.ts";
import { REGION_ID, pinsBounds } from "../../shared/region.ts";
import { lineSample } from "../../shared/route-draw.ts";
import type { EditorCtx } from "./ctx.ts";

export interface ListsPanel {
  pinsBox: HTMLFieldSetElement;
  routesBox: HTMLFieldSetElement;
  ownPinsNow: () => PinFeature[];
  ownRoutesNow: () => RouteFeature[];
  renderPinsList: () => void;
  renderRoutesList: () => void;
  /** The Legend names button follows whether this map has words of its own. */
  syncLegendBtn: () => void;
}

export function createListsPanel(c: EditorCtx): ListsPanel {
  const { slotName, live, review, neighbours, hist, doc, cam, nearest, btn, setProp, setMsg, changed } = c;
  // This map's own words for its pin legend (`pinLegend`): part of the map, so they save with Save and undo like its other settings.
  const legendBtn = h("button", { type: "button", className: "text tiny lg-open", dataset: { action: "legend-names" } });
  legendBtn.addEventListener("click", () =>
    legendDialog(hist.state.props.pinLegend, "For this map's pins, on its embed and on the embeds that show it as a layer. Saved with the map (Save).", (legend) => {
      setProp("pinLegend", legend, "Legend names");
      changed();
    }),
  );
  function syncLegendBtn(): void {
    const set = !!hist.state.props.pinLegend;
    legendBtn.textContent = set ? "Legend names ✓" : "Legend names…";
    legendBtn.title = "Change what this map's pin legend calls the panel and each kind of pin";
    legendBtn.ariaLabel = set ? "Legend names, custom names set" : "Legend names";
    // Editing several regions together: each keeps its own words.
    legendBtn.hidden = !!live;
  }
  syncLegendBtn();
  /* The Pins section: this map's own pins (hidden while it has none). Clicking one opens it in the Pin tool; Select ticks several to move or delete. */
  const pinsSearch = h("input", { type: "search", placeholder: "Name or kind", autocomplete: "off", ariaLabel: "Search this map's pins", name: "ed-pins-search" });
  const pinsSelectBtn = btn("Select", "Tick pins to move or delete several at once", () => setPinsSelecting(!pinSel.on), "pins-select");
  pinsSelectBtn.setAttribute("aria-pressed", "false");
  const pinsCount = h("span", { className: "small", role: "status", ariaLive: "polite" });
  const pinsMoveBtn = btn("Move to another map…", "", () => movePinsDialog(), "pins-move");
  const pinsDeleteBtn = h("button", { type: "button", className: "ghost danger", textContent: "Delete…", dataset: { act: "pins-delete" }, onclick: () => deletePinsDialog() });
  const pinsBulk = h("div", { className: "ed-pins-bulk", hidden: true }, pinsCount, h("div", { className: "row" }, pinsMoveBtn, pinsDeleteBtn));
  const pinsRows = h("div", { className: "ed-pins-list", dataset: { role: "own-pins" } });
  const pinsIntro = h("p", { className: "muted small", textContent: "The pins that belong to this map: its embed shows them. Place more with the Pin tool. Pins save on their own, not with Save." });
  const pinsTools = h("div", { className: "row ed-pins-tools" }, pinsSearch, pinsSelectBtn, legendBtn);
  /** No pins yet: what the tab is for and how to add the first one. */
  const pinsEmpty = h(
    "div",
    { className: "empty ed-empty-tab", hidden: true, dataset: { empty: "pins" } },
    h("p", { textContent: "No pins on this map yet. Pick the Pin tool (I) and click the map to place one; pins save on their own, as soon as you place them." }),
    h("button", { type: "button", className: "tonal", textContent: "Place a pin", dataset: { act: "pins-first" }, onclick: () => void c.pinTool.toggle(true) }),
  );
  const pinsBox = h("fieldset", { className: "ed-pins" }, h("legend", { textContent: "Pins on this map" }), pinsEmpty, pinsIntro, pinsTools, pinsBulk, pinsRows);
  /* The Routes section: this map's own routes (hidden while it has none). Clicking one opens it in the Route tool; Select ticks several to move or delete. */
  const routesSearch = h("input", { type: "search", placeholder: "Name or kind", autocomplete: "off", ariaLabel: "Search this map's routes", name: "ed-routes-search" });
  const routesSelectBtn = btn("Select", "Tick routes to move or delete several at once", () => setRoutesSelecting(!routeSel.on), "routes-select");
  routesSelectBtn.setAttribute("aria-pressed", "false");
  const routesCount = h("span", { className: "small", role: "status", ariaLive: "polite" });
  const routesMoveBtn = btn("Move to another map…", "", () => moveRoutesDialog(), "routes-move");
  const routesDeleteBtn = h("button", { type: "button", className: "ghost danger", textContent: "Delete…", dataset: { act: "routes-delete" }, onclick: () => deleteRoutesDialog() });
  const routesBulk = h("div", { className: "ed-pins-bulk", hidden: true }, routesCount, h("div", { className: "row" }, routesMoveBtn, routesDeleteBtn));
  const routesRows = h("div", { className: "ed-pins-list", dataset: { role: "own-routes" } });
  const routesIntro = h("p", { className: "muted small", textContent: "The routes that belong to this map: its embed shows them. Draw more with the Route tool. Routes save on their own, not with Save." });
  const routesTools = h("div", { className: "row ed-pins-tools" }, routesSearch, routesSelectBtn);
  const routesEmpty = h(
    "div",
    { className: "empty ed-empty-tab", hidden: true, dataset: { empty: "routes" } },
    h("p", { textContent: "No routes on this map yet. Pick the Route tool (R), click the map to add points and double-click (or Enter) to finish; routes save on their own." }),
    h("button", { type: "button", className: "tonal", textContent: "Draw a route", dataset: { act: "routes-first" }, onclick: () => void c.routeTool.toggle(true) }),
  );
  const routesBox = h("fieldset", { className: "ed-pins ed-routes" }, h("legend", { textContent: "Routes on this map" }), routesEmpty, routesIntro, routesTools, routesBulk, routesRows);

  /** Centres the map on a pin and opens it in the Pin tool. */
  async function showPin(f: PinFeature): Promise<void> {
    const [lon, lat] = f.geometry.coordinates;
    cam.view.cx = nearest(lon, cam.view.cx);
    cam.view.cy = lat;
    cam.touched = true;
    c.draw();
    await c.pinTool.edit(f);
  }
  /** Centres the map on a route and opens it in the Route tool. */
  async function showRoute(f: RouteFeature): Promise<void> {
    const pts = linesOf(f.geometry).flat();
    if (pts.length) {
      const [w, s_, e, n] = pinsBounds(pts);
      cam.view.cx = nearest((w + e) / 2, cam.view.cx);
      cam.view.cy = (s_ + n) / 2;
      cam.touched = true;
      c.draw();
    }
    await c.routeTool.edit(f);
  }
  /** The maps the ticked pins can move to: the slot's other regions (editing several: those in the view too). */
  function moveTargets(): [string, string][] {
    const seen = new Set<string>();
    return [...(live ? live.map((x) => x.feature) : []), ...neighbours]
      .filter((f) => f.properties.slot === slotName && REGION_ID.test(f.id) && f.id !== (review ? "current" : "") && (live || f.id !== doc.id) && !seen.has(f.id) && (seen.add(f.id), true))
      .map((f): [string, string] => [f.id, f.properties.name?.trim() ? `${f.properties.name.trim()} (${f.id})` : f.id])
      .sort((a, b) => a[1].localeCompare(b[1]));
  }

  /* ── The Pins section: this map's own pins ── */
  const pinSel = new Selection();
  /** This map's own pins (editing several regions: all of theirs), by name. */
  const ownPinsNow = (): PinFeature[] =>
    [...doc.ownSet]
      .flatMap((rid) => ownPins(rid).map((e) => e.feature))
      .filter((f) => f.properties.slot === slotName)
      .sort((a, b) => a.properties.name.localeCompare(b.properties.name) || a.id.localeCompare(b.id));
  function renderPinsList(): void {
    const all = ownPinsNow();
    pinSel.keepOnly(new Set(all.map((f) => f.id)));
    if (!all.length && pinSel.on) setPinsSelecting(false, false);
    const q = pinsSearch.value.trim().toLowerCase();
    const rows = all.filter((f) => !q || f.properties.name.toLowerCase().includes(q) || f.id.includes(q) || kindInfo(f.properties.kind).label.toLowerCase().includes(q));
    pinsRows.replaceChildren(
      ...rows.map((f) => {
        const p = f.properties;
        const sw = h("span", { className: "pn-sw" }, pinIcon(p.kind, 12));
        sw.style.background = pinColor(p);
        sw.style.color = inkFor(pinColor(p));
        const row = h(
          "button",
          { type: "button", className: "pn-row", dataset: { ownPin: f.id }, title: pinSel.on ? "Tick or untick this pin" : "Show this pin on the map and open its form" },
          sw,
          h("span", { className: "pn-name", textContent: p.name }),
          h("span", { className: "muted small", textContent: kindInfo(p.kind).label }),
        );
        row.addEventListener("click", () => {
          if (!pinSel.on) return void showPin(f);
          pinSel.toggle(f.id);
          renderPinsList();
        });
        if (!pinSel.on) return row;
        const box = h("input", { type: "checkbox", className: "bulk-box", checked: pinSel.has(f.id), ariaLabel: `Select ${p.name}`, dataset: { action: "select", id: f.id } });
        box.addEventListener("change", () => {
          pinSel.toggle(f.id, box.checked);
          renderPinsList();
        });
        return h("div", { className: `pn-item${pinSel.has(f.id) ? " selected" : ""}`, dataset: { pin: f.id } }, h("label", { className: "pn-sel", title: `Select ${p.name}` }, box), row);
      }),
      rows.length ? "" : h("p", { className: "muted small", textContent: "No pin matches." }),
    );
    const ids = [...pinSel.ids];
    pinsBulk.hidden = !pinSel.on;
    pinsCount.textContent = ids.length ? `${ids.length} selected` : "Tick pins to act on them";
    const none = "Select at least one pin first.";
    const moveWhy = ids.length ? pinsWhy.move(ids) : none;
    const delWhy = ids.length ? pinsWhy.delete(ids) : none;
    pinsMoveBtn.disabled = !!moveWhy;
    pinsMoveBtn.title = moveWhy || "Move the ticked pins to another map of this slot";
    pinsDeleteBtn.disabled = !!delWhy;
    pinsDeleteBtn.title = delWhy || "Delete the ticked pins";
    c.side.badge("pins", all.length ? String(all.length) : "");
    // Always there; with no pins it says how to add the first one.
    pinsEmpty.hidden = !!all.length;
    for (const el of [pinsIntro, pinsTools, pinsRows]) el.hidden = !all.length;
  }
  function setPinsSelecting(on: boolean, render = true): void {
    pinSel.setMode(on);
    pinsSelectBtn.setAttribute("aria-pressed", String(on));
    pinsSelectBtn.textContent = on ? "Done" : "Select";
    pinsSelectBtn.title = on ? "Stop selecting" : "Tick pins to move or delete several at once";
    if (render) renderPinsList();
  }
  function movePinsDialog(): void {
    const ids = [...pinSel.ids];
    if (!ids.length || pinsWhy.move(ids)) return;
    const options = moveTargets();
    if (!options.length) return setMsg("This slot has no other map to move the pins to.", "error");
    bulkMoveDialog({ title: "Move to another map", ids, noun: "pin", where: "map", field: "bulk-region", options, perSave: 16, run: (rid) => void (rid && movePinsToRegion(ids, rid).then(() => setPinsSelecting(false))) });
  }
  function deletePinsDialog(): void {
    const ids = [...pinSel.ids];
    if (!ids.length || pinsWhy.delete(ids)) return;
    bulkDeleteDialog({ ids, noun: "pin", perSave: 16, effect: "They disappear once the site has rebuilt.", run: (x) => void deletePins(x).then(() => setPinsSelecting(false)) });
  }
  pinsSearch.addEventListener("input", () => renderPinsList());

  /* ── The Routes section: this map's own routes ── */
  const routeSel = new Selection();
  const ownRoutesNow = (): RouteFeature[] =>
    [...doc.ownSet]
      .flatMap((rid) => ownRoutes(rid).map((e) => e.feature))
      .filter((f) => f.properties.slot === slotName)
      .sort((a, b) => a.properties.name.localeCompare(b.properties.name) || a.id.localeCompare(b.id));
  function renderRoutesList(): void {
    const all = ownRoutesNow();
    routeSel.keepOnly(new Set(all.map((f) => f.id)));
    if (!all.length && routeSel.on) setRoutesSelecting(false, false);
    const q = routesSearch.value.trim().toLowerCase();
    const rows = all.filter((f) => !q || f.properties.name.toLowerCase().includes(q) || f.id.includes(q) || f.properties.kind.includes(q) || routeKindInfo(f.properties.kind).label.toLowerCase().includes(q));
    routesRows.replaceChildren(
      ...rows.map((f) => {
        const p = f.properties;
        const row = h(
          "button",
          { type: "button", className: "pn-row rt-row", dataset: { ownRoute: f.id }, title: routeSel.on ? "Tick or untick this route" : "Show this route on the map and open its form" },
          h("span", { className: "rt-sw" }, lineSample(p.kind, routeColor(p))),
          h("span", { className: "pn-name", textContent: p.name }),
          h("span", { className: "muted small", textContent: routeKindInfo(p.kind).label }),
        );
        row.addEventListener("click", () => {
          if (!routeSel.on) return void showRoute(f);
          routeSel.toggle(f.id);
          renderRoutesList();
        });
        if (!routeSel.on) return row;
        const box = h("input", { type: "checkbox", className: "bulk-box", checked: routeSel.has(f.id), ariaLabel: `Select ${p.name}`, dataset: { action: "select", id: f.id } });
        box.addEventListener("change", () => {
          routeSel.toggle(f.id, box.checked);
          renderRoutesList();
        });
        return h("div", { className: `pn-item${routeSel.has(f.id) ? " selected" : ""}`, dataset: { route: f.id } }, h("label", { className: "pn-sel", title: `Select ${p.name}` }, box), row);
      }),
      rows.length ? "" : h("p", { className: "muted small", textContent: "No route matches." }),
    );
    const ids = [...routeSel.ids];
    routesBulk.hidden = !routeSel.on;
    routesCount.textContent = ids.length ? `${ids.length} selected` : "Tick routes to act on them";
    const none = "Select at least one route first.";
    const moveWhy = ids.length ? routesWhy.move(ids) : none;
    const delWhy = ids.length ? routesWhy.delete(ids) : none;
    routesMoveBtn.disabled = !!moveWhy;
    routesMoveBtn.title = moveWhy || "Move the ticked routes to another map of this slot";
    routesDeleteBtn.disabled = !!delWhy;
    routesDeleteBtn.title = delWhy || "Delete the ticked routes";
    c.side.badge("routes", all.length ? String(all.length) : "");
    routesEmpty.hidden = !!all.length;
    for (const el of [routesIntro, routesTools, routesRows]) el.hidden = !all.length;
  }
  function setRoutesSelecting(on: boolean, render = true): void {
    routeSel.setMode(on);
    routesSelectBtn.setAttribute("aria-pressed", String(on));
    routesSelectBtn.textContent = on ? "Done" : "Select";
    routesSelectBtn.title = on ? "Stop selecting" : "Tick routes to move or delete several at once";
    if (render) renderRoutesList();
  }
  function moveRoutesDialog(): void {
    const ids = [...routeSel.ids];
    if (!ids.length || routesWhy.move(ids)) return;
    const options = moveTargets();
    if (!options.length) return setMsg("This slot has no other map to move the routes to.", "error");
    bulkMoveDialog({ title: "Move to another map", ids, noun: "route", where: "map", field: "bulk-region", options, perSave: 16, run: (rid) => void (rid && moveRoutesToRegion(ids, rid).then(() => setRoutesSelecting(false))) });
  }
  function deleteRoutesDialog(): void {
    const ids = [...routeSel.ids];
    if (!ids.length || routesWhy.delete(ids)) return;
    bulkDeleteDialog({ ids, noun: "route", perSave: 16, effect: "They disappear once the site has rebuilt.", run: (x) => void deleteRoutes(x).then(() => setRoutesSelecting(false)) });
  }
  routesSearch.addEventListener("input", () => renderRoutesList());
  return { pinsBox, routesBox, ownPinsNow, ownRoutesNow, renderPinsList, renderRoutesList, syncLegendBtn };
}
