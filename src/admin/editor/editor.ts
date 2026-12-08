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
  areaPercent,
  checkGeometry,
  closeOverPole,
  closeRing,
  douglasPeucker,
  geometryBounds,
  globeToImage,
  imageToGlobe,
  mapGeometry,
  normalizeWinding,
  openRing,
  polygonsOf,
  round,
  wrapLon,
  wrapLonHalfOpen,
  simplifyRing,
  unwrapRing,
  type Position,
  type RegionGeometry,
} from "../../shared/geo.ts";
import { findClashes, prepare, type Prepared } from "../../shared/clash.ts";
import { formatArea, sphereAreaKm2, validRadius } from "../../shared/measure.ts";
import { paintLayerStack, paintSpec, traceGeometry, traceOutline, traceRing, traceRingOutline, type PaintLayer } from "../../shared/raster.ts";
import { fillUnderLayers, paintSpecOf, partColours, regionPaintLayers, type Clashes, type LayersShown } from "../../shared/region-paint.ts";
import {
  LEGEND_LABEL_MAX,
  LEGEND_MAX,
  LEGEND_TITLE_MAX,
  UNDER_FILL_MIN,
  underFill,
  DEFAULT_FILL_OPACITY,
  OWN_COLOUR,
  REGION_ID,
  flatFit,
  flatMinK,
  pinsBounds,
  checkParts,
  DEFAULT_COLOUR_NAME,
  normalizePartLabels,
  normalizePartLegend,
  normalizePartLabelHidden,
  normalizePartLocked,
  PART_LABEL_MAX,
  PROVINCE_BORDER_MAX,
  regionData,
  NAME_MAX,
  randomId,
  slugify,
  uniqueId,
  type RegionData,
  type RegionFeature,
  type UnderEntry,
} from "../../shared/region.ts";
import { clampPadding } from "../../shared/params.ts";
import { TEXTURE_WIDTHS, type MapMeta, type SlotsFile, type TextureWidth } from "../../shared/types.ts";
import { deviceLimit, nextTier } from "../../shared/tiers.ts";
import { h, switchCtl, switchRow } from "../dom.ts";
import { moreMenu } from "../more-menu.ts";
import { plural, stamp } from "../helpers.ts";
import { icon, iconify, withIcon, type IconName } from "./icons.ts";
import { SHEET_QUERY, sidePanel } from "./sheet.ts";
import { mapLimit, type GitHub } from "../github.ts";
import { regionsPerCommit } from "../../shared/categories.ts";
import { loadMapImage } from "../images.ts";
import { SITE } from "../dom.ts";
import { createOverlayFilter, type OverlayCategory, type OverlayMeta } from "./overlay-filter.ts";
import { flatTiles } from "../../shared/flat-tiles.ts";
import { TILE_LEVELS, levelFor, type TileLevel } from "../../shared/tiles.ts";
import type { RegionMessage } from "../../viewer/contract.ts";
import { alertBox, askText, confirmBox, modal, openEmbedDialog, openRegionPreview, previewUrl, sendRegion } from "../region-dialogs.ts";
import { openHistory } from "../region-history.ts";
import { NO_FILE, enterEditor, focusMapRow, type EditorAddress } from "../editor-route.ts";
import { routeHash } from "../router.ts";
import { topBar } from "./topbar.ts";
import { TOOL_HINTS, hintBar, type Hint } from "./hint.ts";
import { createPalette } from "./palette.ts";
import { activeTool, type ToolFacts } from "./tool-groups.ts";
import { shield, viewSwitches, zoomControls } from "./map-controls.ts";
import { regionPath } from "../regions-store.ts";
import { serialize } from "../../shared/json.ts";
import { account, currentUser } from "../session.ts";
import { editingNote, startPresence } from "./presence.ts";
import { combineKind, combineParts, extendPart, type MergeResult } from "./merge.ts";
import { LINKED_MAX, combineRegions, linkedOwnProps } from "../../shared/combine.ts";
import { MAX_LIVE, applyLinkedNames, linkedNamesOf, liveState, ownEntry, previewLegend, removeLiveEntry, revertLinkedNames, splitLive, type LiveSource } from "./live.ts";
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
  moveLegendEntry,
  partAnchor,
  nextLegendColour,
  partAt,
  partsAt,
  planMove,
  pointSegmentDistance,
  remapContested,
  removeLegendEntry,
  reorderPart,
  cloneState,
  layerTarget,
  ringRefs,
  setLabelHidden,
  setLabelsHidden,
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
  type RingProblem,
  type VRef,
} from "./model.ts";
import { GROUPS_MAX, GROUP_NAME_MAX, GROUP_REGIONS_MAX, flatUnder, groupRegionIds, regionGroups, type LayerGroup } from "../../shared/groups.ts";
import { legendDialog } from "../legend-names.ts";
import { cleanLegend, kindInfo, pinColor, type PinFeature, type PinLegend, type LegendsByMap } from "../../shared/pins.ts";
import { pinIcon, inkFor } from "../../shared/pin-icons.ts";
import { deletePins, movePinsToRegion, onPinsChange, ownPins, pinEntries, pinsWhy } from "../pins.ts";
import { Selection, bulkDeleteDialog, bulkMoveDialog } from "../bulk.ts";
import { createPinsLayer } from "./pins-layer.ts";
import { createPinTool } from "./pin-tool.ts";
import { createRouteTool } from "./route-tool.ts";
import { deleteRoutes, moveRoutesToRegion, onRoutesChange, ownRoutes, routeEntries, routesWhy } from "../routes.ts";
import { linesOf, routeColor, routeKindInfo, type RouteFeature } from "../../shared/routes.ts";
import { lineSample } from "../../shared/route-draw.ts";
import { createCommentTool } from "./comments.ts";
import { keepPinsSent, regionPinShow, sendPins } from "../preview-pins.ts";
import { clearDraft, draftKey, loadDraft, saveDraft, type Draft } from "./draft.ts";
import { Coast, loadCoast, thinTrace, wrapsRound } from "./coast.ts";
import { fillArea, type Barrier } from "./fill.ts";
import { borderLoop, carryLines, posKey, findSnap, followBorders, lineCarry, type LineCarry, insertOnEdges, partRings, sharedEdges, snapRing, traceBetween, vertexIndex, withGlued, type Snap, type SnapRing } from "./snap.ts";
import { askNewEra, eraPanel } from "./era.ts";
import { eraGroup, eraCopy, type Era } from "../../shared/eras.ts";
import { dateText, formatDate, isYear, type Dated } from "../../shared/timeline.ts";
import { snapToNeighbours, spotView, type SpotFocus } from "./spot.ts";
import { createSpotBar, drawSpotRing } from "./spot-ui.ts";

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

type Tool = "select" | "polygon" | "freehand" | "fill";
/** What the polygon and freehand tools draw: a part, a shape to cut away, a split line, land to add to a part or a province border. */
type DrawTarget = "part" | "cut" | "split" | "extend" | "border";

const HANDLE = 5;
const HIT = 8;
/** Screen-pixel radius around a polygon's first point inside which a click closes the outline (the point lights up). */
const CLOSE_R = 14;
/** A freehand stroke smaller than this on screen (px) is a slip, not an outline. */
const MIN_STROKE = 12;
const EDGE_HIT = 6;
const SNAP_PX = 10;
const SNAP_COLOUR = "#4dd0e1";
const SNAP_PREF = "wge.editor.snap";
const KEEP_OPEN_PREF = "wge.editor.keepopen";
/** Gaps up to this many screen pixels between an Extend shape and its part are filled. */
const EXTEND_GAP_PX = 12;
const COAST_PREF = "wge.editor.coast";
/** The map's coastline, drawn while coast snapping is on. */
const COAST_COLOUR = "rgba(255,196,64,.8)";

/** How long after the last change the local draft is written (a closed tab flushes it at once). */
const DRAFT_DELAY_MS = 800;
/** One step of the zoom buttons (and the + / − keys). */
const ZOOM_STEP = 1.25;

/** Git's blob SHA-1 of a text file, to know the file's SHA after our own commit without asking GitHub. */
async function gitBlobSha(text: string): Promise<string> {
  const body = new TextEncoder().encode(text);
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  const d = new Uint8Array(await crypto.subtle.digest("SHA-1", all));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

class Conflict extends Error {}

/** Keyboard and mouse shortcuts, grouped for the "?" dialog: short key to action rows. */
export const SHORTCUT_GROUPS: { title: string; rows: [string, string][] }[] = [
  {
    title: "Tools",
    rows: [
      ["V", "Select tool"],
      ["P", "Polygon tool"],
      ["F", "Freehand tool"],
      ["B", "Fill tool: click inside an area to trace it out to the coast and to other parts' borders"],
      ["I", "Pin tool: place, edit, or drag pins on the map"],
      ["R", "Route tool: draw a route (click to add points, double-click or Enter to finish, Backspace removes the last point), or click a route to edit it"],
      ["S", "Snapping on or off (hold Ctrl to place one point freely)"],
      ["O", "Coast snapping on or off"],
      ["G", "Show or hide the grid"],
      ["?", "This list"],
    ],
  },
  {
    title: "Drawing",
    rows: [
      ["Click", "Add a point (polygon)"],
      ["Double-click / Enter", "Finish the outline"],
      ["Click the lit-up first point", "Close the outline (freehand closes on release, unless Keep open is on)"],
      ["K", "Freehand: Open line, so the next stroke continues from the end of the last"],
      ["Backspace / right-click", "Remove the last point (repeat to go back to the start)"],
      ["Tab", "Follow a border the other way round"],
      ["Esc", "Cancel the outline, or clear the selection"],
    ],
  },
  {
    title: "Vertices",
    rows: [
      ["Drag", "Move a vertex"],
      ["Ctrl+drag", "Move one vertex, without snapping"],
      ["Drag a midpoint", "Insert a vertex"],
      ["Shift+click / box drag", "Select several vertices"],
      ["Click a line", "Select the whole outline (Shift adds)"],
      ["Alt+click / right-click", "Delete a vertex (select tool)"],
      ["Delete / Backspace", "Delete the selected vertices, else the selected part"],
      ["Arrow keys", "Nudge 1 px (Shift: 10 px)"],
    ],
  },
  {
    title: "Parts",
    rows: [
      ["Click inside", "Select that part"],
      ["Alt+click inside", "Select the next part underneath"],
      ["Drag inside", "Move the part (Ctrl/Cmd+drag: the whole map)"],
      ["Shift+click", "Pick several parts"],
      ["Right-click inside", "Delete the part"],
      ["C", "Combine the picked parts"],
      ["E", "Extend the selected part"],
      ["]  /  [", "Bring forward / send backward"],
      ["L", "Lock or unlock the part"],
    ],
  },
  {
    title: "View and history",
    rows: [
      ["Wheel / pinch", "Zoom"],
      ["+  /  −", "Zoom in / out"],
      ["0", "Fit the map's parts in view"],
      ["Space+drag / middle drag", "Pan"],
      ["Ctrl+Z", "Undo"],
      ["Ctrl+Shift+Z / Ctrl+Y", "Redo"],
    ],
  },
];

/** The longer explanations, shown under the key lists. */
export const SHORTCUT_NOTES: [string, string][] = [
  ["Snapping", "A dragged or drawn point snaps to vertices and lines of other parts and maps. Dragging a vertex also moves any vertices attached to it (other parts' vertices on the same spot); Ctrl+drag pulls just that one off a shared border. Dragging a midpoint on a shared border inserts a vertex on both sides."],
  ["Coast snapping", "With O on, points also snap to the base map's coastline (when no part or map is in reach). Click two points on the coast to follow it."],
  ["Following a border", "Click two points on one border and the vertices in between are filled in; Tab takes the other way round, and clicking the first point to close follows the border too. A freehand stroke along a border follows its vertices exactly."],
  ["Combining", "C combines the picked parts into one and fills small gaps. With one part selected it combines that part and the parts touching it; click parts to add or remove them, then Enter to apply."],
  ["Extending", "E on a selected part: draw a shape that touches it, and it is added to the part."],
  ["Colours and parts", "Each colour is a folder of parts in the Parts tab. Give a colour a label and the embed lists it in the legend. Click a part's row (or the part on the map) to select it: its colour menu, Centre, Contested, Lock, Delete and its label switch appear at the bottom of the panel. Shift or Ctrl+click picks several parts; the colour menu then moves them all."],
  ["Layers", "Where parts overlap, the part drawn last (the higher number) is on top. The Layer order bar at the map's top left, or ] and [, moves the selected part past the next part it overlaps."],
  ["Contested areas", "Where parts of different colours overlap, the overlap is contested: equal stripes of every colour, with the borders through it dashed in each. A contested area (a colour's + Contested, or a part's Contested button) is an occupied area: striped and dash-bordered the same way, but the borders of the parts under it stay solid, as they were. The Parts tab's footer counts the overlaps; click the count to list them."],
  ["Map groups", "In the Legend tab: other maps of this slot drawn under this one. Each group is one section of the embed's legend with one switch, its colours merged; its switch says whether it is shown when the embed opens. Clip groups to this map shows only what lies inside this map's outline."],
  ["Locking", "A locked part can't be moved; its vertices and midpoints can still be edited."],
  ["Deleting", "Deleting a part always asks first."],
];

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
    if (selPart >= 0 && selPart < parts().length) return selPart;
    const ps = new Set([...selection.values()].map((v) => v.p));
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
  // The slot's pins, painted on the canvas under the region's handles (positions come from the view helpers below).
  const pinPos = { sx: (lon: number) => lon * 0, sy: (lat: number) => lat * 0 };
  /** The maps (regions) open here whose pins are this map's own: the region once it's saved, or every region edited together. Set below. */
  let ownSet = new Set<string>();
  const pinsLayer = createPinsLayer({
    pins: () => pinEntries().flatMap((e) => (e.feature && e.feature.properties.slot === slotName ? [e.feature] : [])),
    sx: (lon) => pinPos.sx(lon),
    sy: (lat) => pinPos.sy(lat),
    changed: () => draw(),
    own: (p) => !!p.properties.region && ownSet.has(p.properties.region),
  });
  /** A spot from the Health tab: the other regions it involves are drawn (and are snap targets) from the start. */
  const spot = o.spot && !o.live ? o.spot : null;
  const spotNb = new Set(spot ? neighbours.flatMap((n, i) => (spot.regions.includes(n.id as string) ? [i] : [])) : []);
  const spotBar = spot ? createSpotBar(spot, { snap: () => snapToSpot(), onHide: () => draw() }) : null;
  spotBar?.setSnap(spotNb.size ? "" : "The other map isn't on this slot, so there is nothing to snap to.");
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
      ringCache.version = -1;
      draw();
    },
  });

  /** Editing several regions together: each one as saved, and its file's blob SHA (to notice changes on GitHub). */
  const live = o.live?.sources.length ? o.live.sources.map((x) => ({ id: x.id, sha: x.sha, feature: x.feature })) : null;
  const link = o.live?.link ? { ...o.live.link } : null;
  const liveMax = link ? LINKED_MAX : MAX_LIVE;
  const liveSources: LiveSource[] = live ? live.map((x) => ({ id: x.id, state: stateOf(x.feature), name: x.feature.properties.name })) : [];
  const legendCap = live ? 1000 : LEGEND_MAX;
  /** Vertex limit for the editor's parts: per region, so editing together the save checks each region instead. */
  const vertexCap = live ? MAX_VERTICES * live.length : MAX_VERTICES;
  /** Live: the region new parts go to (the "New parts go to" menu); a colour folder's + Part uses the folder's region. */
  let newOwner = live ? live[0].id : "";
  let newPartOwner: string | null = null;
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
  let id = o.feature?.id ?? idFor(hist.state.props.name ?? "");
  let sha = o.sha;
  let isNew = o.isNew;
  /** The saved map as last known here: the one the editor opened with, or what the latest save wrote (a new map has none until its first save). */
  let lastFeature = o.feature;
  let saved = isNew ? "" : JSON.stringify(live ? withNames(liveState(liveSources)) : hist.state);
  const dirty = () => JSON.stringify(hist.state) !== saved;
  /** Which maps' pins are this map's own (drawn at full strength, listed in the Pins section): a new region has none until it's saved. */
  const syncOwn = (redraw = true): void => {
    ownSet = new Set(live ? live.map((x) => x.id) : isNew ? [] : [id]);
    if (redraw) pinsLayer.refresh();
  };
  // Not drawn yet: the canvas comes below (the layer is refreshed once the editor is up).
  syncOwn(false);

  /* ── Crash recovery: a local copy of unsaved work (draft.ts) ── */
  /**
   * The draft's key, from what is open now: a new map's changes from `new:<slot>` to `region:<id>` once it's saved. A
   * suggestion (sent or reviewed) has a key of its own, so declining or sending one never touches the region's own draft.
   */
  const draftName = (): string => {
    const what = live ? `live:${live.map((x) => x.id).sort().join(",")}${link ? `|link:${link.id}` : ""}` : isNew ? `new:${slotName}` : `region:${id}`;
    const ns = review ? `review:${review.by}|` : propose ? "propose|" : "";
    return draftKey(o.gh.branch, account().login, ns + what);
  };
  /** True until the stored draft has been looked at and answered, so a new edit can't overwrite it unseen. */
  let draftHold = true;
  let draftTimer = 0;
  const draftBar = h("div", { className: "ed-draft", hidden: true, role: "status", dataset: { draft: "bar" } });
  const draftShas = (): Draft["shas"] => (live ? { ...Object.fromEntries(live.map((x) => [x.id, x.sha])), ...(link ? { [`link:${link.id}`]: link.sha } : {}) } : isNew ? {} : { [id]: sha });
  async function draftWrite(): Promise<void> {
    draftTimer = 0;
    if (draftHold) return;
    if (!dirty() || (isNew && !hist.state.parts.length)) return clearDraft(draftName());
    await saveDraft(draftName(), { v: 1, at: Date.now(), shas: draftShas(), state: hist.state, ...(isNew ? { id } : {}) });
  }
  /** Writes the draft soon after a change, or removes it when nothing is unsaved. */
  function draftSync(now = false): void {
    if (draftHold) return;
    window.clearTimeout(draftTimer);
    if (now) void draftWrite();
    else draftTimer = window.setTimeout(() => void draftWrite(), DRAFT_DELAY_MS);
  }
  const draftFlush = () => {
    if (draftTimer) draftSync(true);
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
      draftHold = false;
      return draftSync();
    }
    const now = draftShas();
    const stale = Object.keys(now).some((k) => k in d.shas && d.shas[k] !== now[k]);
    const done = (restore: boolean) => {
      draftHold = false;
      draftBar.hidden = true;
      if (restore) {
        hist.apply("Restore unsaved work", d.state as EditorState);
        if (isNew && d.id && REGION_ID.test(d.id)) {
          id = d.id;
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
  /** The context the draw helpers use: the canvas, or the cached background layer while that is being painted. */
  let g = mainCtx;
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
    idLine.textContent = `Id: ${id} · ${isNew ? "set when you save, then permanent" : "permanent, used in embed addresses"}`;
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
    id: () => id,
    calendar: slot.timeline,
    onDates: (d) => {
      hist.apply("Dates", { ...hist.state, props: { ...hist.state.props, from: d.from, to: d.to } }, "prop:dates");
      changed("panel");
    },
    newEra: () => void newEra(),
    why: () => (isNew ? "Save the map first." : live || link ? "Not while editing several maps together." : propose || review ? "Not in a suggestion." : ""),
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
  const dockPart = (): number => (selPart >= 0 && selPart < parts().length ? selPart : -1);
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
    draftHold = true;
    window.clearTimeout(draftTimer);
    void clearDraft(draftName());
    close();
  };
  // One decline at a time, and not while the suggestion is being accepted; a failure is said, not lost.
  const decline = (): void => {
    if (!review || saving) return;
    saving = true;
    saveBtn.disabled = true;
    if (declineBtn) declineBtn.disabled = true;
    review
      .decline()
      .then(
        (ok) => ok && dropDraftAndClose(),
        (e: Error) => setMsg(e.message, "error"),
      )
      .finally(() => {
        saving = false;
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

  const combRange = h("input", { type: "range", min: "0", max: "40", value: "10", ariaLabel: "Fill gaps up to (pixels)", name: "combine-gap" });
  const combGapOut = h("output", {});
  const combInfo = h("p", { className: "small ed-comb-info", ariaLive: "polite" });
  const combApply = btn("Combine", "Combine the picked parts into one (one undo step; Enter)", () => applyCombine(), "combine-apply");
  const combPanel = h(
    "div",
    { className: "ed-combine", hidden: true },
    h("strong", { textContent: "Combine parts" }),
    h("p", { className: "muted small", textContent: "Click parts on the map to add or remove them. Small gaps between them are filled." }),
    h("label", {}, "Fill gaps up to", combRange, combGapOut),
    combInfo,
    h("div", { className: "row" }, combApply, btn("Cancel", "", () => closeCombine())),
  );

  /* The Pins section: this map's own pins (hidden while it has none). Clicking one opens it in the Pin tool; Select ticks several to move or delete. */
  const pinsSearch = h("input", { type: "search", placeholder: "Name or kind", autocomplete: "off", ariaLabel: "Search this map's pins", name: "ed-pins-search" });
  const pinsSelectBtn = btn("Select", "Tick pins to move or delete several at once", () => setPinsSelecting(!pinSel.on), "pins-select");
  pinsSelectBtn.setAttribute("aria-pressed", "false");
  const pinsCount = h("span", { className: "small", role: "status", ariaLive: "polite" });
  const pinsMoveBtn = btn("Move to another map…", "", () => movePinsDialog(), "pins-move");
  const pinsDeleteBtn = h("button", { type: "button", className: "ghost danger", textContent: "Delete…", dataset: { act: "pins-delete" }, onclick: () => deletePinsDialog() });
  const pinsBulk = h("div", { className: "ed-pins-bulk", hidden: true }, pinsCount, h("div", { className: "row" }, pinsMoveBtn, pinsDeleteBtn));
  const pinsRows = h("div", { className: "ed-pins-list", dataset: { role: "own-pins" } });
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
  const pinsIntro = h("p", { className: "muted small", textContent: "The pins that belong to this map: its embed shows them. Place more with the Pin tool. Pins save on their own, not with Save." });
  const pinsTools = h("div", { className: "row ed-pins-tools" }, pinsSearch, pinsSelectBtn, legendBtn);
  /** No pins yet: what the tab is for and how to add the first one. */
  const pinsEmpty = h(
    "div",
    { className: "empty ed-empty-tab", hidden: true, dataset: { empty: "pins" } },
    h("p", { textContent: "No pins on this map yet. Pick the Pin tool (I) and click the map to place one; pins save on their own, as soon as you place them." }),
    h("button", { type: "button", className: "tonal", textContent: "Place a pin", dataset: { act: "pins-first" }, onclick: () => void pinTool.toggle(true) }),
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
    h("button", { type: "button", className: "tonal", textContent: "Draw a route", dataset: { act: "routes-first" }, onclick: () => void routeTool.toggle(true) }),
  );
  const routesBox = h("fieldset", { className: "ed-pins ed-routes" }, h("legend", { textContent: "Routes on this map" }), routesEmpty, routesIntro, routesTools, routesBulk, routesRows);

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
  // The Pin tool: place, edit and move pins on this map (they save on their own, apart from the region).
  const pinTool = createPinTool({
    canvas,
    pins: pinsLayer,
    slot: slotName,
    calendar: slot.timeline,
    mapId: map?.id ?? "",
    // New pins belong to the open map (editing several: the region new parts go to), once it has been saved.
    home: () =>
      live
        ? { id: newOwner, name: regionName(newOwner) }
        : isNew
          ? { why: "Save the map first: a pin belongs to a saved map, and this one gets its id when you save it (it can be saved with just a name)." }
          : { id, name: hist.state.props.name?.trim() || id },
    refuse: (why) => setMsg(why, "error"),
    onSaved: () => renderPinsList(),
    local: (e) => local(e),
    lonLat: (x, y) => [wx(x), wy(y)],
    toScreen: (lon, lat) => [sx(lon), sy(lat)],
    size: () => size(),
    offsets: () => offsets(),
    view: {
      get: () => view,
      zoom: (f, x, y) => zoomAt(f, x, y),
      pan: (dx, dy) => {
        view.cx -= dx / view.k;
        view.cy = Math.max(-90, Math.min(90, view.cy + dy / (view.k * ky)));
        touched = true;
        draw();
      },
    },
    beforeOn: async () => (!commentTool.active() || (await commentTool.toggle(false))) && (!routeTool.active() || (await routeTool.toggle(false))),
    onToggle: (on) => {
      if (on) {
        drawing = null;
        closeCombine(true);
      }
      canvas.style.cursor = on ? "crosshair" : tool === "select" ? "default" : "crosshair";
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
      pan: (dx, dy) => {
        view.cx -= dx / view.k;
        view.cy = Math.max(-90, Math.min(90, view.cy + dy / (view.k * ky)));
        touched = true;
        draw();
      },
    },
    beforeOn: async () => (!pinTool.active() || (await pinTool.toggle(false))) && (!routeTool.active() || (await routeTool.toggle(false))),
    onToggle: (on) => {
      if (on) {
        drawing = null;
        closeCombine(true);
      }
      canvas.style.cursor = on ? "crosshair" : tool === "select" ? "default" : "crosshair";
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
    own: (r) => ownSet.has(r.properties.region),
    // Other maps' routes go with their pins: the "Show other pins" switch.
    others: () => pinsLayer.on(),
    pins: () => pinEntries().flatMap((e) => (e.feature && e.feature.properties.slot === slotName && (pinsLayer.on() || pinsLayer.isOwn(e.feature)) ? [e.feature] : [])),
    home: () =>
      live
        ? { id: newOwner, name: regionName(newOwner) }
        : isNew
          ? { why: "Save the map first: a route belongs to a saved map, and this one gets its id when you save it (it can be saved with just a name)." }
          : { id, name: hist.state.props.name?.trim() || id },
    refuse: (why) => setMsg(why, "error"),
    onSaved: () => renderRoutesList(),
    local: (e) => local(e),
    lonLat: (x, y) => [wx(x), wy(y)],
    sx: (lon) => sx(lon),
    sy: (lat) => sy(lat),
    centreLon: () => wx(size().vw / 2),
    zoom: () => view.k,
    size: () => size(),
    view: {
      zoom: (f, x, y) => zoomAt(f, x, y),
      pan: (dx, dy) => {
        view.cx -= dx / view.k;
        view.cy = Math.max(-90, Math.min(90, view.cy + dy / (view.k * ky)));
        touched = true;
        draw();
      },
    },
    beforeOn: async () => (!pinTool.active() || (await pinTool.toggle(false))) && (!commentTool.active() || (await commentTool.toggle(false))),
    onToggle: (on) => {
      if (on) {
        drawing = null;
        closeCombine(true);
      }
      canvas.style.cursor = on ? "crosshair" : tool === "select" ? "default" : "crosshair";
      changed();
    },
    changed: () => draw(),
  });

  /* ── The Pins section: this map's own pins ── */
  const pinSel = new Selection();
  /** This map's own pins (editing several regions: all of theirs), by name. */
  const ownPinsNow = (): PinFeature[] =>
    [...ownSet]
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
    side.badge("pins", all.length ? String(all.length) : "");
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
  /** Centres the map on a pin and opens it in the Pin tool. */
  async function showPin(f: PinFeature): Promise<void> {
    const [lon, lat] = f.geometry.coordinates;
    view.cx = nearest(lon, view.cx);
    view.cy = lat;
    touched = true;
    draw();
    await pinTool.edit(f);
  }
  /** The maps the ticked pins can move to: the slot's other regions (editing several: those in the view too). */
  function moveTargets(): [string, string][] {
    const seen = new Set<string>();
    return [...(live ? live.map((x) => x.feature) : []), ...neighbours]
      .filter((f) => f.properties.slot === slotName && REGION_ID.test(f.id) && f.id !== (review ? "current" : "") && (live || f.id !== id) && !seen.has(f.id) && (seen.add(f.id), true))
      .map((f): [string, string] => [f.id, f.properties.name?.trim() ? `${f.properties.name.trim()} (${f.id})` : f.id])
      .sort((a, b) => a[1].localeCompare(b[1]));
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
  /** Bumped whenever the pins in memory change, so the preview sends them again. */
  let pinsVersion = 0;
  const stopPinsWatch = onPinsChange(() => {
    pinsVersion++;
    pinsLayer.refresh();
    renderPinsList();
    sendPinsPreview();
  });

  /* ── The Routes section: this map's own routes ── */
  const routeSel = new Selection();
  const ownRoutesNow = (): RouteFeature[] =>
    [...ownSet]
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
    side.badge("routes", all.length ? String(all.length) : "");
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
  /** Centres the map on a route and opens it in the Route tool. */
  async function showRoute(f: RouteFeature): Promise<void> {
    const pts = linesOf(f.geometry).flat();
    if (pts.length) {
      const [w, s_, e, n] = pinsBounds(pts);
      view.cx = nearest((w + e) / 2, view.cx);
      view.cy = (s_ + n) / 2;
      touched = true;
      draw();
    }
    await routeTool.edit(f);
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
      part: iconify(btn("Add part", "Draw another polygon (an island or exclave), in the default colour; a colour's + Part draws one in that colour", () => startDraw("part", () => ((newPartStyle = OWN_COLOUR), (newPartOccupied = false), (newPartOwner = null))), "add-part"), "add-part", false),
      cut: iconify(btn("Cut", "Draw a shape to cut away: inside a part it makes a hole, across a part's edge it bites it, right across it splits it into separate parts", () => startDraw("cut"), "cut-hole"), "cut", false),
      split: iconify(btn("Split", "Draw a line right across a part to split it into separate parts", () => startDraw("split"), "split"), "split", false),
      combine: iconify(btn("Combine…", "Combine the parts you picked (click one, Shift+click the others) into one part, filling small gaps (C)", () => openCombine(), "combine"), "combine", false),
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
      { text: "History", action: "history", onclick: () => showHistory(), why: () => (isNew ? "The map has no saved versions yet." : live ? "Open a map on its own to see its history." : "") },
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
    ownerIn.addEventListener("change", () => (newOwner = ownerIn.value));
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
  let view = { cx: 0, cy: 0, k: 1 };
  let touched = false;
  // The canvas's CSS size, cached: reading clientWidth in sx()/sy() forced a layout per vertex
  // (seconds per frame at 2,000 vertices). Refreshed by the ResizeObserver below and when opened.
  // vw: the width left visible beside the floating inspector (wide screens); the view centres in that.
  let cssSize = { w: 1, h: 1, vw: 1 };
  const measure = () => {
    const w = Math.max(1, canvas.clientWidth);
    // The inspector is docked beside the map (or a sheet under it), so the whole canvas is visible.
    cssSize = { w, h: Math.max(1, canvas.clientHeight), vw: w };
  };
  const size = () => cssSize;
  const sx = (lon: number) => (lon - view.cx) * view.k + size().vw / 2;
  const sy = (lat: number) => (view.cy - lat) * view.k * ky + size().h / 2;
  pinPos.sx = sx;
  pinPos.sy = sy;
  const wx = (x: number) => view.cx + (x - size().vw / 2) / view.k;
  const wy = (y: number) => view.cy - (y - size().h / 2) / (view.k * ky);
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
    view = { cx: v.cx, cy: v.cy, k: v.k };
  }
  /** Fit (the zoom controls' button, or 0): the map's parts in view. */
  function fitNow(): void {
    fitView();
    touched = true;
    maybeUpgrade();
    combineSoon();
    draw();
  }
  function zoomAt(f: number, x: number, y: number): void {
    const lon = wx(x);
    const lat = wy(y);
    const [lo, hi] = kLimits();
    view.k = Math.min(hi, Math.max(lo, view.k * f));
    view.cx = lon - (x - size().vw / 2) / view.k;
    view.cy = lat + (y - size().h / 2) / (view.k * ky);
    view.cy = Math.max(-90, Math.min(90, view.cy));
    touched = true;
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
    coast = new Coast(data, ky);
    coastBtn.hidden = false;
    ringCache.version = -1;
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
    const need = 360 * view.k * (window.devicePixelRatio || 1);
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
    want: () => (tileLevels.length && imgW >= 8192 && levelFor(tileLevels, 360 * view.k * Math.min(2, window.devicePixelRatio || 1)) ? tileLevels[tileLevels.length - 1] : undefined),
    stateEl: dlg,
    repaint: () => {
      tileVersion++;
      draw();
    },
    alive: () => dlg.isConnected,
  });

  /* ── State ── */
  let tool: Tool = "select";
  let target: DrawTarget = "part";
  /** The colour (legend index, or OWN_COLOUR) a part drawn with Add part goes into: set by a folder's "+ Part". */
  let newPartStyle = OWN_COLOUR;
  /** Whether the part being drawn becomes a contested (occupied) area ("Add contested area"). */
  let newPartOccupied = false;
  /** The selected part (-1 for none): click inside it, its badge or its row. Separate from the vertex selection. */
  let selPart = -1;
  /** Parts picked together with Shift+click (in the order picked; the first keeps its place when combined), and the history version they were picked at. */
  let picked: number[] = [];
  let pickedVersion = -1;
  /** The selected province border (-1 for none): click its line. */
  let selLine = -1;
  /** Alt+click cycling through the parts under one spot. */
  let cycle: { x: number; y: number; list: number[]; i: number } | null = null;
  let pickHint = "";
  let drawing: Position[] | null = null;
  let cursor: Position | null = null;
  let selection = new Map<string, VRef>();
  let problem: RingProblem | null = null;
  let gridOn = false;
  let simplifyPreview: Parts | null = null;
  /** The Combine panel: the parts picked (the first keeps its place) and the result or why not. */
  let combine: { set: number[]; res: MergeResult | string; version: number } | null = null;
  let combineTimer = 0;
  /** The part an Extend shape is added to (-1: the part the shape starts in). */
  let extendTarget = -1;
  let spaceHeld = false;
  /** Snapping to other parts' and regions' vertices and lines (S, or the Snap button); remembered per browser. */
  let snapOn = true;
  try {
    snapOn = localStorage.getItem(SNAP_PREF) !== "off";
  } catch {
    /* storage blocked: default on */
  }
  /** Freehand keeps the line open between strokes until it is closed (K, or the Keep open button); remembered per browser. */
  let keepOpen = false;
  try {
    keepOpen = localStorage.getItem(KEEP_OPEN_PREF) === "on";
  } catch {
    /* storage blocked: default off */
  }
  /** Where each freehand stroke of the open line starts in `drawing` (Backspace takes back one stroke). */
  let strokeAt: number[] = [];
  /** The map's coastline (loaded after the editor opens; null when the map has none). */
  let coast: Coast | null = null;
  /** Snapping to the coastline too (O, or the Coast button); remembered per browser. Only with snapping on. */
  let coastOn = true;
  try {
    coastOn = localStorage.getItem(COAST_PREF) !== "off";
  } catch {
    /* storage blocked: default on */
  }
  /** Where the pointer would snap right now (drawn as a ring), with the rings it refers to. */
  let snapHint: { snap: Snap; rings: readonly SnapRing[] } | null = null;
  /** Per point of `drawing`: where it snapped (null for a free point), for tracing along a border. */
  let drawSnaps: (Snap | null)[] = [];
  /** Tab while drawing: trace the other way round the border. */
  let traceFlip = false;
  type Drag =
    | {
        kind: "vertex";
        base: Parts;
        refs: VRef[];
        grab: VRef;
        x0: number;
        y0: number;
        w0: Position;
        moved: boolean;
        label: string;
        toggle: boolean;
        /** Snap targets for this drag, leaving out the rings being reshaped. */
        rings: SnapRing[];
        skip: (ring: number) => boolean;
        /** Province borders as they were, and which points sit on outlines (they follow the vertices). */
        baseLines: Position[][];
        carry: LineCarry;
      }
    | { kind: "lvertex"; l: number; k: number; base: Position[][]; x0: number; y0: number; moved: boolean; rings: SnapRing[]; skip: (ring: number) => boolean }
    | { kind: "shape"; base: Parts; part: number[] | null; w0: Position; moved: boolean; baseLines: Position[][]; carry: LineCarry }
    | { kind: "pan"; x0: number; y0: number; v0: typeof view }
    | { kind: "box"; x0: number; y0: number; x1: number; y1: number; add: boolean; refused?: string }
    | { kind: "free"; pts: Position[] }
    | null;
  let drag: Drag = null;
  /** The ring whose line is under a press; a click (no drag) on it selects all that ring's vertices. */
  let edgePick: { p: number; r: number } | null = null;
  const pointers = new Map<number, { x: number; y: number }>();
  let pinch: { d: number; mx: number; my: number } | null = null;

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
        ...(owners ? { owners: Array.from({ length: next.length }, (_, p) => owners[p] || newOwner) } : {}),
        parts: next,
        styles: normalizePartLegend(styles, next.length, hist.state.props.legend.length),
        labels: normalizePartLabels(labels, next.length),
        contested: Array.from({ length: next.length }, (_, i) => ((contested[i] ?? -1) === -1 ? -1 : OCCUPIED)),
        locked: normalizePartLocked(locked, next.length),
        labelHidden: normalizePartLabelHidden(labelHidden, next.length),
      },
      merge,
    );
  /** Part under the pointer, on the map or in the side panel's Parts list, or -1. */
  let hoverPart = -1;
  function setHoverPart(p: number): void {
    if (p === hoverPart) return;
    hoverPart = p;
    folders.querySelectorAll<HTMLElement>(".ed-part-row").forEach((row) => row.classList.toggle("hot", Number(row.dataset.row) === p));
    draw();
  }
  function selectPart(p: number, hint = ""): void {
    const was = selPart;
    selPart = p >= 0 && p < parts().length ? p : -1;
    // Picking a part shows it in the inspector's Parts tab.
    if (selPart >= 0 && selPart !== was) side.show("parts");
    pickHint = selPart >= 0 ? hint : "";
    folders.querySelectorAll<HTMLElement>(".ed-part-row").forEach((row) => {
      const on = Number(row.dataset.row) === selPart;
      row.classList.toggle("sel", on);
      row.classList.toggle("pick", picked.includes(Number(row.dataset.row)));
    });
    syncDock();
    draw();
  }
  /** Shift+click: adds part p to the picked parts, or takes it out. The selected part counts as picked from the first Shift+click. */
  function togglePick(p: number): void {
    if (pickedVersion !== hist.version) picked = [];
    pickedVersion = hist.version;
    if (!picked.length && selPart >= 0 && selPart !== p) picked = [selPart];
    picked = picked.includes(p) ? picked.filter((q) => q !== p) : [...picked, p];
    selectPart(p, picked.length > 1 ? `${picked.length} parts picked: press C to combine them, Esc to clear` : "");
    if (picked.length > 1) setMsg(`${picked.length} parts picked (Shift+click adds or removes). Press C or Combine to merge them.`);
  }
  /** The picked parts, or none if an edit made the picks stale. */
  const pickedNow = (): number[] => (pickedVersion === hist.version ? picked.filter((q) => q < parts().length) : []);
  function clearPicks(): void {
    if (!picked.length) return;
    picked = [];
    selectPart(selPart);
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
  let raf = 0;
  function draw(): void {
    if (!dlg.isConnected) return;
    if (!raf) raf = requestAnimationFrame(render);
  }
  function offsets(): number[] {
    const { w } = size();
    const span = 360 * view.k;
    const first = Math.floor((0 - sx(-180)) / span) - 1;
    const last = Math.floor((w - sx(-180)) / span) + 1;
    const out: number[] = [];
    for (let n = first; n <= last; n++) out.push(n * 360);
    return out;
  }
  const asGeometry = (p: Parts): RegionGeometry => ({ type: "MultiPolygon", coordinates: p.map((rings) => rings.map(closeRing)) });

  /*
   * ── Overlaps (clashes) between this region's own parts ──
   * Neighbours (other regions on the slot) are separate maps: they're drawn as outlines to trace against
   * and snap to, but never compared with this region, so they never cover or mark its parts.
   */
  type ClashState = { version: number; parts: Parts; preps: Prepared[]; clashes: Clashes; spec: ReturnType<typeof paintSpecOf> };
  let clashCache: ClashState | null = null;
  /** During a drag: the clashes where it began, and which parts the drag moves. */
  let dragBase: { cs: ClashState; moving: Set<number> } | null = null;
  /**
   * Clashes and the paint spec for the current parts, recomputed only when they change (not on pan or
   * zoom). While a drag moves some parts, only the pairs involving those parts are tested again.
   */
  const own0 = () => !!hist.state.owners;
  function clashState(): ClashState {
    if (clashCache && clashCache.version === hist.version) return clashCache;
    const ps = parts();
    let preps: Prepared[];
    let clashes: Clashes;
    const base = dragBase && hist.dragging && dragBase.cs.preps.length === ps.length ? dragBase : null;
    if (clashCache && clashCache.parts === ps && !own0()) {
      // Only a property changed (colour, label, opacity…): the geometry is the same objects, so the overlaps are too.
      preps = clashCache.preps;
      clashes = clashCache.clashes;
    } else if (ps.length < 2) {
      // One part can't overlap anything: nothing to prepare (a big ring would cost milliseconds per drag move).
      preps = [];
      clashes = { internal: [] };
    } else if (base && base.moving.size < ps.length) {
      const mv = base.moving;
      preps = ps.map((r, i) => (mv.has(i) ? prepare(r) : base.cs.preps[i]));
      clashes = {
        internal: [...base.cs.clashes.internal.filter(([i, j]) => !mv.has(i) && !mv.has(j)), ...findClashes(preps, mv)],
      };
    } else {
      preps = ps.map((r) => prepare(r));
      clashes = { internal: findClashes(preps) };
    }
    const st = hist.state;
    const occupied = ps.map((_, p) => isOccupied(st, p));
    // Editing several regions together: each region is its own map, so only its own parts overlap (as in the embed).
    const own = st.owners;
    if (own) clashes = { internal: clashes.internal.filter(([i, j]) => own[i] === own[j]) };
    const spec = paintSpecOf({ color: st.props.color, legend: st.props.legend, parts: st.styles, ...(occupied.some(Boolean) ? { occupied } : {}), geometry: asGeometry(ps), ...(st.lines?.length ? { provinceBorders: st.lines } : {}), ...(st.props.nationalBorders ? { nationalBorders: true } : {}) }, clashes);
    clashCache = { version: hist.version, parts: ps, preps, clashes, spec };
    return clashCache;
  }
  /** Call when a drag starts: later clashState() calls only re-test the moving parts. */
  function beginClashDrag(moving: Iterable<number>): void {
    dragBase = { cs: clashState(), moving: new Set(moving) };
  }
  const partName = (p: number): string => {
    const t = hist.state.labels[p]?.trim();
    return t ? `part ${p + 1} (${t})` : `part ${p + 1}`;
  };
  let clashListVersion = -1;
  /** The side panel's list of overlaps (plain text only: labels and names are untrusted). */
  function syncClashList(cs: ClashState): void {
    if (clashListVersion === cs.version || hist.dragging) return;
    clashListVersion = cs.version;
    const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
    const rows: HTMLElement[] = [];
    for (const [i, j] of cs.clashes.internal) {
      const [lo, hi] = i < j ? [i, j] : [j, i];
      const contested = partColour(hi) !== partColour(lo);
      const [oh, ol] = [isOccupied(hist.state, hi), isOccupied(hist.state, lo)];
      rows.push(
        h(
          "li",
          { dataset: { clash: `${i}:${j}` } },
          oh !== ol
            ? `${cap(partName(oh ? hi : lo))} occupies part of ${partName(oh ? lo : hi)}`
            : oh
              ? `${cap(partName(lo))} and ${partName(hi)} overlap (both occupied areas)`
              : !contested
                ? `${cap(partName(lo))} and ${partName(hi)} overlap (same colour)`
                : `${cap(partName(lo))} and ${partName(hi)}: contested, striped in both colours`,
        ),
      );
    }
    // No overlaps: no chip and no list (nothing is shown).
    clashList.replaceChildren(...rows);
    clashChip.textContent = plural(rows.length, "overlap");
    clashChip.title = rows.length ? `Where parts overlap: ${plural(rows.length, "overlap")}` : "";
    clashChip.hidden = !rows.length;
    if (!rows.length) {
      overlapsBox.hidden = true;
      clashChip.setAttribute("aria-expanded", "false");
    }
  }

  /* ── Underlays: the regions shown under this one, cut to its outline, painted under it (its own offscreen layer, repainted only when the view or the underlays change) ── */
  const underLayerCache = new Map<string, PaintLayer>();
  const underOn = (): UnderEntry[] => flatUnder(groupsNow()).filter((e) => e.on);
  const underPaint = (id: string): PaintLayer | null => {
    let l = underLayerCache.get(id);
    if (!l) {
      const n = neighbours.find((x) => x.id === id);
      if (!n) return null;
      l = regionPaintLayers(regionData(n))[0];
      underLayerCache.set(id, l);
    }
    return l;
  };
  let underBg: { key: string; canvas: HTMLCanvasElement } | null = null;
  function drawUnder(p: Parts, offs: number[], viewKey: string): LayersShown {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const layers = underOn().flatMap((e) => {
      const l = underPaint(e.id);
      return l ? [{ ...l, opacity: underFill(e.fill) ?? l.opacity }] : [];
    });
    if (!layers.length || !p.length) return "none";
    const key = `${viewKey}|${underOn().map((e) => `${e.id}:${e.fill ?? ""}`).join(",")}`;
    if (!underBg || underBg.key !== key) {
      const c = underBg?.canvas ?? document.createElement("canvas");
      c.width = canvas.width;
      c.height = canvas.height;
      const u = c.getContext("2d")!;
      u.setTransform(dpr, 0, 0, dpr, 0, 0);
      paintLayerStack(u, layers, sx, sy, offs, { lineWidth: 2 }, { w: canvas.width / dpr, h: canvas.height / dpr });
      underBg = { key, canvas: c };
    }
    g.save();
    if (hist.state.props.underClip !== false) {
      g.beginPath();
      // Nonzero over consistently wound parts, as the viewer's layer stack clips: overlapping (contested) parts add up instead of cancelling.
      if (underClipGeom?.parts !== p) underClipGeom = { parts: p, geometry: { type: "MultiPolygon", coordinates: p.map((rings) => normalizeWinding(rings.map(closeRing))) } };
      traceGeometry(g, underClipGeom.geometry, sx, sy, offs);
      g.clip("nonzero");
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(underBg.canvas, 0, 0);
    g.restore();
    return layers.some((l) => l.spec.parts.length) ? "parts" : "pins";
  }
  /** The under-layer clip, rebuilt only when the parts array changes (it is replaced, never edited in place). */
  let underClipGeom: { parts: Parts; geometry: RegionGeometry } | null = null;
  let bg: { key: string; img: HTMLImageElement | null; canvas: HTMLCanvasElement } | null = null;
  /*
   * Panning: repainting the map, tiles and every part at each pointer move is the slow part (a region with
   * many parts costs ~100 ms a frame). While the map is dragged the last full frame is just slid across
   * the canvas, and the real repaint happens once the pointer rests for a moment and when it is let go.
   */
  let drawnView: { cx: number; cy: number; k: number } | null = null;
  let panSnap: HTMLCanvasElement | null = null;
  let panSettled = false;
  let panTimer = 0;
  function panFrame(dpr: number): void {
    if (!panSnap) {
      panSnap = document.createElement("canvas");
      panSnap.width = canvas.width;
      panSnap.height = canvas.height;
      panSnap.getContext("2d")!.drawImage(canvas, 0, 0);
    }
    const dx = (drawnView!.cx - view.cx) * view.k * dpr;
    const dy = (view.cy - drawnView!.cy) * view.k * ky * dpr;
    mainCtx.setTransform(1, 0, 0, 1, 0, 0);
    mainCtx.fillStyle = "#14120f";
    mainCtx.fillRect(0, 0, canvas.width, canvas.height);
    mainCtx.drawImage(panSnap, Math.round(dx), Math.round(dy));
    tiles.update(view, ky, size); // load what the drag is about to reveal while it is still moving
    pinTool.reposition();
    commentTool.reposition();
    updateStatus();
    window.clearTimeout(panTimer);
    panTimer = window.setTimeout(() => {
      panSettled = true;
      draw();
    }, 140);
  }
  function render(): void {
    raf = 0;
    if (!dlg.isConnected) return;
    syncLayerBar();
    const { w, h: hh } = size();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hh * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(hh * dpr);
      panSnap = null;
      drawnView = null;
    }
    if (drag?.kind === "pan" && !panSettled && drawnView && drawnView.k === view.k) return panFrame(dpr);
    window.clearTimeout(panTimer);
    panSettled = false;
    panSnap = null;
    const offs = offsets();
    // Everything under the region (map, tiles, grid, coast, neighbour outlines) only changes with the view, so it's
    // painted once into an offscreen layer and copied each frame: dragging a vertex repaints just the region.
    const shownNb = neighbours.filter((_, i) => overlays.visible(i));
    const viewKey = `${canvas.width}x${canvas.height}|${view.cx},${view.cy},${view.k}`;
    const bgKey = `${viewKey}|${tileVersion}|${imgW}|${gridOn}|${coastActive()}|${neighbours.map((_, i) => (overlays.visible(i) ? 1 : 0)).join("")}`;
    if (!bg || bg.key !== bgKey || bg.img !== img) {
      const layer = bg?.canvas ?? document.createElement("canvas");
      if (layer.width !== canvas.width || layer.height !== canvas.height) {
        layer.width = canvas.width;
        layer.height = canvas.height;
      }
      g = layer.getContext("2d")!;
      try {
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.fillStyle = "#14120f";
        g.fillRect(0, 0, w, hh);
        if (img) {
          g.imageSmoothingQuality = "high";
          for (const off of offs) g.drawImage(img, sx(-180 + off), sy(90), 360 * view.k, 180 * view.k * ky);
          tiles.update(view, ky, size);
          tiles.draw(g, sx, w, hh, offs, 360 * view.k, sy(90), 180 * view.k * ky);
        }
        if (gridOn) drawGrid(offs);
        if (coastActive()) drawCoast(offs);
        // Neighbours on the same slot: thin grey outlines to trace against.
        if (shownNb.length) {
          g.save();
          g.lineWidth = 1;
          g.strokeStyle = "rgba(220,220,220,.75)";
          g.setLineDash([]);
          g.beginPath();
          for (const n of shownNb) traceOutline(g, n.geometry, sx, sy, offs);
          g.stroke();
          g.restore();
        }
      } finally {
        g = mainCtx;
      }
      bg = { key: bgKey, img, canvas: layer };
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(bg.canvas, 0, 0);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const p = simplifyPreview ?? parts();
    const s = hist.state.props;
    const cs = clashState();
    syncClashList(cs);
    // The layers are shown under the region (as in the embed): it keeps its borders, its fill follows fillUnderLayers.
    // The underlays only change with the view (not with tiles loading or the grid): their layer is keyed on it alone.
    const fillNow = fillUnderLayers(s.fillOpacity, s.layerFill, drawUnder(p, offs, viewKey), s.underClip === false);
    if (p.length) {
      paintSpec(g, cs.spec, sx, sy, offs, { fillOpacity: (fillNow ?? s.fillOpacity) * (simplifyPreview ? 0.4 : 1), lineWidth: 2, noFill: fillNow === null }, { w, h: hh });
      const sl = (hist.state.lines ?? [])[selLine];
      if (sl) {
        g.save();
        g.lineWidth = 4;
        g.lineJoin = "round";
        g.strokeStyle = "#ffd400";
        g.globalAlpha = 0.7;
        g.beginPath();
        for (const off of offs) sl.forEach((pt, i) => (i ? g.lineTo(sx(pt[0] + off), sy(pt[1])) : g.moveTo(sx(pt[0] + off), sy(pt[1]))));
        g.stroke();
        g.restore();
      }
      const sp = parts()[selPart];
      if (sp) {
        g.save();
        g.lineWidth = 3;
        g.lineJoin = "round";
        g.strokeStyle = "#ffd400";
        g.beginPath();
        for (const ring of sp) traceRingOutline(g, ring, sx, sy, offs);
        g.stroke();
        g.restore();
      }
      const pk = pickedNow();
      if (pk.length) {
        g.save();
        g.lineWidth = 3;
        g.lineJoin = "round";
        g.setLineDash([8, 4]);
        g.strokeStyle = "#ffd400";
        g.beginPath();
        for (const q of pk) for (const ring of parts()[q] ?? []) traceRingOutline(g, ring, sx, sy, offs);
        g.stroke();
        g.restore();
      }
      const hp = parts()[hoverPart];
      if (hp) {
        g.save();
        g.setLineDash([6, 4]);
        g.lineWidth = 2.5;
        g.strokeStyle = "#ffffff";
        g.beginPath();
        for (const ring of hp) traceRingOutline(g, ring, sx, sy, offs);
        g.stroke();
        g.restore();
      }
      if (simplifyPreview) {
        g.save();
        g.setLineDash([5, 4]);
        g.lineWidth = 1.5;
        g.strokeStyle = "#ffffff";
        g.beginPath();
        traceOutline(g, asGeometry(simplifyPreview), sx, sy, offs);
        g.stroke();
        g.restore();
      }
    }
    if (problem) {
      const ring = parts()[problem.p]?.[problem.r];
      if (ring) {
        g.save();
        g.strokeStyle = "#ff2d2d";
        g.lineWidth = 3;
        g.beginPath();
        for (const e of problem.edges) {
          const a = ring[e];
          const b = ring[(e + 1) % ring.length];
          for (const off of offs) {
            g.moveTo(sx(a[0] + off), sy(a[1]));
            g.lineTo(sx(b[0] + off), sy(b[1]));
          }
        }
        if (!problem.edges.length) traceRingOutline(g, ring, sx, sy, offs);
        g.stroke();
        g.restore();
      }
    }
    pinsLayer.draw(g, offs);
    routeTool.draw(g);
    if (spot && spotBar?.shown()) drawSpotRing(g, spot, sx, sy, offs, view.k, ky);
    pinTool.reposition();
    routeTool.reposition();
    commentTool.reposition();
    if (combine) drawCombine(offs);
    if (tool === "select" && !simplifyPreview && !combine) {
      drawHandles(offs);
      drawLineHandles(offs);
    }
    if ((parts().length > 1 || hist.state.locked.some((l) => l !== false)) && !simplifyPreview) drawBadges(offs);
    else badgeAt = [];
    if (drawing || drag?.kind === "free") {
      const pts = drawing ?? (drag as { pts: Position[] }).pts;
      g.save();
      g.strokeStyle = s.color;
      g.lineWidth = 2;
      g.beginPath();
      // In every copy of the wrapped map, as the parts are.
      for (const off of offs) pts.forEach((pt, i) => (i ? g.lineTo(sx(pt[0] + off), sy(pt[1])) : g.moveTo(sx(pt[0] + off), sy(pt[1]))));
      g.stroke();
      if (drawing && drag?.kind === "free") {
        // The stroke being drawn, joined to the open line's end.
        const last = drawing[drawing.length - 1];
        g.beginPath();
        for (const off of offs) {
          g.moveTo(sx(last[0] + off), sy(last[1]));
          for (const pt of drag.pts) g.lineTo(sx(pt[0] + off), sy(pt[1]));
        }
        g.stroke();
      }
      // From the last point to the pointer, along a border where the next click would trace one.
      const tail = drawing ? pendingTail() : null;
      if (tail && drawing) {
        const last = drawing[drawing.length - 1];
        g.beginPath();
        g.moveTo(sx(last[0]), sy(last[1]));
        for (const q of tail.pts) g.lineTo(sx(q[0]), sy(q[1]));
        if (tail.traced) {
          g.strokeStyle = SNAP_COLOUR;
          g.lineWidth = 3;
        }
        g.stroke();
        g.fillStyle = SNAP_COLOUR;
        for (const q of tail.pts.slice(0, -1)) {
          g.beginPath();
          g.arc(sx(q[0]), sy(q[1]), 2.5, 0, Math.PI * 2);
          g.fill();
        }
      }
      g.fillStyle = "#fff";
      if (drawing && cursor && (tool === "polygon" || tool === "freehand") && closesAt(sx(cursor[0]), sy(cursor[1]))) {
        // The next click closes the outline: light the first point up.
        g.save();
        g.strokeStyle = SNAP_COLOUR;
        g.fillStyle = SNAP_COLOUR;
        g.lineWidth = 3;
        g.beginPath();
        g.arc(sx(nearest(pts[0][0], cursor[0])), sy(pts[0][1]), CLOSE_R, 0, Math.PI * 2);
        g.globalAlpha = 0.25;
        g.fill();
        g.globalAlpha = 1;
        g.stroke();
        g.restore();
      }
      for (const [i, pt] of pts.entries()) {
        g.beginPath();
        g.arc(sx(pt[0]), sy(pt[1]), i === 0 ? 6 : 3.5, 0, Math.PI * 2);
        g.fill();
      }
      g.restore();
    }
    if (snapHint && snapOn && !simplifyPreview) {
      const q = snapHint.snap.pos;
      g.save();
      g.strokeStyle = SNAP_COLOUR;
      g.lineWidth = 2;
      for (const off of offs) {
        const x = sx(q[0] + off);
        const y = sy(q[1]);
        if (x < -20 || x > w + 20) continue;
        g.beginPath();
        if (snapHint.snap.kind === "vertex") g.arc(x, y, 7, 0, Math.PI * 2);
        else {
          g.moveTo(x - 6, y);
          g.lineTo(x, y - 6);
          g.lineTo(x + 6, y);
          g.lineTo(x, y + 6);
          g.closePath();
        }
        g.stroke();
      }
      g.restore();
    }
    if (drag?.kind === "box") {
      g.save();
      g.strokeStyle = "#fff";
      g.setLineDash([4, 3]);
      g.strokeRect(Math.min(drag.x0, drag.x1), Math.min(drag.y0, drag.y1), Math.abs(drag.x1 - drag.x0), Math.abs(drag.y1 - drag.y0));
      g.restore();
    }
    drawnView = { cx: view.cx, cy: view.cy, k: view.k };
    updateStatus();
  }

  /** Each part's colour, worked out once per change of the colours or the parts (badges ask for it per part per frame). */
  let colours: { color: string; legend: unknown; styles: unknown; n: number; at: string[] } | null = null;
  /** The colour part p is drawn in. */
  const partColour = (p: number): string => {
    const st = hist.state;
    if (!colours || colours.color !== st.props.color || colours.legend !== st.props.legend || colours.styles !== st.styles || colours.n !== st.parts.length) {
      colours = { color: st.props.color, legend: st.props.legend, styles: st.styles, n: st.parts.length, at: partColours({ color: st.props.color, legend: st.props.legend, parts: st.styles }, st.parts.length) };
    }
    return colours.at[p] ?? st.props.color;
  };
  // Badge positions, recomputed only when the parts change (not on every pan or hover).
  let anchors: { version: number; at: (Position | null)[] } = { version: -1, at: [] };
  /** Badge positions as last drawn (none when badges aren't shown), for clicking them. */
  let badgeAt: (Position | null)[] = [];
  function hitBadge(x: number, y: number): number {
    // badgeAt is empty when no badges are drawn; a single part has one when it is locked.
    if (simplifyPreview) return -1;
    const cl = wx(x);
    for (let p = badgeAt.length - 1; p >= 0; p--) {
      const a = badgeAt[p];
      if (a && Math.hypot(sx(nearest(a[0], cl)) - x, sy(a[1]) - y) <= 12) return p;
    }
    return -1;
  }
  /** A small padlock (locked part) centred at x, y, on the badge's top-right. */
  function drawLock(x: number, y: number): void {
    g.save();
    g.beginPath();
    g.arc(x, y, 7.5, 0, Math.PI * 2);
    g.fillStyle = "#ffd400";
    g.fill();
    g.strokeStyle = "rgba(20,18,14,.9)";
    g.lineWidth = 1.5;
    g.stroke();
    // Shackle and body.
    g.beginPath();
    g.arc(x, y - 1.5, 2.3, Math.PI, 0);
    g.stroke();
    g.fillStyle = "rgba(20,18,14,.9)";
    g.fillRect(x - 3.5, y - 1.5, 7, 5);
    g.restore();
  }
  /** Numbered badges ("1", "2", …) on each part, matching the Parts list in the side panel. */
  function drawBadges(offs: number[]): void {
    if (anchors.version !== hist.version) anchors = { version: hist.version, at: parts().map((rings) => partAnchor(rings)) };
    badgeAt = anchors.at;
    const { w, h: hh } = size();
    g.save();
    g.textAlign = "center";
    g.textBaseline = "middle";
    anchors.at.forEach((a, p) => {
      if (!a) return;
      const hot = p === hoverPart || p === selPart;
      const r = hot ? 14 : 11;
      const fill = partColour(p);
      g.font = `600 ${hot ? 13 : 11}px system-ui, sans-serif`;
      for (const off of offs) {
        const x = sx(a[0] + off);
        const y = sy(a[1]);
        if (x < -r || x > w + r || y < -r || y > hh + r) continue;
        // A dark chip with a ring in the part's colour reads on any fill and any map.
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        // The selected part's badge is filled with its colour.
        g.fillStyle = p === selPart ? fill : "rgba(20,18,14,.85)";
        g.fill();
        g.lineWidth = hot ? 3.5 : 2.5;
        g.strokeStyle = hot ? "#fff" : fill;
        g.stroke();
        g.fillStyle = "#fff";
        if (p === selPart) {
          g.lineWidth = 3;
          g.strokeStyle = "rgba(0,0,0,.7)";
          g.strokeText(String(p + 1), x, y + 0.5);
        }
        g.fillText(String(p + 1), x, y + 0.5);
        if (hist.state.locked[p] !== false) drawLock(x + r * 0.8, y - r * 0.8);
      }
    });
    g.restore();
  }

  function drawLineHandles(offs: number[]): void {
    g.save();
    g.fillStyle = "#fff";
    g.strokeStyle = "#000";
    (hist.state.lines ?? []).forEach((line, l) => {
      if (l !== selLine) return;
      for (let k = 0; k + 1 < line.length; k++) {
        g.save();
        g.fillStyle = "rgba(255,255,255,.55)";
        for (const off of offs) {
          g.beginPath();
          g.arc(sx((line[k][0] + line[k + 1][0]) / 2 + off), sy((line[k][1] + line[k + 1][1]) / 2), 3, 0, Math.PI * 2);
          g.fill();
          g.stroke();
        }
        g.restore();
      }
      for (const pt of line)
        for (const off of offs) {
          g.fillRect(sx(pt[0] + off) - HANDLE / 2, sy(pt[1]) - HANDLE / 2, HANDLE, HANDLE);
          g.strokeRect(sx(pt[0] + off) - HANDLE / 2, sy(pt[1]) - HANDLE / 2, HANDLE, HANDLE);
        }
    });
    g.restore();
  }
  /** Rings with more vertices than this get thinned handles (see drawHandles). */
  const DENSE_RING = 1500;
  const MIN_HANDLE_GAP = 5;
  const MIN_MIDPOINT_EDGE = 14;
  /** Bounds of each ring [west, south, east, north], kept for as long as the ring object lives (rings are never mutated). */
  const ringBoxes = new WeakMap<Position[], [number, number, number, number]>();
  function ringBox(ring: Position[]): [number, number, number, number] {
    let b = ringBoxes.get(ring);
    if (!b) {
      b = [Infinity, Infinity, -Infinity, -Infinity];
      for (const [x, y] of ring) {
        if (x < b[0]) b[0] = x;
        if (x > b[2]) b[2] = x;
        if (y < b[1]) b[1] = y;
        if (y > b[3]) b[3] = y;
      }
      ringBoxes.set(ring, b);
    }
    return b;
  }
  function drawHandles(offs: number[]): void {
    const { w, h: hh } = size();
    const glued = glue().glued;
    const vis = (x: number, y: number) => x > -10 && x < w + 10 && y > -10 && y < hh + 10;
    g.save();
    parts().forEach((rings, p) =>
      rings.forEach((ring, r) => {
        const n = ring.length;
        // A ring that's entirely off screen (in every copy of the map) has no handle to draw: skip its whole loop
        // (a part you aren't dragging, a long way off, costs nothing per frame).
        const [bw, bs, be, bn] = ringBox(ring);
        const top = sy(bn) - 10;
        const bottom = sy(bs) + 10;
        if (bottom < 0 || top > hh || !offs.some((off) => sx(be + off) + 10 >= 0 && sx(bw + off) - 10 <= w)) return;
        // Midpoints first (under the vertices).
        g.fillStyle = "rgba(255,255,255,.55)";
        g.strokeStyle = "rgba(0,0,0,.6)";
        g.lineWidth = 1;
        // A big ring (a combined map's coastline) has more handles than pixels when zoomed out: draw
        // one every few pixels, and no midpoints on edges too short to grab. Every vertex is still hit-testable.
        const dense = n > DENSE_RING;
        for (let i = 0; i < n; i++) {
          const a = ring[i];
          const b = ring[(i + 1) % n];
          if (dense && Math.hypot(sx(b[0]) - sx(a[0]), sy(b[1]) - sy(a[1])) < MIN_MIDPOINT_EDGE) continue;
          const mx = (a[0] + b[0]) / 2;
          const my = (a[1] + b[1]) / 2;
          for (const off of offs) {
            const x = sx(mx + off);
            const y = sy(my);
            if (!vis(x, y)) continue;
            g.beginPath();
            g.arc(x, y, 3, 0, Math.PI * 2);
            g.fill();
            g.stroke();
          }
        }
        let lastX = -Infinity;
        let lastY = -Infinity;
        for (let i = 0; i < n; i++) {
          const key = selection.size > 0 || glued.size > 0 ? vkey({ p, r, i }) : "";
          const sel = selection.size > 0 && selection.has(key);
          if (dense && !sel && !(glued.size > 0 && glued.has(key))) {
            const x0 = sx(ring[i][0]);
            const y0 = sy(ring[i][1]);
            if (Math.abs(x0 - lastX) < MIN_HANDLE_GAP && Math.abs(y0 - lastY) < MIN_HANDLE_GAP) continue;
            lastX = x0;
            lastY = y0;
          }
          g.fillStyle = sel ? "#ffd400" : "#ffffff";
          g.strokeStyle = "#000";
          const stuck = glued.size > 0 && glued.has(key);
          for (const off of offs) {
            const x = sx(ring[i][0] + off);
            const y = sy(ring[i][1]);
            if (!vis(x, y)) continue;
            if (stuck) {
              // Attached to another part's vertex: a diamond in the snap colour (moves with it).
              const d = HANDLE / 2 + 1.5 + (sel ? 1 : 0);
              g.save();
              g.fillStyle = sel ? "#ffd400" : SNAP_COLOUR;
              g.beginPath();
              g.moveTo(x, y - d);
              g.lineTo(x + d, y);
              g.lineTo(x, y + d);
              g.lineTo(x - d, y);
              g.closePath();
              g.fill();
              g.stroke();
              g.restore();
              continue;
            }
            g.fillRect(x - HANDLE / 2 - (sel ? 1 : 0), y - HANDLE / 2 - (sel ? 1 : 0), HANDLE + (sel ? 2 : 0), HANDLE + (sel ? 2 : 0));
            g.strokeRect(x - HANDLE / 2 - (sel ? 1 : 0), y - HANDLE / 2 - (sel ? 1 : 0), HANDLE + (sel ? 2 : 0), HANDLE + (sel ? 2 : 0));
          }
        }
      }),
    );
    g.restore();
  }

  function drawGrid(offs: number[]): void {
    const { w } = size();
    g.save();
    g.lineWidth = 1;
    for (let lat = -75; lat <= 75; lat += 15) {
      const il = globeToImage([0, lat], frame)[1];
      if (il < -90 || il > 90) continue;
      g.strokeStyle = lat === 0 ? "rgba(232,196,74,.7)" : "rgba(201,169,78,.3)";
      g.beginPath();
      g.moveTo(0, sy(il));
      g.lineTo(w, sy(il));
      g.stroke();
    }
    for (let lon = -180; lon < 180; lon += 15) {
      const x0 = globeToImage([lon, 0], frame)[0];
      g.strokeStyle = lon === 0 ? "rgba(232,80,80,.65)" : "rgba(201,169,78,.3)";
      for (const off of offs) {
        g.beginPath();
        g.moveTo(sx(x0 + off), sy(90));
        g.lineTo(sx(x0 + off), sy(-90));
        g.stroke();
      }
    }
    g.restore();
  }

  /** The hint bar's words (hint.ts): the tool, then the next step with its keys, then the selected part and its vertices. */
  function hintNow(): Hint {
    if (commentTool.active()) return { tool: "Comment", steps: TOOL_HINTS.comment };
    if (pinTool.active()) return { tool: "Pin", steps: TOOL_HINTS.pin };
    if (routeTool.active()) return { tool: "Route", steps: TOOL_HINTS.route };
    const snapStep = snapHint && snapOn ? [`snaps to ${snapName(snapHint.snap, snapHint.rings)}`] : [];
    if (tool === "select") {
      if (selPart < 0) return { tool: "Select", steps: [...TOOL_HINTS.select, ...snapStep] };
      const nv = countVertices([parts()[selPart]]);
      return { tool: "Select", steps: [pickHint || `Part ${selPart + 1} selected`, `${nv.toLocaleString()} vertices`, "{Delete} removes it", "{[} {]} layer order", ...snapStep] };
    }
    if (tool === "fill") return { tool: "Fill", steps: TOOL_HINTS.fill };
    const name = tool === "polygon" ? "Polygon" : "Freehand";
    const what = target === "cut" ? "Cut" : target === "split" ? "Split" : target === "border" ? "Province border" : target === "extend" ? (extendTarget >= 0 ? `Extend part ${extendTarget + 1}` : "Extend") : "";
    const label = what ? `${name} (${what})` : name;
    if (tool === "freehand" && drawing && !lineTarget()) return { tool: "Open line", steps: [`${drawing.length} points`, "tap the first point or press {Enter} to close", "{Backspace} takes a stroke back", ...snapStep] };
    if (drawing && tool === "polygon") {
      const traced = pendingTail()?.traced ? [`follows the border${traceFlip ? " the other way" : ""} ({Tab}: ${traceFlip ? "back" : "other way"})`] : [];
      const close = lineTarget() ? "double-click or {Enter} finishes" : "click the first point or {Enter} closes";
      return { tool: label, steps: [`${drawing.length} points`, close, "{Backspace} takes one back", "{Esc} cancels", ...traced, ...snapStep] };
    }
    const resting = TOOL_HINTS[target === "part" ? tool : target] ?? TOOL_HINTS[tool];
    return { tool: label, steps: [...resting, ...snapStep] };
  }
  /** The zoom as a percentage of the whole base map fitting the map's width and height. */
  let fullFit = { w: 0, h: 0, k: 1 };
  function zoomPercent(): number {
    const { vw, h: hh } = size();
    if (fullFit.w !== vw || fullFit.h !== hh) fullFit = { w: vw, h: hh, k: flatFit([-180, -90, 180, 90], aspect, vw, hh).k };
    return (view.k / fullFit.k) * 100;
  }

  let lastArea = -1;
  let areaOf: Parts | null = null;
  function updateStatus(): void {
    const n = countVertices(parts());
    const parts_ = parts().length;
    hint.set(hintNow());
    hint.at(cursor ? `lon ${round(wrapLonHalfOpen(cursor[0]), 3)}, lat ${round(cursor[1], 3)}` : "");
    zoomCtl.setPercent(zoomPercent());
    undoBtn.disabled = !hist.canUndo;
    redoBtn.disabled = !hist.canRedo;
    histTitles();
    for (const b of dlg.querySelectorAll<HTMLButtonElement>("button.tool")) b.setAttribute("aria-pressed", String(b.dataset.tool === tool && !pinTool.active() && !routeTool.active() && !commentTool.active()));
    // Dim the tools that need something first, and bring the current tool's group forward on phones (palette.ts).
    toolFacts.parts = parts_;
    toolFacts.selected = selPart >= 0;
    toolFacts.picked = pickedVersion === hist.version ? picked.length : 0;
    toolFacts.saved = !!live || !isNew;
    palette.sync(toolFacts, activeTool({ pin: pinTool.active(), route: routeTool.active(), comment: commentTool.active(), tool, target }));
    gridBtn.setAttribute("aria-pressed", String(gridOn));
    snapBtn.setAttribute("aria-pressed", String(snapOn));
    optBar.hidden = tool !== "freehand" || lineTarget();
    keepOpenBtn.checked = keepOpen;
    coastBtn.setAttribute("aria-pressed", String(coastActive()));
    // The spherical area is skipped mid-drag (it costs a few ms at 2,000 vertices) and refreshed on release.
    // Only when the parts changed (not on every pan or pointer move).
    if ((!hist.dragging && areaOf !== parts()) || lastArea < 0) {
      areaOf = parts();
      lastArea = parts_ ? areaPercent(mapGeometry(toGeometry(parts()), (p) => imageToGlobe(p, frame))) : 0;
    }
    const area = lastArea;
    const real = validRadius(slot.radius) ? ` (about ${formatArea((area / 100) * sphereAreaKm2(slot.radius), "km")} · ${formatArea((area / 100) * sphereAreaKm2(slot.radius), "mi")})` : "";
    // One short line in the Parts footer; the full sentence (with the real area) is its tooltip.
    const pct = area < 0.01 ? area.toFixed(4) : area.toFixed(2);
    stats.textContent = `${n.toLocaleString()} vertices · ${pct}% of the globe`;
    stats.title = `${n.toLocaleString()} vertices in ${parts_} part${parts_ === 1 ? "" : "s"} · about ${pct}% of the globe's surface${real}`;
    stats.classList.toggle("error", !live && n >= WARN_VERTICES);
    side.badge("parts", parts_ > 1 ? String(parts_) : "");
    if (!live && n >= WARN_VERTICES) stats.textContent += ` · close to the ${MAX_VERTICES.toLocaleString()}-vertex limit`;
  }

  /* ── Live globe preview ── */
  const previewId = () => (REGION_ID.test(id) ? id : "new-region");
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
  let previewRaf = 0;
  let previewTimer = 0;
  let lastSent = -1;
  /** While dragging, the globe updates only once the pointer rests this long (and again on drop). */
  const PREVIEW_REST_MS = 300;
  /** The underlays for the globe preview, only when they changed since the last send (the regions can be big). */
  let underSig = "";
  function underFor(force = false): RegionMessage["under"] {
    const p = hist.state.props;
    const groups = groupsNow().filter((g) => g.regions.length);
    const list = flatUnder(groups);
    const sig = JSON.stringify([groups, p.underClip, p.layerLabel, p.ownToggle]);
    if (!force && sig === underSig) return undefined;
    underSig = sig;
    const regions = list.flatMap((e) => {
      const n = neighbours.find((x) => x.id === e.id);
      if (!n) return [];
      const d = underData(n);
      const fill = underFill(e.fill);
      return [fill === undefined ? d : { ...d, fillOpacity: fill }];
    });
    return {
      regions,
      clip: p.underClip !== false,
      hidden: list.filter((e) => !e.on).map((e) => e.id),
      names: { [previewId()]: p.layerLabel ?? "" },
      title: "",
      groups: groups.filter((g) => g.name.trim()).map((g) => ({ n: g.name.trim(), ids: g.regions.map((e) => e.id) })),
      own: p.ownToggle === true,
    };
  }
  const underData = (() => {
    const cache = new Map<string, RegionData>();
    return (n: RegionFeature): RegionData => cache.get(n.id) ?? (cache.set(n.id, regionData(n)), cache.get(n.id)!);
  })();
  function sendPreview(centre = false, focus?: number): void {
    sendPinsPreview();
    if (centre) return sendRegion(frameEl, regionNow(), true, focus, underFor());
    if (lastSent === hist.version) return;
    const send = () => {
      previewRaf = 0;
      previewTimer = 0;
      if (lastSent === hist.version) return;
      lastSent = hist.version;
      sendRegion(frameEl, regionNow(), false, undefined, underFor());
    };
    if (hist.dragging) {
      // Every globe update repaints the region onto the globe's large overlay texture and uploads it to the GPU.
      // Doing that mid-drag, even a few times a second, is what made dragging stutter (also with one small part),
      // so a drag only updates the globe when the pointer rests, and when it ends.
      window.clearTimeout(previewTimer);
      previewTimer = window.setTimeout(send, PREVIEW_REST_MS);
      return;
    }
    window.clearTimeout(previewTimer);
    previewTimer = 0;
    // At most one update per animation frame.
    if (!previewRaf) previewRaf = requestAnimationFrame(send);
  }
  /** The pins the embed will show by default, in the preview: this map's own and its layer groups' regions' own (a layer that is switched off hides its pins there). */
  let pinsSig = "";
  function sendPinsPreview(force = false): void {
    const show = pinShow();
    const sig = `${show}|${pinEntries().length}|${pinsVersion}|${routesVersion}|${JSON.stringify(legendsNow() ?? null)}`;
    if (!force && sig === pinsSig) return;
    pinsSig = sig;
    sendPins(frameEl, slotName, show, legendsNow());
  }
  const pinShow = (): string => regionPinShow(slotName, [...ownSet], groupRegionIds(groupsNow()));
  /** The legend words by map id: this map's own (`pinLegend`; each region's own when editing together), then its layers' own. */
  const legendsNow = (): LegendsByMap | undefined => {
    const out: LegendsByMap = {};
    for (const rid of ownSet) {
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
  frameEl.addEventListener("load", () => {
    lastSent = -1;
    sendRegion(frameEl, regionNow(), true, undefined, underFor(true));
    sendPinsPreview(true);
  });
  frameEl.src = previewUrl(slot, { region: previewId(), lock: "0" });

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
    if (isNew && !o.feature && !live && !link) id = idFor(s.name ?? "");
    renderId();
    syncTitle();
  }
  /** The top bar's heading. A plain map shows just its name (click to rename); the words before it are for screen readers. */
  function syncTitle(): void {
    const name = hist.state.props.name?.trim() ?? "";
    if (live) top.setTitle(link ? `${link.sha ? "Edit" : "New"} linked map ${link.id}: ` : "Edit together: ", live.map((x) => x.id).join(", "), false);
    else if (review) top.setTitle(`Suggestion from ${review.by} for `, id, false);
    else if (propose) top.setTitle("Suggest changes to ", id, false);
    else if (isNew && !name) top.setTitle("", "New map", true);
    else top.setTitle(`${isNew ? "New map" : "Edit map"}: `, name || id, true);
  }
  const setProp = <K extends keyof EditorState["props"]>(k: K, v: EditorState["props"][K], label: string) =>
    hist.apply(label, { ...hist.state, props: { ...hist.state.props, [k]: v } }, `prop:${k}`);
  // The name is free text (capitals kept). Only a new region's id follows it, and only until the first save.
  nameIn.addEventListener("input", () => {
    setProp("name", nameIn.value.slice(0, NAME_MAX), "Name");
    if (isNew && !o.feature && !live && !link) {
      id = idFor(nameIn.value);
      renderId();
      syncTitle();
    }
    changed();
  });
  colorIn.addEventListener("input", () => (setProp("color", colorIn.value.toLowerCase(), "Default colour"), changed()));
  colorLabelIn.addEventListener("input", () => (setProp("colorLabel", colorLabelIn.value.slice(0, LEGEND_LABEL_MAX), "Colour label"), typed()));
  opacityIn.addEventListener("input", () => (setProp("fillOpacity", Number(opacityIn.value), "Fill opacity"), changed()));
  labelIn.addEventListener("change", () => (setProp("label", labelIn.checked, "Label"), changed()));
  const regionTitle = (rid: string) => neighbours.find((n) => n.id === rid)?.properties.name || rid;
  const n0 = (rid: string | undefined) => neighbours.find((x) => x.id === rid);
  let underKey = "";
  /** The group list's shape (groups and their maps) as last built: while it holds, the cards are updated in place. */
  let underShape = "";
  /** Per group card, as last built: brings its name, switch and fill up to date without rebuilding it. */
  let groupPatches: ((g: LayerGroup) => void)[] = [];
  const groupsNow = (): LayerGroup[] => hist.state.props.layerGroups ?? [];
  const setGroups = (list: LayerGroup[], label: string) => setProp("layerGroups", list.length ? list : undefined, label);
  /** Folded state per group ("r0", "r1"…); undefined: the first starts open. */
  const groupOpen = new Map<string, boolean>();
  const isOpen = (key: string): boolean => groupOpen.get(key) ?? key.endsWith("0");
  const uniqueGroupName = (base: string, names: string[]): string => {
    let n = 1;
    let name = base;
    while (names.includes(name)) name = `${base} ${++n}`;
    return name;
  };
  function addGroup(): void {
    const gs = groupsNow();
    if (gs.length >= GROUPS_MAX) return setMsg(`A map can have at most ${GROUPS_MAX} groups.`, "error");
    groupOpen.set(`r${gs.length}`, true);
    setGroups([...gs, { name: uniqueGroupName("New group", gs.map((g) => g.name)), regions: [] }], "New map group");
    changed();
  }
  /**
   * One group card: fold arrow, name, count, the "Shown when the embed opens" switch and a ⋯ menu (Move up, Move down,
   * Delete group) in its header; its body (members, + Add, fill) hidden while folded.
   */
  function groupCard(key: string, name: string, count: string, onName: (v: string) => void, onIn: HTMLInputElement, menu: HTMLElement, body: HTMLElement[]): HTMLElement {
    const open = isOpen(key);
    const nameIn = h("input", { type: "text", maxLength: GROUP_NAME_MAX, value: name, placeholder: "Group name", name: "group-name", ariaLabel: "Group name" });
    nameIn.addEventListener("input", () => onName(nameIn.value));
    const fold = h("button", { type: "button", className: "ghost ed-group-fold", ariaExpanded: String(open), title: "Open or close this group", ariaLabel: "Open or close this group" }, h("span", { className: "rfolder-arrow", ariaHidden: "true", textContent: "▾" }));
    const bodyEl = h("div", { className: "ed-group-body" }, ...body);
    bodyEl.hidden = !open;
    const on = h("span", { className: "ed-group-on", title: "Shown when the embed opens: on, the group starts switched on in the embed's legend" }, switchCtl(onIn));
    const card = h("section", { className: `ed-group${open ? "" : " closed"}`, dataset: { group: key } }, h("div", { className: "ed-group-head" }, fold, nameIn, h("span", { className: "muted small", textContent: count }), on, menu), bodyEl);
    fold.addEventListener("click", () => {
      const now = bodyEl.hidden === true;
      bodyEl.hidden = !now;
      card.classList.toggle("closed", !now);
      fold.setAttribute("aria-expanded", String(now));
      groupOpen.set(key, now);
    });
    return card;
  }
  /** A group card's ⋯ menu: Move up, Move down (in the list) and Delete group. */
  const groupMenu = (label: string, gi: number, len: number, hints: [string, string], move: (d: -1 | 1) => void, del: () => void, act: string): HTMLElement => {
    const m = moreMenu(`More for ${label}`, [
      { text: "Move up", action: `${act}-up`, onclick: () => move(-1), hint: hints[0], why: gi <= 0 ? "Already the first group" : "" },
      { text: "Move down", action: `${act}-down`, onclick: () => move(1), hint: hints[1], why: gi >= len - 1 ? "Already the last group" : "" },
      { text: "Delete group", action: `${act}-delete`, onclick: del, hint: "Delete this group (its maps are not deleted)", danger: true },
    ], { wrap: "rmore ed-group-menu" });
    const b = m.querySelector<HTMLButtonElement>("button[data-action=more]")!;
    b.textContent = "⋯";
    b.className = "ghost tiny ed-more";
    b.title = "Move or delete this group";
    return m;
  };
  const arrowBtns = (i: number, len: number, titles: [string, string], move: (d: -1 | 1) => void): HTMLElement[] => [
    Object.assign(btn("↑", titles[0], () => move(-1)), { disabled: i <= 0 }),
    Object.assign(btn("↓", titles[1], () => move(1)), { disabled: i >= len - 1 }),
  ];
  /** A member row: what it is (swatch, name, count) on one line, and one ⋯ button that opens its actions (order, remove…) on a second line. */
  function memberRow(data: Record<string, string>, head: HTMLElement[], actions: HTMLElement[], label: string): HTMLElement {
    const more = h("div", { className: "ed-group-more", hidden: true }, ...actions);
    const toggle = h("button", { type: "button", className: "ghost tiny ed-more", textContent: "⋯", title: `Move or remove ${label}`, ariaLabel: `More for ${label}`, ariaExpanded: "false" });
    toggle.addEventListener("click", () => {
      const now = more.hidden === true;
      more.hidden = !now;
      toggle.setAttribute("aria-expanded", String(now));
    });
    return h("div", { className: "ed-group-row", dataset: data }, h("div", { className: "ed-group-line" }, ...head, toggle), more);
  }
  function renderGroups(): void {
    const p = hist.state.props;
    const lg = p.layerGroups ?? [];
    const key = JSON.stringify([lg, pinEntries().length, [...groupOpen]]);
    const shape = JSON.stringify([lg.map((g) => g.regions.map((e) => e.id)), pinEntries().length]);
    // Same groups and maps (a name typed, the switch, the Fill slider dragged, or their undo): the cards are updated in
    // place, so the control in use keeps its focus (and a slider its drag) and open menus stay open. Otherwise rebuilt.
    if (key !== underKey) {
      underKey = key;
      if (shape === underShape) lg.forEach((g, gi) => groupPatches[gi]?.(g));
      else {
        underShape = shape;
        renderRegionGroups(lg);
      }
    }
    underClipIn.checked = p.underClip !== false;
    if (document.activeElement !== layerLabelIn) layerLabelIn.value = p.layerLabel ?? "";
    // On a linked region only the groups count: the other settings belong to each region.
    const any = lg.some((g) => g.regions.length);
    // Not set reads Automatic (the slider then rests at the map's own fill, which a layer of pins or routes leaves).
    layerFillBox.hidden = !any || !!live;
    layerFillAuto.hidden = p.layerFill === undefined;
    layerFillOut.value = p.layerFill === undefined ? "Automatic" : `${Math.round(p.layerFill * 100)}%`;
    layerFillIn.value = String(p.layerFill ?? p.fillOpacity);
    (underClipIn.closest("label") as HTMLElement).hidden = !any || !!link;
    // The region's own switch belongs to one region: not shown when editing together (linked or not).
    ownBox.hidden = !any || !!live;
    ownToggleIn.checked = p.ownToggle === true;
    (layerLabelIn.closest("label") as HTMLElement).hidden = p.ownToggle !== true;
    // Each section's header says how much is in it while it is folded.
    underSec.count.textContent = lg.length ? String(lg.length) : "";
    ownSec.count.textContent = p.ownToggle === true ? "On" : "Off";
  }
  function renderRegionGroups(lg: LayerGroup[]): void {
    const used = new Set(groupRegionIds(lg));
    const total = used.size;
    const free = neighbours.filter((n) => n.id !== id && !used.has(n.id));
    const colourCount = (n: RegionFeature | undefined) => {
      const q = n?.properties;
      return (q?.colorLabel?.trim() ? 1 : 0) + (q?.legend ?? []).filter((e) => e.label.trim()).length;
    };
    groupPatches = [];
    lgList.replaceChildren(
      ...lg.map((g, gi) => {
        const update = (fn: (x: LayerGroup) => LayerGroup, label: string) => setGroups(groupsNow().map((x, j) => (j === gi ? fn(x) : x)), label);
        const rows = g.regions.map((e, i) => {
          const n = neighbours.find((x) => x.id === e.id);
          const move = (d: -1 | 1) => {
            const cur = [...groupsNow()[gi].regions];
            [cur[i], cur[i + d]] = [cur[i + d], cur[i]];
            update((x) => ({ ...x, regions: cur }), "Group order");
            changed();
          };
          const swatch = h("i", { className: "ed-group-swatch", ariaHidden: "true" });
          swatch.style.background = n?.properties.color ?? "#7f8c8d";
          return memberRow(
            { region: e.id },
            [swatch, h("span", { className: "ed-group-name", textContent: regionTitle(e.id), title: `Map ${e.id}` }), h("span", { className: "muted small", textContent: colourCount(n) ? plural(colourCount(n), "colour") : "no legend", title: "Colours this map lists in its legend" })],
            [
              ...arrowBtns(i, g.regions.length, ["Move down a layer (drawn lower)", "Move up a layer (drawn higher)"], move).map((b, k) => Object.assign(b, { textContent: k ? "Move up" : "Move down" })),
              btn("Remove", `Take ${regionTitle(e.id)} out of this group`, () => {
                update((x) => ({ ...x, regions: x.regions.filter((_, j) => j !== i) }), "Remove from group");
                changed();
              }),
            ],
            regionTitle(e.id),
          );
        });
        const add = h("select", { name: "group-add", ariaLabel: `Add a map to ${g.name || "this group"}` });
        add.append(
          h("option", { value: "", textContent: total >= GROUP_REGIONS_MAX ? "(most reached)" : free.length ? "+ Add a map…" : "(no other maps on this slot)" }),
          ...free.map((n) => h("option", { value: n.id, textContent: n.properties.name ? `${n.properties.name} (${n.id})` : n.id })),
        );
        add.disabled = total >= GROUP_REGIONS_MAX || !free.length;
        add.addEventListener("change", () => {
          if (!add.value) return;
          update((x) => ({ ...x, regions: [...x.regions, { id: add.value }] }), "Add to group");
          changed();
        });
        const onIn = h("input", { type: "checkbox", checked: g.on ?? gi === 0, name: "group-on", ariaLabel: `Show ${g.name || "this group"} when the embed opens` });
        onIn.addEventListener("change", () => {
          fillIn.disabled = !onIn.checked;
          update((x) => ({ ...x, on: onIn.checked }), "Group starts shown");
          changed();
        });
        const firstOwn = n0(g.regions[0]?.id)?.properties.fillOpacity ?? DEFAULT_FILL_OPACITY;
        const own = underFill(g.fill) ?? firstOwn;
        const fillIn = h("input", { type: "range", min: String(UNDER_FILL_MIN), max: "1", step: "0.05", value: String(own), name: "group-fill", ariaLabel: `Fill for ${g.name}` });
        const fillOut = h("output", { ariaLive: "polite", textContent: `${Math.round(own * 100)}%` });
        fillIn.disabled = !(g.on ?? gi === 0);
        fillIn.addEventListener("input", () => {
          const v = underFill(Number(fillIn.value));
          fillOut.value = `${Math.round((v ?? 1) * 100)}%`;
          update((x) => ({ ...x, fill: v }), "Group fill");
          changed();
        });
        const fillLine = h("div", { className: "ed-under-fill" }, h("label", { className: "small", title: "How strongly the group's maps are filled: raise it to make them stand out" }, "Fill", fillIn, fillOut));
        const resetFill = btn("Reset", "Use each map's own fill again", () => {
          update((x) => ({ ...x, fill: undefined }), "Group fill");
          changed();
        });
        if (g.fill !== undefined) fillLine.append(resetFill);
        const menu = groupMenu(
          g.name || "this group",
          gi,
          lg.length,
          ["Listed first in the legend, drawn lower", "Listed later in the legend, drawn higher"],
          (d) => {
            const cur = [...groupsNow()];
            [cur[gi], cur[gi + d]] = [cur[gi + d], cur[gi]];
            groupOpen.clear();
            underShape = ""; // fold state was reset: rebuild even when the swapped groups have the same maps (two empty ones)
            setGroups(cur, "Group order");
            changed();
          },
          () => {
            setGroups(groupsNow().filter((_, j) => j !== gi), "Delete group");
            changed();
          },
          "group",
        );
        const card = groupCard(`r${gi}`, g.name, plural(g.regions.length, "map"), (v) => (update((x) => ({ ...x, name: v.slice(0, GROUP_NAME_MAX) }), "Group name"), typed()), onIn, menu, [
          ...(rows.length ? [h("div", { className: "ed-group-rows" }, ...rows)] : [h("p", { className: "muted small", textContent: "No maps yet." })]),
          add,
          fillLine,
        ]);
        const nameIn = card.querySelector<HTMLInputElement>("input[name=group-name]")!;
        groupPatches.push((x) => {
          if (document.activeElement !== nameIn) nameIn.value = x.name;
          for (const el of menu.querySelectorAll("button[data-action=more], .rmenu")) el.setAttribute("aria-label", `More for ${x.name || "this group"}`);
          add.setAttribute("aria-label", `Add a map to ${x.name || "this group"}`);
          onIn.setAttribute("aria-label", `Show ${x.name || "this group"} when the embed opens`);
          fillIn.setAttribute("aria-label", `Fill for ${x.name}`);
          onIn.checked = x.on ?? gi === 0;
          fillIn.disabled = !onIn.checked;
          const v = underFill(x.fill) ?? firstOwn;
          // Written only when it differs, so the slider being dragged isn't touched (undo still moves it).
          if (Number(fillIn.value) !== v) fillIn.value = String(v);
          fillOut.value = `${Math.round(v * 100)}%`;
          if (x.fill === undefined) resetFill.remove();
          else if (!resetFill.isConnected) fillLine.append(resetFill);
        });
        return card;
      }),
    );
  }
  layerFillIn.addEventListener("input", () => (setProp("layerFill", Number(layerFillIn.value), "Fill under layers"), changed()));
  underClipIn.addEventListener("change", () => (setProp("underClip", underClipIn.checked, "Groups inside only"), changed()));
  ownToggleIn.addEventListener("change", () => (setProp("ownToggle", ownToggleIn.checked, "Map's own toggle"), changed()));
  layerLabelIn.addEventListener("input", () => (setProp("layerLabel", layerLabelIn.value.slice(0, LEGEND_LABEL_MAX), "Own toggle name"), typed()));
  borderIn.addEventListener("change", () => (setProp("nationalBorders", borderIn.checked, "National borders"), changed()));
  descIn.addEventListener("input", () => (setProp("description", descIn.value, "Description"), changed("panel")));
  keyTitleIn.addEventListener("input", () => (setProp("legendTitle", keyTitleIn.value.slice(0, LEGEND_TITLE_MAX), "Legend title"), typed()));

  /* ── Colours and legend ── */
  const entryName = (k: number) => (k === OWN_COLOUR ? hist.state.props.colorLabel.trim() || DEFAULT_COLOUR_NAME : hist.state.props.legend[k]?.label.trim() || `Colour ${k + 1}`);
  function setLegend(label: string, legend: EditorState["props"]["legend"], merge?: string, typing = false): void {
    hist.apply(label, { ...hist.state, props: { ...hist.state.props, legend } }, merge);
    if (typing) typed();
    else changed();
  }
  function addLegendEntry(): void {
    const l = hist.state.props.legend;
    if (l.length >= legendCap) return setMsg(`A legend can have at most ${LEGEND_MAX} colours.`, "error");
    setLegend("Add legend colour", [...l.map((e) => ({ ...e })), { label: "", color: nextLegendColour([hist.state.props.color, ...l.map((e) => e.color)]) }]);
    folders.querySelector<HTMLInputElement>(`.ed-folder[data-key="${l.length}"] input[type=text]`)?.focus();
  }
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
    selection.clear();
    picked = [];
    hoverPart = -1;
    selPart = to;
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
  /** Switches the labels of every part in one colour folder off, or on when they are all off. */
  function toggleFolderLabels(members: number[]): void {
    const withText = members.filter((p) => hist.state.labels[p]?.trim());
    if (!withText.length) return;
    const hide = withText.some((p) => hist.state.labelHidden[p] !== true);
    hist.apply(hide ? "Hide labels" : "Show labels", setLabelsHidden(hist.state, members, hide));
    setMsg(hide ? "Labels of this colour are hidden in the embed." : "Labels of this colour are shown in the embed.", "ok");
    changed();
  }
  /** Pans the flat map to part p and turns the globe preview to it. */
  function centrePart(p: number): void {
    const rings = parts()[p];
    if (!rings) return;
    const { vw, h: hh } = size();
    const v = flatFit(geometryBounds(toGeometry([rings])), aspect, vw, hh);
    view = { cx: v.cx, cy: v.cy, k: v.k };
    touched = true;
    setTool("select");
    selectPart(p);
    // The preview's part indices are after storing, which drops degenerate parts; they match here.
    sendPreview(true, p);
    draw();
  }
  /** Colour folders the user folded away (by legend index, OWN_COLOUR for the region's own colour). */
  const folded = new Set<number>();
  function moveFolder(k: number, d: number): void {
    const j = k + d;
    if (j < 0 || j >= hist.state.props.legend.length) return;
    // The folded and ⋯-open states go with their colours.
    for (const set of [folded, moreOpen]) {
      const a = set.has(k);
      const b = set.has(j);
      set.delete(k);
      set.delete(j);
      if (a) set.add(j);
      if (b) set.add(k);
    }
    hist.apply("Reorder colours", moveLegendEntry(hist.state, k, d));
    changed();
  }
  function removeFolder(k: number): void {
    for (const set of [folded, moreOpen]) {
      const shifted = [...set].filter((v) => v !== k).map((v) => (v > k ? v - 1 : v));
      set.clear();
      for (const v of shifted) set.add(v);
    }
    const n = hist.state.styles.filter((v) => v === k).length;
    hist.apply("Remove colour", live ? removeLiveEntry(hist.state, k) : removeLegendEntry(hist.state, k));
    setMsg(n ? `Colour removed; its ${n === 1 ? "part goes" : `${n} parts go`} to ${live ? "their map's own colour" : entryName(OWN_COLOUR)}.` : "Colour removed.", "ok");
    changed();
  }
  /** Clicks on a part row (not on its inputs): select that part; Shift or Ctrl/Cmd+click picks several. */
  function rowClick(p: number, ev: MouseEvent): void {
    setTool("select");
    if (ev.shiftKey || ev.ctrlKey || ev.metaKey) togglePick(p);
    else {
      picked = [];
      selectPart(p);
    }
  }
  /**
   * One part's row, always one line: number badge, label field, and small state icons (locked, label hidden,
   * contested), each with a text alternative. Its colour, region and actions are in the dock while it is selected.
   */
  function partRow(p: number): HTMLElement {
    const s = hist.state;
    const rings = s.parts[p];
    const sw = h("i", { className: "ed-swatch ed-badge", textContent: String(p + 1), ariaHidden: "true" });
    const lbl = h("input", {
      type: "text",
      maxLength: PART_LABEL_MAX,
      placeholder: `Part ${p + 1} label`,
      value: s.labels[p] ?? "",
      ariaLabel: `Label for part ${p + 1}`,
      title: `${rings[0]?.length ?? 0} vertices${rings.length > 1 ? `, ${rings.length - 1} hole(s)` : ""}`,
      dataset: { partLabel: String(p) },
    });
    lbl.addEventListener("input", () => {
      const labels = [...hist.state.labels];
      labels[p] = lbl.value.slice(0, PART_LABEL_MAX);
      hist.apply("Part label", { ...hist.state, labels }, `part-label:${p}`);
      typed();
    });
    // Keyboard: moving into a part's label field selects that part, so the dock (and the map) follow the focus.
    lbl.addEventListener("focus", () => {
      if (selPart !== p) selectPart(p);
    });
    const st = (ic: IconName, kind: string, text: string): HTMLElement => {
      const e = h("span", { className: "ed-st", role: "img", ariaLabel: text, title: text, hidden: true, dataset: { state: kind } });
      e.append(icon(ic));
      return e;
    };
    const state = h("span", { className: "ed-part-state" }, st("lock", "locked", "Locked"), st("label-off", "label-off", "Label hidden in the embed"), st("contested", "contested", "Contested area"));
    const row: HTMLElement = h("div", { className: "ed-part-row", dataset: { row: String(p) } }, sw, lbl, state);
    // Shift/Ctrl+click picks parts: don't let the browser start a text selection across the rows.
    row.addEventListener("mousedown", (ev) => {
      if ((ev.shiftKey || ev.ctrlKey || ev.metaKey) && !(ev.target instanceof HTMLInputElement || ev.target instanceof HTMLSelectElement)) ev.preventDefault();
    });
    row.addEventListener("click", (ev) => {
      if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLSelectElement || ev.target instanceof HTMLButtonElement) return;
      rowClick(p, ev);
    });
    row.addEventListener("pointerenter", () => setHoverPart(p));
    row.addEventListener("pointerleave", () => setHoverPart(-1));
    return row;
  }
  /** One colour folder: a header (fold, colour, label, part count, + Add part, ⋯ menu), its ⋯ line (labels, + Contested, and for added colours Move up, Move down, Remove colour), and its parts. */
  const moreOpen = new Set<number>(); // folders whose ⋯ line (labels, contested, order, remove) is open
  function folder(k: number, members: number[]): HTMLElement {
    const s = hist.state;
    const own = k === OWN_COLOUR;
    let colour: HTMLInputElement;
    let name: HTMLInputElement;
    if (own) {
      colour = colorIn;
      name = colorLabelIn;
    } else {
      const e = s.props.legend[k];
      colour = h("input", { type: "color", value: e.color, ariaLabel: `Colour ${k + 1}`, dataset: { key: String(k) } });
      name = h("input", { type: "text", maxLength: LEGEND_LABEL_MAX, placeholder: `Colour ${k + 1}`, value: e.label, ariaLabel: `Label for colour ${k + 1}`, dataset: { key: String(k) } });
      colour.addEventListener("input", () => {
        const legend = hist.state.props.legend.map((x) => ({ ...x }));
        legend[k].color = colour.value.toLowerCase();
        setLegend("Legend colour", legend, `key-colour:${k}`);
      });
      name.addEventListener("input", () => {
        const legend = hist.state.props.legend.map((x) => ({ ...x }));
        legend[k].label = name.value.slice(0, LEGEND_LABEL_MAX);
        setLegend("Legend label", legend, `key-label:${k}`, true);
      });
    }
    const open = !folded.has(k);
    const body = h("div", { className: "ed-folder-body", hidden: !open });
    const fold = h("button", {
      type: "button",
      className: "ghost tiny ed-fold",
      textContent: open ? "▾" : "▸",
      title: open ? "Fold this colour's parts away" : "Show this colour's parts",
      ariaExpanded: String(open),
      dataset: { act: "fold" },
      onclick: () => {
        if (folded.has(k)) folded.delete(k);
        else folded.add(k);
        colourSig = "";
        syncColours();
      },
    });
    const count = h("span", { className: "muted small ed-count", textContent: String(members.length), title: `${members.length} part${members.length === 1 ? "" : "s"} in this colour` });
    const add = h("button", {
      type: "button",
      className: "ghost tiny ed-plus",
      textContent: "+",
      ariaLabel: "Add part",
      title: "Draw a new part in this colour",
      dataset: { act: "folder-add-part" },
      onclick: () =>
        startDraw("part", () => {
          newPartStyle = k;
          newPartOwner = live && !own ? (s.props.legend[k]?.src ?? null) : null;
          newPartOccupied = false;
        }),
    });
    const addOcc = h("button", {
      type: "button",
      className: "ghost tiny",
      textContent: "+ Contested",
      title: "Draw a contested (occupied) area in this colour: striped and dash-bordered in its colour and the colours under it, which keep their own borders",
      dataset: { act: "folder-add-occupied" },
      onclick: () =>
        startDraw("part", () => {
          newPartStyle = k;
          newPartOccupied = true;
          newPartOwner = live && !own ? (s.props.legend[k]?.src ?? null) : null;
          setMsg(`Contested area in ${entryName(k)}: draw its outline (Enter or a double-click finishes it).`);
        }),
    });
    const labelsBtn = switchRow(
      "Show labels",
      h("input", { type: "checkbox", title: "Show or hide the labels of every part in this colour", dataset: { act: "folder-labels" }, onchange: () => toggleFolderLabels(members) }),
      { className: "ed-switch-line" },
    );
    const menu = h("div", { className: "ed-folder-more", hidden: !moreOpen.has(k) }, labelsBtn, addOcc);
    const moreBtn = h("button", {
      type: "button",
      className: "ghost tiny ed-more",
      textContent: "⋯",
      ariaLabel: "More for this colour",
      title: "More: labels, contested area, order, remove",
      ariaExpanded: String(moreOpen.has(k)),
      dataset: { act: "folder-more" },
      onclick: () => {
        if (moreOpen.has(k)) moreOpen.delete(k);
        else moreOpen.add(k);
        menu.hidden = !moreOpen.has(k);
        moreBtn.setAttribute("aria-expanded", String(moreOpen.has(k)));
      },
    });
    const labelsOff = h("span", { className: "muted small ed-labels-off", textContent: "labels off", title: "The labels of this colour's parts are hidden in the embed", hidden: true });
    const head = h("div", { className: "ed-folder-head" }, fold, colour, name, count, labelsOff, add, moreBtn);
    if (live) {
      const e = own ? null : s.props.legend[k];
      const from = own ? live[0].id : e?.src;
      menu.append(h("span", { className: "badge ed-src", textContent: from ?? "new", title: from ? (own || e?.own ? `${from}'s own colour` : `A colour of ${from}`) : "Added here: saved into the legend of each map whose parts use it" }));
    }
    if (!own)
      menu.append(
        Object.assign(btn("Move up", "Move this colour up", () => moveFolder(k, -1), "key-up"), { disabled: k === 0 }),
        Object.assign(btn("Move down", "Move this colour down", () => moveFolder(k, 1), "key-down"), { disabled: k === s.props.legend.length - 1 }),
        Object.assign(btn("Remove colour", `Remove this colour (its parts go to ${entryName(OWN_COLOUR)})`, () => removeFolder(k), "key-remove"), { className: "ghost danger" }),
      );
    body.append(...members.map((p) => partRow(p)));
    if (!members.length) body.append(h("p", { className: "muted small ed-empty", textContent: "No parts yet · + to draw one" }));
    return h("section", { className: `ed-folder${open ? "" : " folded"}`, dataset: { key: String(k) } }, head, menu, body);
  }
  /** Collapse all folders, or expand them all when every one is already collapsed. */
  foldAllBtn.addEventListener("click", () => {
    const keys = [OWN_COLOUR, ...hist.state.props.legend.map((_, i) => i)];
    if (keys.every((k) => folded.has(k))) folded.clear();
    else for (const k of keys) folded.add(k);
    colourSig = "";
    syncColours();
  });
  /** Rebuilds the folders and part rows only when their structure changes, so typing keeps focus. */
  let colourSig = "";
  function syncColours(): void {
    const s = hist.state;
    const sig = JSON.stringify([s.props.legend.length, s.styles, s.parts.map((r) => [r[0]?.length ?? 0, r.length]), [...folded], s.owners ?? null]);
    if (sig !== colourSig) {
      colourSig = sig;
      const keys = [OWN_COLOUR, ...s.props.legend.map((_, i) => i)];
      folders.replaceChildren(...keys.map((k) => folder(k, s.parts.flatMap((_, p) => ((s.styles[p] ?? OWN_COLOUR) === k ? [p] : [])))));
    }
    const allFolded = [OWN_COLOUR, ...s.props.legend.map((_, i) => i)].every((k) => folded.has(k));
    foldAllBtn.textContent = allFolded ? "Expand all" : "Collapse all";
    foldAllBtn.title = allFolded ? "Show every colour's parts" : "Fold every colour's parts away";
    // Values that change without changing the structure.
    folders.querySelectorAll<HTMLInputElement>(".ed-folder-head input[data-key]").forEach((el) => {
      const e = s.props.legend[Number(el.dataset.key)];
      if (!e || document.activeElement === el) return;
      if (el.type === "color") el.value = e.color;
      else el.value = e.label;
    });
    folders.querySelectorAll<HTMLElement>(".ed-folder").forEach((fo) => {
      const b = fo.querySelector<HTMLInputElement>("input[data-act=folder-labels]");
      if (!b) return;
      const members = s.parts.flatMap((_, p) => ((s.styles[p] ?? OWN_COLOUR) === Number(fo.dataset.key) ? [p] : []));
      const withText = members.filter((p) => s.labels[p]?.trim());
      const allOff = withText.length > 0 && withText.every((p) => s.labelHidden[p] === true);
      b.disabled = !withText.length;
      b.checked = !allOff;
      const tag = fo.querySelector<HTMLElement>(".ed-labels-off");
      if (tag) tag.hidden = !allOff;
    });
    const picks = pickedNow();
    folders.querySelectorAll<HTMLDivElement>(".ed-part-row").forEach((row) => {
      const p = Number(row.dataset.row);
      const lbl = row.querySelector<HTMLInputElement>("input[type=text]")!;
      if (document.activeElement !== lbl) lbl.value = s.labels[p] ?? "";
      const badge = row.querySelector(".ed-swatch") as HTMLElement;
      badge.style.borderColor = partColour(p);
      row.classList.toggle("hot", p === hoverPart);
      row.classList.toggle("sel", p === selPart);
      // Selecting a part (on the map or here) brings its row into view; the row itself never grows.
      if (p === selPart && !row.classList.contains("sel-seen")) row.scrollIntoView?.({ block: "nearest" });
      row.classList.toggle("sel-seen", p === selPart);
      row.classList.toggle("pick", picks.includes(p));
      const lblOff = s.labelHidden[p] === true;
      const locked = s.locked[p] !== false;
      const occ = isOccupied(s, p);
      row.classList.toggle("label-off", lblOff);
      row.classList.toggle("locked", locked);
      row.classList.toggle("occupied", occ);
      for (const [kind, on] of [["locked", locked], ["label-off", lblOff], ["contested", occ]] as const) {
        const e = row.querySelector<HTMLElement>(`.ed-st[data-state="${kind}"]`);
        if (e) e.hidden = !on;
      }
    });
    partsSum.textContent = `${plural(s.props.legend.length + 1, "colour")} · ${plural(s.parts.length, "part")}`;
    syncDock();
    addKeyBtn.disabled = s.props.legend.length >= legendCap;
  }

  /** The dock follows the selected part: its name, colour (and region), the state of Contested, Lock and its label. */
  let dockShown = -1;
  function syncDock(): void {
    const s = hist.state;
    const p = dockPart();
    // Colour menu: the region's own colour, then the legend's (texts follow the labels as they're typed).
    const keys = [OWN_COLOUR, ...s.props.legend.map((_, i) => i)];
    if (dockColour.options.length !== keys.length) dockColour.replaceChildren(...keys.map((k) => h("option", { value: String(k) })));
    keys.forEach((k, i) => {
      const o = dockColour.options[i];
      o.value = String(k);
      const t = entryName(k);
      if (o.textContent !== t) o.textContent = t;
    });
    dock.hidden = p < 0;
    if (p < 0) {
      dockShown = -1;
      return;
    }
    const picks = pickedNow();
    const many = picks.length > 1 && picks.includes(p);
    const label = s.labels[p]?.trim() ?? "";
    dockTitle.textContent = `Part ${p + 1}${label ? ` · ${label}` : ""}`;
    dockTitle.title = many ? `${picks.length} parts picked: the colour${dockOwner ? " and map" : ""} menu changes all of them; the buttons act on part ${p + 1}` : "";
    if (many) dockTitle.textContent += ` (+${picks.length - 1} picked)`;
    if (p !== dockShown) {
      dockShown = p;
      dockLive.textContent = `Part ${p + 1}${label ? `, ${label}` : ""}: its actions are at the bottom of the panel.`;
    }
    dockBadge.textContent = String(p + 1);
    dockBadge.style.borderColor = partColour(p);
    dockColour.dataset.part = String(p);
    dockColour.setAttribute("aria-label", many ? `Colour of the ${picks.length} picked parts` : `Colour of part ${p + 1}`);
    if (document.activeElement !== dockColour) dockColour.value = String(s.styles[p] ?? OWN_COLOUR);
    if (dockOwner) {
      dockOwner.dataset.partOwner = String(p);
      dockOwner.setAttribute("aria-label", many ? `Map of the ${picks.length} picked parts` : `Map of part ${p + 1}`);
      if (document.activeElement !== dockOwner) dockOwner.value = s.owners?.[p] ?? "";
    }
    dockCentre.title = `Show part ${p + 1} on the map and the globe`;
    const occ = isOccupied(s, p);
    dockOcc.setAttribute("aria-pressed", String(occ));
    dockOcc.title = occ
      ? `Part ${p + 1} is a contested (occupied) area: the borders of the parts under it stay as they were. Click to make it a normal part.`
      : `Make part ${p + 1} a contested (occupied) area: striped and dash-bordered where it lies over other colours, while the borders of the parts under it stay as they were.`;
    const locked = s.locked[p] !== false;
    dockLock.setAttribute("aria-pressed", String(locked));
    (dockLock.querySelector(".ed-lbl") as HTMLElement).textContent = locked ? "Locked" : "Lock";
    dockLock.title = locked ? `Unlock part ${p + 1} so it can be moved again (L)` : `Lock part ${p + 1}: it can't be moved, but its vertices and midpoints still edit (L)`;
    dockDel.title = `Delete part ${p + 1} (asks first)`;
    const lblOff = s.labelHidden[p] === true;
    dockLabelIn.checked = !lblOff;
    dockLabelIn.title = lblOff ? `Show part ${p + 1}'s label in the embed again` : `Hide part ${p + 1}'s label in the embed (the text is kept)`;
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
      if (combine && combine.version !== hist.version) closeCombine(true);
      undoBtn.disabled = !hist.canUndo;
      redoBtn.disabled = !hist.canRedo;
    histTitles();
      return;
    }
    // Drop selections that no longer exist.
    for (const [k, v] of selection) if (!parts()[v.p]?.[v.r]?.[v.i]) selection.delete(k);
    if (selPart >= parts().length) selPart = -1;
    if (selLine >= (hist.state.lines ?? []).length) selLine = -1;
    if (target !== "extend" || extendTarget >= parts().length) extendTarget = -1;
    // Any other edit while combining (undo, a delete in the Parts list…) makes the picked parts stale.
    if (combine && combine.version !== hist.version) closeCombine(true);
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
  const lineTarget = () => target === "split" || target === "border";
  /** The drawing tool Add part, Cut and Split use: freehand until the polygon tool is picked. */
  let drawTool: "polygon" | "freehand" = "freehand";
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
      if (drawing && t !== "polygon" && !(t === "freehand" && keepOpen)) drawing = null;
      tool = t;
      if (t === "polygon" || t === "freehand") drawTool = t;
      if (t !== "polygon" && t !== "freehand") target = "part";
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
      selLine = -1;
      target = t;
      drawing = null;
      tool = drawTool;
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
  function closeOpenLine(lon = drawing?.[0]?.[0] ?? 0): void {
    if (!drawing) return;
    const ring = drawing.length > 1 ? trimStrokeOvershoot(drawing.map((q) => [...q] as Position), ky) : drawing;
    if (!finishRing(closedAt(ring, lon))) draw();
  }

  /** Validates and adds a closed outline from the polygon or freehand tool. */
  function finishRing(ring: Position[]): boolean {
    // An outline drawn once round the globe (along the polar coast, say) closes over the nearer pole.
    if (target !== "cut") ring = closeOverPole(ring);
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
    if (target === "cut") return applyCut(cutParts(hist.state, [ring]), "Cut");
    if (target === "extend") return finishExtend(ring);
    const owner = newPartOwner ?? newOwner;
    let style = newPartStyle >= 0 && newPartStyle < hist.state.props.legend.length ? newPartStyle : OWN_COLOUR;
    // Editing together: the default colour of a new part is its own region's colour.
    if (live && style === OWN_COLOUR && ownEntry(hist.state, owner) >= 0) style = ownEntry(hist.state, owner);
    const s0 = hist.state;
    const occ = newPartOccupied;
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
    selPart = parts().length - 1;
    endDraw();
    return true;
  }
  function endDraw(): void {
    target = "part";
    newPartStyle = OWN_COLOUR;
    newPartOccupied = false;
    newPartOwner = null;
    extendTarget = -1;
    drawing = null;
    tool = "select";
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
    selection.clear();
    if (selPart >= 0) selPart = res.index[selPart] ?? -1;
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
    const tol = 1 / view.k;
    const rings = [...partRings(parts()), ...shownNbRings()];
    const coastR = coast && coastOn ? coastRings(tol) : [];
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
            ? `There's nothing to fill against here${coast ? " (turn the coast on with O)" : ""}: draw the area's outline instead.`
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
      setMsg(`A ${target === "border" ? "province border" : "split line"} needs at least 2 points.`, "error");
      return false;
    }
    if (target === "border") return addBorder(line);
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
    selLine = sel;
    setMsg(sel < lines.length ? "Province border extended." : "Province border added. Click it to select it, drag its points, drag a midpoint to add one, Alt+click a point to remove it. Delete removes the border.", "ok");
    endDraw();
    return true;
  }
  /** A point or midpoint of the selected province border under the pointer: {k, pos, mid}. Points win over midpoints. */
  function hitLinePoint(x: number, y: number): { k: number; pos: Position; mid: boolean } | null {
    const line = (hist.state.lines ?? [])[selLine];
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
    selLine = -1;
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
  /** The Combine gap in map units (degrees of longitude, latitude scaled by ky), from screen pixels at this zoom. */
  const combineGap = () => Number(combRange.value) / view.k;
  /** combineParts, but a geometry-library failure becomes a message instead of an exception. */
  function tryMerge(f: () => MergeResult | string): MergeResult | string {
    try {
      return f();
    } catch (err) {
      console.warn("merge failed", err);
      return "The shapes are too tangled to merge here. Try a smaller gap, or simplify the parts first.";
    }
  }
  /** Bounding boxes of part outer rings, in unwrapped longitudes. */
  const partBox = (p: number) => {
    const r = parts()[p]?.[0] ?? [];
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const [x, y] of r) {
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
    return { x0, y0, x1, y1 };
  };
  /** Parts whose boxes come within the gap of part p's (any copy of the map), and that can be combined with it. */
  function combineNeighbours(p: number): number[] {
    const a = partBox(p);
    const gx = combineGap();
    const gy = gx / ky;
    const out: number[] = [];
    parts().forEach((_, q) => {
      if (q === p || typeof combineKind(hist.state.contested, [p, q]) === "string") return;
      const b = partBox(q);
      const k = Math.round(((a.x0 + a.x1) / 2 - (b.x0 + b.x1) / 2) / 360) * 360;
      if (b.x0 + k > a.x1 + gx || b.x1 + k < a.x0 - gx || b.y0 > a.y1 + gy || b.y1 < a.y0 - gy) return;
      const res = tryMerge(() => combineParts(hist.state, [p, q], combineGap(), ky));
      if (typeof res !== "string") out.push(q);
    });
    return out;
  }
  /** "Combine…": opens the panel with the selected part and the parts touching it picked. */
  function openCombine(): void {
    if (parts().length < 2) return setMsg("Combine needs at least two parts.", "error");
    if (drawing) return;
    const pk = pickedNow();
    let p = selPart;
    if (pk.length < 2 && p < 0 && parts().length === 2) p = 0;
    if (pk.length < 2 && p < 0) return setMsg("Pick the parts to combine first: click one, then Shift+click the others. Then press C.", "error");
    if (tool !== "select") setTool("select");
    toggleSimplify(false);
    // The picked parts are what gets combined; with only one selected, its touching neighbours are offered.
    combine = { set: pk.length >= 2 ? [...pk] : [p, ...combineNeighbours(p)], res: "", version: hist.version };
    picked = [];
    combPanel.hidden = false;
    updateCombine();
    combRange.focus();
  }
  function closeCombine(quiet = false): void {
    if (!combine) return;
    combine = null;
    // Hiding the panel would drop the focus out of the dialog (and its shortcuts) if the slider had it.
    if (combPanel.contains(document.activeElement)) canvas.focus();
    combPanel.hidden = true;
    if (!quiet) setMsg("Combine cancelled.");
    draw();
  }
  function updateCombine(): void {
    if (!combine) return;
    combGapOut.textContent = ` ${combRange.value} px`;
    const set = combine.set;
    combine.res = set.length < 2 ? "Click another part on the map to combine it with " + partLabel(set[0]) + "." : tryMerge(() => combineParts(hist.state, set, combineGap(), ky));
    const res = combine.res;
    const names = set.map((q) => q + 1).join(", ");
    if (typeof res === "string") {
      combInfo.textContent = set.length < 2 ? res : `Parts ${names}: ${res}`;
      combInfo.className = `small ed-comb-info ${set.length < 2 ? "muted" : "error"}`;
    } else {
      combInfo.textContent = `Parts ${names} → one part (${partLabel(set[0])} keeps its place, colour and label)${res.filled ? ", gaps filled" : ""}.`;
      combInfo.className = "small ed-comb-info ok";
    }
    combApply.disabled = typeof res === "string";
    draw();
  }
  combRange.addEventListener("input", updateCombine);
  /** The gap is in screen pixels: after a zoom (once it rests) the preview is worked out again at the new scale. */
  function combineSoon(): void {
    window.clearTimeout(combineTimer);
    if (combine) combineTimer = window.setTimeout(() => dlg.isConnected && updateCombine(), 150);
  }
  /** A click on the map while combining: adds or removes the part under the pointer. */
  function toggleCombinePart(here: number[], badge: number): void {
    if (!combine) return;
    const set = combine.set;
    const p = badge >= 0 ? badge : (here.find((q) => !set.includes(q)) ?? here.find((q) => set.includes(q) && q !== set[0]) ?? -1);
    if (p < 0) return;
    if (set.includes(p)) {
      if (p === set[0]) return setMsg(`${partLabel(p)} is the part the others combine into. Cancel to start from another part.`);
      combine.set = set.filter((q) => q !== p);
    } else {
      const why = combineKind(hist.state.contested, [...set, p]);
      if (typeof why === "string") return setMsg(why, "error");
      combine.set = [...set, p];
    }
    updateCombine();
  }
  function applyCombine(): void {
    if (!combine) return;
    // What the preview shows (worked out for these parts at this state: any other edit closes Combine).
    const res = combine.res;
    if (typeof res === "string") return setMsg(res, "error");
    if (countVertices(res.state.parts) > vertexCap) return setMsg(`That would go over the ${MAX_VERTICES.toLocaleString()}-vertex limit.`, "error");
    const prob = res.problem ?? ringProblem([res.state.parts[res.into]])?.message.toLowerCase();
    if (prob) return setMsg(`Can't combine: ${prob}`, "error");
    const n = combine.set.length;
    hist.apply(`Combine ${n} parts`, res.state);
    selection.clear();
    closeCombine(true);
    selPart = res.into;
    setMsg(`Combined ${n} parts into ${partLabel(res.into)}${res.filled ? ", filling the gaps between them" : ""}. Ctrl+Z undoes it.`, "ok");
    changed();
    selectPart(res.into);
  }
  /** The Combine preview: picked parts outlined, the result drawn dashed over them. */
  function drawCombine(offs: number[]): void {
    if (!combine) return;
    g.save();
    g.lineWidth = 3;
    g.lineJoin = "round";
    g.strokeStyle = "#ffd400";
    g.beginPath();
    for (const p of combine.set) for (const ring of parts()[p] ?? []) traceRingOutline(g, ring, sx, sy, offs);
    g.stroke();
    if (typeof combine.res !== "string") {
      const rings = combine.res.state.parts[combine.res.into];
      g.beginPath();
      for (const ring of rings) traceRing(g, ring, sx, sy, offs);
      g.fillStyle = "rgba(255,255,255,.18)";
      g.fill("evenodd");
      g.setLineDash([6, 4]);
      g.lineWidth = 2;
      g.strokeStyle = "#ffffff";
      g.stroke();
    }
    g.restore();
  }

  /** "Extend": draw land onto the selected part (or, with none selected, the part the shape starts in). */
  function startExtend(): void {
    if (!parts().length) return setMsg("Draw a part first, then extend it.", "error");
    const into = selPart >= 0 ? selPart : parts().length === 1 ? 0 : -1;
    startDraw("extend", () => (extendTarget = into));
  }
  function finishExtend(ring: Position[]): boolean {
    let p = extendTarget;
    if (p < 0) p = partAt(parts(), ring[0], hist.state.contested);
    if (p < 0) {
      setMsg("Start the shape inside the part you want to extend, or select the part first.", "error");
      return false;
    }
    const res = tryMerge(() => extendPart(hist.state, p, ring, EXTEND_GAP_PX / view.k, ky));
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
    selection.clear();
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
    if (!add) selection.clear();
    for (const v of ringRefs(parts(), ring.p, ring.r)) selection.set(vkey(v), v);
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
  let ringCache: { version: number; rings: SnapRing[] } = { version: -1, rings: [] };
  /** Every snap target for the current parts: the region's own rings, then the neighbours'. */
  function snapRings(): SnapRing[] {
    if (ringCache.version !== hist.version) ringCache = { version: hist.version, rings: [...partRings(parts()), ...lineRings(), ...shownNbRings(), ...coastRings()] };
    return ringCache.rings;
  }
  /** The coastline as snap targets, when coast snapping is on (at full detail, or simplified to `tol` degrees). */
  const coastRings = (tol = 0): SnapRing[] => (coast && coastOn ? (tol ? coast.ringsAt(tol) : coast.rings()) : []);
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
  const scale = () => ({ k: view.k, ky });
  /** Where a point would snap (null when snapping is off or nothing is near). */
  const snapAt = (pos: Position, rings: readonly SnapRing[] = snapRings(), skip: (ring: number) => boolean = extendSkip): Snap | null =>
    snapOn ? snapIn(rings, pos, skip) : null;
  /** Extending a part: its own outline isn't a snap target (the tool already joins a shape that touches or nearly touches it). */
  const extendSkip = (ri: number): boolean => {
    const src = snapRings()[ri]?.src;
    return target === "extend" && extendTarget >= 0 && src?.kind === "part" && src.p === extendTarget;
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
    snapOn = !snapOn;
    if (!snapOn) snapHint = null;
    try {
      localStorage.setItem(SNAP_PREF, snapOn ? "on" : "off");
    } catch {
      /* not remembered: fine */
    }
    setMsg(snapOn ? "Snapping on: points snap to other parts' and maps' vertices and lines. Hold Ctrl to place one freely." : "Snapping off.");
    draw();
  }
  function toggleKeepOpen(): void {
    keepOpen = !keepOpen;
    // Shown at once: the status refresh waits for the next animation frame, which lags on a busy machine.
    keepOpenBtn.checked = keepOpen;
    try {
      localStorage.setItem(KEEP_OPEN_PREF, keepOpen ? "on" : "off");
    } catch {
      /* not remembered: fine */
    }
    changed();
  }
  /** Vertices of the region's own rings that sit on the same spot as another (attached), per state. */
  let glueCache: { version: number; index: ReturnType<typeof vertexIndex>; glued: Set<string> } = { version: -1, index: new Map(), glued: new Set() };
  function glue(): typeof glueCache {
    // While a drag moves vertices, the attached ones move together, so who is attached doesn't change.
    if (glueCache.version === hist.version || (hist.dragging && glueCache.version >= 0)) return glueCache;
    const index = vertexIndex(parts());
    const glued = new Set<string>();
    for (const list of index.values()) if (list.length > 1) for (const v of list) glued.add(vkey(v));
    glueCache = { version: hist.version, index, glued };
    return glueCache;
  }
  /** `refs` with the vertices attached to them. */
  const glued = (refs: VRef[]): VRef[] => withGlued(parts(), refs, glue().index);
  /** The border vertices to add between the last drawn point and `next`, when both snapped to the same ring. */
  function traceTo(next: Snap | null, from = drawSnaps[drawSnaps.length - 1]): Snap[] {
    if (!next || !from || from.ring !== next.ring || target === "split") return [];
    const rings = snapRings();
    const ring = rings[next.ring];
    if (!ring) return [];
    let tr = traceBetween(ring.pts, from, next, ky, traceFlip, ring.open);
    // The coast is traced finely: add only as many of its points as the screen shows.
    if (ring.src.kind === "coast" && tr.length > 2) {
      // (`next` in the copy the trace gets to: closing once round the globe, that's the start's next copy.)
      const reach = tr[tr.length - 1].pos[0];
      const all: Position[] = [from.pos, ...tr.map((t) => t.pos), [nearest(next.pos[0], reach), next.pos[1]]];
      // (Never finer than a pixel of the raster the coast was traced on: finer is just its stair-steps.)
      const tol = Math.max(0.75 / view.k, coast ? 360 / coast.data.width : 0);
      tr = thinTrace(all, tol, ky)
        .filter((i) => i > 0 && i < all.length - 1)
        .map((i) => tr[i - 1]);
    }
    return tr.map((t) => ({ pos: t.pos, ring: next.ring, at: t.at, kind: "vertex" as const }));
  }
  /** Whether a click at screen (x, y) would close the outline on its first point. */
  // (In the copy of the first point nearest the pointer: an outline drawn once round the globe closes on the start's next copy.)
  const closesAt = (x: number, y: number) => !!drawing && !lineTarget() && drawing.length >= 3 && Math.hypot(sx(nearest(drawing[0][0], wx(x))) - x, sy(drawing[0][1]) - y) <= CLOSE_R;
  /** What the polygon tool would add on the next click (for the preview), and whether it follows a border. */
  function pendingTail(): { pts: Position[]; traced: boolean } | null {
    if (!drawing || !cursor || tool !== "polygon") return null;
    if (closesAt(sx(cursor[0]), sy(cursor[1]))) {
      const tr = traceTo(drawSnaps[0]);
      // The first point in the copy being closed on (the next one, for an outline once round the globe).
      return { pts: [...tr.map((t) => t.pos), [nearest(drawing[0][0], cursor[0]), drawing[0][1]]], traced: tr.length > 0 };
    }
    const sn = snapHint?.snap ?? null;
    const tr = traceTo(sn);
    return { pts: [...tr.map((t) => t.pos), sn ? sn.pos : cursor], traced: tr.length > 0 };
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
    selection.clear();
    if (res.removedParts) selPart = selPart >= 0 ? res.kept.indexOf(selPart) : -1;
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
    selection.clear();
    selPart = -1;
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
    const dLon = dxPx / view.k;
    const dLat = -dyPx / (view.k * ky);
    if (selection.size) {
      const refs = glued([...selection.values()]);
      const keys = new Set(refs.map(vkey));
      const next = parts().map((rings, p) => rings.map((ring, r) => ring.map((pt, i) => (keys.has(vkey({ p, r, i })) ? ([pt[0] + dLon, Math.max(-90, Math.min(90, pt[1] + dLat))] as Position) : pt))));
      const prob = ringProblem(next, refs);
      if (prob) return setMsg(prob.message, "error");
      // Same parts, same count: the province borders pinned to the nudged vertices go with them.
      const lb = lineBase(parts());
      hist.apply("Nudge", { ...hist.state, parts: next, lines: carryLines(lb.baseLines, lb.carry, parts(), next, []) }, "nudge");
    } else if (parts().length) {
      const one = selPart >= 0 && !!parts()[selPart];
      const plan = moveSet(one ? selPart : null);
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
    if (drawing) {
      drawing = null;
      return changed();
    }
    if (hist.undo()) setMsg("Undone.");
    selection.clear();
    changed();
  }
  function redo(): void {
    if (hist.dragging) return;
    if (hist.redo()) setMsg("Redone.");
    selection.clear();
    changed();
  }
  /** Whether coast lines are snap targets right now. */
  const coastActive = () => !!coast && coastOn && snapOn;
  /** Coast lines on screen, simplified to about a pixel. */
  function drawCoast(offs: number[]): void {
    if (!coast) return;
    const tol = 1 / view.k;
    const { w, h: hgt } = size();
    g.save();
    g.lineWidth = 1;
    g.strokeStyle = COAST_COLOUR;
    g.setLineDash([]);
    g.beginPath();
    for (const r of coast.ringsAt(tol)) {
      const [west, south, east, north] = r.box;
      if (sy(north) > hgt || sy(south) < 0) continue;
      for (const off of offs) {
        if (sx(east + off) < 0 || sx(west + off) > w) continue;
        r.pts.forEach(([x, y], i) => (i ? g.lineTo(sx(x + off), sy(y)) : g.moveTo(sx(x + off), sy(y))));
        // An open coast line has no closing edge; one right round the globe closes on its start one turn on.
        if (wrapsRound(r)) {
          const [x0, y0] = r.pts[0];
          g.lineTo(sx(nearest(x0, r.pts[r.pts.length - 1][0]) + off), sy(y0));
        } else if (!r.open) g.closePath();
      }
    }
    g.stroke();
    g.restore();
  }
  function toggleCoast(): void {
    if (!coast) return;
    coastOn = !coastOn;
    try {
      localStorage.setItem(COAST_PREF, coastOn ? "on" : "off");
    } catch {
      /* not remembered: fine */
    }
    ringCache.version = -1;
    snapHint = null;
    if (coastOn && !snapOn) toggleSnap();
    setMsg(
      coastOn
        ? "Coast snapping on: points also snap to the coastline (amber) where no part or map is in reach. Click two points on the coast to follow it; hold Ctrl to place a point freely."
        : "Coast snapping off: points snap to parts and maps only.",
    );
    draw();
    updateStatus();
  }

  function toggleGrid(): void {
    gridOn = !gridOn;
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
    simpInfo.textContent = `${countVertices(parts()).toLocaleString()} → ${countVertices(res.parts).toLocaleString()} vertices (tolerance ≈ ${(simplifyTol() * view.k).toFixed(1)} px at this zoom)${res.kept ? ` · ${res.kept} ring(s) kept as they were, simplifying them would make them cross` : ""}`;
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
      if (drag && drag.kind !== "pan" && hist.dragging) hist.cancel();
      drag = null;
      problem = null;
      dragBase = null;
      snapHint = null;
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
      draw();
      return;
    }
    if (e.button === 2) return;
    if (e.button === 1 || spaceHeld) {
      e.preventDefault();
      drag = { kind: "pan", x0: x, y0: y, v0: { ...view } };
      canvas.style.cursor = "grabbing";
      return;
    }
    const w0: Position = [wx(x), wy(y)];
    if (simplifyPreview) return;
    if (combine) return void toggleCombinePart(partsAt(parts(), w0, hist.state.contested), hitBadge(x, y));
    const free = e.ctrlKey || e.metaKey;
    if (tool === "polygon") {
      const sn = free ? null : snapAt(w0);
      const at = sn ? sn.pos : w0;
      if (!drawing) {
        drawing = [at];
        drawSnaps = [sn];
        strokeAt = [];
      } else if (closesAt(x, y)) {
        // Closing on the first point: follow the border back to it when both ends are on one.
        const tr = free ? [] : traceTo(drawSnaps[0]);
        traceFlip = false;
        return void finishRing(closedAt([...drawing, ...tr.map((t) => t.pos)], w0[0]));
      } else {
        const last = drawing[drawing.length - 1];
        if (Math.hypot(sx(last[0]) - sx(at[0]), sy(last[1]) - sy(at[1])) > 2) {
          for (const t of traceTo(sn)) {
            drawing.push(t.pos);
            drawSnaps.push(t);
          }
          drawing.push(at);
          drawSnaps.push(sn);
        }
      }
      traceFlip = false;
      return draw();
    }
    if (tool === "freehand") {
      // An open line (Keep open): tapping its first point closes it.
      if (drawing && !lineTarget() && closesAt(x, y)) return void closeOpenLine(w0[0]);
      drag = { kind: "free", pts: [w0] };
      return draw();
    }
    if (tool === "fill") return void fillAt(w0);
    // Select tool.
    edgePick = null;
    if (selLine >= 0 && !simplifyPreview) {
      const lh = hitLinePoint(x, y);
      if (lh) {
        const lines = hist.state.lines ?? [];
        if (lh.mid) {
          // A midpoint of the selected border: insert a point there and drag it.
          const next = lines.map((l) => l.map(([qx, qy]) => [qx, qy] as Position));
          next[selLine].splice(lh.k + 1, 0, [lh.pos[0], lh.pos[1]]);
          hist.begin();
          hist.preview({ ...hist.state, lines: next });
          drag = { kind: "lvertex", l: selLine, k: lh.k + 1, base: next, x0: x, y0: y, moved: true, ...lineDragSnap(selLine) };
          return changed();
        }
        if (e.altKey) return deleteLinePoint(selLine, lh.k);
        hist.begin();
        drag = { kind: "lvertex", l: selLine, k: lh.k, base: lines, x0: x, y0: y, moved: false, ...lineDragSnap(selLine) };
        return draw();
      }
    }
    const v = hitVertex(x, y);
    if (v) {
      if (e.altKey) return deleteRefs([v]);
      const k = vkey(v);
      const was = selection.has(k);
      if (!was) {
        if (!e.shiftKey) selection.clear();
        selection.set(k, v);
      }
      const chosen = [...selection.values()];
      // Attached vertices (other parts' vertices on the same spot) come along, unless Ctrl pulls this one free.
      const refs = free ? chosen : glued(chosen);
      const vp = parts()[v.p][v.r][v.i];
      beginClashDrag(refs.map((r) => r.p));
      hist.begin();
      drag = {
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
      selection = new Map([[vkey(grab), grab]]);
      drag = {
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
      drag = { kind: "box", x0: x, y0: y, x1: x, y1: y, add: e.shiftKey };
      return;
    }
    // On a line: a click selects its ring, a drag falls through to the usual part move / box select.
    if (!e.altKey) edgePick = hitEdge(x, y);
    const here = partsAt(parts(), w0, hist.state.contested);
    const badge = hitBadge(x, y);
    if (e.altKey && here.length) {
      // Alt+click: the next part under the pointer (topmost first, wrapping round).
      const same = cycle && Math.hypot(cycle.x - x, cycle.y - y) < 4 && cycle.list.join() === here.join();
      const i = same ? (cycle!.i + 1) % here.length : (here.indexOf(selPart) + 1) % here.length;
      cycle = { x, y, list: here, i };
      selectPart(here[i], `Part ${here[i] + 1} (${i + 1} of ${here.length} here, Alt+click for the next)`);
      return;
    }
    // A click keeps the selected part when it's under the pointer (picked with Alt+click), else takes the topmost.
    const p = badge >= 0 ? badge : here.includes(selPart) ? selPart : (here[0] ?? -1);
    if (p >= 0) {
      cycle = null;
      if (e.shiftKey && !e.ctrlKey && !e.metaKey) return togglePick(p);
      const i = here.indexOf(p);
      if (picked.length && !pickedNow().includes(p)) picked = [];
      selectPart(p, here.length > 1 && i >= 0 ? `Part ${p + 1} (${i + 1} of ${here.length} here, Alt+click for the next)` : "");
      const whole = e.ctrlKey || e.metaKey;
      const plan = moveSet(whole ? null : p);
      // Locked: the drag draws a selection box instead (to pick the part's vertices), and says why.
      if ("refused" in plan) {
        drag = { kind: "box", x0: x, y0: y, x1: x, y1: y, add: e.shiftKey, refused: plan.refused };
        return;
      }
      const moving = plan.parts;
      beginClashDrag(moving ?? parts().map((_, k) => k));
      hist.begin();
      const baseLines = hist.state.lines ?? [];
      drag = { kind: "shape", base: parts(), part: moving, w0, moved: false, baseLines, carry: lineCarry(parts(), baseLines, hist.state.contested) };
      canvas.style.cursor = "move";
      return;
    }
    drag = { kind: "box", x0: x, y0: y, x1: x, y1: y, add: e.shiftKey };
  });

  canvas.addEventListener("pointermove", (e) => {
    const cr = canvas.getBoundingClientRect();
    pinsLayer.hover(e.clientX - cr.left, e.clientY - cr.top, offsets());
    const { x, y } = local(e);
    cursor = [wx(x), wy(y)];
    const pt = pointers.get(e.pointerId);
    if (pt) {
      pt.x = x;
      pt.y = y;
    }
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      view.cx -= (mx - pinch.mx) / view.k;
      view.cy += (my - pinch.my) / (view.k * ky);
      if (pinch.d > 0 && d > 0) zoomAt(d / pinch.d, mx, my);
      pinch = { d, mx, my };
      return draw();
    }
    const free = e.ctrlKey || e.metaKey;
    if (tool === "polygon" || tool === "freehand") {
      const sn = free || simplifyPreview ? null : snapAt(cursor);
      snapHint = sn ? { snap: sn, rings: snapRings() } : null;
    }
    if (!drag) {
      if (tool === "select") {
        const over = hitVertex(x, y) || hitMidpoint(x, y) || hitEdge(x, y);
        const under = cursor ? partAt(parts(), cursor, hist.state.contested) : -1;
        canvas.style.cursor = spaceHeld ? "grab" : over ? "pointer" : under >= 0 && hist.state.locked[under] === false ? "move" : "default";
        setHoverPart(under);
      }
      return draw();
    }
    if (drag.kind === "pan") {
      view.cx = drag.v0.cx - (x - drag.x0) / view.k;
      view.cy = Math.max(-90, Math.min(90, drag.v0.cy + (y - drag.y0) / (view.k * ky)));
      touched = true;
      return draw();
    }
    if (drag.kind === "box") {
      drag.x1 = x;
      drag.y1 = y;
      if (drag.refused && Math.hypot(x - drag.x0, y - drag.y0) >= 3) {
        setMsg(drag.refused, "error");
        drag.refused = "";
      }
      return draw();
    }
    if (drag.kind === "free") {
      const last = drag.pts[drag.pts.length - 1];
      if (Math.hypot(sx(last[0]) - x, sy(last[1]) - y) >= 2) drag.pts.push([wx(x), wy(y)]);
      return draw();
    }
    if (drag.kind === "lvertex") {
      if (!drag.moved && Math.hypot(x - drag.x0, y - drag.y0) < 3) return;
      drag.moved = true;
      let at: Position = [cursor[0], cursor[1]];
      snapHint = null;
      if (snapOn && !free) {
        const t = findSnap(drag.rings, at, scale(), SNAP_PX, drag.skip);
        if (t) {
          at = t.pos;
          snapHint = { snap: t, rings: drag.rings };
        }
      }
      const old = drag.base[drag.l][drag.k];
      at = [nearest(at[0], old[0]), Math.max(-90, Math.min(90, at[1]))];
      const { l: dl, k: dk, base: dbase } = drag;
      const moved = at;
      hist.preview({ ...hist.state, lines: dbase.map((q, i) => (i === dl ? q.map((pt, j) => (j === dk ? moved : pt)) : q)) });
      return changed();
    }
    if (drag.kind === "shape") {
      drag.moved = true;
      const next = translate(drag.base, drag.part, cursor[0] - drag.w0[0], cursor[1] - drag.w0[1]);
      hist.preview({ ...hist.state, parts: next, lines: carryLines(drag.baseLines, drag.carry, drag.base, next, drag.part) });
      return changed();
    }
    // Vertex drag.
    if (!drag.moved && Math.hypot(x - drag.x0, y - drag.y0) < 3) return;
    drag.moved = true;
    let dLon = cursor[0] - drag.w0[0];
    let dLat = cursor[1] - drag.w0[1];
    snapHint = null;
    if (snapOn && !free) {
      const g0 = drag.base[drag.grab.p][drag.grab.r][drag.grab.i];
      const want: Position = [g0[0] + dLon, g0[1] + dLat];
      const t = snapIn(drag.rings, want, drag.skip);
      if (t) {
        dLon = t.pos[0] - g0[0];
        dLat = t.pos[1] - g0[1];
        snapHint = { snap: t, rings: drag.rings };
      }
    }
    const refs = drag.refs;
    // Only the rings holding a dragged vertex are rebuilt (indices per ring, no string keys: a 70,000-vertex ring would allocate 70,000 of them per move).
    const moved = new Map<string, Set<number>>();
    for (const v of refs) {
      const k = `${v.p}:${v.r}`;
      (moved.get(k) ?? moved.set(k, new Set()).get(k)!).add(v.i);
    }
    const next = drag.base.map((rings, p) =>
      rings.map((ring, r) => {
        const at = moved.get(`${p}:${r}`);
        return at ? ring.map((q, i) => (at.has(i) ? ([q[0] + dLon, Math.max(-90, Math.min(90, q[1] + dLat))] as Position) : q)) : ring;
      }),
    );
    problem = ringProblem(next, refs);
    hist.preview({ ...hist.state, parts: next, lines: carryLines(drag.baseLines, drag.carry, drag.base, next, []) });
    changed();
  });

  const endPointer = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    if (pinch) {
      if (pointers.size < 2) pinch = null;
      return;
    }
    const d = drag;
    drag = null;
    if (d?.kind === "vertex" || d?.kind === "lvertex") snapHint = null;
    if (!d) return;
    if (d.kind === "pan") canvas.style.cursor = spaceHeld ? "grab" : "default";
    if (d.kind === "box") {
      const [x0, x1] = [Math.min(d.x0, d.x1), Math.max(d.x0, d.x1)];
      const [y0, y1] = [Math.min(d.y0, d.y1), Math.max(d.y0, d.y1)];
      if (!d.add) selection.clear();
      // A plain click on empty map clears the selected part too.
      // (Not a click on a locked part: that click selected it.)
      const click = x1 - x0 <= 2 && y1 - y0 <= 2;
      if (click && !d.add && d.refused === undefined && !edgePick) selectPart(-1);
      if (click) {
        const bl = hitBorder(d.x0, d.y0);
        if (bl >= 0 && !edgePick) selLine = bl;
        else if (!edgePick && !d.add) selLine = -1;
      }
      if (click && edgePick) pickRing(edgePick, d.add);
      edgePick = null;
      if (x1 - x0 > 2 || y1 - y0 > 2) {
        const cl = wx((x0 + x1) / 2);
        parts().forEach((rings, p) =>
          rings.forEach((ring, r) =>
            ring.forEach((q, i) => {
              const X = sx(nearest(q[0], cl));
              const Y = sy(q[1]);
              if (X >= x0 && X <= x1 && Y >= y0 && Y <= y1) selection.set(vkey({ p, r, i }), { p, r, i });
            }),
          ),
        );
      }
      return changed();
    }
    if (d.kind === "free") {
      // Simplify the sketch: Douglas–Peucker at about 2 screen pixels.
      const tol = 2 / view.k;
      const simple = (pts: Position[]) => simplifyRing(pts.map(([px, py]) => [px, py * ky]), tol).map(([px, py]) => [px, py / ky] as Position);
      // Stretches drawn along a border follow that border's own vertices (unless snapping is off or Ctrl is held).
      const follow = snapOn && !(e.ctrlKey || e.metaKey);
      // (The coast at about the sketch's own precision, so following it adds no more points than drawing would.)
      const rings = [...snapRings().filter((r) => r.src.kind !== "coast"), ...coastRings(tol / 2)];
      const traced = (closedRing: boolean) => followBorders(d.pts, (q) => snapIn(rings, q, extendSkip), rings, ky, tol, closedRing).pts;
      if (lineTarget()) {
        if (d.pts.length < 2) return draw();
        const line = follow ? traced(false) : douglasPeucker(d.pts.map(([px, py]) => [px, py * ky]), tol).map(([px, py]) => [px, py / ky] as Position);
        if (!finishLine(line)) draw();
        return;
      }
      if (!lineTarget() && (keepOpen || drawing)) {
        // Keep open: the stroke joins the open line, and closes it when it ends at the first point.
        if (d.pts.length < 2) return draw();
        const part = follow ? traced(false) : simple(d.pts);
        if (part.length < 2) return draw();
        const sxs = part.map((q) => sx(q[0]));
        const sys = part.map((q) => sy(q[1]));
        if (!drawing && Math.max(Math.max(...sxs) - Math.min(...sxs), Math.max(...sys) - Math.min(...sys)) < MIN_STROKE) {
          setMsg("That stroke was too short to be an outline, so nothing was drawn.", "error");
          return draw();
        }
        if (!drawing) {
          drawing = [];
          strokeAt = [];
        }
        strokeAt.push(drawing.length);
        drawing.push(...part);
        drawSnaps = drawing.map(() => null);
        const end = drawing[drawing.length - 1];
        if (drawing.length >= 4 && Math.hypot(sx(nearest(drawing[0][0], end[0])) - sx(end[0]), sy(drawing[0][1]) - sy(end[1])) <= CLOSE_R) return void closeOpenLine(end[0]);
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
        if (edgePick) pickRing(edgePick, e.shiftKey);
      }
      edgePick = null;
      dragBase = null;
      return changed();
    }
    if (d.kind === "vertex") {
      if (problem) {
        // Refuse the drop: snap back.
        hist.cancel();
        setMsg(problem.message + " The vertex went back.", "error");
        problem = null;
      } else if (d.moved) {
        hist.commit(d.label);
        setMsg("");
      } else {
        hist.cancel();
        if (d.toggle) selection.delete(vkey(d.grab));
      }
      dragBase = null;
      changed();
    }
  };
  canvas.addEventListener("pointerup", endPointer);
  canvas.addEventListener("pointercancel", endPointer);
  canvas.addEventListener("pointerleave", () => {
    cursor = null;
    if (!drag) snapHint = null;
    setHoverPart(-1);
    draw();
  });
  canvas.addEventListener("dblclick", (e) => {
    if (tool !== "polygon" || !drawing) return;
    e.preventDefault();
    // The double-click's second click added a point on top of the previous one; drop only that trailing duplicate so traced border vertices stay intact.
    const pts = drawing.slice();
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
    if (!drawing) return;
    if (tool === "freehand" && strokeAt.length) drawing.length = Math.min(drawing.length, strokeAt.pop()!);
    else drawing.pop();
    drawSnaps.length = drawing.length;
    if (!drawing.length) drawing = null;
    draw();
  }
  canvas.addEventListener("contextmenu", (e) => {
    e.preventDefault(); // the browser menu never opens on the map
    if (drawing) {
      hideMenu();
      return undoDrawPoint();
    }
    if (tool !== "select") return;
    const { x, y } = local(e);
    const v = hitVertex(x, y);
    if (!v) {
      // Inside a part: offer to delete the whole part.
      const here = partsAt(parts(), [wx(x), wy(y)], hist.state.contested);
      const badge = hitBadge(x, y);
      const p = badge >= 0 ? badge : here.includes(selPart) ? selPart : (here[0] ?? -1);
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
    const refs = selection.has(vkey(v)) && selection.size > 1 ? [...selection.values()] : [v];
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
      spaceHeld = true;
      canvas.style.cursor = "grab";
      return;
    }
    // Enter on a focused button (Combine's Cancel, a panel's own buttons) presses that button.
    const pressable = e.key === "Enter" && !!t.closest("button, a[href], summary, [role='button']");
    if (e.key === "Enter" && combine && !drawing && !pressable) {
      e.preventDefault();
      return applyCombine();
    }
    if (e.key === "Enter" && drawing && !pressable) {
      e.preventDefault();
      return void (lineTarget() ? finishLine(drawing) : finishRing(drawing));
    }
    if (e.key === "Backspace" && drawing) {
      e.preventDefault();
      return undoDrawPoint();
    }
    if (e.key === "Tab" && drawing && tool === "polygon" && !mod) {
      // Trace the other way round the border the next click follows.
      e.preventDefault();
      traceFlip = !traceFlip;
      return draw();
    }
    if ((e.key === "Delete" || e.key === "Backspace") && tool === "select" && selection.size) {
      e.preventDefault();
      // A fully selected outline is a whole part: that goes through the same warning as deleting the part.
      const outlines = fullyChosenRings(parts(), [...selection.values()]).filter((q) => q.r === 0);
      if (outlines.length === 1) return void askDeletePart(outlines[0].p);
      if (outlines.length > 1) return setMsg("Several whole outlines are selected. Select one outline at a time to delete a part.", "error");
      return deleteRefs([...selection.values()]);
    }
    if ((e.key === "Delete" || e.key === "Backspace") && tool === "select" && selLine >= 0 && !selection.size && !drawing) {
      e.preventDefault();
      return deleteBorder(selLine);
    }
    if ((e.key === "Delete" || e.key === "Backspace") && tool === "select" && selPart >= 0 && !drawing) {
      e.preventDefault();
      return void askDeletePart(selPart);
    }
    if (e.key.startsWith("Arrow") && tool === "select" && !mod) {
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
    else if (k === "k" && tool === "freehand" && !lineTarget()) toggleKeepOpen();
    else if (k === "l" && selPart >= 0) togglePartLock(selPart);
    else if ((e.key === "]" || e.key === "[") && selPart >= 0 && !drawing) moveLayer(selPart, e.key === "]" ? 1 : -1);
    else if (k === "c" && !drawing) palette.run("combine", () => openCombine());
    else if (k === "e" && !drawing) palette.run("extend", () => startExtend());
    else if (k === "o") toggleCoast();
    else if (e.key === "+" || e.key === "=") zoomAt(ZOOM_STEP, size().vw / 2, size().h / 2);
    else if (e.key === "-") zoomAt(1 / ZOOM_STEP, size().vw / 2, size().h / 2);
    else if (e.key === "0" && !drawing) fitNow();
    else if (e.key === "?") showHelp();
  });
  dlg.addEventListener("keyup", (e) => {
    if (e.key === " ") {
      spaceHeld = false;
      canvas.style.cursor = "default";
    }
  });
  // Esc: cancel the outline being drawn first; only then close (asking if there are unsaved changes).
  dlg.addEventListener("cancel", (e) => {
    e.preventDefault();
    // Mid-drag (a vertex, border point or part still held): Esc drops the move and puts it back, nothing else.
    if (drag && drag.kind !== "pan" && hist.dragging) {
      hist.cancel();
      if (drag.kind === "shape") canvas.style.cursor = "default";
      drag = null;
      problem = null;
      dragBase = null;
      snapHint = null;
      edgePick = null;
      setMsg("Move cancelled.");
      return changed();
    }
    if (!ctxMenu.hidden) return hideMenu();
    if (!overlays.panel.hidden) return overlays.close();
    if (viewSw.close()) return;
    if (combine) return closeCombine();
    if (drawing || drag?.kind === "free") {
      drawing = null;
      drag = null;
      setMsg("Outline cancelled.");
      return draw();
    }
    if (target === "extend" && (tool === "polygon" || tool === "freehand")) {
      setMsg("Extend cancelled.");
      return endDraw();
    }
    if (selection.size) {
      selection.clear();
      return draw();
    }
    if (picked.length) return clearPicks();
    if (selPart >= 0) return selectPart(-1);

    void tryClose();
  });

  function showHelp(): void {
    const m = modal("Keyboard shortcuts", "help-dlg");
    // The toolbar's icons, named (touch screens have no tooltips): icon, name, shortcut and what it does.
    const named = [...dlg.querySelectorAll<HTMLButtonElement>(".ed-rail button[data-icon], .ed-view-list button[data-icon]")].filter((b) => !b.hidden);
    if (named.length)
      m.body.append(
        h(
          "section",
          { className: "sc-group" },
          h("h3", { textContent: "Toolbar" }),
          h(
            "dl",
            { className: "sc-icons" },
            ...named.flatMap((b) => {
              const name = b.getAttribute("aria-label") ?? (b.textContent ?? "").trim();
              // A dimmed tool's tooltip is its reason: the help says what the tool does (its own words, kept in data-tip).
              const tip = b.dataset.tip ?? b.title;
              const key = /\(([^)]{1,14})\)/.exec(tip)?.[1];
              return [h("dt", {}, b.querySelector("svg")!.cloneNode(true), name, key ? h("kbd", { textContent: key }) : null), h("dd", { textContent: tip.replace(/^[^(:]*(\([^)]*\))?:?\s*/, "").replace(/\s*\([^)]{1,14}\)\s*$/, "").replace(/^./, (c) => c.toUpperCase()) })];
            }),
          ),
        ),
      );
    for (const g of SHORTCUT_GROUPS)
      m.body.append(
        h("section", { className: "sc-group" }, h("h3", { textContent: g.title }), h("dl", { className: "shortcuts" }, ...g.rows.flatMap(([k, v]) => [h("dt", {}, h("kbd", { textContent: k })), h("dd", { textContent: v })]))),
      );
    m.body.append(
      h("section", { className: "sc-group" }, h("h3", { textContent: "How it works" }), h("dl", { className: "sc-notes" }, ...SHORTCUT_NOTES.flatMap(([k, v]) => [h("dt", { textContent: k }), h("dd", { textContent: v })]))),
    );
  }

  function embed(): void {
    if (isNew) return alertBox("Save first", "Save the map before copying its embed code: the embed loads the saved map by its id.");
    openEmbedDialog({ region: { id, name: hist.state.props.name?.trim() || id, label: hist.state.props.label, hasLegend: hist.state.props.legend.length > 0, hasParts: parts().length > 0 }, slot: slotName, slotTitle: slot.title ?? map?.name ?? slotName });
  }
  /** Preview: the map's embed as readers will see it, with the unsaved changes. */
  function preview(): void {
    openRegionPreview(regionNow(), slot, slot.title ?? map?.name ?? slotName, pinShow(), legendsNow());
  }
  /** History (⋮): the map's saved versions, to look at. Restoring one is done from the Maps list, with the editor closed. */
  function showHistory(): void {
    if (isNew || live || !lastFeature) return;
    openHistory({ gh: o.gh, id, path: regionPath(id), feature: lastFeature, map, noRestore: "Close the editor first: restoring saves an older version over this map.", act: async () => {} });
  }
  /** Discard changes (⋮): back to the saved map, as one step that Undo takes back. */
  function discard(): void {
    if (!dirty()) return;
    const base: EditorState = saved ? (JSON.parse(saved) as EditorState) : stateOf(o.feature, undefined, { region: regionName });
    hist.apply("Discard changes", base);
    selectPart(-1);
    changed();
    setMsg("Discarded the unsaved changes. Undo (Ctrl+Z) brings them back.", "ok");
  }

  /* ── Save ── */
  /** Editing together: the legend words of each region's own pins (`pinLegend`) are its own, kept as they were (the Legend names… dialog is for one map). */
  const keptPinLegend = (fid: string): PinLegend | undefined => live?.find((x) => x.id === fid)?.feature.properties.pinLegend;
  /** Who created the region and when: kept from the saved region; the saver's own for a new one (also a duplicate or a combination). */
  let creator: Pick<RegionFeature["properties"], "created" | "createdBy"> | null = isNew
    ? null
    : { ...(o.feature?.properties.created ? { created: o.feature.properties.created } : {}), ...(o.feature?.properties.createdBy ? { createdBy: o.feature.properties.createdBy } : {}) };
  function creatorFields(fresh: boolean): Pick<RegionFeature["properties"], "created" | "createdBy"> {
    if (fresh || !creator) creator = { created: stamp(), createdBy: account() };
    return creator;
  }
  /**
   * The file for state `s` saved as region `fid`, without who saved it when (the caller adds that), or
   * why it can't be saved.
   */
  /** Groups with nothing in them are not saved; a nameless one is named after its first member. */
  const cleanLayerGroups = (gs: LayerGroup[]): LayerGroup[] =>
    gs
      .filter((g) => g.regions.length)
      .slice(0, GROUPS_MAX)
      .map((g) => ({
        name: (g.name.trim() || regionName(g.regions[0].id)).slice(0, GROUP_NAME_MAX),
        regions: g.regions.map((e) => ({ id: e.id, ...(e.label?.trim() ? { label: e.label.trim().slice(0, LEGEND_LABEL_MAX) } : {}), ...(underFill(e.fill) !== undefined ? { fill: underFill(e.fill) } : {}) })),
        ...(typeof g.on === "boolean" ? { on: g.on } : {}),
        ...(underFill(g.fill) !== undefined ? { fill: underFill(g.fill) } : {}),
      }));

  function featureOf(s: EditorState, fid: string): RegionFeature | string {
    const { geometry, partLegend, partLabels, partLabelHidden, partOccupied, partLocked } = toStyledGeometry(s.parts, s.styles, s.labels, s.contested, s.locked, s.labelHidden);
    const provinceLines = storedLines(s.lines ?? []);
    const errs = [
      ...checkGeometry(geometry),
      ...checkParts({ slot: slotName, map: slot.map, color: s.props.color, ...(provinceLines.length ? { provinceBorders: provinceLines } : {}) }, geometry, "Province borders"),
    ];
    if (errs.length) return errs[0];
    const props = s.props;
    const keptGroups = cleanLayerGroups(props.layerGroups ?? []);
    return {
      $schema: "../../schema/region.schema.json",
      type: "Feature",
      id: fid,
      properties: {
        ...(props.name?.trim() ? { name: props.name.trim().slice(0, NAME_MAX) } : {}),
        slot: slotName,
        map: slot.map,
        color: props.color,
        ...(props.colorLabel.trim() ? { colorLabel: props.colorLabel.trim().slice(0, LEGEND_LABEL_MAX) } : {}),
        fillOpacity: Math.round(props.fillOpacity * 100) / 100,
        label: props.label,
        ...(props.description.trim() ? { description: props.description.trim().slice(0, 500) } : {}),
        ...((props.legend.length || props.colorLabel.trim()) && props.legendTitle.trim() ? { legendTitle: props.legendTitle.trim().slice(0, LEGEND_TITLE_MAX) } : {}),
        ...(props.legend.length
          ? { legend: props.legend.map((e) => ({ label: e.label.trim().slice(0, LEGEND_LABEL_MAX), color: e.color })), partLegend }
          : {}),
        ...(partLabels.some((t) => t.trim()) ? { partLabels: partLabels.map((t) => t.trim().slice(0, PART_LABEL_MAX)) } : {}),
        ...(partOccupied.some(Boolean) ? { partOccupied } : {}),
        ...(partLabelHidden.some(Boolean) && partLabels.some((t) => t.trim()) ? { partLabelHidden } : {}),
        ...(partLocked.some((l) => !l) ? { partLocked } : {}),
        ...(provinceLines.length ? { provinceBorders: provinceLines } : {}),
        ...(props.nationalBorders ? { nationalBorders: true } : {}),
        ...(isYear(props.from) ? { from: props.from } : {}),
        ...(isYear(props.to) ? { to: props.to } : {}),
        ...(props.eraOf ? { eraOf: props.eraOf } : {}),
        ...((live ? keptPinLegend(fid) : cleanLegend(props.pinLegend)) ? { pinLegend: live ? keptPinLegend(fid) : cleanLegend(props.pinLegend) } : {}),
        ...(keptGroups.length
          ? {
              layerGroups: keptGroups,
              ...(props.underClip === false ? { underClip: false } : {}),
              ...(props.ownToggle ? { ownToggle: true } : {}),
              ...(typeof props.layerFill === "number" ? { layerFill: Math.round(Math.min(1, Math.max(0, props.layerFill)) * 100) / 100 } : {}),
              ...(props.ownToggle && props.layerLabel?.trim() ? { layerLabel: props.layerLabel.trim().slice(0, LEGEND_LABEL_MAX) } : {}),
            }
          : {}),
      },
      geometry,
    };
  }
  let saving = false;
  async function save(): Promise<void> {
    if (saving) return;
    if (!(await pinTool.okToLeave()) || !(await routeTool.okToLeave())) return;
    if (live) return saveLive();
    const s = hist.state;
    const snap = JSON.stringify(s);
    if (isNew) {
      if (o.takenIds.has(id)) {
        // Someone saved a region with this id since the editor opened: take the next free one.
        id = o.feature ? uniqueId(id, o.takenIds) : idFor(hist.state.props.name ?? "");
        renderId();
        if (o.takenIds.has(id)) return setMsg("Couldn't find a free id. Change the name a little.", "error"), nameIn.focus();
      }
    }
    // A map may have no parts (it holds pins, or will): a new one needs a name, so there is something to find it by.
    if (!s.parts.length && isNew && !s.props.name?.trim()) return setMsg("Give the map a name, or draw a part, before saving it.", "error"), nameIn.focus();
    if (eraUi.problem()) return setMsg(eraUi.problem(), "error");
    const built = featureOf(s, id);
    if (typeof built === "string") return setMsg(built, "error");
    const feature: RegionFeature = { ...built, properties: { ...built.properties, updated: stamp(), ...creatorFields(isNew), updatedBy: account() } };
    const path = regionPath(id);
    const text = serialize(feature);
    if (propose) {
      if (!dirty()) return setMsg("Change something first: a suggestion is your version of the map, so it needs a difference to show.", "error");
      const note = await askText("Send suggestion", `Tell ${id}'s owner what you changed and why (optional). They see your version next to the current map and can accept or decline it.`, "Send", { placeholder: "e.g. Moved the northern border to the river", max: 160 });
      if (note === null) return;
      saving = true;
      saveBtn.disabled = true;
      setMsg("Sending…");
      try {
        await propose.send(feature, note);
        saved = snap;
        draftSync(!dirty());
        setMsg("Suggestion sent. The people who can edit this map will see it in their Maps tab. Sending again replaces it.", "ok");
      } catch (e) {
        setMsg((e as Error).message, "error");
      } finally {
        saving = false;
        saveBtn.disabled = false;
      }
      return;
    }
    saving = true;
    saveBtn.disabled = true;
    setMsg("Saving…");
    try {
      const commitSha = await o.gh.commit(review ? review.commitMessage : `Save map ${id}`, async () => {
        const cur = await o.gh.fileSha(path);
        if (cur !== sha) throw new Conflict(cur ? "changed" : "gone");
        return [{ path, content: text }];
      });
      sha = await gitBlobSha(text);
      lastFeature = feature;
      const wasNew = isNew;
      // A new map's draft was kept under its slot; from now on it is under the map's id (draftSync below).
      if (wasNew) void clearDraft(draftName());
      isNew = false;
      o.takenIds.add(id);
      // Saved for the first time: it has an id now, so pins can be placed on it, and an address to reload.
      if (wasNew) {
        syncOwn();
        renderPinsList();
        address.rename(id);
        if (!propose && !review) {
          commentTool.setRegion(id);
          palette.commentReady();
        }
      }
      saved = snap;
      draftSync(!dirty());
      setMsg(`Saved in commit ${commitSha.slice(0, 7)} to ${o.gh.branch}.`, "ok");
      syncPanel();
      if (review) await review.accepted().catch(() => setMsg(`Saved in commit ${commitSha.slice(0, 7)}, but the suggestion couldn't be marked as accepted. Close it in the Maps tab.`, "error"));
      void o.afterCommit(commitSha);
    } catch (e) {
      if (e instanceof Conflict) void conflict(e.message === "gone");
      else setMsg((e as Error).message, "error");
    } finally {
      saving = false;
      saveBtn.disabled = false;
    }
  }

  /**
   * Add this map at another date…: a copy of this region (with any unsaved edits) is tied to the date asked for, anywhere
   * on the timeline, as a new region of the same group (shared/eras.ts eraCopy). Each map shows until the next one starts,
   * so only this region (its unsaved edits) and the copy are written, in one commit; the editor stays here.
   */
  /** Maps written by newEra since the editor opened (`o.neighbours` doesn't have them), by id. */
  const erasMade = new Map<string, RegionFeature["properties"]>();
  async function newEra(): Promise<void> {
    if (saving || isNew || live || link || propose || review) return;
    if (!(await pinTool.okToLeave()) || !(await routeTool.okToLeave())) return;
    if (eraUi.problem()) return setMsg(eraUi.problem(), "error");
    if (!hist.state.parts.length) return setMsg("Draw the map first.", "error");
    const built = featureOf(hist.state, id);
    if (typeof built === "string") return setMsg(built, "error");
    const base = built.properties.eraOf ?? id;
    const cal = slot.timeline;
    // The group as it is (with the maps added from here since the editor opened), with this region's own (unsaved) dates.
    const props = new Map<string, RegionFeature["properties"]>(o.neighbours.map((f) => [String(f.id), f.properties]));
    for (const [k, v] of erasMade) props.set(k, v);
    props.set(id, built.properties);
    const group: Era[] = eraGroup((x) => props.get(x), props.keys(), id);
    const when = (e: Dated) => (isYear(e.from) ? formatDate(e.from, cal) : "the beginning");
    const all: Era[] = group.length ? group : [{ id, ...(isYear(built.properties.from) ? { from: built.properties.from } : {}) }];
    const maps = `It has ${all.length === 1 ? "one map" : `${all.length} maps`} so far: ${all.map((e) => `"${e.id}" from ${when(e)}`).join(", ")}.`;
    const ans = await askNewEra({
      id,
      base,
      maps,
      calendar: cal,
      check: (year, newId) => {
        const r = eraCopy(built, group, year, newId, o.takenIds);
        if (typeof r === "string") return { error: r };
        const after = all.filter((e) => isYear(e.from) && e.from > year).sort((a, b) => a.from! - b.from!)[0];
        const end = isYear(r.properties.to) && (!after || r.properties.to < after.from!) ? ` until ${formatDate(r.properties.to, cal)}` : after ? ` until "${after.id}" starts (${when(after)})` : " on";
        return { summary: `Saving: "${newId}" shows from ${formatDate(year, cal)}${end}.` };
      },
    });
    if (!ans) return;
    const copy = eraCopy(built, group, ans.year, ans.id, o.takenIds);
    if (typeof copy === "string") return setMsg(copy, "error");
    const me = account();
    const now = stamp();
    const cur: RegionFeature = { ...built, properties: { ...built.properties, updated: now, ...creatorFields(false), updatedBy: me } };
    // The copy is a new region, owned by whoever makes it (the Worker's rules for new regions apply).
    const next: RegionFeature = { ...copy, properties: { ...copy.properties, created: now, createdBy: me, updated: now, updatedBy: me } };
    const path = regionPath(id);
    const nextPath = regionPath(next.id);
    const text = serialize(cur);
    const date = formatDate(ans.year, cal);
    saving = true;
    saveBtn.disabled = true;
    setMsg("Saving the new map…");
    try {
      const commitSha = await o.gh.commit(`Map ${base} at ${dateText(ans.year)}: ${next.id}`, async () => {
        const c = await o.gh.fileSha(path);
        if (c !== sha) throw new Conflict(c ? "changed" : "gone");
        if (await o.gh.fileSha(nextPath)) throw new Error(`There's already a map called "${next.id}".`);
        return [
          { path, content: text },
          { path: nextPath, content: serialize(next) },
        ];
      });
      sha = await gitBlobSha(text);
      o.takenIds.add(next.id);
      erasMade.set(next.id, next.properties);
      lastFeature = cur;
      saved = JSON.stringify(hist.state);
      draftSync(!dirty());
      changed();
      setMsg(`Saved in commit ${commitSha.slice(0, 7)}: "${next.id}" is this map from ${date}. Open it from the Maps tab to redraw its borders.`, "ok");
      void o.afterCommit(commitSha);
    } catch (e) {
      if (e instanceof Conflict) void conflict(e.message === "gone");
      else setMsg((e as Error).message, "error");
    } finally {
      saving = false;
      saveBtn.disabled = false;
    }
  }

  /* ── Editing several regions together ── */
  /** Each region's file as the editor would write it (without the save stamps), to save only the regions that changed. */
  const coreText = (sp: { id: string; state: EditorState }): string => {
    const f = featureOf(sp.state, sp.id);
    return typeof f === "string" ? `!${f}` : serialize(f);
  };
  /** Live: what each region's file is as saved (in editor form), by id. */
  const baseline = new Map<string, string>(live ? splitLive(liveState(liveSources), liveSources).map((x) => [x.id, coreText(x)]) : []);
  const liveChanged = () => splitNow().filter((x) => coreText(x) !== baseline.get(x.id));

  async function saveLive(): Promise<void> {
    if (!live) return;
    const snap = JSON.stringify(hist.state);
    const changedNow = liveChanged();
    const bad = changedNow.find((x) => x.problem);
    if (bad) return setMsg(bad.problem!, "error");
    const files: { src: (typeof live)[number]; feature: RegionFeature; text: string; core: string }[] = [];
    for (const x of changedNow) {
      const src = live.find((y) => y.id === x.id)!;
      const built = featureOf(x.state, x.id);
      if (typeof built === "string") return setMsg(`${x.id}: ${built}`, "error");
      const sp = src.feature.properties;
      const feature: RegionFeature = {
        ...built,
        properties: {
          ...built.properties,
          updated: stamp(),
          ...(sp.created ? { created: sp.created } : {}),
          ...(sp.createdBy ? { createdBy: sp.createdBy } : {}),
          updatedBy: account(),
        },
      };
      files.push({ src, feature, text: serialize(feature), core: serialize(built) });
    }
    // The linked region: rebuilt from the regions as they'll be saved, written when it changes (or is new).
    let linkFile: { feature: RegionFeature; text: string } | null = null;
    let linkWarning = "";
    if (link) {
      if (!link.sha && o.takenIds.has(link.id)) return setMsg(`The id "${link.id}" is taken. Close and pick another one.`, "error");
      const now = live.map((x) => files.find((f) => f.src === x)?.feature ?? x.feature);
      const names = linkedNamesOf(hist.state, liveSources);
      const r = combineRegions(now, { id: link.id, base: { slot: slotName, map: slot.map } }, 1, names);
      if (!r.feature) {
        // A linked region that already exists keeps its old snapshot (it's rebuilt from the regions when it's read), so the regions themselves still save.
        if (!link.sha) return setMsg(`The linked map ${link.id} can't be made from these: ${r.errors[0]}`, "error");
        linkWarning = ` ${link.id} wasn't updated: ${r.errors[0]}`;
      } else {
        const lp = link.feature.properties;
        const made = link.sha && lp.createdBy ? { ...(lp.created ? { created: lp.created } : {}), createdBy: lp.createdBy } : { created: stamp(), createdBy: account() };
        const groups = cleanLayerGroups(groupsNow());
        // Its own settings the editor doesn't change here carry over; its older under / underTitle were read into the groups (withNames), so the groups replace them.
        const core: RegionFeature = { ...r.feature, properties: { ...(lp.name ? { name: lp.name } : {}), ...r.feature.properties, linked: live.map((x) => x.id), ...(groups.length ? { layerGroups: groups } : {}), ...linkedOwnProps(lp), ...(names ? { linkedNames: names } : {}), ...made } };
        const strip = (f: RegionFeature) => {
          const rest = { ...f.properties };
          delete rest.updated;
          delete rest.updatedBy;
          return serialize({ ...f, properties: rest });
        };
        if (!link.sha || strip(core) !== strip(link.feature)) {
          const feature: RegionFeature = { ...core, properties: { ...core.properties, updated: stamp(), updatedBy: account() } };
          linkFile = { feature, text: serialize(feature) };
        }
      }
    }
    if (!files.length && !linkFile) return setMsg(linkWarning ? `Nothing to save.${linkWarning}` : "Nothing to save: no map changed.", linkWarning ? "error" : "ok");
    // The admin API checks a commit by reading every region in it, which only goes so far: a big save is several commits, the linked region in the last.
    type Item = { kind: "region"; f: (typeof files)[number] } | { kind: "link"; f: { feature: RegionFeature; text: string } };
    const items: Item[] = [...files.map((f): Item => ({ kind: "region", f })), ...(linkFile ? [{ kind: "link", f: linkFile } as Item] : [])];
    const per = regionsPerCommit(!!currentUser()?.owner);
    const chunks: Item[][] = [];
    for (let i = 0; i < items.length; i += per) chunks.push(items.slice(i, i + per));
    const idOf = (it: Item) => (it.kind === "link" ? link!.id : it.f.src.id);
    const ids = items.map(idOf);
    saving = true;
    saveBtn.disabled = true;
    let done = 0;
    let lastSha = "";
    try {
      for (const [ci, chunk] of chunks.entries()) {
        const cids = chunk.map(idOf);
        setMsg(chunks.length > 1 ? `Saving ${done + 1}–${done + chunk.length} of ${ids.length} maps (commit ${ci + 1} of ${chunks.length})…` : `Saving ${ids.join(", ")}…`);
        const commitSha = await o.gh.commit(`Save map${cids.length > 1 ? "s" : ""} ${cids.length > 4 ? `${cids.slice(0, 3).join(", ")} and ${cids.length - 3} more` : cids.join(", ")}`, async () => {
          const stale: string[] = [];
          await mapLimit(chunk, 6, async (it) => {
            const cid = idOf(it);
            const want = it.kind === "link" ? link!.sha : it.f.src.sha;
            if ((await o.gh.fileSha(regionPath(cid))) !== want) stale.push(cid);
          });
          if (stale.length) throw new Conflict(stale.sort().join(", "));
          return chunk.map((it) => ({ path: regionPath(idOf(it)), content: it.f.text }));
        });
        lastSha = commitSha;
        for (const it of chunk) {
          if (it.kind === "link" && link) {
            link.sha = await gitBlobSha(it.f.text);
            link.feature = it.f.feature;
            o.takenIds.add(link.id);
          } else if (it.kind === "region") {
            it.f.src.sha = await gitBlobSha(it.f.text);
            it.f.src.feature = it.f.feature;
            baseline.set(it.f.src.id, it.f.core);
          }
        }
        done += chunk.length;
      }
      saved = snap;
      draftSync(!dirty());
      void o.afterCommit(lastSha);
      setMsg(`Saved ${ids.length > 6 ? `${ids.length} maps` : ids.join(", ")} in ${chunks.length > 1 ? `${chunks.length} commits` : `commit ${lastSha.slice(0, 7)}`} to ${o.gh.branch}.${linkWarning}`, linkWarning ? "error" : "ok");
      syncPanel();
    } catch (e) {
      if (done) {
        syncPanel();
        void o.afterCommit(lastSha);
      }
      const partial = done ? ` ${done} of ${ids.length} maps were saved; save again to write the rest.` : "";
      if (e instanceof Conflict) void liveConflict(e.message);
      else setMsg(`${(e as Error).message}${partial}`, "error");
    } finally {
      saving = false;
      saveBtn.disabled = false;
    }
  }

  /** Opens the editor again on another set of regions, keeping unsaved changes of the ones that stay. */
  function reopen(sources: NonNullable<EditorOptions["live"]>["sources"], keepLinkEdits = true): void {
    if (!o.live) return;
    // The new editor (other set of regions) keeps its own draft; this set's is stale.
    draftHold = true;
    window.clearTimeout(draftTimer);
    void clearDraft(draftName());
    // Names of the linked region's own that haven't been saved yet come along.
    if (link && keepLinkEdits) {
      const names = linkedNamesOf(hist.state, liveSources);
      const props = { ...link.feature.properties };
      delete props.linkedNames;
      delete props.under;
      delete props.underTitle;
      delete props.layerGroups;
      const groups = cleanLayerGroups(groupsNow());
      link.feature = { ...link.feature, properties: { ...props, ...(groups.length ? { layerGroups: groups } : {}), ...(names ? { linkedNames: names } : {}) } };
    }
    address.handOver();
    close();
    const ids = new Set(sources.map((x) => x.id));
    openEditor({ ...o, feature: sources[0].feature, sha: sources[0].sha, neighbours: o.live.neighboursFor(ids), live: { ...o.live, sources, view: { ...view }, ...(link ? { link } : {}) } });
  }

  async function liveConflict(which: string): Promise<void> {
    const reload = await confirmBox(
      "Changed on GitHub",
      `Someone changed ${which} on GitHub since you opened it. Reload every map from GitHub (your unsaved changes here are lost), or keep editing without saving over their change.`,
      "Reload from GitHub",
      "Keep editing",
    );
    if (!reload || !live) return setMsg("Not saved. The version on GitHub is newer.", "error");
    try {
      const [fresh, freshLink] = await Promise.all([
        Promise.all(
          live.map(async (x) => {
            const f = await o.gh.readFile(regionPath(x.id)).catch(() => null);
            return f ? { id: x.id, sha: f.sha, feature: JSON.parse(f.text) as RegionFeature } : null;
          }),
        ),
        link ? o.gh.readFile(regionPath(link.id)).catch(() => null) : Promise.resolve(null),
      ]);
      const kept = fresh.filter((x): x is NonNullable<typeof x> => !!x);
      if (link && freshLink) {
        link.sha = freshLink.sha;
        link.feature = JSON.parse(freshLink.text) as RegionFeature;
      } else if (link && link.sha) {
        link.sha = null;
        // Gone on GitHub: saving writes it again under its id, which isn't taken any more.
        o.takenIds.delete(link.id);
      }
      if (!kept.length) return dropDraftAndClose();
      reopen(kept, false);
    } catch (e) {
      setMsg((e as Error).message, "error");
    }
  }

  /** "Regions…": add regions to this view or take them out. */
  function openLiveRegions(): void {
    if (!live || !o.live) return;
    if (saving) return setMsg("Saving… Change the maps in this view once it's done.");
    const pool = o.live.pool();
    const inView = new Set(live.map((x) => x.id));
    const changedIds = new Set(liveChanged().map((x) => x.id));
    const m = modal("Maps in this view", "combine-dlg");
    const boxes = new Map<string, HTMLInputElement>();
    const out = h("p", { className: "small", role: "status", ariaLive: "polite" });
    const go = h("button", { type: "button", textContent: "Apply", dataset: { action: "live-apply" } });
    const order = [...live.map((x) => x.id), ...pool.map((x) => x.id).filter((x) => !inView.has(x)).sort()];
    const list = h(
      "div",
      { className: "combine-list" },
      ...order.map((rid) => {
        const box = h("input", { type: "checkbox", value: rid, checked: inView.has(rid) });
        boxes.set(rid, box);
        box.addEventListener("change", update);
        return h("label", { className: "check" }, box, h("span", { textContent: rid }), changedIds.has(rid) ? h("span", { className: "badge warn", textContent: "unsaved changes" }) : null);
      }),
    );
    function picked(): string[] {
      return order.filter((rid) => boxes.get(rid)!.checked);
    }
    function update(): void {
      const ids = picked();
      const dropped = live!.map((x) => x.id).filter((rid) => !ids.includes(rid) && changedIds.has(rid));
      go.disabled = !ids.length || ids.length > liveMax;
      out.className = dropped.length || go.disabled ? "warn small" : "muted small";
      out.textContent = !ids.length
        ? "Keep at least one map."
        : ids.length > liveMax
          ? `At most ${liveMax} maps can be ${link ? "linked" : "edited together"} at once.`
          : dropped.length
            ? `Taking out ${dropped.join(", ")} discards ${dropped.length > 1 ? "their" : "its"} unsaved changes. Save first to keep them.`
            : "Unsaved changes of the maps that stay are kept. Undo history starts again.";
    }
    go.addEventListener("click", () => {
      const ids = picked();
      if (!ids.length || ids.length > liveMax || saving) return;
      // Unsaved changes of the regions that stay come along: the editor reopens from each one's current state.
      const now = new Map(splitNow().map((x) => [x.id, x]));
      const sources = ids.map((rid) => {
        const had = live!.find((x) => x.id === rid);
        if (had) return { id: rid, sha: had.sha, feature: had.feature, ...(changedIds.has(rid) ? { current: now.get(rid)!.state } : {}) };
        const p = pool.find((x) => x.id === rid)!;
        return { id: rid, sha: p.sha, feature: p.feature };
      });
      m.close();
      reopen(sources);
    });
    m.body.append(h("p", { className: "small", textContent: "Tick the maps to edit together. Only maps on this slot that you may edit are listed." }), list, out);
    m.foot.append(h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: m.close }), go);
    update();
  }

  async function conflict(gone: boolean): Promise<void> {
    if (isNew) {
      o.takenIds.add(id);
      id = o.feature ? uniqueId(id, o.takenIds) : idFor(hist.state.props.name ?? "");
      renderId();
      setMsg(`Someone saved a map with that id while you were drawing. This one will be saved as "${id}": press Save again.`, "error");
      return nameIn.focus();
    }
    const reload = await confirmBox(
      "Changed on GitHub",
      gone
        ? "This map was deleted on GitHub since you opened it. Close the editor, or keep editing and save it under a new id from a duplicate."
        : "Someone changed this map on GitHub since you opened it. Reload it (your unsaved changes here are lost), or keep editing without saving over their change.",
      gone ? "Close editor" : "Reload from GitHub",
      "Keep editing",
    );
    if (!reload) return setMsg("Not saved. The version on GitHub is newer.", "error");
    if (gone) return dropDraftAndClose();
    try {
      const f = await o.gh.readFile(regionPath(id));
      const fresh = JSON.parse(f.text) as RegionFeature;
      sha = f.sha;
      lastFeature = fresh;
      creator = { ...(fresh.properties.created ? { created: fresh.properties.created } : {}), ...(fresh.properties.createdBy ? { createdBy: fresh.properties.createdBy } : {}) };
      hist.apply("Reload from GitHub", stateOf(fresh, hist.state.props.color, { region: regionName }));
      saved = JSON.stringify(hist.state);
      draftSync(true);
      setMsg("Reloaded the latest version from GitHub.", "ok");
      changed();
    } catch (e) {
      setMsg((e as Error).message, "error");
    }
  }

  /* ── Someone else editing the same region ── */
  const presence = startPresence(
    o.gh,
    () => (live ? live.map((x) => x.id) : isNew ? [] : [id]),
    currentUser()?.id,
    (others) => {
      const ids = live ? live.map((x) => x.id) : [id];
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
    if (saving) return setMsg("Saving… The editor can close once it's done.");
    if (!(await pinTool.okToLeave()) || !(await routeTool.okToLeave()) || !(await commentTool.okToLeave())) return;
    if (dirty() && !(await confirmBox("Unsaved changes", "Leave the editor and lose the changes you haven't saved?", "Discard changes", "Keep editing"))) return;
    // Closed on purpose (saved, or discarded): nothing to recover. (A crash or a closed tab never gets here, so the draft stays.)
    draftHold = true;
    window.clearTimeout(draftTimer);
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
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (previewRaf) cancelAnimationFrame(previewRaf);
    previewRaf = 0;
    window.clearTimeout(previewTimer);
    previewTimer = 0;
    window.clearTimeout(panTimer);
    panTimer = 0;
    window.clearTimeout(typingTimer);
    typingTimer = 0;
    window.clearTimeout(chipTimer);
    window.clearTimeout(combineTimer);
    draftFlush();
    presence.stop();
    ro.disconnect();
    ovPlace.disconnect();
    frameEl.src = "about:blank";
    dlg.close();
    dlg.remove();
    // Back to the Maps list with this map picked (a map with no file yet: just the list), and the keyboard on its row.
    const mine = !live && !isNew && REGION_ID.test(id);
    address.closed(mine ? routeHash("regions", id) : "#regions");
    if (mine) focusMapRow(id);
  }
  saveBtn.addEventListener("click", () => void save());

  const ro = new ResizeObserver(() => {
    measure();
    if (!touched) fitView();
    draw();
  });
  ro.observe(canvas);

  dlg.addEventListener("close", () => commentTool.dispose());
  dlg.showModal();
  /** The editor's address (editor-route.ts): `#regions/<id>/edit`, or a placeholder for a map with no file yet. */
  const address: EditorAddress = enterEditor(live ? NO_FILE.together : isNew ? NO_FILE.new : id, () => tryClose());
  side.refresh();
  measure();
  fitView();
  if (o.live?.view) {
    view = { ...o.live.view };
    touched = true;
  }
  if (spot) {
    view = spotView(spot, ky, size().vw, size().h);
    touched = true;
  }
  // A new map starts drawing; a saved map without parts (it holds pins) starts on Select, so a click doesn't start an outline.
  setTool(parts().length || !isNew ? "select" : "freehand");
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
  (dlg as HTMLDialogElement & { wgeEditor?: unknown }).wgeEditor = {
    state: () => hist.state,
    view: () => ({ ...view }),
    setView: (cx: number, cy: number, k: number) => {
      view = { cx, cy, k };
      touched = true;
      draw();
    },
    toScreen: (lon: number, lat: number) => [sx(lon), sy(lat)],
    id: () => id,
    selectedPart: () => selPart,
    selectedVertices: () => [...selection.values()],
    clashes: () => clashState().clashes,
    snapOn: () => snapOn,
    coastLines: () => coast?.data.lines.length ?? 0,
    coastOn: () => coastActive(),
    borders: () => clashState().spec.borders ?? null,
    lines: () => (hist.state.lines ?? []).map((l) => l.map((q) => [...q])),
    drawing: () => (drawing ? drawing.map((q) => [...q]) : null),
  };
}
