/** The map editor's keyboard and mouse shortcuts, and the "?" help dialog that lists them. */
import { h } from "../dom.ts";
import { modal } from "../region-dialogs.ts";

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

/** The "?" dialog: the toolbar's icons as they are in `dlg` (the editor dialog), then the key lists and notes. */
export function showHelp(dlg: HTMLElement): void {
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
