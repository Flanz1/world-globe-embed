/**
 * The region editor: a flat equirectangular canvas for drawing and editing, with the real globe
 * (the preview page) beside it, updated live by postMessage.
 *
 * Coordinates are [lon, lat] in the map image's frame; see model.ts. Every edit goes through the
 * History command stack (undo/redo), and a drag is one step. Saving is one commit of
 * content/regions/<id>.json, refused if the file changed on GitHub since it was opened.
 */
import {
  MAX_VERTICES,
  WARN_VERTICES,
  closeOverPole,
  douglasPeucker,
  geometryBounds,
  openRing,
  polygonsOf,
  round,
  wrapLon,
  simplifyRing,
  unwrapRing,
  type Position,
} from "../../shared/geo.ts";
import { validRadius } from "../../shared/measure.ts";
import {
  LEGEND_LABEL_MAX,
  LEGEND_MAX,
  LEGEND_TITLE_MAX,
  OWN_COLOUR,
  REGION_ID,
  flatFit,
  flatMinK,
  pinsBounds,
  DEFAULT_COLOUR_NAME,
  normalizePartLabels,
  normalizePartLegend,
  normalizePartLabelHidden,
  normalizePartLocked,
  PART_LABEL_MAX,
  PROVINCE_BORDER_MAX,
  NAME_MAX,
  randomId,
  slugify,
  uniqueId,
  type RegionData,
  type RegionFeature,
} from "../../shared/region.ts";
import { clampPadding } from "../../shared/params.ts";
import { TEXTURE_WIDTHS, type MapMeta, type SlotsFile, type TextureWidth } from "../../shared/types.ts";
import { deviceLimit, nextTier } from "../../shared/tiers.ts";
import { h, switchRow } from "../dom.ts";
import { showHelp as showShortcutHelp } from "./shortcuts.ts";
import { icon, iconify, withIcon, type IconName } from "./icons.ts";
import { SHEET_QUERY, sidePanel } from "./sheet.ts";
import { type GitHub } from "../github.ts";
import { loadMapImage } from "../images.ts";
import { SITE } from "../dom.ts";
import { createOverlayFilter, type OverlayCategory, type OverlayMeta } from "./overlay-filter.ts";
import { flatTiles } from "../../shared/flat-tiles.ts";
import { TILE_LEVELS, levelFor, type TileLevel } from "../../shared/tiles.ts";
import { alertBox, confirmBox, openEmbedDialog, openRegionPreview } from "../region-dialogs.ts";
import { openHistory } from "../region-history.ts";
import { NO_FILE, enterEditor, focusMapRow, type EditorAddress } from "../editor-route.ts";
import { routeHash } from "../router.ts";
import { topBar } from "./topbar.ts";
import { hintBar } from "./hint.ts";
import { createPalette } from "./palette.ts";
import { type ToolFacts } from "./tool-groups.ts";
import { shield, viewSwitches, zoomControls } from "./map-controls.ts";
import { regionPath } from "../regions-store.ts";
import { createDocState, ownIds } from "./doc-state.ts";
import { createSave } from "./save.ts";
import { createLiveSave } from "./live-save.ts";
import { createViewState } from "./view-state.ts";
import { createToolState, type DrawTarget, type Tool } from "./tool-state.ts";
import { createGestureState } from "./gesture-state.ts";
import { COAST_PREF, KEEP_OPEN_PREF, SNAP_PREF, createSnapPrefs } from "./snap-prefs.ts";
import { CLOSE_R, createRender } from "./render.ts";
import { account, currentUser } from "../session.ts";
import { editingNote, startPresence } from "./presence.ts";
import { extendPart, type MergeResult } from "./merge.ts";
import { LINKED_MAX } from "../../shared/combine.ts";
import { MAX_LIVE, applyLinkedNames, liveState, ownEntry, previewLegend, revertLinkedNames, splitLive, type LiveSource } from "./live.ts";
import {
  History,
  addPart,
  cutParts,
  splitParts,
  stateOf,
  countVertices,
  deleteParts,
  deleteVertices,
  fullyChosenRings,
  insertVertex,
  partAt,
  partsAt,
  planMove,
  pointSegmentDistance,
  remapContested,
  reorderPart,
  cloneState,
  layerTarget,
  ringRefs,
  setLabelHidden,
  setLocked,
  setOccupied,
  isOccupied,
  OCCUPIED,
  ringProblem,
  trimStrokeOvershoot,
  simplifyParts,
  smoothParts,
  toGeometry,
  toStyledGeometry,
  translate,
  vkey,
  type CutResult,
  type EditorState,
  type Parts,
  type VRef,
} from "./model.ts";
import { groupRegionIds, regionGroups, type LayerGroup } from "../../shared/groups.ts";
import { legendDialog } from "../legend-names.ts";
import { type PinFeature, type LegendsByMap } from "../../shared/pins.ts";
import { onPinsChange, pinEntries } from "../pins.ts";
import { createPinsLayer } from "./pins-layer.ts";
import { createPinTool } from "./pin-tool.ts";
import { createRouteTool } from "./route-tool.ts";
import { onRoutesChange, routeEntries } from "../routes.ts";
import { linesOf, type RouteFeature } from "../../shared/routes.ts";
import { createCommentTool } from "./comments.ts";
import { createPreviewSync } from "./preview-sync.ts";
import { createListsPanel } from "./lists-panel.ts";
import { createCombineTool } from "./combine-tool.ts";
import { createGroupsPanel } from "./groups-panel.ts";
import { editorTestHook } from "./test-hook.ts";
import { keepPinsSent, regionPinShow } from "../preview-pins.ts";
import { clearDraft, draftKey, loadDraft, saveDraft, type Draft } from "./draft.ts";
import { Coast, loadCoast, thinTrace } from "./coast.ts";
import { fillArea, type Barrier } from "./fill.ts";
import { borderLoop, carryLines, posKey, findSnap, followBorders, lineCarry, type LineCarry, insertOnEdges, partRings, sharedEdges, snapRing, traceBetween, vertexIndex, withGlued, type Snap, type SnapRing } from "./snap.ts";
import { eraPanel } from "./era.ts";
import { snapToNeighbours, spotView, type SpotFocus } from "./spot.ts";
import { createSpotBar } from "./spot-ui.ts";
import { tryStorage } from "../../shared/storage.ts";

export interface EditorOptions {
  gh: GitHub;
  maps: MapMeta[];
  slots: SlotsFile;
  /** Region to edit (or the copy to start from when duplicating). */
  feature?: RegionFeature;
  /** Slot for a new region. */
  slot?: string;
  /** Blob SHA of the file when it was opened; null for a new region. */
  sha: string | null;
  isNew: boolean;
  /** Other regions (the ones on the same slot are drawn as grey outlines and are snap targets). */
  neighbours: RegionFeature[];
  /** For the "Other regions" panel: creator, category and dates of the regions in `neighbours`. Without it the panel just lists ids. */
  neighbourMeta?: { meta: Map<string, OverlayMeta>; categories: OverlayCategory[]; meId: number | undefined };
  takenIds: Set<string>;
  /** Open with the Comment tool on (the Regions tab's "N comments" link). */
  openComments?: boolean;
  /** Open centred on a gap or sliver the Health tab found, with a marker and Snap to neighbour (spot.ts). Not with `live`. */
  spot?: SpotFocus;
  afterCommit: (sha: string) => Promise<void>;
  /**
   * Suggested changes. "propose": the person can't edit this region, so Save sends their version to the people who can
   * (the region itself isn't written). "review": `feature` is someone's suggestion; the current region is drawn as an
   * outline for comparison, and Save is the reviewer's accept (an ordinary save of the region).
   */
  suggest?:
    | { kind: "propose"; send: (feature: RegionFeature, note: string) => Promise<void>; note?: string }
    | {
        kind: "review";
        by: string;
        note: string;
        /** Something to know before accepting (e.g. the region changed since it was sent). */
        warning?: string;
        /** The region as it is on the branch now. */
        current: RegionFeature;
        commitMessage: string;
        /** Called after the region was saved. */
        accepted: () => Promise<void>;
        /** Asks for a reason and declines; true when it was declined. */
        decline: () => Promise<boolean>;
      };
  /**
   * Edit several saved regions together (live.ts): every region's parts load into this editor, and
   * saving writes each changed region back to its own file, in one commit. `feature` is the first one.
   */
  live?: {
    /** The regions in the view, first one first; `current` = unsaved changes to start from (else as saved). */
    sources: { id: string; feature: RegionFeature; sha: string; current?: EditorState }[];
    /** Regions that may be added to the view: on this slot and editable by the user (the ones in the view too). */
    pool: () => { id: string; feature: RegionFeature; sha: string }[];
    /** The other regions (outlines and snap targets) when `ids` are the ones being edited. */
    neighboursFor: (ids: Set<string>) => RegionFeature[];
    /** Where the map was looking (kept when regions are added or taken out). */
    view?: { cx: number; cy: number; k: number };
    /**
     * A linked combined region made of these regions (shared/combine.ts resolveLinked): saving also writes
     * its file (its link list and a snapshot). `sha` null: it's new, created by the first save.
     */
    link?: { id: string; sha: string | null; feature: RegionFeature };
  };
}


const HIT = 8;
/** A freehand stroke smaller than this on screen (px) is a slip, not an outline. */
const MIN_STROKE = 12;
const EDGE_HIT = 6;
const SNAP_PX = 10;
/** Gaps up to this many screen pixels between an Extend shape and its part are filled. */
const EXTEND_GAP_PX = 12;

/** How long after the last change the local draft is written (a closed tab flushes it at once). */
const DRAFT_DELAY_MS = 800;
/** One step of the zoom buttons (and the + / − keys). */
const ZOOM_STEP = 1.25;


export function openEditor(o: EditorOptions): void {
  const slotName = o.feature?.properties.slot ?? o.slot!;
  const slot = o.slots.slots[slotName];
  if (!slot) return alertBox("Slot missing", `The slot "${slotName}" doesn't exist any more, so this map can't be edited.`);
  const map = o.maps.find((m) => m.id === slot.map);
  const aspect = map?.aspect ?? 2;
  const ky = 2 / aspect;
  const pad = clampPadding(slot.north ?? 0, slot.south ?? 0);
  const frame = { north: pad.north, south: pad.south, shift: slot.shift ?? 0 };
  const review = o.suggest?.kind === "review" ? o.suggest : null;
  const propose = o.suggest?.kind === "propose" ? o.suggest : null;
  const neighbours = [...o.neighbours.filter((n) => n.properties.slot === slotName), ...(review ? [{ ...review.current, id: "current" }] : [])];
  // Other regions are hidden until switched on in the "Other regions" panel (top right of the map).
  /** The part the map selection is on: the selected part, else the one part the selected vertices belong to. */
  function layerBarPart(): number {
    if (tsel.selPart >= 0 && tsel.selPart < parts().length) return tsel.selPart;
    const ps = new Set([...tsel.selection.values()].map((v) => v.p));
    return ps.size === 1 ? [...ps][0] : -1;
  }
  function layerBarMove(dir: 1 | -1): void {
    const p = layerBarPart();
    if (p >= 0) moveLayer(p, dir);
  }
  /** Other maps opens below the view switches, and below the Layer order bar (and what sits above it at the map's top left), never over them. */
  function placeOverlayPanel(): void {
    const pn = overlays.panel;
    if (pn.hidden) return;
    const sw = viewSw.el;
    let top = Math.round(sw.offsetTop + sw.offsetHeight + 8);
    if (!layerBar.el.hidden) {
      const tl = layerBar.el.parentElement as HTMLElement;
      top = Math.max(top, Math.round(tl.offsetTop + layerBar.el.offsetTop + layerBar.el.offsetHeight + 8));
    }
    pn.style.top = `${top}px`;
    pn.style.maxHeight = `min(70vh, 520px, calc(100% - ${top + 40}px))`;
  }
  function syncLayerBar(): void {
    const p = layerBarPart();
    // Shown while Other regions is open too (that panel moves down below it): the part rows have no Forward/Back of their own.
    const show = p >= 0;
    layerBar.el.hidden = !show;
    placeOverlayPanel();
    if (!show) return;
    const n = parts().length;
    layerBar.label.textContent = `Part ${p + 1} of ${n}`;
    layerBar.fwd.disabled = p >= n - 1;
    layerBar.back.disabled = p <= 0;
  }
  /** A spot from the Health tab: the other regions it involves are drawn (and are snap targets) from the start. */
  const spot = o.spot && !o.live ? o.spot : null;
  const spotNb = new Set(spot ? neighbours.flatMap((n, i) => (spot.regions.includes(n.id as string) ? [i] : [])) : []);
  const spotBar = spot ? createSpotBar(spot, { snap: () => snapToSpot(), onHide: () => draw() }) : null;
  spotBar?.setSnap(spotNb.size ? "" : "The other map isn't on this slot, so there is nothing to snap to.");

  /** Editing several regions together: each one as saved, and its file's blob SHA (to notice changes on GitHub). */
  const live = o.live?.sources.length ? o.live.sources.map((x) => ({ id: x.id, sha: x.sha, feature: x.feature })) : null;
  const link = o.live?.link ? { ...o.live.link } : null;
  const liveMax = link ? LINKED_MAX : MAX_LIVE;
  const liveSources: LiveSource[] = live ? live.map((x) => ({ id: x.id, state: stateOf(x.feature), name: x.feature.properties.name })) : [];
  const legendCap = live ? 1000 : LEGEND_MAX;
  /** Vertex limit for the editor's parts: per region, so editing together the save checks each region instead. */
  const vertexCap = live ? MAX_VERTICES * live.length : MAX_VERTICES;
  /** A linked region has legend names of its own (shared/combine.ts LinkedNames): they never change the linked regions. */
  /** A linked region's own settings on top of the live state: its names, and the regions shown under it (the first region's own `under` isn't it). */
  const withNames = (s: EditorState): EditorState => {
    // Unlinked: each region's underlays stay its own (the Legend tab doesn't show them), so the first one's aren't drawn under all.
    if (!link) {
      if (!s.props.layerGroups) return s;
      const next = { ...s, props: { ...s.props } };
      delete next.props.layerGroups;
      return next;
    }
    const next = cloneState(applyLinkedNames(s, liveSources, link.feature.properties.linkedNames));
    const groups = regionGroups(link.feature.properties, regionName);
    if (groups.length) next.props.layerGroups = structuredClone(groups);
    else delete next.props.layerGroups;
    delete next.props.underClip;
    delete next.props.ownToggle;
    delete next.props.layerLabel;
    delete next.props.layerFill;
    return next;
  };
  /** The state as it splits back into the regions: a linked region's own names stay out of them. */
  const splitNow = () => splitLive(link ? revertLinkedNames(hist.state, liveSources) : hist.state, liveSources);
  /** What a region is called, for the names of groups made from an older flat list. */
  const regionName = (rid: string): string =>
    (neighbours.find((n) => n.id === rid) ?? live?.find((x) => x.id === rid)?.feature)?.properties.name?.trim() || rid;
  const hist = new History(live ? withNames(liveState(o.live!.sources.map((x, i) => (x.current ? { id: x.id, state: x.current, name: x.feature.properties.name } : liveSources[i])))) : stateOf(o.feature, undefined, { region: regionName }));
  /** A new region's id comes from its name (slugified, made free); with no name, this random one. It is final once saved. */
  const autoId = o.feature ? "" : randomId("region", o.takenIds);
  const idFor = (name: string): string => (slugify(name) ? uniqueId(name, o.takenIds) : autoId);
  /** Which map is open and what was last saved (doc-state.ts): the save modules share it. */
  const doc = createDocState({
    id: o.feature?.id ?? idFor(hist.state.props.name ?? ""),
    sha: o.sha,
    isNew: o.isNew,
    feature: o.feature,
    saved: () => JSON.stringify(live ? withNames(liveState(liveSources)) : hist.state),
    newOwner: live ? live[0].id : "",
  });
  const dirty = () => JSON.stringify(hist.state) !== doc.saved;
  /** Which maps' pins are this map's own (drawn at full strength, listed in the Pins section): a new region has none until it's saved. */
  const syncOwn = (redraw = true): void => {
    doc.ownSet = new Set(ownIds(doc, live));
    if (redraw) pinsLayer.refresh();
  };
  // Made after `doc`: the layer reads which pins are this map's own as it is made (none yet: syncOwn below).
  // The slot's pins, painted on the canvas under the region's handles (positions come from the view helpers below).
  const pinPos = { sx: (lon: number) => lon * 0, sy: (lat: number) => lat * 0 };
  const pinsLayer = createPinsLayer({
    pins: () => pinEntries().flatMap((e) => (e.feature && e.feature.properties.slot === slotName ? [e.feature] : [])),
    sx: (lon) => pinPos.sx(lon),
    sy: (lat) => pinPos.sy(lat),
    changed: () => draw(),
    own: (p) => !!p.properties.region && doc.ownSet.has(p.properties.region),
  });
  // The layer switches of the Other regions panel (the Comment tool adds its own below).
  const layerRows = h("div", { className: "ed-ov-extra" }, pinsLayer.row);
  const overlays = createOverlayFilter({
    extra: layerRows,
    items: neighbours.map((n, index) => ({
      categoryId: null,
      id: n.id as string,
      labels: n.properties.name ?? "",
      creator: n.properties.createdBy?.login ?? "the owner",
      creatorId: n.properties.createdBy?.id ?? 0,
      updated: n.properties.updated ?? "",
      created: n.properties.created ?? "",
      ...o.neighbourMeta?.meta.get(n.id as string),
      index,
    })),
    categories: o.neighbourMeta?.categories ?? [],
    meId: o.neighbourMeta?.meId,
    pinned: review || spotNb.size ? new Set([...(review ? [neighbours.length - 1] : []), ...spotNb]) : undefined,
    onChange: () => {
      prefs.ringCache.version = -1;
      draw();
    },
  });
  // Not drawn yet: the canvas comes below (the layer is refreshed once the editor is up).
  syncOwn(false);

  /* ── Crash recovery: a local copy of unsaved work (draft.ts) ── */
  /**
   * The draft's key, from what is open now: a new map's changes from `new:<slot>` to `region:<id>` once it's saved. A
   * suggestion (sent or reviewed) has a key of its own, so declining or sending one never touches the region's own draft.
   */
  const draftName = (): string => {
    const what = live ? `live:${live.map((x) => x.id).sort().join(",")}${link ? `|link:${link.id}` : ""}` : doc.isNew ? `new:${slotName}` : `region:${doc.id}`;
    const ns = review ? `review:${review.by}|` : propose ? "propose|" : "";
    return draftKey(o.gh.branch, account().login, ns + what);
  };
  const draftBar = h("div", { className: "ed-draft", hidden: true, role: "status", dataset: { draft: "bar" } });
  const draftShas = (): Draft["shas"] => (live ? { ...Object.fromEntries(live.map((x) => [x.id, x.sha])), ...(link ? { [`link:${link.id}`]: link.sha } : {}) } : doc.isNew ? {} : { [doc.id]: doc.sha });
  async function draftWrite(): Promise<void> {
    doc.draftTimer = 0;
    if (doc.draftHold) return;
    if (!dirty() || (doc.isNew && !hist.state.parts.length)) return clearDraft(draftName());
    await saveDraft(draftName(), { v: 1, at: Date.now(), shas: draftShas(), state: hist.state, ...(doc.isNew ? { id: doc.id } : {}) });
  }
  /** Writes the draft soon after a change, or removes it when nothing is unsaved. */
  function draftSync(now = false): void {
    if (doc.draftHold) return;
    window.clearTimeout(doc.draftTimer);
    if (now) void draftWrite();
    else doc.draftTimer = window.setTimeout(() => void draftWrite(), DRAFT_DELAY_MS);
  }
  const draftFlush = () => {
    if (doc.draftTimer) draftSync(true);
  };
  const onHide = () => {
    if (document.visibilityState === "hidden") draftFlush();
  };
  document.addEventListener("visibilitychange", onHide);
  window.addEventListener("pagehide", draftFlush);
  async function draftOffer(): Promise<void> {
    const d = await loadDraft(draftName());
    if (!dlg.isConnected) return; // closed while the draft was read
    if (!d) {
      doc.draftHold = false;
      return draftSync();
    }
    const now = draftShas();
    const stale = Object.keys(now).some((k) => k in d.shas && d.shas[k] !== now[k]);
    const done = (restore: boolean) => {
      doc.draftHold = false;
      draftBar.hidden = true;
      if (restore) {
        hist.apply("Restore unsaved work", d.state as EditorState);
        if (doc.isNew && d.id && REGION_ID.test(d.id)) {
          doc.id = d.id;
          renderId();
        }
        changed();
        setMsg("Restored your unsaved work. Undo (Ctrl+Z) goes back to the saved version.", "ok");
      } else {
        void clearDraft(draftName()).then(() => draftSync());
        return;
      }
      draftSync(true);
    };
    draftBar.replaceChildren(
      h("span", { textContent: `Unsaved work from ${new Date(d.at).toLocaleString()} was kept after the editor closed.${stale ? " The map changed on GitHub since then; restoring replaces those changes when you save (undo brings them back)." : ""}` }),
      h("span", { className: "row" },
        h("button", { type: "button", textContent: "Restore", dataset: { draft: "restore" }, onclick: () => done(true) }),
        h("button", { type: "button", className: "ghost", textContent: "Discard", dataset: { draft: "discard" }, onclick: () => done(false) }),
      ),
    );
    draftBar.hidden = false;
  }

  /* ── DOM ── */
  const canvas = h("canvas", { className: "ed-canvas", tabIndex: 0, ariaLabel: "Flat map: draw and edit the map here" });
  const mainCtx = canvas.getContext("2d")!;
  /** The hint bar at the bottom centre of the map (hint.ts): the tool, the next step and its keys. */
  const hint = hintBar();
  /** What the palette needs to dim tools, updated in updateStatus. */
  const toolFacts: ToolFacts = { parts: 0, selected: false, picked: 0, saved: true };
  /** The Saved / Unsaved changes check waits for edits to pause (chipSoon). */
  let chipTimer = 0;
  const msg = h("p", { className: "ed-msg", role: "status", ariaLive: "polite" });
  /** "Ann has this region open too": filled by the presence beat. */
  const editingBanner = h("p", { className: "ed-editing", role: "status", ariaLive: "polite", hidden: true });
  const frameEl = h("iframe", { className: "ed-globe", title: "Globe preview of the map" });
  const ctxMenu = h("div", { className: "ed-menu", hidden: true, role: "menu" });
  const tip = h("div", { className: "ed-tip", hidden: true });

  const toolBtn = (t: Tool, text: string, key: string, more = "") =>
    h("button", { type: "button", className: "ghost tool", textContent: text, title: `${text} (${key})${more}`, dataset: { tool: t }, onclick: () => setTool(t) });
  const btn = (text: string, title: string, onclick: () => void, data = "") =>
    h("button", { type: "button", className: "ghost", textContent: text, title, onclick, dataset: data ? { act: data } : {} });
  /** Top right of the map while a part is selected (or its vertices): send it forward or backward. */
  const layerBar = (() => {
    const label = h("span", { className: "ed-layer-name" });
    const fwd = btn("Forward", "Bring the selected part forward: on top of the next part it overlaps (])", () => layerBarMove(1), "layer-forward");
    const back = btn("Back", "Send the selected part backward: under the next part it overlaps ([)", () => layerBarMove(-1), "layer-backward");
    const el = h("div", { className: "ed-layer-bar", hidden: true, role: "toolbar", ariaLabel: "Layer order" }, label, back, fwd);
    for (const t of ["pointerdown", "mousedown", "wheel"] as const) el.addEventListener(t, (e) => e.stopPropagation());
    return { el, label, fwd, back };
  })();
  const undoBtn = iconify(btn("Undo", "Undo (Ctrl+Z)", () => undo(), "undo"), "undo", false);
  const histTitles = (): void => {
    undoBtn.title = hist.canUndo ? "Undo (Ctrl+Z)" : "Nothing to undo";
    redoBtn.title = hist.canRedo ? "Redo (Ctrl+Shift+Z or Ctrl+Y)" : "Nothing to redo";
  };
  const redoBtn = iconify(btn("Redo", "Redo (Ctrl+Shift+Z or Ctrl+Y)", () => redo(), "redo"), "redo", false);
  const gridBtn = iconify(btn("Grid", "Show the globe's 15° grid (G)", () => toggleGrid(), "grid"), "grid", true);
  const snapBtn = iconify(btn(
    "Snap",
    "Snap to the vertices and lines of other parts and maps while drawing and dragging, so borders are shared exactly (S). Hold Ctrl to place a point freely.",
    () => toggleSnap(),
    "snap",
  ), "snap", true);
  const keepOpenBtn = h("input", { type: "checkbox", title: "Don't close the shape when you lift the pen. Tap the first point or press Enter to close. (K)", dataset: { act: "keep-open" }, onchange: () => toggleKeepOpen() });
  /** Top left of the map while Freehand is active: its option, so the toolbar row never changes. */
  const optBar = h("div", { className: "ed-opt-bar", hidden: true, role: "toolbar", ariaLabel: "Freehand option" }, switchRow("Open line", keepOpenBtn, { word: true }));
  const coastBtn = iconify(btn(
    "Coast",
    "Also snap to the base map's coastline (shown in amber) where no part or map is in reach, and follow it between two clicks (O). Rivers, lakes and marshes count as land.",
    () => toggleCoast(),
    "coast",
  ), "coast", true);
  coastBtn.hidden = true;
  const simplifyBtn = iconify(btn("Simplify…", "Fewer vertices, same shape", () => toggleSimplify(), "simplify"), "simplify", false);
  const smoothBtn = iconify(btn("Smooth", "Round the corners (one Chaikin pass; doubles the vertices)", () => smooth(), "smooth"), "smooth", false);

  const nameIn = h("input", { type: "text", maxLength: NAME_MAX, autocomplete: "off", value: hist.state.props.name ?? "", name: "name", placeholder: "e.g. Kingdom of Aerthos" });
  const idLine = h("p", { className: "muted small ed-id", dataset: { role: "region-id" } });
  const renderId = (): void => {
    idLine.textContent = `Id: ${doc.id} · ${doc.isNew ? "set when you save, then permanent" : "permanent, used in embed addresses"}`;
  };
  renderId();
  const colorIn = h("input", { type: "color", value: hist.state.props.color, name: "color", ariaLabel: "Colour of the Default colour folder" });
  const colorLabelIn = h("input", {
    type: "text",
    maxLength: LEGEND_LABEL_MAX,
    placeholder: DEFAULT_COLOUR_NAME,
    value: hist.state.props.colorLabel,
    name: "color-label",
    ariaLabel: "Label for the default colour",
    title: "Rename this colour; once it has a label the embed's legend lists it",
  });
  const opacityIn = h("input", { type: "range", min: "0", max: "1", step: "0.05", value: String(hist.state.props.fillOpacity), name: "opacity" });
  const opacityOut = h("output", {});
  const labelIn = h("input", { type: "checkbox", checked: hist.state.props.label, name: "label" });
  const borderIn = h("input", { type: "checkbox", checked: hist.state.props.nationalBorders === true, name: "national-borders" });
  /* Layer groups: hand-picked sets of other regions of the slot drawn below this one, each one legend section with one switch. */
  const lgList = h("div", { className: "ed-groups-list", dataset: { groups: "region" } });
  /** A "+ Group" button in a Legend section's header: opens the section and adds a group. */
  const groupNewBtn = (what: string, title: string, act: string, add: () => void, sec: () => LegendSection) => {
    const b = btn("+ Group", title, () => (sec().open(), add()), act);
    b.classList.add("tiny");
    b.setAttribute("aria-label", `New ${what} group`);
    return b;
  };
  const underClipIn = h("input", { type: "checkbox", checked: true, name: "under-clip" });
  const ownToggleIn = h("input", { type: "checkbox", name: "own-toggle" });
  const layerLabelIn = h("input", { type: "text", maxLength: LEGEND_LABEL_MAX, placeholder: "This map", name: "layer-label", ariaLabel: "Name of this map's own toggle" });
  /** The map's own fill while a layer is on (RegionProperties.layerFill): a slider, or Automatic when not set. */
  const layerFillIn = h("input", { type: "range", min: "0", max: "1", step: "0.05", value: "0", name: "layer-fill", id: "layer-fill" });
  const layerFillOut = h("output", { ariaLive: "polite" });
  const layerFillAuto = btn(
    "Automatic",
    "Go back to automatic",
    () => {
      const props = { ...hist.state.props };
      delete props.layerFill;
      // A step of its own (no merge key): Undo right after a drag returns to the dragged value.
      hist.apply("Fill under layers", { ...hist.state, props });
      changed();
    },
    "layer-fill-auto",
  );
  const layerFillBox = h(
    "div",
    { className: "ed-layer-fill" },
    h("div", { className: "ed-under-fill" }, h("label", { className: "small" }, "This map's fill while a layer is on", layerFillIn, layerFillOut), layerFillAuto),
    h("p", { className: "muted small", textContent: "Automatic: hidden under a layer that has parts, kept under a layer that only has pins or routes, and kept when groups are not clipped to this map." }),
  );
  /** The Legend tab's sections fold; each remembers being open or closed while the editor is open. */
  const legendOpen = new Map<string, boolean>();
  type LegendSection = { el: HTMLElement; title: HTMLElement; count: HTMLElement; body: HTMLElement; open: () => void; sync: () => void };
  function legendSection(key: string, title: string, add: HTMLButtonElement | null, body: (Node | null)[], openAtFirst: () => boolean): LegendSection {
    const bodyId = `ed-lsec-${key}`;
    const count = h("span", { className: "ed-lsec-count" });
    const name = h("span", { className: "ed-lsec-title", textContent: title });
    const fold = h("button", { type: "button", className: "ed-lsec-fold", dataset: { act: `lsec-${key}` } }, h("span", { className: "rfolder-arrow", ariaHidden: "true", textContent: "▾" }), name, count);
    fold.setAttribute("aria-controls", bodyId);
    const bodyEl = h("div", { className: "ed-lsec-body", id: bodyId }, ...body);
    const el = h("section", { className: "ed-lsec ed-lgroups", dataset: { lsec: key } }, h("div", { className: "ed-lsec-head" }, fold, add), bodyEl);
    const set = (open: boolean): void => {
      legendOpen.set(key, open);
      bodyEl.hidden = !open;
      el.classList.toggle("closed", !open);
      fold.setAttribute("aria-expanded", String(open));
    };
    fold.addEventListener("click", () => set(bodyEl.hidden === true));
    return { el, title: name, count, body: bodyEl, open: () => set(true), sync: () => set(legendOpen.get(key) ?? openAtFirst()) };
  }
  const underSec: LegendSection = legendSection(
    "region",
    "Map groups",
    groupNewBtn("region", "Make a group of maps (a religion map, culture…) that readers switch on and off together", "group-new", () => addGroup(), () => underSec),
    [
      h("p", { className: "muted small", textContent: "Other maps drawn under this one; each group is one legend switch." }),
      lgList,
      switchRow("Clip groups to this map", underClipIn, { help: "Only what lies inside its outline shows." }),
      layerFillBox,
    ],
    () => true,
  );
  const underBox = underSec.el;
  const ownSec: LegendSection = legendSection(
    "own",
    "This map's own switch",
    null,
    [
      switchRow("Readers can switch this map off too", ownToggleIn, { help: "Off: the map is always shown." }),
      h("label", {}, "Name of this map's own switch", layerLabelIn),
    ],
    () => hist.state.props.ownToggle === true,
  );
  const ownBox = ownSec.el;
  ownBox.classList.add("ed-own");
  for (const x of [underSec, ownSec]) x.sync();
  const descIn = h("textarea", { maxLength: 500, rows: 3, value: hist.state.props.description, name: "description", placeholder: "Plain text" });
  const labelRow = switchRow("Part labels", labelIn);
  labelRow.title = "Show the parts' labels in the embed";
  const appearBox = h(
    "div",
    { className: "ed-appear", role: "group", ariaLabel: "Appearance" },
    h("h4", { className: "ed-sub", textContent: "Appearance", ariaHidden: "true" }),
    h(
      "div",
      { className: "sw-list" },
      h("label", { className: "sw-row ed-fill", title: "How strongly the parts are filled" }, h("span", { className: "sw-text" }, "Fill"), opacityIn, opacityOut),
      labelRow,
      switchRow("National borders", borderIn, { help: "Dark line where colours meet" }),
    ),
  );
  // Dates (./era.ts): when the region exists, and "Add this map at another date…".
  const eraUi = eraPanel(hist.state.props, {
    id: () => doc.id,
    calendar: slot.timeline,
    onDates: (d) => {
      hist.apply("Dates", { ...hist.state, props: { ...hist.state.props, from: d.from, to: d.to } }, "prop:dates");
      changed("panel");
    },
    newEra: () => void newEra(),
    why: () => (doc.isNew ? "Save the map first." : live || link ? "Not while editing several maps together." : propose || review ? "Not in a suggestion." : ""),
  });
  const stats = h("p", { className: "muted small ed-stats" });
  const keyTitleIn = h("input", { type: "text", maxLength: LEGEND_TITLE_MAX, placeholder: "Legend", value: hist.state.props.legendTitle, name: "legend-title" });
  /** One collapsible folder per colour (the region's own colour first), each holding its parts' rows. */
  const folders = h("div", { className: "ed-folders" });
  const foldAllBtn = h("button", {
    type: "button",
    className: "ghost tiny ed-fold-all",
    textContent: "Collapse all",
    title: "Fold every colour's parts away",
    dataset: { act: "fold-all" },
  });
  const addKeyBtn = btn("+ Colour", "Add a colour (a new folder) for parts", () => addLegendEntry(), "key-add");
  addKeyBtn.classList.add("tiny");
  /** A "?" button that shows or hides a short explanation (the panel `box`) in place. */
  const helpBtn = (label: string, box: HTMLElement): HTMLButtonElement => {
    const b = h("button", { type: "button", className: "ghost tiny ed-help-btn", textContent: "?", title: label, ariaLabel: label, ariaExpanded: "false", dataset: { act: "help-toggle" } });
    b.setAttribute("aria-controls", box.id);
    b.addEventListener("click", () => {
      box.hidden = !box.hidden;
      b.setAttribute("aria-expanded", String(!box.hidden));
    });
    return b;
  };
  /* The Parts tab: a toolbar that stays at the top (counts, Collapse all, + Colour, ?), the colour folders, and docked
     at the bottom the selected part's actions and a footer line (statistics, the overlaps chip). */
  const partsSum = h("span", { className: "ed-parts-sum" });
  const partsHelp = h("p", {
    className: "muted small ed-help-pop",
    id: "ed-parts-help",
    hidden: true,
    textContent: "Each colour is a folder of parts; a labelled colour is listed in the embed's legend. Select a part to get its actions at the bottom. More in Help → How it works.",
  });
  const partsHead = h(
    "div",
    { className: "ed-parts-head" },
    h("div", { className: "ed-parts-bar", role: "group", ariaLabel: "Colours and parts" }, partsSum, foldAllBtn, addKeyBtn, helpBtn("How colours and parts work", partsHelp)),
    partsHelp,
  );
  const clashList = h("ul", { className: "ed-clashes small", ariaLive: "polite" });
  const overlapsBox = h(
    "div",
    { className: "ed-overlaps", id: "ed-overlaps", hidden: true, role: "region", ariaLabel: "Overlaps" },
    h("p", { className: "muted small", textContent: "Overlaps of different colours are striped (contested). Help → How it works explains more." }),
    clashList,
  );
  /** The overlaps chip: only while there are overlaps; it opens the list above it. */
  const clashChip = h("button", { type: "button", className: "ghost tiny ed-clash-chip", hidden: true, ariaExpanded: "false", dataset: { act: "clash-open" } });
  clashChip.setAttribute("aria-controls", overlapsBox.id);
  clashChip.addEventListener("click", () => {
    overlapsBox.hidden = !overlapsBox.hidden;
    clashChip.setAttribute("aria-expanded", String(!overlapsBox.hidden));
  });
  /* The dock: the selected part's colour (and region), Centre, Contested, Lock, Delete and its label switch, always in one place. */
  const dockPart = (): number => (tsel.selPart >= 0 && tsel.selPart < parts().length ? tsel.selPart : -1);
  const onDock = (fn: (p: number) => void) => () => {
    const p = dockPart();
    if (p >= 0) fn(p);
  };
  const dockBtn = (text: string, ic: IconName, act: string, fn: (p: number) => void, extra = ""): HTMLButtonElement => {
    const b = h("button", { type: "button", className: `ghost tiny ed-dock-btn${extra}`, dataset: { act }, onclick: onDock(fn) });
    b.append(icon(ic), h("span", { className: "ed-lbl", textContent: text }));
    return b;
  };
  const dockBadge = h("i", { className: "ed-swatch ed-badge", ariaHidden: "true" });
  const dockTitle = h("span", { className: "ed-dock-title", id: "ed-dock-title" });
  /** Says which part the dock now acts on, once per change of part (not on every keystroke in its label). */
  const dockLive = h("span", { className: "visually-hidden", ariaLive: "polite" });
  const dockColour = h("select", { name: "part-colour", title: "Move this part to another colour", dataset: { part: "" } });
  dockColour.addEventListener("change", onDock((p) => setPartStyle(p, Number(dockColour.value))));
  // Editing together: which region the part belongs to (and is saved to). Changing it moves the part.
  const dockOwner = live ? h("select", { name: "part-owner", title: "The map this part belongs to; pick another to move the part there", dataset: { partOwner: "" } }, ...live.map((x) => h("option", { value: x.id, textContent: x.id }))) : null;
  dockOwner?.addEventListener("change", onDock((p) => setPartOwner(p, dockOwner.value)));
  const dockCentre = dockBtn("Centre", "centre", "part-centre", (p) => centrePart(p));
  const dockOcc = dockBtn("Contested", "contested", "part-occupied", (p) => togglePartOccupied(p));
  const dockLock = dockBtn("Lock", "lock", "part-lock", (p) => togglePartLock(p), " ed-lock");
  const dockDel = dockBtn("Delete", "trash", "part-delete", (p) => void askDeletePart(p), " danger");
  const dockLabelIn = h("input", { type: "checkbox", dataset: { act: "part-label" }, onchange: onDock((p) => togglePartLabel(p)) });
  const dock = h(
    "div",
    { className: "ed-dock", hidden: true, role: "group" },
    h("div", { className: "ed-dock-line" }, dockBadge, dockTitle, dockColour, dockOwner),
    h("div", { className: "ed-dock-acts" }, dockCentre, dockOcc, dockLock, dockDel),
    switchRow("Label shown in embed", dockLabelIn, { className: "ed-switch-line" }),
    dockLive,
  );
  dock.setAttribute("aria-labelledby", dockTitle.id);
  const partsFoot = h("div", { className: "ed-parts-foot" }, dock, overlapsBox, h("div", { className: "ed-foot-line" }, stats, clashChip));
  const saveBtn = h("button", { type: "button", textContent: review ? "Accept suggestion" : propose ? "Send suggestion" : "Save", className: "ed-save" });
  const dropDraftAndClose = (): void => {
    doc.draftHold = true;
    window.clearTimeout(doc.draftTimer);
    void clearDraft(draftName());
    close();
  };
  // One decline at a time, and not while the suggestion is being accepted; a failure is said, not lost.
  const decline = (): void => {
    if (!review || doc.saving) return;
    doc.saving = true;
    saveBtn.disabled = true;
    if (declineBtn) declineBtn.disabled = true;
    review
      .decline()
      .then(
        (ok) => ok && dropDraftAndClose(),
        (e: Error) => setMsg(e.message, "error"),
      )
      .finally(() => {
        doc.saving = false;
        saveBtn.disabled = false;
        if (declineBtn) declineBtn.disabled = false;
      });
  };
  const declineBtn = review ? h("button", { type: "button", className: "ghost danger", textContent: "Decline", dataset: { act: "decline-suggestion" }, onclick: decline }) : null;

  const simpRange = h("input", { type: "range", min: "0", max: "100", value: "30", ariaLabel: "Simplify tolerance" });
  const simpInfo = h("span", { className: "small" });
  const simpPanel = h(
    "div",
    { className: "ed-simplify", hidden: true },
    h("label", {}, "Tolerance", simpRange),
    simpInfo,
    h("div", { className: "row" }, btn("Apply", "Apply the simplification (one undo step)", () => applySimplify(), "simplify-apply"), btn("Cancel", "", () => toggleSimplify(false))),
  );

  /* The Combine parts mode (combine-tool.ts). */
  const combineTool = createCombineTool({
    canvas,
    hist,
    ky,
    vertexCap,
    btn,
    dlg: () => dlg,
    view: () => cam.view,
    parts: () => parts(),
    drawing: () => gest.drawing,
    tool: () => tsel.tool,
    setTool,
    selPart: () => tsel.selPart,
    setSelPart: (p) => (tsel.selPart = p),
    pickedNow: () => pickedNow(),
    setPicked: (p) => (tsel.picked = p),
    selection: () => tsel.selection,
    sx: (lon) => sx(lon),
    sy: (lat) => sy(lat),
    partLabel: (p) => partLabel(p),
    tryMerge,
    toggleSimplify,
    selectPart,
    setMsg,
    // Made by the renderer further down: called only once the editor is up.
    draw: () => draw(),
    changed,
  });
  const combPanel = combineTool.panel;

  /* The Pins and Routes tabs (lists-panel.ts). */
  // This map's own words for its pin legend (`pinLegend`): part of the map, so they save with Save and undo like its other settings.
  const legendBtn = h("button", { type: "button", className: "text tiny lg-open", dataset: { action: "legend-names" } });
  legendBtn.addEventListener("click", () =>
    legendDialog(hist.state.props.pinLegend, "For this map's pins, on its embed and on the embeds that show it as a layer. Saved with the map (Save).", (legend) => {
      setProp("pinLegend", legend, "Legend names");
      changed();
    }),
  );
  const syncLegendBtn = (): void => {
    const set = !!hist.state.props.pinLegend;
    legendBtn.textContent = set ? "Legend names ✓" : "Legend names…";
    legendBtn.title = "Change what this map's pin legend calls the panel and each kind of pin";
    legendBtn.ariaLabel = set ? "Legend names, custom names set" : "Legend names";
    // Editing several regions together: each keeps its own words.
    legendBtn.hidden = !!live;
  };
  syncLegendBtn();
  const lists = createListsPanel({
    slotName,
    btn,
    legendBtn,
    ownSet: () => doc.ownSet,
    moveTargets,
    showPin,
    showRoute,
    setMsg,
    side: () => side,
    pinTool: () => pinTool,
    routeTool: () => routeTool,
  });
  const { pinsBox, routesBox } = lists;

  /* The inspector: tabbed sections (Map, Parts, Pins, Routes, Legend), docked beside the map (wide) or a bottom sheet (phones, tablets). */
  const side = sidePanel({
    frame: frameEl,
    banners: [draftBar, editingBanner, msg],
    sections: [
      {
        id: "region",
        title: "Map",
        icon: "region",
        children: [
          // A plain form: Name, Id, Description, then Appearance as one grouped block (label left, control right).
          h("label", {}, "Name", nameIn),
          idLine,
          // The title bar's subtitle says the same on wide screens; this line stands in for it where that hides.
          h("p", { className: "muted small ed-slot-line", textContent: `Slot: ${slotName} · base map: ${slot.map}` }),
          h("label", {}, "Description", descIn),
          eraUi.el,
          appearBox,
          // Editing together there is no one map to embed, so no Embed code button.
          live ? null : h("div", { className: "row ed-embed-row" }, btn("Embed code…", "The code to put this map on a page", () => embed(), "inspector-embed")),
        ],
      },
      {
        id: "parts",
        title: "Parts",
        icon: "parts",
        head: partsHead,
        foot: partsFoot,
        children: [h("fieldset", { className: "ed-colours" }, h("legend", { textContent: "Colours and parts" }), folders)],
      },
      { id: "pins", title: "Pins", icon: "pin", children: [pinsBox] },
      { id: "routes", title: "Routes", icon: "route", children: [routesBox] },
      // Everything that changes the embed's legend. ("Layers" keeps one meaning in the editor: the stacking order of parts.)
      { id: "legend", title: "Legend", icon: "legend", children: [h("label", {}, "Legend title", keyTitleIn), underBox, ownBox] },
    ],
    centre: () => sendPreview(true),
    start: o.isNew ? "region" : "parts",
    // Folding the inspector (or crossing into the bottom sheet) changes the map's size: re-measure it.
    onLayout: () => {
      measure();
      draw();
    },
  });
  /** The Pin, Comment and Route tools' view.pan: moves the map by (dx, dy) screen pixels. */
  const panBy = (dx: number, dy: number): void => {
    cam.view.cx -= dx / cam.view.k;
    cam.view.cy = Math.max(-90, Math.min(90, cam.view.cy + dy / (cam.view.k * ky)));
    cam.touched = true;
    draw();
  };
  /** Where a new pin or route goes: the open map (editing several: the region new parts go to), once it has been saved. */
  const toolHome = (noun: "pin" | "route"): { id: string; name: string } | { why: string } =>
    live
      ? { id: doc.newOwner, name: regionName(doc.newOwner) }
      : doc.isNew
        ? { why: `Save the map first: a ${noun} belongs to a saved map, and this one gets its id when you save it (it can be saved with just a name).` }
        : { id: doc.id, name: hist.state.props.name?.trim() || doc.id };
  // The Pin tool: place, edit and move pins on this map (they save on their own, apart from the region).
  const pinTool = createPinTool({
    canvas,
    pins: pinsLayer,
    slot: slotName,
    calendar: slot.timeline,
    mapId: map?.id ?? "",
    home: () => toolHome("pin"),
    refuse: (why) => setMsg(why, "error"),
    onSaved: () => renderPinsList(),
    local: (e) => local(e),
    lonLat: (x, y) => [wx(x), wy(y)],
    toScreen: (lon, lat) => [sx(lon), sy(lat)],
    size: () => size(),
    offsets: () => offsets(),
    view: {
      get: () => cam.view,
      zoom: (f, x, y) => zoomAt(f, x, y),
      pan: panBy,
    },
    beforeOn: async () => (!commentTool.active() || (await commentTool.toggle(false))) && (!routeTool.active() || (await routeTool.toggle(false))),
    onToggle: (on) => {
      if (on) {
        gest.drawing = null;
        closeCombine(true);
      }
      canvas.style.cursor = on ? "crosshair" : tsel.tool === "select" ? "default" : "crosshair";
      changed();
    },
  });
  // The Comment tool: leave a comment at a spot on this region (kept by the admin API, apart from the region file).
  const commentTool = createCommentTool({
    canvas,
    region: o.isNew || o.live ? null : (o.feature?.id ?? null),
    why: o.live ? "Comments belong to one map: open it on its own to comment." : "Save the map first, then comment on it.",
    local: (e) => local(e),
    lonLat: (x, y) => [wx(x), wy(y)],
    toScreen: (lon, lat) => [sx(lon), sy(lat)],
    size: () => size(),
    offsets: () => offsets(),
    view: {
      zoom: (f, x, y) => zoomAt(f, x, y),
      pan: panBy,
    },
    beforeOn: async () => (!pinTool.active() || (await pinTool.toggle(false))) && (!routeTool.active() || (await routeTool.toggle(false))),
    onToggle: (on) => {
      if (on) {
        gest.drawing = null;
        closeCombine(true);
      }
      canvas.style.cursor = on ? "crosshair" : tsel.tool === "select" ? "default" : "crosshair";
      changed();
    },
  });
  layerRows.append(commentTool.row);
  // The Route tool: draw and edit this map's routes (they save on their own, apart from the region, like pins).
  const routeTool = createRouteTool({
    canvas,
    slot: slotName,
    calendar: slot.timeline,
    mapId: map?.id ?? "",
    frame,
    radius: validRadius(slot.radius) ? slot.radius! : 0,
    routes: () => routeEntries().flatMap((e) => (e.feature && e.feature.properties.slot === slotName ? [e.feature] : [])),
    own: (r) => doc.ownSet.has(r.properties.region),
    // Other maps' routes go with their pins: the "Show other pins" switch.
    others: () => pinsLayer.on(),
    pins: () => pinEntries().flatMap((e) => (e.feature && e.feature.properties.slot === slotName && (pinsLayer.on() || pinsLayer.isOwn(e.feature)) ? [e.feature] : [])),
    home: () => toolHome("route"),
    refuse: (why) => setMsg(why, "error"),
    onSaved: () => renderRoutesList(),
    local: (e) => local(e),
    lonLat: (x, y) => [wx(x), wy(y)],
    sx: (lon) => sx(lon),
    sy: (lat) => sy(lat),
    centreLon: () => wx(size().vw / 2),
    zoom: () => cam.view.k,
    size: () => size(),
    view: {
      zoom: (f, x, y) => zoomAt(f, x, y),
      pan: panBy,
    },
    beforeOn: async () => (!pinTool.active() || (await pinTool.toggle(false))) && (!commentTool.active() || (await commentTool.toggle(false))),
    onToggle: (on) => {
      if (on) {
        gest.drawing = null;
        closeCombine(true);
      }
      canvas.style.cursor = on ? "crosshair" : tsel.tool === "select" ? "default" : "crosshair";
      changed();
    },
    changed: () => draw(),
  });

  /* ── The Pins section: this map's own pins (the list: lists-panel.ts) ── */
  function renderPinsList(): void {
    lists.renderPinsList();
  }
  function ownPinsNow(): PinFeature[] {
    return lists.ownPinsNow();
  }
  /** Centres the map on a pin and opens it in the Pin tool. */
  async function showPin(f: PinFeature): Promise<void> {
    const [lon, lat] = f.geometry.coordinates;
    cam.view.cx = nearest(lon, cam.view.cx);
    cam.view.cy = lat;
    cam.touched = true;
    draw();
    await pinTool.edit(f);
  }
  /** The maps the ticked pins can move to: the slot's other regions (editing several: those in the view too). */
  function moveTargets(): [string, string][] {
    const seen = new Set<string>();
    return [...(live ? live.map((x) => x.feature) : []), ...neighbours]
      .filter((f) => f.properties.slot === slotName && REGION_ID.test(f.id) && f.id !== (review ? "current" : "") && (live || f.id !== doc.id) && !seen.has(f.id) && (seen.add(f.id), true))
      .map((f): [string, string] => [f.id, f.properties.name?.trim() ? `${f.properties.name.trim()} (${f.id})` : f.id])
      .sort((a, b) => a[1].localeCompare(b[1]));
  }
  /** Bumped whenever the pins in memory change, so the preview sends them again. */
  let pinsVersion = 0;
  const stopPinsWatch = onPinsChange(() => {
    pinsVersion++;
    pinsLayer.refresh();
    renderPinsList();
    sendPinsPreview();
  });

  /* ── The Routes section: this map's own routes (the list: lists-panel.ts) ── */
  function renderRoutesList(): void {
    lists.renderRoutesList();
  }
  function ownRoutesNow(): RouteFeature[] {
    return lists.ownRoutesNow();
  }
  /** Centres the map on a route and opens it in the Route tool. */
  async function showRoute(f: RouteFeature): Promise<void> {
    const pts = linesOf(f.geometry).flat();
    if (pts.length) {
      const [w, s_, e, n] = pinsBounds(pts);
      cam.view.cx = nearest((w + e) / 2, cam.view.cx);
      cam.view.cy = (s_ + n) / 2;
      cam.touched = true;
      draw();
    }
    await routeTool.edit(f);
  }
  /** Bumped whenever the routes in memory change, so the preview sends them again. */
  let routesVersion = 0;
  const stopRoutesWatch = onRoutesChange(() => {
    routesVersion++;
    renderRoutesList();
    draw();
    sendPinsPreview();
  });
  /** A view switch on the map: outlined, tonal while on. Not .ghost: Back is the top bar's first .ghost button. */
  const onHead = <T extends HTMLButtonElement>(b: T, plain = false): T => {
    b.classList.remove("ghost");
    b.classList.add("ed-hb");
    if (plain) b.classList.add("plain");
    return b;
  };
  /** The tool palette (palette.ts): Select, then Draw, Reshape, Tidy and Place; on phones group tabs. A tool that needs something first is dimmed and says why. */
  const palette = createPalette({
    tools: {
      select: iconify(toolBtn("select", "Select", "V", ": click a part to select it, drag inside it to move it, Ctrl+drag to move the whole map, Alt+click for the next part where parts overlap"), "select", true),
      polygon: iconify(toolBtn("polygon", "Polygon", "P", ": click points to draw a part; double-click or click the first point to close it"), "polygon", true),
      freehand: iconify(toolBtn("freehand", "Freehand", "F", ": drag to draw a part freehand"), "freehand", true),
      fill: iconify(toolBtn("fill", "Fill", "B", ": click inside an area (an island, a province between borders) to trace it out to the coast and to the borders of other parts and maps"), "fill", true),
      part: iconify(btn("Add part", "Draw another polygon (an island or exclave), in the default colour; a colour's + Part draws one in that colour", () => startDraw("part", () => ((tsel.newPartStyle = OWN_COLOUR), (tsel.newPartOccupied = false), (doc.newPartOwner = null))), "add-part"), "add-part", false),
      cut: iconify(btn("Cut", "Draw a shape to cut away: inside a part it makes a hole, across a part's edge it bites it, right across it splits it into separate parts", () => startDraw("cut"), "cut-hole"), "cut", false),
      split: iconify(btn("Split", "Draw a line right across a part to split it into separate parts", () => startDraw("split"), "split"), "split", false),
      combine: iconify(btn("Combine…", "Combine the parts you picked (click one, Shift+click the others) into one part, filling small gaps (C)", () => openCombineParts(), "combine"), "combine", false),
      extend: iconify(btn("Extend", "Draw a shape that touches the selected part to add it to that part (E)", () => startExtend(), "extend"), "extend", false),
      border: iconify(
        btn(
          "Province border",
          "Draw a province border inside the map: a dashed line in the embed, shown only inside the parts. It doesn't change the parts. Click a border to select it; Delete removes it.",
          () => startDraw("border"),
          "province-border",
        ),
        "province-border",
        false,
      ),
      simplify: simplifyBtn,
      smooth: smoothBtn,
      pin: iconify(pinTool.button, "pin", true),
      route: iconify(routeTool.button, "route", true),
      comment: withIcon(commentTool.button, "comment"),
    },
    refuse: (name, why) => hint.note(name, why),
  });
  /** The view switches at the map's top right: Snap, Coast, Grid, Other maps (one View button on phones). */
  const viewSw = viewSwitches([onHead(snapBtn), onHead(coastBtn), onHead(gridBtn), onHead(overlays.button)]);
  /** Bottom right of the map: the zoom controls, and Undo and Redo on phones (the top bar moves them here). */
  const zoomCtl = zoomControls({
    zoomIn: () => zoomAt(ZOOM_STEP, size().vw / 2, size().h / 2),
    zoomOut: () => zoomAt(1 / ZOOM_STEP, size().vw / 2, size().h / 2),
    fit: () => fitNow(),
  });
  const mapBR = shield(h("div", { className: "ed-map-br" }, zoomCtl.el));
  /** Where the map's name, the save chip and the main actions live (topbar.ts). */
  const top = topBar({
    back: () => void tryClose(),
    subtitle: `${slot.title?.trim() || slotName} · ${map?.name ?? slot.map}`,
    rename: live
      ? null
      : {
          get: () => hist.state.props.name ?? "",
          set: (name) => {
            nameIn.value = name.slice(0, NAME_MAX);
            nameIn.dispatchEvent(new Event("input"));
          },
          max: NAME_MAX,
        },
    undo: undoBtn,
    redo: redoBtn,
    preview: () => preview(),
    save: saveBtn,
    decline: declineBtn,
    undoHome: mapBR,
    menu: [
      ...(live ? [] : [{ text: "Embed code…", action: "embed", onclick: () => embed(), hint: "The code to put this map on a page" }]),
      { text: "History", action: "history", onclick: () => showHistory(), why: () => (doc.isNew ? "The map has no saved versions yet." : live ? "Open a map on its own to see its history." : "") },
      { text: "Help", action: "help", onclick: () => showHelp(), hint: "Keyboard shortcuts and what each tool does (?)" },
      { text: "Discard changes", action: "discard", onclick: () => discard(), danger: true, why: () => (dirty() ? "" : "There are no unsaved changes.") },
    ],
  });
  // Opening Other maps places it at once (before the next frame), below the view switches and the Layer order bar.
  const ovPlace = new MutationObserver(() => placeOverlayPanel());
  ovPlace.observe(overlays.panel, { attributes: true, attributeFilter: ["hidden"] });
  const canvasWrap = h(
    "div",
    { className: "ed-canvas-wrap" },
    canvas,
    pinsLayer.tip,
    commentTool.markers,
    pinTool.popover,
    routeTool.popover,
    commentTool.popover,
    viewSw.el,
    overlays.panel,
    h("div", { className: "ed-map-tl" }, spotBar?.el, layerBar.el, optBar, simpPanel, combPanel),
    ctxMenu,
    tip,
    side.minimap,
    hint.el,
    mapBR,
  );
  const dlg = h("dialog", { className: "editor", ariaLabel: "Map editor" }, top.el, h("div", { className: "ed-body" }, palette.el, canvasWrap, side.el));
  // Phones and tablets: the group tabs and the tools of one group sit at the top of the bottom sheet, above its tabs; wide screens: the palette on the left.
  const sheetQuery = matchMedia(SHEET_QUERY);
  const placeRail = (): void => {
    // Moving the palette drops the focus from it: the palette puts it back (or on its Tab stop if that tool is hidden now).
    const focused = palette.el.contains(document.activeElement) ? document.activeElement : null;
    if (sheetQuery.matches) side.el.querySelector(".ed-handle")!.after(palette.el);
    else canvasWrap.before(palette.el);
    palette.setPhone(sheetQuery.matches, focused);
  };
  placeRail();
  sheetQuery.addEventListener("change", placeRail);
  document.body.append(dlg);
  if (live) {
    // Editing together: settings that belong to one region stay as each region has them, so they're not shown.
    idLine.hidden = true;
    for (const el of link ? [nameIn, descIn] : [nameIn, descIn, keyTitleIn]) (el.closest("label") as HTMLElement).hidden = true;
    appearBox.hidden = true;
    // A linked region has underlays of its own (shown under each of its regions); anything else stays with each region.
    underBox.hidden = !link;
    if (link) {
      (underBox.querySelector("p.muted") as HTMLElement).textContent = "Drawn under every map in this combination. The toggle-list heading and clipping come from each map.";
      underSec.title.textContent = "Show under all its maps";
    }
    // Hidden before the first refresh, so a Legend tab with nothing in it (editing unlinked regions together) hides itself.
    ownBox.hidden = true;
    (dlg.querySelector('button[data-act="province-border"]') as HTMLElement).hidden = true;
    const ownerIn = h(
      "select",
      { name: "new-owner", ariaLabel: "Map new parts go to" },
      ...live.map((x) => h("option", { value: x.id, textContent: x.id })),
    );
    ownerIn.addEventListener("change", () => (doc.newOwner = ownerIn.value));
    idLine.after(
      h(
        "p",
        { className: "muted small ed-live-note" },
        `Editing ${live.length} maps together: ${live.map((x) => x.id).join(", ")}. Each part belongs to one of them (its Map menu in the Parts list), and Save writes every map that changed, in one commit. Each map keeps its own fill, description${link ? "" : ", legend title"} and province borders.${link ? " The legend heading and the colour names you set here belong to the linked map only: the maps keep theirs." : ""}`,
      ),
      h("label", {}, "New parts go to", ownerIn),
      h("div", { className: "row" }, btn("Maps…", "Add maps to this view or take them out", () => openLiveRegions(), "live-regions")),
    );
  }

  /* ── View ── */
  /** Where the map looks, the canvas size and the status line's measures (view-state.ts). */
  const cam = createViewState();
  const measure = () => {
    const w = Math.max(1, canvas.clientWidth);
    // The inspector is docked beside the map (or a sheet under it), so the whole canvas is visible.
    cam.cssSize = { w, h: Math.max(1, canvas.clientHeight), vw: w };
  };
  const size = () => cam.cssSize;
  const sx = (lon: number) => (lon - cam.view.cx) * cam.view.k + size().vw / 2;
  const sy = (lat: number) => (cam.view.cy - lat) * cam.view.k * ky + size().h / 2;
  pinPos.sx = sx;
  pinPos.sy = sy;
  const wx = (x: number) => cam.view.cx + (x - size().vw / 2) / cam.view.k;
  const wy = (y: number) => cam.view.cy - (y - size().h / 2) / (cam.view.k * ky);
  const nearest = (lon: number, near: number) => lon + 360 * Math.round((near - lon) / 360);
  const kLimits = () => {
    const { w, h: hh } = size();
    return [flatMinK(aspect, w, hh) * 0.5, 400] as const;
  };
  function fitView(): void {
    const { vw, h: hh } = size();
    // A map with no parts is framed on its own pins and routes, or shows the whole map when it has none either.
    const own = hist.state.parts.length ? [] : [...ownPinsNow().map((f) => f.geometry.coordinates), ...ownRoutesNow().flatMap((f) => linesOf(f.geometry).flat())];
    const b: [number, number, number, number] = hist.state.parts.length ? geometryBounds(toGeometry(hist.state.parts)) : own.length ? pinsBounds(own) : [-180, -90, 180, 90];
    const v = flatFit(b, aspect, vw, hh);
    cam.view = { cx: v.cx, cy: v.cy, k: v.k };
  }
  /** Fit (the zoom controls' button, or 0): the map's parts in view. */
  function fitNow(): void {
    fitView();
    cam.touched = true;
    maybeUpgrade();
    combineSoon();
    draw();
  }
  function zoomAt(f: number, x: number, y: number): void {
    const lon = wx(x);
    const lat = wy(y);
    const [lo, hi] = kLimits();
    cam.view.k = Math.min(hi, Math.max(lo, cam.view.k * f));
    cam.view.cx = lon - (x - size().vw / 2) / cam.view.k;
    cam.view.cy = lat + (y - size().h / 2) / (cam.view.k * ky);
    cam.view.cy = Math.max(-90, Math.min(90, cam.view.cy));
    cam.touched = true;
    maybeUpgrade();
    combineSoon();
    draw();
  }

  /* ── Map image: 2048, then 4096 when zoomed far in, then 8192 when zoomed in further (then tiles) ── */
  let img: HTMLImageElement | null = null;
  let imgW = 0;
  let upgrading = false;
  // The coastline, for coast snapping (the Coast button shows once it's here).
  void loadCoast(map?.coast ? new URL(map.coast, SITE).href : null).then((data) => {
    if (!data || !dlg.isConnected) return;
    prefs.coast = new Coast(data, ky);
    coastBtn.hidden = false;
    prefs.ringCache.version = -1;
    draw();
  });
  if (map)
    void loadMapImage(map, 2048).then(
      (i) => {
        // A sharper image that came first (zoomed in at open) stays.
        if (!dlg.isConnected || imgW > 2048) return;
        img = i;
        imgW = 2048;
        draw();
      },
      () => {
        if (dlg.isConnected) setMsg("The base map image isn't deployed yet; you can still draw.", "error");
      },
    );
  function maybeUpgrade(): void {
    if (!map || upgrading || !dlg.isConnected) return;
    const need = 360 * cam.view.k * (window.devicePixelRatio || 1);
    const want = need >= 6000 ? 8192 : need >= 3000 ? 4096 : 2048;
    const pick = nextTier(TEXTURE_WIDTHS.filter((w) => map.sizes[`${w}`]).map((w) => ({ w, url: "" })), imgW, want, deviceLimit(false));
    if (!pick) return;
    const w = pick.w as TextureWidth;
    upgrading = true;
    void loadMapImage(map, w).then(
      (i) => {
        upgrading = false;
        if (!dlg.isConnected) return;
        img = i;
        imgW = w;
        draw();
        maybeUpgrade(); // 8192 after 4096, if still zoomed in that far
      },
      () => {}, // keep the current image and stop upgrading
    );
  }

  /* ── Close-up tiles past 8192 (16384, then 32768), only those under the view, as in the flat embed ── */
  const tileLevels: TileLevel[] = map
    ? TILE_LEVELS.flatMap((w) => {
        const l = map.tiles?.[`${w}`];
        return l ? [{ ...l, url: new URL(l.url, SITE).href }] : [];
      })
    : [];
  let tileVersion = 0;
  const tiles = flatTiles<HTMLImageElement>({
    levels: tileLevels,
    // Not through images.ts's cache, which keeps everything: only TILE_BUDGET tiles stay in memory.
    load: (url) => {
      const im = new Image();
      im.src = url;
      return im.decode().then(() => im);
    },
    // Once any tile level is wanted, go all the way to the finest one (16384 shows while 32768 loads),
    // whatever the screen: tracing borders wants the sharpest map, not the one that just fills the pixels.
    want: () => (tileLevels.length && imgW >= 8192 && levelFor(tileLevels, 360 * cam.view.k * Math.min(2, window.devicePixelRatio || 1)) ? tileLevels[tileLevels.length - 1] : undefined),
    stateEl: dlg,
    repaint: () => {
      tileVersion++;
      draw();
    },
    alive: () => dlg.isConnected,
  });

  /* ── State ── */
  /** The tool and the selection (tool-state.ts), the gesture in progress (gesture-state.ts), and snapping and the drawing aids (snap-prefs.ts). */
  const tsel = createToolState();
  const gest = createGestureState();
  const prefs = createSnapPrefs();
  let simplifyPreview: Parts | null = null;
  const pointers = new Map<number, { x: number; y: number }>();

  const parts = () => hist.state.parts;
  /** Geometry edits. `styles`, `labels`, `contested` and `locked` must be given whenever parts are removed (added parts start locked). */
  const setParts = (
    label: string,
    next: Parts,
    merge?: string,
    styles = hist.state.styles,
    labels = hist.state.labels,
    contested = hist.state.contested,
    locked = hist.state.locked,
    labelHidden = hist.state.labelHidden,
    owners = hist.state.owners,
  ) =>
    hist.apply(
      label,
      {
        ...hist.state,
        ...(owners ? { owners: Array.from({ length: next.length }, (_, p) => owners[p] || doc.newOwner) } : {}),
        parts: next,
        styles: normalizePartLegend(styles, next.length, hist.state.props.legend.length),
        labels: normalizePartLabels(labels, next.length),
        contested: Array.from({ length: next.length }, (_, i) => ((contested[i] ?? -1) === -1 ? -1 : OCCUPIED)),
        locked: normalizePartLocked(locked, next.length),
        labelHidden: normalizePartLabelHidden(labelHidden, next.length),
      },
      merge,
    );
  function setHoverPart(p: number): void {
    if (p === tsel.hoverPart) return;
    tsel.hoverPart = p;
    folders.querySelectorAll<HTMLElement>(".ed-part-row").forEach((row) => row.classList.toggle("hot", Number(row.dataset.row) === p));
    draw();
  }
  function selectPart(p: number, hint = ""): void {
    const was = tsel.selPart;
    tsel.selPart = p >= 0 && p < parts().length ? p : -1;
    // Picking a part shows it in the inspector's Parts tab.
    if (tsel.selPart >= 0 && tsel.selPart !== was) side.show("parts");
    tsel.pickHint = tsel.selPart >= 0 ? hint : "";
    folders.querySelectorAll<HTMLElement>(".ed-part-row").forEach((row) => {
      const on = Number(row.dataset.row) === tsel.selPart;
      row.classList.toggle("sel", on);
      row.classList.toggle("pick", tsel.picked.includes(Number(row.dataset.row)));
    });
    syncDock();
    draw();
  }
  /** Shift+click: adds part p to the picked parts, or takes it out. The selected part counts as picked from the first Shift+click. */
  function togglePick(p: number): void {
    if (tsel.pickedVersion !== hist.version) tsel.picked = [];
    tsel.pickedVersion = hist.version;
    if (!tsel.picked.length && tsel.selPart >= 0 && tsel.selPart !== p) tsel.picked = [tsel.selPart];
    tsel.picked = tsel.picked.includes(p) ? tsel.picked.filter((q) => q !== p) : [...tsel.picked, p];
    selectPart(p, tsel.picked.length > 1 ? `${tsel.picked.length} parts picked: press C to combine them, Esc to clear` : "");
    if (tsel.picked.length > 1) setMsg(`${tsel.picked.length} parts picked (Shift+click adds or removes). Press C or Combine to merge them.`);
  }
  /** The picked parts, or none if an edit made the picks stale. */
  const pickedNow = (): number[] => (tsel.pickedVersion === hist.version ? tsel.picked.filter((q) => q < parts().length) : []);
  function clearPicks(): void {
    if (!tsel.picked.length) return;
    tsel.picked = [];
    selectPart(tsel.selPart);
  }
  /**
   * The parts a move of part p (or the whole region, null) takes along, or why a lock refuses the move.
   */
  const moveSet = (p: number | null) => {
    const s = hist.state;
    return planMove(s.locked, s.labels, s.parts.length, p, p === null ? [] : [p]);
  };

  function setMsg(text: string, kind: "muted" | "error" | "ok" = "muted"): void {
    msg.textContent = text;
    msg.className = `ed-msg ${kind}`;
    // Saving, reloading and restoring all end with a message: the chip catches up then.
    chipSoon();
  }

  /* ── Rendering ── */
  const renderer = createRender({
    doc,
    hist,
    cam,
    tsel,
    gest,
    prefs,
    live,
    neighbours,
    slot,
    aspect,
    ky,
    frame,
    spot,
    dlg,
    canvas,
    mainCtx,
    size,
    sx,
    sy,
    wx,
    nearest,
    img: () => img,
    imgW: () => imgW,
    tileVersion: () => tileVersion,
    tiles,
    parts,
    pickedNow,
    simplifyPreview: () => simplifyPreview,
    // Declared further down (const): read only while painting.
    groupsNow: () => groupsNow(),
    glue,
    lineTarget: () => lineTarget(),
    closesAt: (x, y) => closesAt(x, y),
    pendingTail,
    snapName,
    coastActive: () => coastActive(),
    combineTool,
    commentTool,
    pinTool,
    routeTool,
    pinsLayer,
    overlays,
    palette,
    spotBar,
    side,
    hint,
    zoomCtl,
    toolFacts,
    syncLayerBar,
    histTitles,
    undoBtn,
    redoBtn,
    gridBtn,
    snapBtn,
    coastBtn,
    keepOpenBtn,
    optBar,
    stats,
    clashChip,
    clashList,
    overlapsBox,
  });
  const { draw, offsets, clashState, beginClashDrag, endClashDrag, hitBadge, partColour, partName, updateStatus, stop: stopRender } = renderer;

  /* ── Live globe preview ── */
  const previewId = () => (REGION_ID.test(doc.id) ? doc.id : "new-region");
  /** Province borders as stored: wrapped and rounded, within the position cap. */
  const storedLines = (lines: Position[][]): Position[][] => {
    let n = 0;
    return lines
      .filter((l) => l.length >= 2 && (n += l.length) <= PROVINCE_BORDER_MAX)
      .map((l) => l.map(([x, y]) => [round(wrapLon(x)), round(y)] as Position));
  };
  /** The legend and part colours the globe preview gets: editing together, squeezed to what one region may show. */
  const previewStyles = () =>
    live ? previewLegend(hist.state) : { legend: hist.state.props.legend.map((e) => ({ label: e.label.slice(0, LEGEND_LABEL_MAX), color: e.color })), styles: hist.state.styles };
  const regionNow = (): RegionData => ({
    id: previewId(),
    slot: slotName,
    name: "",
    color: hist.state.props.color,
    colorLabel: hist.state.props.colorLabel.trim().slice(0, LEGEND_LABEL_MAX),
    fillOpacity: hist.state.props.fillOpacity,
    ...(typeof hist.state.props.layerFill === "number" ? { layerFill: hist.state.props.layerFill } : {}),
    label: hist.state.props.label,
    legendTitle: hist.state.props.legendTitle.slice(0, LEGEND_TITLE_MAX),
    ...(hist.state.props.nationalBorders ? { nationalBorders: true } : {}),
    legend: previewStyles().legend,
    ...(({ geometry, partLegend, partLabels, partLabelHidden, partOccupied }) => ({
      geometry,
      parts: partLegend,
      labels: partLabels.map((t) => t.slice(0, PART_LABEL_MAX)),
      ...(partLabelHidden.some(Boolean) ? { labelHidden: partLabelHidden } : {}),
      ...(partOccupied.some(Boolean) ? { occupied: partOccupied } : {}),
    }))(
      toStyledGeometry(parts(), previewStyles().styles, hist.state.labels, hist.state.contested, hist.state.locked, hist.state.labelHidden),
    ),
    ...(hist.state.lines?.length ? { provinceBorders: storedLines(hist.state.lines) } : {}),
  });
  /** The pins the embed will show by default, in the preview: this map's own and its layer groups' regions' own (a layer that is switched off hides its pins there). */
  const pinShow = (): string => regionPinShow(slotName, [...doc.ownSet], groupRegionIds(groupsNow()));
  /** The legend words by map id: this map's own (`pinLegend`; each region's own when editing together), then its layers' own. */
  const legendsNow = (): LegendsByMap | undefined => {
    const out: LegendsByMap = {};
    for (const rid of doc.ownSet) {
      const l = live ? keptPinLegend(rid) : hist.state.props.pinLegend;
      if (l) out[rid] = l;
    }
    for (const rid of groupRegionIds(groupsNow())) {
      const l = neighbours.find((n) => n.id === rid)?.properties.pinLegend;
      if (l && !out[rid]) out[rid] = l;
    }
    return Object.keys(out).length ? out : undefined;
  };
  const stopPinsSent = keepPinsSent(frameEl, slotName, pinShow, legendsNow);
  const globeSync = createPreviewSync({
    frame: frameEl,
    slot,
    slotName,
    hist,
    neighbours,
    regionNow,
    previewId,
    groupsNow: () => groupsNow(),
    pinShow,
    legendsNow,
    pinsVersion: () => pinsVersion,
    routesVersion: () => routesVersion,
  });
  function sendPreview(centre = false, focus?: number): void {
    globeSync.sendPreview(centre, focus);
  }
  function sendPinsPreview(): void {
    globeSync.sendPinsPreview();
  }

  /* ── Side panel ↔ state ── */
  function syncPanel(): void {
    const s = hist.state.props;
    colorIn.value = s.color;
    opacityIn.value = String(s.fillOpacity);
    opacityOut.value = `${Math.round(s.fillOpacity * 100)}%`;
    labelIn.checked = s.label;
    borderIn.checked = s.nationalBorders === true;
    eraUi.sync(s);
    renderGroups();
    syncLegendBtn();
    if (document.activeElement !== descIn) descIn.value = s.description;
    if (document.activeElement !== keyTitleIn) keyTitleIn.value = s.legendTitle;
    if (document.activeElement !== colorLabelIn) colorLabelIn.value = s.colorLabel;
    syncColours();
    if (document.activeElement !== nameIn) nameIn.value = s.name ?? "";
    if (doc.isNew && !o.feature && !live && !link) doc.id = idFor(s.name ?? "");
    renderId();
    syncTitle();
  }
  /** The top bar's heading. A plain map shows just its name (click to rename); the words before it are for screen readers. */
  function syncTitle(): void {
    const name = hist.state.props.name?.trim() ?? "";
    if (live) top.setTitle(link ? `${link.sha ? "Edit" : "New"} linked map ${link.id}: ` : "Edit together: ", live.map((x) => x.id).join(", "), false);
    else if (review) top.setTitle(`Suggestion from ${review.by} for `, doc.id, false);
    else if (propose) top.setTitle("Suggest changes to ", doc.id, false);
    else if (doc.isNew && !name) top.setTitle("", "New map", true);
    else top.setTitle(`${doc.isNew ? "New map" : "Edit map"}: `, name || doc.id, true);
  }
  const setProp = <K extends keyof EditorState["props"]>(k: K, v: EditorState["props"][K], label: string) =>
    hist.apply(label, { ...hist.state, props: { ...hist.state.props, [k]: v } }, `prop:${k}`);
  // The name is free text (capitals kept). Only a new region's id follows it, and only until the first save.
  nameIn.addEventListener("input", () => {
    setProp("name", nameIn.value.slice(0, NAME_MAX), "Name");
    if (doc.isNew && !o.feature && !live && !link) {
      doc.id = idFor(nameIn.value);
      renderId();
      syncTitle();
    }
    changed();
  });
  colorIn.addEventListener("input", () => (setProp("color", colorIn.value.toLowerCase(), "Default colour"), changed()));
  colorLabelIn.addEventListener("input", () => (setProp("colorLabel", colorLabelIn.value.slice(0, LEGEND_LABEL_MAX), "Colour label"), typed()));
  opacityIn.addEventListener("input", () => (setProp("fillOpacity", Number(opacityIn.value), "Fill opacity"), changed()));
  labelIn.addEventListener("change", () => (setProp("label", labelIn.checked, "Label"), changed()));
  const groupsNow = (): LayerGroup[] => hist.state.props.layerGroups ?? [];
  /* The Legend tab's groups and the Parts tab's colour folders, part rows and dock (groups-panel.ts). */
  const groupsPanel = createGroupsPanel({
    hist,
    live,
    link,
    neighbours,
    legendCap,
    btn,
    lgList,
    underClipIn,
    ownToggleIn,
    layerLabelIn,
    layerFillIn,
    layerFillOut,
    layerFillAuto,
    layerFillBox,
    underSec,
    ownSec,
    ownBox,
    colorIn,
    colorLabelIn,
    folders,
    foldAllBtn,
    partsSum,
    addKeyBtn,
    dock,
    dockBadge,
    dockTitle,
    dockLive,
    dockColour,
    dockOwner,
    dockCentre,
    dockOcc,
    dockLock,
    dockDel,
    dockLabelIn,
    id: () => doc.id,
    selPart: () => tsel.selPart,
    hoverPart: () => tsel.hoverPart,
    setPicked: (p) => (tsel.picked = p),
    setNewPartStyle: (k) => (tsel.newPartStyle = k),
    setNewPartOwner: (owner) => (doc.newPartOwner = owner),
    setNewPartOccupied: (on) => (tsel.newPartOccupied = on),
    pickedNow,
    dockPart,
    partColour,
    // Declared further down (const): read only when the panel is synced.
    entryName: (k) => entryName(k),
    groupsNow,
    setProp,
    setTool,
    startDraw,
    selectPart,
    togglePick,
    setHoverPart,
    setMsg,
    changed,
    typed,
  });
  const { addGroup, addLegendEntry, renderGroups, syncColours, syncDock } = groupsPanel;
  borderIn.addEventListener("change", () => (setProp("nationalBorders", borderIn.checked, "National borders"), changed()));
  descIn.addEventListener("input", () => (setProp("description", descIn.value, "Description"), changed("panel")));
  keyTitleIn.addEventListener("input", () => (setProp("legendTitle", keyTitleIn.value.slice(0, LEGEND_TITLE_MAX), "Legend title"), typed()));

  /* ── Colours and legend ── */
  const entryName = (k: number) => (k === OWN_COLOUR ? hist.state.props.colorLabel.trim() || DEFAULT_COLOUR_NAME : hist.state.props.legend[k]?.label.trim() || `Colour ${k + 1}`);
  function setPartStyle(p: number, k: number): void {
    // With several parts picked (Shift/Ctrl+click), the change applies to all of them.
    const ps = pickedNow().includes(p) ? pickedNow() : [p];
    const styles = [...hist.state.styles];
    for (const q of ps) styles[q] = k;
    hist.apply("Part colour", { ...hist.state, styles });
    setMsg(`${ps.length > 1 ? `${ps.length} parts` : `Part ${p + 1}`} moved to ${entryName(k)}.`, "ok");
    changed();
  }
  /** Bring forward (dir 1) or send backward (dir -1): part p moves past the nearest part it overlaps that way. */
  function moveLayer(p: number, dir: 1 | -1): void {
    const n = parts().length;
    const to = layerTarget(n, clashState().clashes.internal, p, dir);
    if (to < 0) return setMsg(dir > 0 ? `Part ${p + 1} is already the top layer.` : `Part ${p + 1} is already the bottom layer.`);
    // The part it now sits directly above (forward) or below (backward), at its new number.
    const other = dir > 0 ? to - 1 : to + 1;
    const wasOver = clashState().clashes.internal.some(([i, j]) => (i === p && j === to) || (j === p && i === to));
    hist.apply(dir > 0 ? "Bring forward" : "Send backward", reorderPart(hist.state, p, to));
    tsel.selection.clear();
    tsel.picked = [];
    tsel.hoverPart = -1;
    tsel.selPart = to;
    const where = wasOver ? `, ${dir > 0 ? "on top of" : "under"} ${partName(other)}` : "";
    setMsg(`Part ${p + 1} is now part ${to + 1}${where}.`, "ok");
    changed();
  }
  function togglePartOccupied(p: number): void {
    if (p < 0 || p >= parts().length) return;
    const on = !isOccupied(hist.state, p);
    hist.apply(on ? "Make contested area" : "Make normal part", setOccupied(hist.state, p, on));
    setMsg(on ? `Part ${p + 1} is now a contested (occupied) area: the borders under it stay as they were.` : `Part ${p + 1} is a normal part again: overlaps with other colours are striped in every colour.`, "ok");
    changed();
  }
  /** Editing together: moves part p (or every picked part, when it's one of them) to region `to`. Its colour stays. */
  function setPartOwner(p: number, to: string): void {
    if (!hist.state.owners || !live?.some((x) => x.id === to)) return;
    const ps = pickedNow().includes(p) ? pickedNow() : [p];
    const owners = [...hist.state.owners];
    const styles = [...hist.state.styles];
    for (const q of ps) {
      // A part in its old region's own colour takes its new region's own colour.
      const from = owners[q];
      const k = styles[q];
      if (from !== to && (k === OWN_COLOUR ? live[0].id === from : hist.state.props.legend[k]?.src === from && hist.state.props.legend[k]?.own)) {
        const own = ownEntry(hist.state, to);
        styles[q] = own >= 0 ? own : OWN_COLOUR;
      }
      owners[q] = to;
    }
    hist.apply("Move part to map", { ...hist.state, owners, styles });
    setMsg(`${ps.length > 1 ? `${ps.length} parts` : `Part ${p + 1}`} now belong${ps.length > 1 ? "" : "s"} to ${to}.`, "ok");
    changed();
  }
  function togglePartLock(p: number): void {
    if (p < 0 || p >= parts().length) return;
    const on = hist.state.locked[p] === false;
    hist.apply(on ? "Lock part" : "Unlock part", setLocked(hist.state, p, on));
    setMsg(on ? `Part ${p + 1} is locked: it won't move, but its vertices and midpoints still edit.` : `Part ${p + 1} is unlocked.`, "ok");
    changed();
  }
  /** Switches part p's label off or on in the embed (the text stays). */
  function togglePartLabel(p: number): void {
    if (p < 0 || p >= parts().length) return;
    const hide = hist.state.labelHidden[p] !== true;
    hist.apply(hide ? "Hide part label" : "Show part label", setLabelHidden(hist.state, p, hide));
    setMsg(hide ? `Part ${p + 1}'s label is hidden in the embed.` : `Part ${p + 1}'s label is shown in the embed.`, "ok");
    changed();
  }
  /** Pans the flat map to part p and turns the globe preview to it. */
  function centrePart(p: number): void {
    const rings = parts()[p];
    if (!rings) return;
    const { vw, h: hh } = size();
    const v = flatFit(geometryBounds(toGeometry([rings])), aspect, vw, hh);
    cam.view = { cx: v.cx, cy: v.cy, k: v.k };
    cam.touched = true;
    setTool("select");
    selectPart(p);
    // The preview's part indices are after storing, which drops degenerate parts; they match here.
    sendPreview(true, p);
    draw();
  }

  /**
   * After an edit made by typing (a name, a title): only the buttons now; the map, the side panel and the globe catch up
   * once typing pauses, so a keystroke never waits for them.
   */
  let typingTimer = 0;
  function typed(): void {
    chipSoon();
    undoBtn.disabled = !hist.canUndo;
    redoBtn.disabled = !hist.canRedo;
    histTitles();
    window.clearTimeout(typingTimer);
    typingTimer = window.setTimeout(() => {
      typingTimer = 0;
      if (dlg.isConnected) changed();
    }, 200);
  }
  /**
   * The top bar's Saved / Unsaved changes chip, checked once edits pause: comparing with the saved state costs a few
   * milliseconds on a big map, too much for every keystroke or drag frame.
   */
  function chipSoon(now = false): void {
    window.clearTimeout(chipTimer);
    const check = (): void => {
      chipTimer = 0;
      if (hist.dragging) return;
      top.setDirty(dirty());
    };
    if (now) check();
    else chipTimer = window.setTimeout(check, 300);
  }
  /** After any state change: redraw, update the panel and the globe. */
  function changed(only?: "panel"): void {
    draftSync();
    chipSoon();
    if (only === "panel") {
      // An edit that neither moves nor recolours anything (the description): skip the map redraw and the globe update.
      if (combineTool.state && combineTool.state.version !== hist.version) closeCombine(true);
      undoBtn.disabled = !hist.canUndo;
      redoBtn.disabled = !hist.canRedo;
    histTitles();
      return;
    }
    // Drop selections that no longer exist.
    for (const [k, v] of tsel.selection) if (!parts()[v.p]?.[v.r]?.[v.i]) tsel.selection.delete(k);
    if (tsel.selPart >= parts().length) tsel.selPart = -1;
    if (tsel.selLine >= (hist.state.lines ?? []).length) tsel.selLine = -1;
    if (tsel.target !== "extend" || gest.extendTarget >= parts().length) gest.extendTarget = -1;
    // Any other edit while combining (undo, a delete in the Parts list…) makes the picked parts stale.
    if (combineTool.state && combineTool.state.version !== hist.version) closeCombine(true);
    // Mid-drag only the map and the globe change; the side panel (colour folders, part rows, buttons) is
    // brought up to date once, when the drag ends. With a hundred parts it costs more than the drawing.
    if (!hist.dragging) syncPanel();
    undoBtn.disabled = !hist.canUndo;
    redoBtn.disabled = !hist.canRedo;
    histTitles();
    draw();
    sendPreview();
  }

  /* ── Tools ── */
  /** Whether the drawing tools draw an open line (a split line or a province border) rather than an outline. */
  const lineTarget = () => tsel.target === "split" || tsel.target === "border";
  const afterPlaceTools = (fn: () => void): void => {
    if (!pinTool.active() && !routeTool.active() && !commentTool.active()) return fn();
    void (async () => {
      if (pinTool.active() && !(await pinTool.toggle(false))) return;
      if (routeTool.active() && !(await routeTool.toggle(false))) return;
      if (commentTool.active() && !(await commentTool.toggle(false))) return;
      fn();
    })();
  };
  function setTool(t: Tool): void {
    afterPlaceTools(() => {
      if (gest.drawing && t !== "polygon" && !(t === "freehand" && prefs.keepOpen)) gest.drawing = null;
      tsel.tool = t;
      if (t === "polygon" || t === "freehand") tsel.drawTool = t;
      if (t !== "polygon" && t !== "freehand") tsel.target = "part";
      canvas.style.cursor = t === "select" ? "default" : "crosshair";
      toggleSimplify(false);
      closeCombine(true);
      changed();
    });
  }
  /** `setup`: what the new part will be (colour, contested, region), set only once the drawing really starts. */
  function startDraw(t: DrawTarget, setup?: () => void): void {
    afterPlaceTools(() => {
      closeCombine(true);
      if ((t === "cut" || t === "split" || t === "border") && !parts().length) return setMsg(`Draw a part first, then ${t === "border" ? "draw province borders in it" : `${t} it`}.`, "error");
      tsel.selLine = -1;
      tsel.target = t;
      gest.drawing = null;
      tsel.tool = tsel.drawTool;
      canvas.style.cursor = "crosshair";
      setMsg("");
      setup?.();
      changed();
    });
  }

  /**
   * The outline `ring` closed on the copy of its first point nearest longitude `lon` (where it was closed): when that's
   * the next copy, the start one turn on is added, so finishRing closes it over the pole (see closeOverPole).
   */
  function closedAt(ring: Position[], lon: number): Position[] {
    if (!ring.length) return ring;
    const [x0, y0] = ring[0];
    const x = nearest(x0, lon);
    return x === x0 ? ring : [...ring, [x, y0]];
  }
  /** Closes the open freehand line into an outline where it was closed (`lon`); a stroke overshooting the start is trimmed back to the loop. */
  function closeOpenLine(lon = gest.drawing?.[0]?.[0] ?? 0): void {
    if (!gest.drawing) return;
    const ring = gest.drawing.length > 1 ? trimStrokeOvershoot(gest.drawing.map((q) => [...q] as Position), ky) : gest.drawing;
    if (!finishRing(closedAt(ring, lon))) draw();
  }

  /** Validates and adds a closed outline from the polygon or freehand tool. */
  function finishRing(ring: Position[]): boolean {
    // An outline drawn once round the globe (along the polar coast, say) closes over the nearer pole.
    if (tsel.target !== "cut") ring = closeOverPole(ring);
    if (ring.length < 3) {
      setMsg("An outline needs at least 3 points.", "error");
      return false;
    }
    const prob = ringProblem([[ring]]);
    if (prob) {
      setMsg(prob.message, "error");
      return false;
    }
    if (countVertices(parts()) + ring.length > vertexCap) {
      setMsg(`That would go over the ${MAX_VERTICES.toLocaleString()}-vertex limit.`, "error");
      return false;
    }
    if (tsel.target === "cut") return applyCut(cutParts(hist.state, [ring]), "Cut");
    if (tsel.target === "extend") return finishExtend(ring);
    const owner = doc.newPartOwner ?? doc.newOwner;
    let style = tsel.newPartStyle >= 0 && tsel.newPartStyle < hist.state.props.legend.length ? tsel.newPartStyle : OWN_COLOUR;
    // Editing together: the default colour of a new part is its own region's colour.
    if (live && style === OWN_COLOUR && ownEntry(hist.state, owner) >= 0) style = ownEntry(hist.state, owner);
    const s0 = hist.state;
    const occ = tsel.newPartOccupied;
    setParts(
      occ ? "Add contested area" : parts().length ? "Add part" : "Draw outline",
      addPart(parts(), ring),
      undefined,
      [...s0.styles, style],
      [...s0.labels, ""],
      [...s0.contested, occ ? OCCUPIED : -1],
      s0.locked,
      s0.labelHidden,
      s0.owners && [...s0.owners, owner],
    );
    setMsg(`${occ ? "Contested area" : "Part"} ${parts().length} added to ${entryName(style)}${live ? ` in ${owner}` : ""}. Drag vertices to refine it.`, "ok");
    tsel.selPart = parts().length - 1;
    endDraw();
    return true;
  }
  function endDraw(): void {
    tsel.target = "part";
    tsel.newPartStyle = OWN_COLOUR;
    tsel.newPartOccupied = false;
    doc.newPartOwner = null;
    gest.extendTarget = -1;
    gest.drawing = null;
    tsel.tool = "select";
    canvas.style.cursor = "default";
    changed();
  }

  /** Commits a cut or split (one undo step) and says what it did. False if it changed nothing. */
  function applyCut(res: CutResult, label: string): boolean {
    if (!res.cut.length) {
      setMsg(
        label === "Split" ? "The line has to go right across a part, from outside it to outside it." : "That doesn't overlap any part, so there's nothing to cut.",
        "error",
      );
      return false;
    }
    if (countVertices(res.state.parts) > vertexCap) {
      setMsg(`That would go over the ${MAX_VERTICES.toLocaleString()}-vertex limit.`, "error");
      return false;
    }
    const prob = res.problem ?? ringProblem(res.state.parts)?.message.toLowerCase();
    if (prob) {
      setMsg(`Can't ${label.toLowerCase()} there: ${prob}`, "error");
      return false;
    }
    hist.apply(label, res.state);
    tsel.selection.clear();
    if (tsel.selPart >= 0) tsel.selPart = res.index[tsel.selPart] ?? -1;
    const total = res.state.parts.length;
    const first = total - res.added + 1;
    const bits: string[] = [];
    if (res.added) bits.push(res.added === 1 ? `part ${first} is new` : `parts ${first}–${total} are new`);
    if (res.removed) bits.push(`${res.removed} cut away`);
    if (res.orphaned) bits.push(`${res.orphaned} zone${res.orphaned === 1 ? "" : "s"} now normal`);
    setMsg(bits.length ? `${label}: ${bits.join(", ")}.` : "Cut. Drag vertices to refine it.", "ok");
    endDraw();
    return true;
  }

  /**
   * The fill tool: traces the area under `w0` out to the coast and to the borders of the region's own
   * parts and the visible neighbours, then adds it like a drawn outline.
   */
  function fillAt(w0: Position): void {
    const inside = partAt(parts(), w0, hist.state.contested);
    if (inside >= 0) return setMsg(`That spot is already inside part ${inside + 1}. Fill an area outside the parts, or use Extend to add to a part.`, "error");
    const tol = 1 / cam.view.k;
    const rings = [...partRings(parts()), ...shownNbRings()];
    const coastR = prefs.coast && prefs.coastOn ? coastRings(tol) : [];
    const barriers: Barrier[] = [
      ...rings.map((r) => ({ pts: r.pts, closed: true })),
      ...coastR.map((r) => ({ pts: r.pts, closed: !r.open })),
    ];
    const res = fillArea(w0, barriers, ky, tol);
    if (!res.ok) {
      const why =
        res.reason === "line"
          ? "Click a little to one side: that spot is on a line."
          : res.reason === "none"
            ? `There's nothing to fill against here${prefs.coast ? " (turn the coast on with O)" : ""}: draw the area's outline instead.`
            : "That area isn't closed in: its edge has a gap or is open sea. Click inside land or a province between borders, or draw the outline.";
      return setMsg(why, "error");
    }
    // Stretches along a border take that border's own vertices, so neighbours share it exactly.
    const all = [...rings, ...coastR];
    const sc = { k: 1 / res.cell, ky };
    const isCoast = (i: number) => all[i].src.kind === "coast";
    const at = (q: Position): Snap | null => findSnap(all, q, sc, 2.5, isCoast) ?? findSnap(all, q, sc, 2.5, (i) => !isCoast(i));
    // The whole outline along one closed line (an island): that line's own vertices.
    const first = at(res.ring[0]);
    const isClosed = !!first && !all[first.ring].open;
    const one = !!first && isClosed && res.ring.every((q) => at(q)?.ring === first.ring);
    let out = one ? all[first!.ring].pts.map((q) => [q[0], q[1]] as Position) : followBorders(res.ring, at, all, ky, res.cell, true).pts;
    if (out.length < 3) out = simplifyRing(res.ring.map(([x, y]) => [x, y * ky]), res.cell).map(([x, y]) => [x, y / ky] as Position);
    finishRing(out);
  }

  /** Finishes a split line or a province border from the polygon or freehand tool. */
  function finishLine(line: Position[]): boolean {
    if (line.length < 2) {
      setMsg(`A ${tsel.target === "border" ? "province border" : "split line"} needs at least 2 points.`, "error");
      return false;
    }
    if (tsel.target === "border") return addBorder(line);
    return applyCut(splitParts(hist.state, line, undefined, ky), "Split");
  }
  /** Adds a province border (one undo step). */
  function addBorder(line: Position[]): boolean {
    const lines = hist.state.lines ?? [];
    const used = lines.reduce((n, l) => n + l.length, 0);
    if (used + line.length > PROVINCE_BORDER_MAX) {
      setMsg(`Province borders can have at most ${PROVINCE_BORDER_MAX.toLocaleString()} points in all.`, "error");
      return false;
    }
    const copy = lines.map((l) => l.map(([x, y]) => [x, y] as Position));
    const nl = line.map(([x, y]) => [x, y] as Position);
    // Starting (or ending) on the end of an existing border continues that border.
    const same = (a: Position, b: Position) => posKey(a) === posKey(b);
    const at = copy.findIndex((l) => same(l[l.length - 1], nl[0]) || same(l[0], nl[0]) || same(l[l.length - 1], nl[nl.length - 1]) || same(l[0], nl[nl.length - 1]));
    let sel = copy.length;
    if (at >= 0) {
      let base = copy[at];
      let add = nl;
      if (same(base[0], add[0]) || same(base[0], add[add.length - 1])) base = [...base].reverse(); // join at base's start: flip so the join is at its end
      if (!same(base[base.length - 1], add[0])) add = [...add].reverse();
      if (same(base[base.length - 1], add[0])) {
        const unwrapped = unwrapRing([...base, ...add.slice(1)]);
        copy[at] = unwrapped;
        sel = at;
      } else copy.push(nl);
    } else copy.push(nl);
    hist.apply(sel < lines.length ? "Extend province border" : "Add province border", { ...hist.state, lines: copy });
    tsel.selLine = sel;
    setMsg(sel < lines.length ? "Province border extended." : "Province border added. Click it to select it, drag its points, drag a midpoint to add one, Alt+click a point to remove it. Delete removes the border.", "ok");
    endDraw();
    return true;
  }
  /** A point or midpoint of the selected province border under the pointer: {k, pos, mid}. Points win over midpoints. */
  function hitLinePoint(x: number, y: number): { k: number; pos: Position; mid: boolean } | null {
    const line = (hist.state.lines ?? [])[tsel.selLine];
    if (!line) return null;
    const cl = wx(x);
    for (let k = line.length - 1; k >= 0; k--) {
      if (Math.hypot(sx(nearest(line[k][0], cl)) - x, sy(line[k][1]) - y) <= HIT) return { k, pos: line[k], mid: false };
    }
    for (let k = 0; k + 1 < line.length; k++) {
      const m: Position = [(line[k][0] + line[k + 1][0]) / 2, (line[k][1] + line[k + 1][1]) / 2];
      if (Math.hypot(sx(nearest(m[0], cl)) - x, sy(m[1]) - y) <= HIT - 1) return { k, pos: m, mid: true };
    }
    return null;
  }
  /** Snap targets for dragging a point of line l: everything but that line itself. */
  function lineDragSnap(l: number): { rings: SnapRing[]; skip: (ring: number) => boolean } {
    const rings = [...partRings(parts()), ...lineRings(), ...shownNbRings()];
    const mine = parts().reduce((n, rs) => n + rs.length, 0) + l;
    return { rings, skip: (i) => i === mine };
  }
  /** Removes point k of province border l (a border keeps at least 2 points: with 2 it deletes the border). */
  function deleteLinePoint(l: number, k: number): void {
    const lines = hist.state.lines ?? [];
    const line = lines[l];
    if (!line) return;
    if (line.length <= 2) return deleteBorder(l);
    hist.apply("Delete border point", { ...hist.state, lines: lines.map((q, i) => (i === l ? q.filter((_, j) => j !== k) : q.map(([x, y]) => [x, y] as Position))) });
    changed();
  }
  /** Deletes province border l (one undo step). */
  function deleteBorder(l: number): void {
    const lines = hist.state.lines ?? [];
    if (l < 0 || l >= lines.length) return;
    hist.apply("Delete province border", { ...hist.state, lines: lines.filter((_, i) => i !== l) });
    tsel.selLine = -1;
    setMsg("Province border deleted (undo brings it back).");
    changed();
  }
  /** The province border whose line passes within EDGE_HIT pixels of the point, or -1. */
  function hitBorder(x: number, y: number): number {
    const cl = wx(x);
    let best = -1;
    let bestD = EDGE_HIT;
    (hist.state.lines ?? []).forEach((line, l) => {
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1];
        const b = line[i];
        const shift = nearest((a[0] + b[0]) / 2, cl) - (a[0] + b[0]) / 2;
        const d = pointSegmentDistance(x, y, sx(a[0] + shift), sy(a[1]), sx(b[0] + shift), sy(b[1]));
        if (d <= bestD) {
          bestD = d;
          best = l;
        }
      }
    });
    return best;
  }

  /* ── Combine and extend ── */
  const partLabel = (p: number) => `part ${p + 1}${hist.state.labels[p]?.trim() ? ` (${hist.state.labels[p].trim()})` : ""}`;
  /** combineParts, but a geometry-library failure becomes a message instead of an exception. */
  function tryMerge(f: () => MergeResult | string): MergeResult | string {
    try {
      return f();
    } catch (err) {
      console.warn("merge failed", err);
      return "The shapes are too tangled to merge here. Try a smaller gap, or simplify the parts first.";
    }
  }
  function openCombineParts(): void {
    combineTool.open();
  }
  function closeCombine(quiet = false): void {
    combineTool.close(quiet);
  }
  function combineSoon(): void {
    combineTool.soon();
  }
  function toggleCombinePart(here: number[], badge: number): void {
    combineTool.togglePart(here, badge);
  }
  function applyCombine(): void {
    combineTool.apply();
  }

  /** "Extend": draw land onto the selected part (or, with none selected, the part the shape starts in). */
  function startExtend(): void {
    if (!parts().length) return setMsg("Draw a part first, then extend it.", "error");
    const into = tsel.selPart >= 0 ? tsel.selPart : parts().length === 1 ? 0 : -1;
    startDraw("extend", () => (gest.extendTarget = into));
  }
  function finishExtend(ring: Position[]): boolean {
    let p = gest.extendTarget;
    if (p < 0) p = partAt(parts(), ring[0], hist.state.contested);
    if (p < 0) {
      setMsg("Start the shape inside the part you want to extend, or select the part first.", "error");
      return false;
    }
    const res = tryMerge(() => extendPart(hist.state, p, ring, EXTEND_GAP_PX / cam.view.k, ky));
    if (typeof res === "string") {
      setMsg(res, "error");
      return false;
    }
    if (countVertices(res.state.parts) > vertexCap) {
      setMsg(`That would go over the ${MAX_VERTICES.toLocaleString()}-vertex limit.`, "error");
      return false;
    }
    const prob = res.problem ?? ringProblem([res.state.parts[res.into]])?.message.toLowerCase();
    if (prob) {
      setMsg(`Can't extend there: ${prob}`, "error");
      return false;
    }
    hist.apply(`Extend part ${p + 1}`, res.state);
    tsel.selection.clear();
    setMsg(`Extended ${partLabel(p)}. Drag vertices to refine it; Ctrl+Z undoes it.`, "ok");
    endDraw();
    selectPart(res.into);
    return true;
  }

  /* ── Hit testing (screen pixels, nearest copy of each point) ── */
  function hitVertex(x: number, y: number): VRef | null {
    const cl = wx(x);
    let best: VRef | null = null;
    let bestD = HIT;
    parts().forEach((rings, p) =>
      rings.forEach((ring, r) =>
        ring.forEach((pt, i) => {
          const d = Math.hypot(sx(nearest(pt[0], cl)) - x, sy(pt[1]) - y);
          if (d <= bestD) {
            bestD = d;
            best = { p, r, i };
          }
        }),
      ),
    );
    return best;
  }
  function hitMidpoint(x: number, y: number): { p: number; r: number; i: number; pos: Position } | null {
    const cl = wx(x);
    let best: { p: number; r: number; i: number; pos: Position } | null = null;
    let bestD = HIT - 1;
    parts().forEach((rings, p) =>
      rings.forEach((ring, r) => {
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i];
          const b = ring[(i + 1) % ring.length];
          const m: Position = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
          const lon = nearest(m[0], cl);
          const d = Math.hypot(sx(lon) - x, sy(m[1]) - y);
          if (d <= bestD) {
            bestD = d;
            best = { p, r, i, pos: m };
          }
        }
      }),
    );
    return best;
  }
  /** The ring whose line passes within EDGE_HIT pixels of the point, nearest first; vertices and midpoints are tested before this. */
  function hitEdge(x: number, y: number): { p: number; r: number } | null {
    const cl = wx(x);
    let best: { p: number; r: number } | null = null;
    let bestD = EDGE_HIT;
    parts().forEach((rings, p) =>
      rings.forEach((ring, r) => {
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i];
          const b = ring[(i + 1) % ring.length];
          const shift = nearest((a[0] + b[0]) / 2, cl) - (a[0] + b[0]) / 2;
          const d = pointSegmentDistance(x, y, sx(a[0] + shift), sy(a[1]), sx(b[0] + shift), sy(b[1]));
          if (d <= bestD) {
            bestD = d;
            best = { p, r };
          }
        }
      }),
    );
    return best;
  }
  /** Selects every vertex of a ring (Shift adds to the selection). */
  function pickRing(ring: { p: number; r: number }, add: boolean): void {
    if (!add) tsel.selection.clear();
    for (const v of ringRefs(parts(), ring.p, ring.r)) tsel.selection.set(vkey(v), v);
    setMsg(ring.r === 0 ? `Outline of part ${ring.p + 1} selected: Delete removes the whole part (asks first).` : `Hole in part ${ring.p + 1} selected: Delete removes it.`);
  }
  /* ── Snapping, tracing along borders, attached vertices (see snap.ts) ── */
  /** The neighbours' rings, as snap targets (they never change while the editor is open). */
  const nbSnapRings: SnapRing[] = neighbours.flatMap((f, n) =>
    polygonsOf(f.geometry).flatMap((poly) => poly.map((r, ri) => snapRing(borderLoop(openRing(unwrapRing(r))), { kind: "neighbour", n, r: ri }))),
  );
  /** Only the neighbours switched on in the "Other regions" panel are snap targets: you can't snap to what you can't see. */
  const shownNbRings = (): SnapRing[] => nbSnapRings.filter((r) => r.src.kind === "neighbour" && overlays.visible(r.src.n));
  /** A neighbouring region's name, for the status line (plain text: names are untrusted). */
  const neighbourName = (n: number): string => {
    const f = neighbours[n];
    return f ? f.properties.name?.trim() || f.id : "another map";
  };
  /** Every snap target for the current parts: the region's own rings, then the neighbours'. */
  function snapRings(): SnapRing[] {
    if (prefs.ringCache.version !== hist.version) prefs.ringCache = { version: hist.version, rings: [...partRings(parts()), ...lineRings(), ...shownNbRings(), ...coastRings()] };
    return prefs.ringCache.rings;
  }
  /** The coastline as snap targets, when coast snapping is on (at full detail, or simplified to `tol` degrees). */
  const coastRings = (tol = 0): SnapRing[] => (prefs.coast && prefs.coastOn ? (tol ? prefs.coast.ringsAt(tol) : prefs.coast.rings()) : []);
  /**
   * The nearest snap within reach: a vertex or line of a part, province border or region first;
   * only when there's none, the coast. Rings that `skip` returns true for are left out.
   */
  function snapIn(rings: readonly SnapRing[], pos: Position, skip?: (ring: number) => boolean): Snap | null {
    const sc = scale();
    const isCoast = (i: number) => rings[i].src.kind === "coast";
    const first = findSnap(rings, pos, sc, SNAP_PX, (i) => isCoast(i) || !!skip?.(i));
    if (first || !coastActive()) return first;
    return findSnap(rings, pos, sc, SNAP_PX, (i) => !isCoast(i) || !!skip?.(i));
  }
  /** The province borders as snap targets (open lines). */
  const lineRings = (): SnapRing[] => (hist.state.lines ?? []).map((l, i) => snapRing(l, { kind: "line", l: i }));
  const scale = () => ({ k: cam.view.k, ky });
  /** Where a point would snap (null when snapping is off or nothing is near). */
  const snapAt = (pos: Position, rings: readonly SnapRing[] = snapRings(), skip: (ring: number) => boolean = extendSkip): Snap | null =>
    prefs.snapOn ? snapIn(rings, pos, skip) : null;
  /** Extending a part: its own outline isn't a snap target (the tool already joins a shape that touches or nearly touches it). */
  const extendSkip = (ri: number): boolean => {
    const src = snapRings()[ri]?.src;
    return tsel.target === "extend" && gest.extendTarget >= 0 && src?.kind === "part" && src.p === gest.extendTarget;
  };
  function snapName(sn: Snap, rings: readonly SnapRing[]): string {
    const src = rings[sn.ring]?.src;
    if (!src) return "";
    const what = sn.kind === "vertex" ? "vertex" : "line";
    if (src.kind === "part") return `${what} of ${src.r ? `a hole in ${partName(src.p)}` : partName(src.p)}`;
    if (src.kind === "line") return `${what} of province border ${src.l + 1}`;
    if (src.kind === "coast") return "the coast";
    return `${what} of map ${neighbourName(src.n)}`;
  }
  function toggleSnap(): void {
    prefs.snapOn = !prefs.snapOn;
    if (!prefs.snapOn) gest.snapHint = null;
    tryStorage(() => localStorage.setItem(SNAP_PREF, prefs.snapOn ? "on" : "off"), undefined);
    setMsg(prefs.snapOn ? "Snapping on: points snap to other parts' and maps' vertices and lines. Hold Ctrl to place one freely." : "Snapping off.");
    draw();
  }
  function toggleKeepOpen(): void {
    prefs.keepOpen = !prefs.keepOpen;
    // Shown at once: the status refresh waits for the next animation frame, which lags on a busy machine.
    keepOpenBtn.checked = prefs.keepOpen;
    tryStorage(() => localStorage.setItem(KEEP_OPEN_PREF, prefs.keepOpen ? "on" : "off"), undefined);
    changed();
  }
  function glue(): typeof prefs.glueCache {
    // While a drag moves vertices, the attached ones move together, so who is attached doesn't change.
    if (prefs.glueCache.version === hist.version || (hist.dragging && prefs.glueCache.version >= 0)) return prefs.glueCache;
    const index = vertexIndex(parts());
    const glued = new Set<string>();
    for (const list of index.values()) if (list.length > 1) for (const v of list) glued.add(vkey(v));
    prefs.glueCache = { version: hist.version, index, glued };
    return prefs.glueCache;
  }
  /** `refs` with the vertices attached to them. */
  const glued = (refs: VRef[]): VRef[] => withGlued(parts(), refs, glue().index);
  /** The border vertices to add between the last drawn point and `next`, when both snapped to the same ring. */
  function traceTo(next: Snap | null, from = gest.drawSnaps[gest.drawSnaps.length - 1]): Snap[] {
    if (!next || !from || from.ring !== next.ring || tsel.target === "split") return [];
    const rings = snapRings();
    const ring = rings[next.ring];
    if (!ring) return [];
    let tr = traceBetween(ring.pts, from, next, ky, gest.traceFlip, ring.open);
    // The coast is traced finely: add only as many of its points as the screen shows.
    if (ring.src.kind === "coast" && tr.length > 2) {
      // (`next` in the copy the trace gets to: closing once round the globe, that's the start's next copy.)
      const reach = tr[tr.length - 1].pos[0];
      const all: Position[] = [from.pos, ...tr.map((t) => t.pos), [nearest(next.pos[0], reach), next.pos[1]]];
      // (Never finer than a pixel of the raster the coast was traced on: finer is just its stair-steps.)
      const tol = Math.max(0.75 / cam.view.k, prefs.coast ? 360 / prefs.coast.data.width : 0);
      tr = thinTrace(all, tol, ky)
        .filter((i) => i > 0 && i < all.length - 1)
        .map((i) => tr[i - 1]);
    }
    return tr.map((t) => ({ pos: t.pos, ring: next.ring, at: t.at, kind: "vertex" as const }));
  }
  /** Whether a click at screen (x, y) would close the outline on its first point. */
  // (In the copy of the first point nearest the pointer: an outline drawn once round the globe closes on the start's next copy.)
  const closesAt = (x: number, y: number) => !!gest.drawing && !lineTarget() && gest.drawing.length >= 3 && Math.hypot(sx(nearest(gest.drawing[0][0], wx(x))) - x, sy(gest.drawing[0][1]) - y) <= CLOSE_R;
  /** What the polygon tool would add on the next click (for the preview), and whether it follows a border. */
  function pendingTail(): { pts: Position[]; traced: boolean } | null {
    if (!gest.drawing || !gest.cursor || tsel.tool !== "polygon") return null;
    if (closesAt(sx(gest.cursor[0]), sy(gest.cursor[1]))) {
      const tr = traceTo(gest.drawSnaps[0]);
      // The first point in the copy being closed on (the next one, for an outline once round the globe).
      return { pts: [...tr.map((t) => t.pos), [nearest(gest.drawing[0][0], gest.cursor[0]), gest.drawing[0][1]]], traced: tr.length > 0 };
    }
    const sn = gest.snapHint?.snap ?? null;
    const tr = traceTo(sn);
    return { pts: [...tr.map((t) => t.pos), sn ? sn.pos : gest.cursor], traced: tr.length > 0 };
  }

  /* ── Edits ── */
  function deleteRefs(refs: VRef[], label = refs.length > 1 ? `Delete ${refs.length} vertices` : "Delete vertex"): void {
    if (!refs.length) return;
    // A vertex attached to other parts' vertices goes with them, so the shared border stays shared.
    refs = glued(refs);
    const res = deleteVertices(parts(), refs);
    const prob = ringProblem(res.parts);
    if (prob) return setMsg(`Can't delete that: ${prob.message.toLowerCase()}`, "error");
    const zones = remapContested(hist.state.contested, res.kept);
    setParts(
      label,
      res.parts,
      undefined,
      res.kept.map((p) => hist.state.styles[p] ?? OWN_COLOUR),
      res.kept.map((p) => hist.state.labels[p] ?? ""),
      zones.contested,
      res.kept.map((p) => hist.state.locked[p] ?? true),
      res.kept.map((p) => hist.state.labelHidden[p] === true),
      hist.state.owners && res.kept.map((p) => hist.state.owners![p]),
    );
    tsel.selection.clear();
    if (res.removedParts) tsel.selPart = tsel.selPart >= 0 ? res.kept.indexOf(tsel.selPart) : -1;
    const orphans = zones.orphaned ? ` ${zones.orphaned === 1 ? "Its contested zone is" : `Its ${zones.orphaned} contested zones are`} now normal part${zones.orphaned === 1 ? "" : "s"}.` : "";
    setMsg(
      res.removedParts
        ? `A ring needs at least 3 vertices, so the whole part was deleted (undo brings it back).${orphans}`
        : res.removedHoles
          ? "Hole deleted (undo brings it back)."
          : "",
      res.removedParts ? "error" : res.removedHoles ? "ok" : "muted",
    );
    changed();
  }
  /** Deletes a whole part after a warning, every time. Undo brings it back. */
  async function askDeletePart(p: number): Promise<void> {
    const s = hist.state;
    if (p < 0 || p >= s.parts.length) return;
    const name = `Part ${p + 1}${s.labels[p]?.trim() ? ` (${s.labels[p].trim()})` : ""}`;
    const rings = s.parts[p];
    const verts = rings.reduce((n, r) => n + r.length, 0);
    const text = [
      `This deletes ${name} with all ${verts} of its vertices${rings.length > 1 ? ` and ${rings.length - 1} hole(s)` : ""}.`,
      s.parts.length === 1 ? "It's the only part, so the map will have no outline left." : "",
      "You can undo this with Ctrl+Z until you close the editor.",
    ]
      .filter(Boolean)
      .join(" ");
    if (!(await confirmBox(`Delete ${name}?`, text, "Delete part", "Keep it", true))) return;
    // The state may have moved on while the warning was open; only go ahead if it's the same part.
    if (hist.state !== s) return setMsg("The map changed while the warning was open, so nothing was deleted.", "error");
    const res = deleteParts(s.parts, [p]);
    const remapped = remapContested(s.contested, res.kept);
    // Province borders that lay in the deleted part go with it.
    const owners = lineCarry(s.parts, s.lines ?? [], s.contested).owners;
    const keptLines = (s.lines ?? []).filter((_, l) => owners[l] !== p);
    setParts(
      `Delete part ${p + 1}`,
      res.parts,
      `del-lines:${p}`,
      res.kept.map((k) => s.styles[k] ?? OWN_COLOUR),
      res.kept.map((k) => s.labels[k] ?? ""),
      remapped.contested,
      res.kept.map((k) => s.locked[k] ?? true),
      res.kept.map((k) => s.labelHidden[k] === true),
      s.owners && res.kept.map((k) => s.owners![k]),
    );
    if (keptLines.length !== (s.lines ?? []).length) hist.apply(`Delete part ${p + 1}`, { ...hist.state, lines: keptLines }, `del-lines:${p}`);
    tsel.selection.clear();
    tsel.selPart = -1;
    setMsg(`${name} deleted (undo brings it back).`);
    changed();
  }
  /** Snap to neighbour (spot.ts): the vertices near the spot onto the border of the other regions it involves, one undo step. */
  function snapToSpot(): void {
    if (!spot) return;
    const others = neighbours.filter((n) => spot.regions.includes(n.id as string));
    const res = snapToNeighbours(parts(), others.flatMap((n) => polygonsOf(n.geometry)), spot);
    if (!res) return setMsg("Nothing near the spot is close enough to the neighbouring border to snap. Draw the outline over the border by hand.", "error");
    if (countVertices(res.parts) > vertexCap) return setMsg(`Snapping would go over the ${vertexCap.toLocaleString()}-vertex limit.`, "error");
    const prob = ringProblem(res.parts);
    if (prob && !ringProblem(parts())) return setMsg(`Can't snap: ${prob.message.toLowerCase()} Draw the outline over the border by hand.`, "error");
    setParts("Snap to neighbour", res.parts);
    const names = others.map((n) => `"${n.properties.name?.trim() || n.id}"`).join(" and ");
    setMsg(`Snapped ${res.moved} vertices onto the border of ${names}${res.added ? `, with ${res.added} added along it` : ""}. Undo (Ctrl+Z) puts them back. Save, then Check again on the Health tab.`, "ok");
    changed();
  }
  function nudge(dxPx: number, dyPx: number): void {
    const dLon = dxPx / cam.view.k;
    const dLat = -dyPx / (cam.view.k * ky);
    if (tsel.selection.size) {
      const refs = glued([...tsel.selection.values()]);
      const keys = new Set(refs.map(vkey));
      const next = parts().map((rings, p) => rings.map((ring, r) => ring.map((pt, i) => (keys.has(vkey({ p, r, i })) ? ([pt[0] + dLon, Math.max(-90, Math.min(90, pt[1] + dLat))] as Position) : pt))));
      const prob = ringProblem(next, refs);
      if (prob) return setMsg(prob.message, "error");
      // Same parts, same count: the province borders pinned to the nudged vertices go with them.
      const lb = lineBase(parts());
      hist.apply("Nudge", { ...hist.state, parts: next, lines: carryLines(lb.baseLines, lb.carry, parts(), next, []) }, "nudge");
    } else if (parts().length) {
      const one = tsel.selPart >= 0 && !!parts()[tsel.selPart];
      const plan = moveSet(one ? tsel.selPart : null);
      if ("refused" in plan) return setMsg(plan.refused, "error");
      const moved = translate(parts(), plan.parts, dLon, dLat);
      const lb = lineBase(parts());
      hist.apply(one ? "Nudge part" : "Nudge shape", { ...hist.state, parts: moved, lines: carryLines(lb.baseLines, lb.carry, parts(), moved, plan.parts) }, one ? "nudge-part" : "nudge");
    }
    changed();
  }
  /** Ctrl+Z / Ctrl+Y mid-drag (a vertex, border point or part still held): ignored, the drag ends first. */
  function undo(): void {
    if (hist.dragging) return;
    if (gest.drawing) {
      gest.drawing = null;
      return changed();
    }
    if (hist.undo()) setMsg("Undone.");
    tsel.selection.clear();
    changed();
  }
  function redo(): void {
    if (hist.dragging) return;
    if (hist.redo()) setMsg("Redone.");
    tsel.selection.clear();
    changed();
  }
  /** Whether coast lines are snap targets right now. */
  const coastActive = () => !!prefs.coast && prefs.coastOn && prefs.snapOn;
  function toggleCoast(): void {
    if (!prefs.coast) return;
    prefs.coastOn = !prefs.coastOn;
    tryStorage(() => localStorage.setItem(COAST_PREF, prefs.coastOn ? "on" : "off"), undefined);
    prefs.ringCache.version = -1;
    gest.snapHint = null;
    if (prefs.coastOn && !prefs.snapOn) toggleSnap();
    setMsg(
      prefs.coastOn
        ? "Coast snapping on: points also snap to the coastline (amber) where no part or map is in reach. Click two points on the coast to follow it; hold Ctrl to place a point freely."
        : "Coast snapping off: points snap to parts and maps only.",
    );
    draw();
    updateStatus();
  }

  function toggleGrid(): void {
    prefs.gridOn = !prefs.gridOn;
    draw();
    updateStatus();
  }

  const simplifyTol = () => 0.001 * Math.pow(3000, Number(simpRange.value) / 100);
  function toggleSimplify(show = simpPanel.hidden): void {
    simpPanel.hidden = !show;
    simplifyBtn.setAttribute("aria-pressed", String(show));
    simplifyPreview = show ? simplifyParts(parts(), simplifyTol(), ky).parts : null;
    if (show) updateSimplify();
    draw();
  }
  function updateSimplify(): void {
    const res = simplifyParts(parts(), simplifyTol(), ky);
    simplifyPreview = res.parts;
    simpInfo.textContent = `${countVertices(parts()).toLocaleString()} → ${countVertices(res.parts).toLocaleString()} vertices (tolerance ≈ ${(simplifyTol() * cam.view.k).toFixed(1)} px at this zoom)${res.kept ? ` · ${res.kept} ring(s) kept as they were, simplifying them would make them cross` : ""}`;
    draw();
  }
  simpRange.addEventListener("input", updateSimplify);
  function applySimplify(): void {
    const res = simplifyParts(parts(), simplifyTol(), ky);
    const before = countVertices(parts());
    setParts("Simplify", res.parts);
    toggleSimplify(false);
    setMsg(`Simplified: ${before} → ${countVertices(res.parts)} vertices.`, "ok");
    changed();
  }
  function smooth(): void {
    if (!parts().length) return;
    const next = smoothParts(parts());
    if (!next) return setMsg(`Smoothing would go over the ${MAX_VERTICES.toLocaleString()}-vertex limit.`, "error");
    const prob = ringProblem(next);
    if (prob) return setMsg(`Can't smooth: ${prob.message.toLowerCase()}`, "error");
    setParts("Smooth", next);
    const n = countVertices(next);
    setMsg(`Smoothed: ${n.toLocaleString()} vertices.${n >= WARN_VERTICES ? ` Close to the ${MAX_VERTICES.toLocaleString()} limit.` : ""}`, n >= WARN_VERTICES ? "error" : "ok");
    changed();
  }

  /** The lines as they are and what carries them, for a drag that starts from `base` parts. */
  function lineBase(base: Parts): { baseLines: Position[][]; carry: LineCarry } {
    const baseLines = hist.state.lines ?? [];
    return { baseLines, carry: lineCarry(base, baseLines, hist.state.contested) };
  }
  /** Snap targets for dragging `refs`: everything but the rings they belong to (so nothing snaps to itself). */
  function dragSnap(base: Parts, refs: VRef[]): { rings: SnapRing[]; skip: (ring: number) => boolean } {
    const rings = [...partRings(base), ...lineRings(), ...shownNbRings(), ...coastRings()];
    const moving = new Set(refs.map((q) => `${q.p}:${q.r}`));
    return {
      rings,
      skip: (i) => {
        const src = rings[i].src;
        return src.kind === "part" && moving.has(`${src.p}:${src.r}`);
      },
    };
  }

  /* ── Pointer input ── */
  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  canvas.addEventListener("pointerdown", (e) => {
    canvas.focus();
    hideMenu();
    const { x, y } = local(e);
    pointers.set(e.pointerId, { x, y });
    canvas.setPointerCapture(e.pointerId);
    if (pointers.size === 2) {
      // Pinch: abandon whatever the first finger started.
      if (gest.drag && gest.drag.kind !== "pan" && hist.dragging) hist.cancel();
      gest.drag = null;
      tsel.problem = null;
      endClashDrag();
      gest.snapHint = null;
      const [a, b] = [...pointers.values()];
      gest.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
      draw();
      return;
    }
    if (e.button === 2) return;
    if (e.button === 1 || gest.spaceHeld) {
      e.preventDefault();
      gest.drag = { kind: "pan", x0: x, y0: y, v0: { ...cam.view } };
      canvas.style.cursor = "grabbing";
      return;
    }
    const w0: Position = [wx(x), wy(y)];
    if (simplifyPreview) return;
    if (combineTool.state) return void toggleCombinePart(partsAt(parts(), w0, hist.state.contested), hitBadge(x, y));
    const free = e.ctrlKey || e.metaKey;
    if (tsel.tool === "polygon") {
      const sn = free ? null : snapAt(w0);
      const at = sn ? sn.pos : w0;
      if (!gest.drawing) {
        gest.drawing = [at];
        gest.drawSnaps = [sn];
        gest.strokeAt = [];
      } else if (closesAt(x, y)) {
        // Closing on the first point: follow the border back to it when both ends are on one.
        const tr = free ? [] : traceTo(gest.drawSnaps[0]);
        gest.traceFlip = false;
        return void finishRing(closedAt([...gest.drawing, ...tr.map((t) => t.pos)], w0[0]));
      } else {
        const last = gest.drawing[gest.drawing.length - 1];
        if (Math.hypot(sx(last[0]) - sx(at[0]), sy(last[1]) - sy(at[1])) > 2) {
          for (const t of traceTo(sn)) {
            gest.drawing.push(t.pos);
            gest.drawSnaps.push(t);
          }
          gest.drawing.push(at);
          gest.drawSnaps.push(sn);
        }
      }
      gest.traceFlip = false;
      return draw();
    }
    if (tsel.tool === "freehand") {
      // An open line (Keep open): tapping its first point closes it.
      if (gest.drawing && !lineTarget() && closesAt(x, y)) return void closeOpenLine(w0[0]);
      gest.drag = { kind: "free", pts: [w0] };
      return draw();
    }
    if (tsel.tool === "fill") return void fillAt(w0);
    // Select tool.
    gest.edgePick = null;
    if (tsel.selLine >= 0 && !simplifyPreview) {
      const lh = hitLinePoint(x, y);
      if (lh) {
        const lines = hist.state.lines ?? [];
        if (lh.mid) {
          // A midpoint of the selected border: insert a point there and drag it.
          const next = lines.map((l) => l.map(([qx, qy]) => [qx, qy] as Position));
          next[tsel.selLine].splice(lh.k + 1, 0, [lh.pos[0], lh.pos[1]]);
          hist.begin();
          hist.preview({ ...hist.state, lines: next });
          gest.drag = { kind: "lvertex", l: tsel.selLine, k: lh.k + 1, base: next, x0: x, y0: y, moved: true, ...lineDragSnap(tsel.selLine) };
          return changed();
        }
        if (e.altKey) return deleteLinePoint(tsel.selLine, lh.k);
        hist.begin();
        gest.drag = { kind: "lvertex", l: tsel.selLine, k: lh.k, base: lines, x0: x, y0: y, moved: false, ...lineDragSnap(tsel.selLine) };
        return draw();
      }
    }
    const v = hitVertex(x, y);
    if (v) {
      if (e.altKey) return deleteRefs([v]);
      const k = vkey(v);
      const was = tsel.selection.has(k);
      if (!was) {
        if (!e.shiftKey) tsel.selection.clear();
        tsel.selection.set(k, v);
      }
      const chosen = [...tsel.selection.values()];
      // Attached vertices (other parts' vertices on the same spot) come along, unless Ctrl pulls this one free.
      const refs = free ? chosen : glued(chosen);
      const vp = parts()[v.p][v.r][v.i];
      beginClashDrag(refs.map((r) => r.p));
      hist.begin();
      gest.drag = {
        kind: "vertex",
        base: parts(),
        refs,
        grab: v,
        x0: x,
        y0: y,
        w0: [nearest(vp[0], w0[0]), vp[1]],
        moved: false,
        label: chosen.length > 1 ? `Move ${chosen.length} vertices` : "Move vertex",
        toggle: was && e.shiftKey,
        ...dragSnap(parts(), refs),
        ...lineBase(parts()),
      };
      return draw();
    }
    const m = hitMidpoint(x, y);
    if (m) {
      // On a shared border the vertex goes into both sides, attached.
      const edges = [{ p: m.p, r: m.r, i: m.i }, ...(free ? [] : sharedEdges(parts(), m.p, m.r, m.i, glue().index))];
      if (countVertices(parts()) + edges.length > vertexCap) return setMsg(`That would go over the ${MAX_VERTICES.toLocaleString()}-vertex limit.`, "error");
      beginClashDrag(edges.map((q) => q.p));
      hist.begin();
      const ins = edges.length > 1 ? insertOnEdges(parts(), edges, m.pos) : (({ parts: ps, v: nv }) => ({ parts: ps, refs: [nv] }))(insertVertex(parts(), m.p, m.r, m.i, m.pos));
      const grab = ins.refs.find((q) => q.p === m.p && q.r === m.r) ?? ins.refs[0];
      hist.preview({ ...hist.state, parts: ins.parts });
      tsel.selection = new Map([[vkey(grab), grab]]);
      gest.drag = {
        kind: "vertex",
        base: ins.parts,
        refs: ins.refs,
        grab,
        x0: x,
        y0: y,
        w0: [nearest(m.pos[0], w0[0]), m.pos[1]],
        moved: true,
        label: "Insert vertex",
        toggle: false,
        ...dragSnap(ins.parts, ins.refs),
        ...lineBase(ins.parts),
      };
      changed();
      return;
    }
    // On a province border (and not on an outline): a click selects it, a drag draws a selection box.
    if (!e.altKey && !hitEdge(x, y) && hitBorder(x, y) >= 0) {
      gest.drag = { kind: "box", x0: x, y0: y, x1: x, y1: y, add: e.shiftKey };
      return;
    }
    // On a line: a click selects its ring, a drag falls through to the usual part move / box select.
    if (!e.altKey) gest.edgePick = hitEdge(x, y);
    const here = partsAt(parts(), w0, hist.state.contested);
    const badge = hitBadge(x, y);
    if (e.altKey && here.length) {
      // Alt+click: the next part under the pointer (topmost first, wrapping round).
      const same = tsel.cycle && Math.hypot(tsel.cycle.x - x, tsel.cycle.y - y) < 4 && tsel.cycle.list.join() === here.join();
      const i = same ? (tsel.cycle!.i + 1) % here.length : (here.indexOf(tsel.selPart) + 1) % here.length;
      tsel.cycle = { x, y, list: here, i };
      selectPart(here[i], `Part ${here[i] + 1} (${i + 1} of ${here.length} here, Alt+click for the next)`);
      return;
    }
    // A click keeps the selected part when it's under the pointer (picked with Alt+click), else takes the topmost.
    const p = badge >= 0 ? badge : here.includes(tsel.selPart) ? tsel.selPart : (here[0] ?? -1);
    if (p >= 0) {
      tsel.cycle = null;
      if (e.shiftKey && !e.ctrlKey && !e.metaKey) return togglePick(p);
      const i = here.indexOf(p);
      if (tsel.picked.length && !pickedNow().includes(p)) tsel.picked = [];
      selectPart(p, here.length > 1 && i >= 0 ? `Part ${p + 1} (${i + 1} of ${here.length} here, Alt+click for the next)` : "");
      const whole = e.ctrlKey || e.metaKey;
      const plan = moveSet(whole ? null : p);
      // Locked: the drag draws a selection box instead (to pick the part's vertices), and says why.
      if ("refused" in plan) {
        gest.drag = { kind: "box", x0: x, y0: y, x1: x, y1: y, add: e.shiftKey, refused: plan.refused };
        return;
      }
      const moving = plan.parts;
      beginClashDrag(moving ?? parts().map((_, k) => k));
      hist.begin();
      const baseLines = hist.state.lines ?? [];
      gest.drag = { kind: "shape", base: parts(), part: moving, w0, moved: false, baseLines, carry: lineCarry(parts(), baseLines, hist.state.contested) };
      canvas.style.cursor = "move";
      return;
    }
    gest.drag = { kind: "box", x0: x, y0: y, x1: x, y1: y, add: e.shiftKey };
  });

  canvas.addEventListener("pointermove", (e) => {
    const cr = canvas.getBoundingClientRect();
    pinsLayer.hover(e.clientX - cr.left, e.clientY - cr.top, offsets());
    const { x, y } = local(e);
    gest.cursor = [wx(x), wy(y)];
    const pt = pointers.get(e.pointerId);
    if (pt) {
      pt.x = x;
      pt.y = y;
    }
    if (gest.pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      cam.view.cx -= (mx - gest.pinch.mx) / cam.view.k;
      cam.view.cy += (my - gest.pinch.my) / (cam.view.k * ky);
      if (gest.pinch.d > 0 && d > 0) zoomAt(d / gest.pinch.d, mx, my);
      gest.pinch = { d, mx, my };
      return draw();
    }
    const free = e.ctrlKey || e.metaKey;
    if (tsel.tool === "polygon" || tsel.tool === "freehand") {
      const sn = free || simplifyPreview ? null : snapAt(gest.cursor);
      gest.snapHint = sn ? { snap: sn, rings: snapRings() } : null;
    }
    if (!gest.drag) {
      if (tsel.tool === "select") {
        const over = hitVertex(x, y) || hitMidpoint(x, y) || hitEdge(x, y);
        const under = gest.cursor ? partAt(parts(), gest.cursor, hist.state.contested) : -1;
        canvas.style.cursor = gest.spaceHeld ? "grab" : over ? "pointer" : under >= 0 && hist.state.locked[under] === false ? "move" : "default";
        setHoverPart(under);
      }
      return draw();
    }
    if (gest.drag.kind === "pan") {
      cam.view.cx = gest.drag.v0.cx - (x - gest.drag.x0) / cam.view.k;
      cam.view.cy = Math.max(-90, Math.min(90, gest.drag.v0.cy + (y - gest.drag.y0) / (cam.view.k * ky)));
      cam.touched = true;
      return draw();
    }
    if (gest.drag.kind === "box") {
      gest.drag.x1 = x;
      gest.drag.y1 = y;
      if (gest.drag.refused && Math.hypot(x - gest.drag.x0, y - gest.drag.y0) >= 3) {
        setMsg(gest.drag.refused, "error");
        gest.drag.refused = "";
      }
      return draw();
    }
    if (gest.drag.kind === "free") {
      const last = gest.drag.pts[gest.drag.pts.length - 1];
      if (Math.hypot(sx(last[0]) - x, sy(last[1]) - y) >= 2) gest.drag.pts.push([wx(x), wy(y)]);
      return draw();
    }
    if (gest.drag.kind === "lvertex") {
      if (!gest.drag.moved && Math.hypot(x - gest.drag.x0, y - gest.drag.y0) < 3) return;
      gest.drag.moved = true;
      let at: Position = [gest.cursor[0], gest.cursor[1]];
      gest.snapHint = null;
      if (prefs.snapOn && !free) {
        const t = findSnap(gest.drag.rings, at, scale(), SNAP_PX, gest.drag.skip);
        if (t) {
          at = t.pos;
          gest.snapHint = { snap: t, rings: gest.drag.rings };
        }
      }
      const old = gest.drag.base[gest.drag.l][gest.drag.k];
      at = [nearest(at[0], old[0]), Math.max(-90, Math.min(90, at[1]))];
      const { l: dl, k: dk, base: dbase } = gest.drag;
      const moved = at;
      hist.preview({ ...hist.state, lines: dbase.map((q, i) => (i === dl ? q.map((pt, j) => (j === dk ? moved : pt)) : q)) });
      return changed();
    }
    if (gest.drag.kind === "shape") {
      gest.drag.moved = true;
      const next = translate(gest.drag.base, gest.drag.part, gest.cursor[0] - gest.drag.w0[0], gest.cursor[1] - gest.drag.w0[1]);
      hist.preview({ ...hist.state, parts: next, lines: carryLines(gest.drag.baseLines, gest.drag.carry, gest.drag.base, next, gest.drag.part) });
      return changed();
    }
    // Vertex drag.
    if (!gest.drag.moved && Math.hypot(x - gest.drag.x0, y - gest.drag.y0) < 3) return;
    gest.drag.moved = true;
    let dLon = gest.cursor[0] - gest.drag.w0[0];
    let dLat = gest.cursor[1] - gest.drag.w0[1];
    gest.snapHint = null;
    if (prefs.snapOn && !free) {
      const g0 = gest.drag.base[gest.drag.grab.p][gest.drag.grab.r][gest.drag.grab.i];
      const want: Position = [g0[0] + dLon, g0[1] + dLat];
      const t = snapIn(gest.drag.rings, want, gest.drag.skip);
      if (t) {
        dLon = t.pos[0] - g0[0];
        dLat = t.pos[1] - g0[1];
        gest.snapHint = { snap: t, rings: gest.drag.rings };
      }
    }
    const refs = gest.drag.refs;
    // Only the rings holding a dragged vertex are rebuilt (indices per ring, no string keys: a 70,000-vertex ring would allocate 70,000 of them per move).
    const moved = new Map<string, Set<number>>();
    for (const v of refs) {
      const k = `${v.p}:${v.r}`;
      (moved.get(k) ?? moved.set(k, new Set()).get(k)!).add(v.i);
    }
    const next = gest.drag.base.map((rings, p) =>
      rings.map((ring, r) => {
        const at = moved.get(`${p}:${r}`);
        return at ? ring.map((q, i) => (at.has(i) ? ([q[0] + dLon, Math.max(-90, Math.min(90, q[1] + dLat))] as Position) : q)) : ring;
      }),
    );
    tsel.problem = ringProblem(next, refs);
    hist.preview({ ...hist.state, parts: next, lines: carryLines(gest.drag.baseLines, gest.drag.carry, gest.drag.base, next, []) });
    changed();
  });

  const endPointer = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    if (gest.pinch) {
      if (pointers.size < 2) gest.pinch = null;
      return;
    }
    const d = gest.drag;
    gest.drag = null;
    if (d?.kind === "vertex" || d?.kind === "lvertex") gest.snapHint = null;
    if (!d) return;
    if (d.kind === "pan") canvas.style.cursor = gest.spaceHeld ? "grab" : "default";
    if (d.kind === "box") {
      const [x0, x1] = [Math.min(d.x0, d.x1), Math.max(d.x0, d.x1)];
      const [y0, y1] = [Math.min(d.y0, d.y1), Math.max(d.y0, d.y1)];
      if (!d.add) tsel.selection.clear();
      // A plain click on empty map clears the selected part too.
      // (Not a click on a locked part: that click selected it.)
      const click = x1 - x0 <= 2 && y1 - y0 <= 2;
      if (click && !d.add && d.refused === undefined && !gest.edgePick) selectPart(-1);
      if (click) {
        const bl = hitBorder(d.x0, d.y0);
        if (bl >= 0 && !gest.edgePick) tsel.selLine = bl;
        else if (!gest.edgePick && !d.add) tsel.selLine = -1;
      }
      if (click && gest.edgePick) pickRing(gest.edgePick, d.add);
      gest.edgePick = null;
      if (x1 - x0 > 2 || y1 - y0 > 2) {
        const cl = wx((x0 + x1) / 2);
        parts().forEach((rings, p) =>
          rings.forEach((ring, r) =>
            ring.forEach((q, i) => {
              const X = sx(nearest(q[0], cl));
              const Y = sy(q[1]);
              if (X >= x0 && X <= x1 && Y >= y0 && Y <= y1) tsel.selection.set(vkey({ p, r, i }), { p, r, i });
            }),
          ),
        );
      }
      return changed();
    }
    if (d.kind === "free") {
      // Simplify the sketch: Douglas–Peucker at about 2 screen pixels.
      const tol = 2 / cam.view.k;
      const simple = (pts: Position[]) => simplifyRing(pts.map(([px, py]) => [px, py * ky]), tol).map(([px, py]) => [px, py / ky] as Position);
      // Stretches drawn along a border follow that border's own vertices (unless snapping is off or Ctrl is held).
      const follow = prefs.snapOn && !(e.ctrlKey || e.metaKey);
      // (The coast at about the sketch's own precision, so following it adds no more points than drawing would.)
      const rings = [...snapRings().filter((r) => r.src.kind !== "coast"), ...coastRings(tol / 2)];
      const traced = (closedRing: boolean) => followBorders(d.pts, (q) => snapIn(rings, q, extendSkip), rings, ky, tol, closedRing).pts;
      if (lineTarget()) {
        if (d.pts.length < 2) return draw();
        const line = follow ? traced(false) : douglasPeucker(d.pts.map(([px, py]) => [px, py * ky]), tol).map(([px, py]) => [px, py / ky] as Position);
        if (!finishLine(line)) draw();
        return;
      }
      if (!lineTarget() && (prefs.keepOpen || gest.drawing)) {
        // Keep open: the stroke joins the open line, and closes it when it ends at the first point.
        if (d.pts.length < 2) return draw();
        const part = follow ? traced(false) : simple(d.pts);
        if (part.length < 2) return draw();
        const sxs = part.map((q) => sx(q[0]));
        const sys = part.map((q) => sy(q[1]));
        if (!gest.drawing && Math.max(Math.max(...sxs) - Math.min(...sxs), Math.max(...sys) - Math.min(...sys)) < MIN_STROKE) {
          setMsg("That stroke was too short to be an outline, so nothing was drawn.", "error");
          return draw();
        }
        if (!gest.drawing) {
          gest.drawing = [];
          gest.strokeAt = [];
        }
        gest.strokeAt.push(gest.drawing.length);
        gest.drawing.push(...part);
        gest.drawSnaps = gest.drawing.map(() => null);
        const end = gest.drawing[gest.drawing.length - 1];
        if (gest.drawing.length >= 4 && Math.hypot(sx(nearest(gest.drawing[0][0], end[0])) - sx(end[0]), sy(gest.drawing[0][1]) - sy(end[1])) <= CLOSE_R) return void closeOpenLine(end[0]);
        setMsg("");
        return changed();
      }
      if (d.pts.length < 3) return draw();
      const xs = d.pts.map((q) => sx(q[0]));
      const ys = d.pts.map((q) => sy(q[1]));
      if (Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < MIN_STROKE) {
        setMsg("That stroke was too short to be an outline, so nothing was drawn.", "error");
        return draw();
      }
      // A stroke that overshoots its start and crosses itself there is trimmed back to the loop; it closes only here, on release.
      if (!finishRing(trimStrokeOvershoot(follow ? traced(true) : simple(d.pts), ky))) draw();
      return;
    }
    if (d.kind === "lvertex") {
      if (d.moved) hist.commit("Move border point");
      else hist.cancel();
      return changed();
    }
    if (d.kind === "shape") {
      canvas.style.cursor = "default";
      if (d.moved) hist.commit(d.part === null ? "Move map" : d.part.length > 1 ? "Move part and its zones" : "Move part");
      else {
        hist.cancel();
        if (gest.edgePick) pickRing(gest.edgePick, e.shiftKey);
      }
      gest.edgePick = null;
      endClashDrag();
      return changed();
    }
    if (d.kind === "vertex") {
      if (tsel.problem) {
        // Refuse the drop: snap back.
        hist.cancel();
        setMsg(tsel.problem.message + " The vertex went back.", "error");
        tsel.problem = null;
      } else if (d.moved) {
        hist.commit(d.label);
        setMsg("");
      } else {
        hist.cancel();
        if (d.toggle) tsel.selection.delete(vkey(d.grab));
      }
      endClashDrag();
      changed();
    }
  };
  canvas.addEventListener("pointerup", endPointer);
  canvas.addEventListener("pointercancel", endPointer);
  canvas.addEventListener("pointerleave", () => {
    gest.cursor = null;
    if (!gest.drag) gest.snapHint = null;
    setHoverPart(-1);
    draw();
  });
  canvas.addEventListener("dblclick", (e) => {
    if (tsel.tool !== "polygon" || !gest.drawing) return;
    e.preventDefault();
    // The double-click's second click added a point on top of the previous one; drop only that trailing duplicate so traced border vertices stay intact.
    const pts = gest.drawing.slice();
    while (pts.length >= 2) {
      const a = pts[pts.length - 2];
      const b = pts[pts.length - 1];
      if (Math.hypot(sx(b[0]) - sx(a[0]), sy(b[1]) - sy(a[1])) > 3) break;
      pts.pop();
    }
    if (lineTarget()) {
      if (pts.length >= 2) finishLine(pts);
    } else if (pts.length >= 3) finishRing(pts);
  });
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const { x, y } = local(e);
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      zoomAt(Math.exp(-dy * 0.002), x, y);
    },
    { passive: false },
  );

  /* ── Context menu: right-click → Delete ── */
  function hideMenu(): void {
    ctxMenu.hidden = true;
  }
  /** Backspace or right-click while drawing: take back the last point (repeatable, back to nothing). */
  function undoDrawPoint(): void {
    if (!gest.drawing) return;
    if (tsel.tool === "freehand" && gest.strokeAt.length) gest.drawing.length = Math.min(gest.drawing.length, gest.strokeAt.pop()!);
    else gest.drawing.pop();
    gest.drawSnaps.length = gest.drawing.length;
    if (!gest.drawing.length) gest.drawing = null;
    draw();
  }
  canvas.addEventListener("contextmenu", (e) => {
    e.preventDefault(); // the browser menu never opens on the map
    if (gest.drawing) {
      hideMenu();
      return undoDrawPoint();
    }
    if (tsel.tool !== "select") return;
    const { x, y } = local(e);
    const v = hitVertex(x, y);
    if (!v) {
      // Inside a part: offer to delete the whole part.
      const here = partsAt(parts(), [wx(x), wy(y)], hist.state.contested);
      const badge = hitBadge(x, y);
      const p = badge >= 0 ? badge : here.includes(tsel.selPart) ? tsel.selPart : (here[0] ?? -1);
      if (p < 0) return hideMenu();
      selectPart(p);
      ctxMenu.replaceChildren(
        h("button", { type: "button", role: "menuitem", className: "danger-item", textContent: `Delete part ${p + 1}…`, onclick: () => (hideMenu(), void askDeletePart(p)) }),
      );
      ctxMenu.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      ctxMenu.hidden = false;
      (ctxMenu.firstElementChild as HTMLElement).focus();
      return;
    }
    const refs = tsel.selection.has(vkey(v)) && tsel.selection.size > 1 ? [...tsel.selection.values()] : [v];
    ctxMenu.replaceChildren(
      h("button", { type: "button", role: "menuitem", textContent: refs.length > 1 ? `Delete ${refs.length} vertices` : "Delete", onclick: () => (hideMenu(), deleteRefs(refs)) }),
    );
    ctxMenu.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    ctxMenu.hidden = false;
    (ctxMenu.firstElementChild as HTMLElement).focus();
  });

  /* ── Keyboard ── */
  dlg.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && !(t instanceof HTMLInputElement && ["range", "checkbox", "color"].includes(t.type));
    const mod = e.ctrlKey || e.metaKey;
    if (typing) return; // native editing and undo inside text fields
    // Menus, popovers and other dialogs (Help, History, …) own their keys; controls that use the arrows or Home/End
    // themselves (grips, tabs, sliders, toolbars) keep those keys, so they never nudge the map's parts.
    const owner = t.closest('[role="menu"], [popover], dialog');
    if (owner && owner !== dlg) return;
    if (/^(Arrow|Home$|End$|PageUp$|PageDown$)/.test(e.key) && t.closest('[role="separator"], [role="tablist"], [role="tab"], [role="toolbar"], [role="slider"], [role="radiogroup"], [role="listbox"], [role="menubar"], input[type="range"], input[type="radio"]')) return;
    if (e.key === "Escape" && (pinTool.escape() || routeTool.escape() || commentTool.escape())) {
      e.preventDefault();
      return e.stopPropagation();
    }
    if (!mod && !e.altKey && routeTool.key(e)) {
      e.preventDefault();
      return e.stopPropagation();
    }
    if ((e.key === "i" || e.key === "I") && !mod && !e.altKey) {
      e.preventDefault();
      palette.run("pin", () => void pinTool.toggle());
      return;
    }
    if ((e.key === "r" || e.key === "R") && !mod && !e.altKey) {
      e.preventDefault();
      palette.run("route", () => void routeTool.toggle());
      return;
    }
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      return e.shiftKey ? redo() : undo();
    }
    if (mod && e.key.toLowerCase() === "y") {
      e.preventDefault();
      return redo();
    }
    if (e.key === " ") {
      if (t.tagName === "BUTTON") return;
      e.preventDefault();
      gest.spaceHeld = true;
      canvas.style.cursor = "grab";
      return;
    }
    // Enter on a focused button (Combine's Cancel, a panel's own buttons) presses that button.
    const pressable = e.key === "Enter" && !!t.closest("button, a[href], summary, [role='button']");
    if (e.key === "Enter" && combineTool.state && !gest.drawing && !pressable) {
      e.preventDefault();
      return applyCombine();
    }
    if (e.key === "Enter" && gest.drawing && !pressable) {
      e.preventDefault();
      return void (lineTarget() ? finishLine(gest.drawing) : finishRing(gest.drawing));
    }
    if (e.key === "Backspace" && gest.drawing) {
      e.preventDefault();
      return undoDrawPoint();
    }
    if (e.key === "Tab" && gest.drawing && tsel.tool === "polygon" && !mod) {
      // Trace the other way round the border the next click follows.
      e.preventDefault();
      gest.traceFlip = !gest.traceFlip;
      return draw();
    }
    if ((e.key === "Delete" || e.key === "Backspace") && tsel.tool === "select" && tsel.selection.size) {
      e.preventDefault();
      // A fully selected outline is a whole part: that goes through the same warning as deleting the part.
      const outlines = fullyChosenRings(parts(), [...tsel.selection.values()]).filter((q) => q.r === 0);
      if (outlines.length === 1) return void askDeletePart(outlines[0].p);
      if (outlines.length > 1) return setMsg("Several whole outlines are selected. Select one outline at a time to delete a part.", "error");
      return deleteRefs([...tsel.selection.values()]);
    }
    if ((e.key === "Delete" || e.key === "Backspace") && tsel.tool === "select" && tsel.selLine >= 0 && !tsel.selection.size && !gest.drawing) {
      e.preventDefault();
      return deleteBorder(tsel.selLine);
    }
    if ((e.key === "Delete" || e.key === "Backspace") && tsel.tool === "select" && tsel.selPart >= 0 && !gest.drawing) {
      e.preventDefault();
      return void askDeletePart(tsel.selPart);
    }
    if (e.key.startsWith("Arrow") && tsel.tool === "select" && !mod) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      return nudge(e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0, e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0);
    }
    if (mod || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === "v") setTool("select");
    else if (k === "p") setTool("polygon");
    else if (k === "f") setTool("freehand");
    else if (k === "b") setTool("fill");
    else if (k === "g") toggleGrid();
    else if (k === "s") toggleSnap();
    else if (k === "k" && tsel.tool === "freehand" && !lineTarget()) toggleKeepOpen();
    else if (k === "l" && tsel.selPart >= 0) togglePartLock(tsel.selPart);
    else if ((e.key === "]" || e.key === "[") && tsel.selPart >= 0 && !gest.drawing) moveLayer(tsel.selPart, e.key === "]" ? 1 : -1);
    else if (k === "c" && !gest.drawing) palette.run("combine", () => openCombineParts());
    else if (k === "e" && !gest.drawing) palette.run("extend", () => startExtend());
    else if (k === "o") toggleCoast();
    else if (e.key === "+" || e.key === "=") zoomAt(ZOOM_STEP, size().vw / 2, size().h / 2);
    else if (e.key === "-") zoomAt(1 / ZOOM_STEP, size().vw / 2, size().h / 2);
    else if (e.key === "0" && !gest.drawing) fitNow();
    else if (e.key === "?") showHelp();
  });
  dlg.addEventListener("keyup", (e) => {
    if (e.key === " ") {
      gest.spaceHeld = false;
      canvas.style.cursor = "default";
    }
  });
  // Esc: cancel the outline being drawn first; only then close (asking if there are unsaved changes).
  dlg.addEventListener("cancel", (e) => {
    e.preventDefault();
    // Mid-drag (a vertex, border point or part still held): Esc drops the move and puts it back, nothing else.
    if (gest.drag && gest.drag.kind !== "pan" && hist.dragging) {
      hist.cancel();
      if (gest.drag.kind === "shape") canvas.style.cursor = "default";
      gest.drag = null;
      tsel.problem = null;
      endClashDrag();
      gest.snapHint = null;
      gest.edgePick = null;
      setMsg("Move cancelled.");
      return changed();
    }
    if (!ctxMenu.hidden) return hideMenu();
    if (!overlays.panel.hidden) return overlays.close();
    if (viewSw.close()) return;
    if (combineTool.state) return closeCombine();
    if (gest.drawing || gest.drag?.kind === "free") {
      gest.drawing = null;
      gest.drag = null;
      setMsg("Outline cancelled.");
      return draw();
    }
    if (tsel.target === "extend" && (tsel.tool === "polygon" || tsel.tool === "freehand")) {
      setMsg("Extend cancelled.");
      return endDraw();
    }
    if (tsel.selection.size) {
      tsel.selection.clear();
      return draw();
    }
    if (tsel.picked.length) return clearPicks();
    if (tsel.selPart >= 0) return selectPart(-1);

    void tryClose();
  });

  function showHelp(): void {
    showShortcutHelp(dlg);
  }

  function embed(): void {
    if (doc.isNew) return alertBox("Save first", "Save the map before copying its embed code: the embed loads the saved map by its id.");
    openEmbedDialog({ region: { id: doc.id, name: hist.state.props.name?.trim() || doc.id, label: hist.state.props.label, hasLegend: hist.state.props.legend.length > 0, hasParts: parts().length > 0 }, slot: slotName, slotTitle: slot.title ?? map?.name ?? slotName });
  }
  /** Preview: the map's embed as readers will see it, with the unsaved changes. */
  function preview(): void {
    openRegionPreview(regionNow(), slot, slot.title ?? map?.name ?? slotName, pinShow(), legendsNow());
  }
  /** History (⋮): the map's saved versions, to look at. Restoring one is done from the Maps list, with the editor closed. */
  function showHistory(): void {
    if (doc.isNew || live || !doc.lastFeature) return;
    openHistory({ gh: o.gh, id: doc.id, path: regionPath(doc.id), feature: doc.lastFeature, map, noRestore: "Close the editor first: restoring saves an older version over this map.", act: async () => {} });
  }
  /** Discard changes (⋮): back to the saved map, as one step that Undo takes back. */
  function discard(): void {
    if (!dirty()) return;
    const base: EditorState = doc.saved ? (JSON.parse(doc.saved) as EditorState) : stateOf(o.feature, undefined, { region: regionName });
    hist.apply("Discard changes", base);
    selectPart(-1);
    changed();
    setMsg("Discarded the unsaved changes. Undo (Ctrl+Z) brings them back.", "ok");
  }

  /* ── Save (save.ts) ── */
  const saver = createSave({
    o,
    doc,
    hist,
    live,
    link,
    slot,
    slotName,
    review,
    propose,
    eraUi,
    nameIn,
    saveBtn,
    pinTool,
    routeTool,
    commentTool,
    palette,
    // Made once the dialog is open (below): read only when saving.
    address: () => address,
    regionName,
    storedLines,
    idFor,
    dirty,
    draftName,
    draftSync,
    dropDraftAndClose,
    renderId,
    renderPinsList,
    syncOwn,
    syncPanel,
    changed,
    setMsg,
    // Created next: called only when saving.
    saveLive: () => liveSave.saveLive(),
  });
  const { cleanLayerGroups, featureOf, keptPinLegend, newEra, save } = saver;

  /* ── Editing several regions together (live-save.ts) ── */
  const liveSave = createLiveSave({
    o,
    doc,
    hist,
    live,
    link,
    liveSources,
    liveMax,
    slot,
    slotName,
    saveBtn,
    // Made once the dialog is open (below): read only when saving.
    address: () => address,
    view: () => cam.view,
    splitNow,
    groupsNow,
    featureOf,
    cleanLayerGroups,
    dirty,
    draftName,
    draftSync,
    dropDraftAndClose,
    syncPanel,
    setMsg,
    close,
    openEditor,
  });
  const { openLiveRegions } = liveSave;

  /* ── Someone else editing the same region ── */
  const presence = startPresence(
    o.gh,
    () => (live ? live.map((x) => x.id) : doc.isNew ? [] : [doc.id]),
    currentUser()?.id,
    (others) => {
      const ids = live ? live.map((x) => x.id) : [doc.id];
      const note = editingNote(others, ids);
      editingBanner.textContent = note;
      editingBanner.hidden = !note;
      top.setOthers([...new Set(ids.flatMap((i) => others.get(i) ?? []))], note);
    },
  );

  /* ── Close ── */
  const beforeUnload = (e: BeforeUnloadEvent) => {
    if (dirty()) e.preventDefault();
  };
  window.addEventListener("beforeunload", beforeUnload);
  async function tryClose(): Promise<void> {
    // A commit in flight finishes first: closing now would drop what it reports (a conflict, the new SHA).
    if (doc.saving) return setMsg("Saving… The editor can close once it's done.");
    if (!(await pinTool.okToLeave()) || !(await routeTool.okToLeave()) || !(await commentTool.okToLeave())) return;
    if (dirty() && !(await confirmBox("Unsaved changes", "Leave the editor and lose the changes you haven't saved?", "Discard changes", "Keep editing"))) return;
    // Closed on purpose (saved, or discarded): nothing to recover. (A crash or a closed tab never gets here, so the draft stays.)
    doc.draftHold = true;
    window.clearTimeout(doc.draftTimer);
    await clearDraft(draftName());
    close();
  }
  function close(): void {
    window.removeEventListener("beforeunload", beforeUnload);
    window.removeEventListener("pagehide", draftFlush);
    document.removeEventListener("visibilitychange", onHide);
    sheetQuery.removeEventListener("change", placeRail);
    palette.dispose();
    hint.dispose();
    side.dispose();
    top.dispose();
    viewSw.dispose();
    stopPinsSent();
    stopPinsWatch();
    stopRoutesWatch();
    stopRender();
    globeSync.stop();
    window.clearTimeout(typingTimer);
    typingTimer = 0;
    window.clearTimeout(chipTimer);
    combineTool.stop();
    draftFlush();
    presence.stop();
    ro.disconnect();
    ovPlace.disconnect();
    frameEl.src = "about:blank";
    dlg.close();
    dlg.remove();
    // Back to the Maps list with this map picked (a map with no file yet: just the list), and the keyboard on its row.
    const mine = !live && !doc.isNew && REGION_ID.test(doc.id);
    address.closed(mine ? routeHash("regions", doc.id) : "#regions");
    if (mine) focusMapRow(doc.id);
  }
  saveBtn.addEventListener("click", () => void save());

  const ro = new ResizeObserver(() => {
    measure();
    if (!cam.touched) fitView();
    draw();
  });
  ro.observe(canvas);

  dlg.addEventListener("close", () => commentTool.dispose());
  dlg.showModal();
  /** The editor's address (editor-route.ts): `#regions/<id>/edit`, or a placeholder for a map with no file yet. */
  const address: EditorAddress = enterEditor(live ? NO_FILE.together : doc.isNew ? NO_FILE.new : doc.id, () => tryClose());
  side.refresh();
  measure();
  fitView();
  if (o.live?.view) {
    cam.view = { ...o.live.view };
    cam.touched = true;
  }
  if (spot) {
    cam.view = spotView(spot, ky, size().vw, size().h);
    cam.touched = true;
  }
  // A new map starts drawing; a saved map without parts (it holds pins) starts on Select, so a click doesn't start an outline.
  setTool(parts().length || !doc.isNew ? "select" : "freehand");
  syncPanel();
  pinsLayer.refresh();
  renderPinsList();
  renderRoutesList();
  if (review) {
    setMsg(`${review.by}: ${review.note ? `“${review.note}”` : "no note"}${review.warning ? ` ${review.warning}` : ""}`);
    msg.title = "The grey outline is the map as it is now. Accept saves this version in its place.";
  } else if (propose) setMsg("Change the map here, then Send suggestion.");
  canvas.focus();
  if (o.openComments) commentTool.toggle(true);
  void draftOffer();
  // Test hook: lets the browser tests read the editor's state; exposes nothing the page doesn't already have.
  (dlg as HTMLDialogElement & { wgeEditor?: unknown }).wgeEditor = editorTestHook({
    hist,
    view: () => cam.view,
    setView: (cx, cy, k) => {
      cam.view = { cx, cy, k };
      cam.touched = true;
      draw();
    },
    sx,
    sy,
    id: () => doc.id,
    selPart: () => tsel.selPart,
    selection: () => tsel.selection,
    clashState,
    snapOn: () => prefs.snapOn,
    coast: () => prefs.coast,
    coastActive,
    drawing: () => gest.drawing,
  });
}
