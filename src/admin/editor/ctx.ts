/**
 * The editor's shared context (`EditorCtx`): one object that `openEditor` (editor.ts) builds once and hands to every
 * part it creates, in place of a long list of options per part.
 *
 * It has two halves:
 * - `EditorBase`: what exists before any part is made (the map's constants, the state objects, the view helpers,
 *   the controls and the edit hub). A part may destructure these at the top of its factory.
 * - What the parts add as `openEditor` creates them (their handles, and the functions of `Render`, `HitTest`, …,
 *   merged in with `Object.assign`). A part reads these through `c` when it calls them (`c.draw()`), never at the top
 *   of its factory: the part that makes one may be created after the part that uses it.
 */
import type { GlobeFrame, Position } from "../../shared/geo.ts";
import type { LayerGroup } from "../../shared/groups.ts";
import type { PinFeature } from "../../shared/pins.ts";
import type { PartLabelOverride, RegionFeature } from "../../shared/region.ts";
import type { RouteFeature } from "../../shared/routes.ts";
import type { MapMeta, Slot, SlotsFile } from "../../shared/types.ts";
import type { EditorAddress } from "../editor-route.ts";
import type { GitHub } from "../github.ts";
import type { BaseMap } from "./base-map.ts";
import type { BaseMapState } from "./base-map-state.ts";
import type { CombineTool } from "./combine-tool.ts";
import type { CommentTool } from "./comments.ts";
import type { ComposePanel } from "./compose-panel.ts";
import type { ComposeRender } from "./compose-render.ts";
import type { ComposeState } from "./compose-state.ts";
import type { ComposeTools } from "./compose-tools.ts";
import type { DocState } from "./doc-state.ts";
import type { DraftKeeper } from "./draft-keeper.ts";
import type { DrawTools } from "./draw-tools.ts";
import type { Edits } from "./edits.ts";
import type { EraPanel } from "./era.ts";
import type { GestureState } from "./gesture-state.ts";
import type { GlobePreview } from "./globe-preview.ts";
import type { GroupsPanel } from "./groups-panel.ts";
import type { hintBar } from "./hint.ts";
import type { HitTest } from "./hit-test.ts";
import type { ListsPanel } from "./lists-panel.ts";
import type { LiveSave } from "./live-save.ts";
import type { LiveSource, LiveSplit } from "./live.ts";
import type { viewSwitches, ZoomControls } from "./map-controls.ts";
import type { MergeResult } from "./merge.ts";
import type { EditorState, History, Parts, VRef } from "./model.ts";
import type { OverlayCategory, OverlayFilter, OverlayMeta } from "./overlay-filter.ts";
import type { Palette } from "./palette.ts";
import type { PanelState } from "./panel-state.ts";
import type { PartActions } from "./part-actions.ts";
import type { PinTool } from "./pin-tool.ts";
import type { PinsLayer } from "./pins-layer.ts";
import type { Pointer } from "./pointer.ts";
import type { Render } from "./render.ts";
import type { RouteTool } from "./route-tool.ts";
import type { Save } from "./save.ts";
import type { sidePanel } from "./sheet.ts";
import type { SnapPrefs } from "./snap-prefs.ts";
import type { SnapTargets } from "./snap-targets.ts";
import type { LineCarry, SnapRing } from "./snap.ts";
import type { SpotFocus } from "./spot.ts";
import type { SpotBar } from "./spot-ui.ts";
import type { SimplifyState, TidyTools } from "./tidy-tools.ts";
import type { ToolFacts } from "./tool-groups.ts";
import type { ToolState } from "./tool-state.ts";
import type { TopBar } from "./topbar.ts";
import type { ViewState } from "./view-state.ts";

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

type Suggest = NonNullable<EditorOptions["suggest"]>;
/** Editing several maps together: each one as saved, and its file's blob SHA (to notice changes on GitHub). */
export type LiveMaps = { id: string; sha: string; feature: RegionFeature }[];
export type LinkedMap = NonNullable<NonNullable<EditorOptions["live"]>["link"]>;
/** One of the Legend tab's folding sections. */
export type LegendSection = { el: HTMLElement; title: HTMLElement; count: HTMLElement; body: HTMLElement; open: () => void; sync: () => void };
/** The tools that place things on the map and save them on their own: only one is on at a time. */
export type PlaceTool = "pin" | "comment" | "route";
export type MsgKind = "muted" | "error" | "ok";

/** The controls the parts read and update (built by openEditor, in the order the page shows them). */
export interface EditorUi {
  msg: HTMLElement;
  ctxMenu: HTMLDivElement;
  frameEl: HTMLIFrameElement;
  /* The toolbar and map switches. */
  undoBtn: HTMLButtonElement;
  redoBtn: HTMLButtonElement;
  gridBtn: HTMLButtonElement;
  snapBtn: HTMLButtonElement;
  coastBtn: HTMLButtonElement;
  keepOpenBtn: HTMLInputElement;
  optBar: HTMLElement;
  saveBtn: HTMLButtonElement;
  /* Simplify. */
  simplifyBtn: HTMLButtonElement;
  simpRange: HTMLInputElement;
  simpInfo: HTMLSpanElement;
  simpPanel: HTMLDivElement;
  /* The Map tab. */
  nameIn: HTMLInputElement;
  eraUi: EraPanel;
  /* The Legend tab. */
  lgList: HTMLElement;
  underClipIn: HTMLInputElement;
  ownToggleIn: HTMLInputElement;
  layerLabelIn: HTMLInputElement;
  layerFillIn: HTMLInputElement;
  layerFillOut: HTMLOutputElement;
  layerFillAuto: HTMLButtonElement;
  layerFillBox: HTMLElement;
  underSec: LegendSection;
  ownSec: LegendSection;
  ownBox: HTMLElement;
  /* The Parts tab: colour folders, the dock of the selected part, the footer line. */
  colorIn: HTMLInputElement;
  colorLabelIn: HTMLInputElement;
  folders: HTMLElement;
  foldAllBtn: HTMLButtonElement;
  partsSum: HTMLElement;
  addKeyBtn: HTMLButtonElement;
  dock: HTMLElement;
  dockBadge: HTMLElement;
  dockTitle: HTMLElement;
  dockLive: HTMLElement;
  dockColour: HTMLSelectElement;
  dockOwner: HTMLSelectElement | null;
  dockCentre: HTMLButtonElement;
  dockOcc: HTMLButtonElement;
  dockLock: HTMLButtonElement;
  dockDel: HTMLButtonElement;
  dockLabelIn: HTMLInputElement;
  stats: HTMLElement;
  clashChip: HTMLButtonElement;
  clashList: HTMLElement;
  overlapsBox: HTMLElement;
}

/** What exists before any part is made: a part may destructure these at the top of its factory. */
export interface EditorBase {
  /* The map being edited: fixed while the editor is open. */
  o: EditorOptions;
  slotName: string;
  slot: Slot;
  map: MapMeta | undefined;
  /** The base map's width / height. */
  aspect: number;
  /** The latitude scale of the flat map (2 / aspect). */
  ky: number;
  /** The slot's padding and shift. */
  frame: GlobeFrame;
  review: Extract<Suggest, { kind: "review" }> | null;
  propose: Extract<Suggest, { kind: "propose" }> | null;
  /** The other regions on this slot (and, reviewing a suggestion, the region as it is now, last). */
  neighbours: RegionFeature[];
  spot: SpotFocus | null;
  live: LiveMaps | null;
  link: LinkedMap | null;
  liveSources: LiveSource[];
  liveMax: number;
  legendCap: number;
  /** Vertex limit for the editor's parts: per region, so editing together the save checks each region instead. */
  vertexCap: number;

  /* The state objects. */
  hist: History;
  doc: DocState;
  cam: ViewState;
  tsel: ToolState;
  gest: GestureState;
  prefs: SnapPrefs;
  simp: SimplifyState;
  panel: PanelState;
  baseMap: BaseMapState;
  compose: ComposeState;
  /** The pointers down on the map (two of them pinch). */
  pointers: Map<number, { x: number; y: number }>;

  /* The map's canvas, its overlays, and the controls. */
  canvas: HTMLCanvasElement;
  mainCtx: CanvasRenderingContext2D;
  ui: EditorUi;
  /** What the palette needs to dim tools, updated with the status line. */
  toolFacts: ToolFacts;
  pinsLayer: PinsLayer;
  overlays: OverlayFilter;
  hint: ReturnType<typeof hintBar>;
  spotBar: SpotBar | null;
  btn: (text: string, title: string, onclick: () => void, data?: string) => HTMLButtonElement;

  /* The view: screen pixels ↔ [lon, lat]. */
  size: () => { w: number; h: number; vw: number };
  sx: (lon: number) => number;
  sy: (lat: number) => number;
  wx: (x: number) => number;
  wy: (y: number) => number;
  /** The copy of `lon` (± multiples of 360) nearest to `near`. */
  nearest: (lon: number, near: number) => number;
  lonLat: (x: number, y: number) => [number, number];
  toScreen: (lon: number, lat: number) => [number, number];
  /** Canvas pixels of a pointer event. */
  local: (e: { clientX: number; clientY: number }) => { x: number; y: number };
  /** Moves the map by (dx, dy) screen pixels. */
  panBy: (dx: number, dy: number) => void;
  zoomAt: (f: number, x: number, y: number) => void;
  /** Fit (the zoom controls' button, or 0): the map's parts in view. */
  fitNow: () => void;

  /* The edit hub: parts, selection, messages, and what follows a change. */
  parts: () => Parts;
  /** Geometry edits. `styles`, `labels`, `contested`, `locked` and `labelOffsets` must be given whenever parts are removed (added parts start locked). */
  setParts: (label: string, next: Parts, merge?: string, styles?: number[], labels?: string[], contested?: number[], locked?: boolean[], labelHidden?: boolean[], owners?: string[], labelOffsets?: (PartLabelOverride | null)[]) => void;
  setProp: <K extends keyof EditorState["props"]>(k: K, v: EditorState["props"][K], label: string) => void;
  /** The parts a move of part p (or the whole region, null) takes along, or why a lock refuses the move. */
  moveSet: (p: number | null) => { parts: number[] | null } | { refused: string };
  /** The picked parts, or none if an edit made the picks stale. */
  pickedNow: () => number[];
  partLabel: (p: number) => string;
  /** combineParts, but a geometry-library failure becomes a message instead of an exception. */
  tryMerge: (f: () => MergeResult | string) => MergeResult | string;
  selectPart: (p: number, hint?: string) => void;
  /** Shift+click: adds part p to the picked parts, or takes it out. */
  togglePick: (p: number) => void;
  clearPicks: () => void;
  setHoverPart: (p: number) => void;
  /** The part the dock acts on, or -1. */
  dockPart: () => number;
  groupsNow: () => LayerGroup[];
  setMsg: (text: string, kind?: MsgKind) => void;
  /** After any state change: redraw, update the panel and the globe ("panel": an edit that changes neither). */
  changed: (only?: "panel") => void;
  /** After an edit made by typing: the buttons now, the rest once typing pauses. */
  typed: () => void;
  syncPanel: () => void;
  syncLayerBar: () => void;
  histTitles: () => void;
  renderId: () => void;
  /** Which maps' pins are this map's own. */
  syncOwn: (redraw?: boolean) => void;

  /* The map's id, saving and the draft. */
  /** What a region is called, for the names of groups made from an older flat list. */
  regionName: (rid: string) => string;
  /** A new region's id from its name. */
  idFor: (name: string) => string;
  dirty: () => boolean;
  /** The state as it splits back into the regions edited together. */
  splitNow: () => LiveSplit[];
  /** The crash-recovery draft of what is open. */
  drafts: DraftKeeper;
  dropDraftAndClose: () => void;

  /* Switches and helpers the pointer and keys share. */
  toggleGrid: () => void;
  toggleCoast: () => void;
  /** Whether coast lines are snap targets right now. */
  coastActive: () => boolean;
  /** The lines as they are and what carries them, for a drag that starts from `base` parts. */
  lineBase: (base: Parts) => { baseLines: Position[][]; carry: LineCarry };
  /** Snap targets for dragging `refs`: everything but the rings they belong to. */
  dragSnap: (base: Parts, refs: VRef[]) => { rings: SnapRing[]; skip: (ring: number) => boolean };

  /* The Pin, Comment and Route tools. */
  /** Where a new pin or route goes, or why it can't be placed yet. */
  toolHome: (noun: "pin" | "route") => { id: string; name: string } | { why: string };
  /** One of them is turning on: the other two turn off first (false when one refuses). */
  otherToolsOff: (on: PlaceTool) => Promise<boolean>;
  /** One of them turned on or off. */
  placeToolToggled: (on: boolean) => void;
  /** The slot's pins and routes. */
  slotPins: () => PinFeature[];
  slotRoutes: () => RouteFeature[];

  showHelp: () => void;
  tryClose: () => Promise<void>;
  close: () => void;
  openEditor: (o: EditorOptions) => void;
}

/** The parts openEditor creates after the base, in this order; each is read through `c` when used. */
export interface EditorPieces {
  combineTool: CombineTool;
  lists: ListsPanel;
  side: ReturnType<typeof sidePanel>;
  pinTool: PinTool;
  commentTool: CommentTool;
  routeTool: RouteTool;
  palette: Palette;
  composeRender: ComposeRender;
  composeTools: ComposeTools;
  composePanel: ComposePanel;
  viewSw: ReturnType<typeof viewSwitches>;
  zoomCtl: ZoomControls;
  top: TopBar;
  dlg: HTMLDialogElement;
  /** The editor's address (editor-route.ts), set once the dialog is open. */
  address: EditorAddress;
}

/** The whole context: the base, the parts, and the functions of each part merged in. */
export interface EditorCtx extends EditorBase, EditorPieces, BaseMap, Render, GlobePreview, GroupsPanel, PartActions, DrawTools, HitTest, SnapTargets, Edits, TidyTools, Pointer, Save, LiveSave {}
