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
      ["B", "Fill tool: click inside an area to fill to the coast and borders"],
      ["I", "Pin tool: place, edit or drag pins"],
      ["R", "Route tool: click to add points, double-click or Enter finishes, Backspace removes one. Click a route to edit it"],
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
      ["Click the lit-up first point", "Close the outline (freehand closes on release unless Open line is on)"],
      ["K", "Freehand: Open line, the next stroke continues the last"],
      ["Backspace / right-click", "Remove the last point"],
      ["Tab", "Follow a border the other way"],
      ["Esc", "Cancel the outline, or clear the selection"],
    ],
  },
  {
    title: "Vertices",
    rows: [
      ["Drag", "Move a vertex"],
      ["Ctrl+drag", "Move one vertex, no snapping"],
      ["Drag a midpoint", "Add a vertex"],
      ["Shift+click / box drag", "Select several vertices"],
      ["Click a line", "Select the whole outline (Shift adds)"],
      ["Alt+click / right-click", "Delete a vertex (select tool)"],
      ["Delete / Backspace", "Delete selected vertices, else the part"],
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
  ["Snapping", "Points snap to other parts and maps. Dragging a vertex also moves vertices on the same spot; Ctrl+drag moves just one. Dragging a midpoint on a shared border adds a vertex to both sides."],
  ["Coast snapping", "With O on, points also snap to the coast. Click two coast points to follow it."],
  ["Following a border", "Click two points on a border to follow it; Tab takes the other way. Closing on the first point follows it too, and so does a freehand stroke."],
  ["Combining", "C combines picked parts and fills small gaps. With one part selected, it takes the parts touching it: click to add or remove, then Enter."],
  ["Extending", "Select a part, press E, and draw a shape touching it to add it."],
  ["Colours and parts", "Each colour is a folder of parts. Label a colour to list it in the embed's legend. Click a part to get its actions at the bottom. Shift or Ctrl+click picks several; the colour menu moves them all."],
  ["Layers", "The higher-numbered part is on top. Use the Layer order bar (top left) or ] and [ to move the selected part."],
  ["Contested areas", "Overlapping colours are contested: striped, with dashed borders. A contested (occupied) area, made with + Contested or a part's Contested button, looks the same, but borders under it stay solid. Click the overlap count in Parts to list them."],
  ["Map groups", "In the Legend tab, draw other maps under this one. Each group is one legend switch; it can start on or off. Clip groups to this map hides what's outside the outline."],
  ["Locking", "A locked part can't move, but its vertices and midpoints can be edited."],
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
