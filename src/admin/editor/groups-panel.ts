/** The inspector's side panel: the Legend tab's map groups (cards, members, fill, the map's own switch) and the Parts tab's colour folders, part rows and the dock that follows the selected part. The three sections are groups-panel-layers.ts, -colours.ts and -dock.ts; this file holds their options and puts them together. The part actions (colour, layer, lock, label, centre) are the editor's (part-actions.ts): the dock's buttons, the keys and the context menu share them. */
import { type RegionFeature } from "../../shared/region.ts";
import { type LayerGroup } from "../../shared/groups.ts";
import { type EditorState, type History } from "./model.ts";
import { createLayerGroups } from "./groups-panel-layers.ts";
import { createPartDock } from "./groups-panel-dock.ts";
import { createColourFolders } from "./groups-panel-colours.ts";

export interface GroupsPanelOptions {
  hist: History;
  /** Editing several maps together: their ids (the first is the map the editor opened), else null. */
  live: { id: string }[] | null;
  /** A linked map being edited together, else null. */
  link: object | null;
  /** The other maps of the slot (and, reviewing a suggestion, the current map as "current"). */
  neighbours: RegionFeature[];
  legendCap: number;
  /** The editor's plain button maker. */
  btn: (text: string, title: string, onclick: () => void, data?: string) => HTMLButtonElement;
  /* The Legend tab's controls (built by the editor, in its DOM order). */
  lgList: HTMLElement;
  underClipIn: HTMLInputElement;
  ownToggleIn: HTMLInputElement;
  layerLabelIn: HTMLInputElement;
  layerFillIn: HTMLInputElement;
  layerFillOut: HTMLOutputElement;
  layerFillAuto: HTMLButtonElement;
  layerFillBox: HTMLElement;
  underSec: { count: HTMLElement };
  ownSec: { count: HTMLElement };
  ownBox: HTMLElement;
  /* The Parts tab's controls: the Default colour folder uses the map's own colour and label fields. */
  colorIn: HTMLInputElement;
  colorLabelIn: HTMLInputElement;
  folders: HTMLElement;
  foldAllBtn: HTMLButtonElement;
  partsSum: HTMLElement;
  addKeyBtn: HTMLButtonElement;
  /* The dock. */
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
  /** The map's id (a new map's follows its name until the first save). */
  id: () => string;
  selPart: () => number;
  hoverPart: () => number;
  setPicked: (p: number[]) => void;
  /* What the next part drawn from a colour folder gets. */
  setNewPartStyle: (k: number) => void;
  setNewPartOwner: (owner: string | null) => void;
  setNewPartOccupied: (on: boolean) => void;
  pickedNow: () => number[];
  /** The part the dock acts on, or -1. */
  dockPart: () => number;
  partColour: (p: number) => string;
  /** A colour's name: its label, or "Colour 2" (OWN_COLOUR: the map's own colour). */
  entryName: (k: number) => string;
  groupsNow: () => LayerGroup[];
  setProp: <K extends keyof EditorState["props"]>(k: K, v: EditorState["props"][K], label: string) => void;
  setTool: (t: "select") => void;
  startDraw: (t: "part", setup?: () => void) => void;
  selectPart: (p: number) => void;
  togglePick: (p: number) => void;
  setHoverPart: (p: number) => void;
  setMsg: (text: string, kind?: "muted" | "error" | "ok") => void;
  changed: () => void;
  typed: () => void;
}

export interface GroupsPanel {
  addGroup: () => void;
  addLegendEntry: () => void;
  /** Brings the group cards and the Legend tab's switches up to date (rebuilt only when the groups or their maps change). */
  renderGroups: () => void;
  /** Brings the colour folders, part rows and dock up to date (rebuilt only when their structure changes). */
  syncColours: () => void;
  syncDock: () => void;
}

export function createGroupsPanel(o: GroupsPanelOptions): GroupsPanel {
  // In the order the sections ran when they were one function: the layer groups, then the dock, then the colour folders.
  const { addGroup, renderGroups } = createLayerGroups(o);
  const { syncDock } = createPartDock(o);
  const { addLegendEntry, syncColours } = createColourFolders(o, syncDock);

  return { addGroup, addLegendEntry, renderGroups, syncColours, syncDock };
}
