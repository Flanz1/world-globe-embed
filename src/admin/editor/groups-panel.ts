/** The inspector's side panel: the Legend tab's map groups (cards, members, fill, the map's own switch) and the Parts tab's colour folders, part rows and the dock that follows the selected part. The three sections are groups-panel-layers.ts, -colours.ts and -dock.ts; this file puts them together. The part actions (colour, layer, lock, label, centre) are the editor's (part-actions.ts): the dock's buttons, the keys and the context menu share them. */
import { createLayerGroups } from "./groups-panel-layers.ts";
import { createPartDock } from "./groups-panel-dock.ts";
import { createColourFolders } from "./groups-panel-colours.ts";
import type { EditorCtx } from "./ctx.ts";

export interface GroupsPanel {
  addGroup: () => void;
  addLegendEntry: () => void;
  /** Brings the group cards and the Legend tab's switches up to date (rebuilt only when the groups or their maps change). */
  renderGroups: () => void;
  /** Brings the colour folders, part rows and dock up to date (rebuilt only when their structure changes). */
  syncColours: () => void;
  syncDock: () => void;
}

export function createGroupsPanel(c: EditorCtx): GroupsPanel {
  // In the order the sections ran when they were one function: the layer groups, then the dock, then the colour folders.
  const { addGroup, renderGroups } = createLayerGroups(c);
  const { syncDock } = createPartDock(c);
  const { addLegendEntry, syncColours } = createColourFolders(c, syncDock);

  return { addGroup, addLegendEntry, renderGroups, syncColours, syncDock };
}
