# World globe embed

A lightweight 3D globe for embedding in an Obsidian Publish site (or any page) with an `<iframe>`. It's a stripped-down web port of the globe viewer from [Fantasy-World-Visualizer](https://github.com/Flanz1/Fantasy-World-Visualizer). It's fully static and hosted on GitHub Pages at `editor.garmeley.com`.

- **Viewer:** `https://editor.garmeley.com/v/<slot>/`
- **Admin page:** `https://editor.garmeley.com/admin/`
- **Landing page:** `https://editor.garmeley.com/`: one card per slot with a live globe, *Open*, *Copy embed code* and *Browse the atlas*
- **Atlas:** `https://editor.garmeley.com/v/<slot>/atlas/`: every map of a slot by folder, with a preview of each, a live view on request and its embed code

Old `https://flanz1.github.io/world-globe-embed/...` links still work: GitHub Pages redirects them to the same path on `editor.garmeley.com`.

![The atlas of a slot: the folder list on the left, the maps of the chosen folder as previews](docs/img/atlas.png)

Base maps and settings live in this repo. Anyone with write access can change which base map an embed shows, without writing code and without a local setup.

## Embedding in Obsidian Publish

Paste this into a note:

```html
<iframe src="https://editor.garmeley.com/v/inara/?grid=1&rotate=1"
        width="100%" height="480" style="border:0;border-radius:8px;background:transparent"
        loading="lazy" allow="fullscreen" title="Inara globe"></iframe>
```

Query parameters override the slot's defaults:

| Param | Values | Meaning |
|---|---|---|
| `view` | `globe` / `flat` | Open on the 3D globe or the flat map (the slot's default view otherwise) |
| `grid` | `0` / `1` | Grid overlay (15° lines, gold equator, red prime meridian) |
| `legend` | `0` / `1` | Grid legend (shown only while the grid is on) |
| `rotate` | `0` / `1` | Slow auto-spin on load |
| `controls` | `0` / `1` | The small buttons in the corner (globe/flat switch, grid, fullscreen) |
| `bg` | `transparent` or a hex colour like `%23101010` | Background (`#` must be written as `%23` in a URL) |
| `lat`, `lon` | degrees | Point facing the viewer at load |
| `zoom` | `0.47` to `2.2` | `1` is the default framing; larger is closer |
| `north`, `south` | `0` to `49` | Percent of the globe left unmapped at each pole (pole padding) |
| `pole` | hex colour like `%23e8dcc8` | Fill colour for the padded polar areas |
| `shift` | `-180` to `180` | Prime meridian: moves the base map east (+) or west (−) by this many degrees |
| `theme` | `auto` / `dark` / `light` | Colours of the buttons, legend and cards. `auto` (the default) follows the reader's light/dark setting, or the Obsidian theme itself with the publish.js snippet in [docs/obsidian-theme.md](docs/obsidian-theme.md) |
| `accent`, `panel`, `text` | hex colour like `%23c9a94e` | Override the UI's accent, panel and text colours |
| `inset` | `0` / `1` | The locator inset: a small globe in the top-right corner showing where the view is on the planet. On by default for map embeds (`region=`, `regions=`), off for plain slot embeds; `1` turns it on for any embed (it then shows once the view is zoomed in), `0` off. See [Locator inset](#locator-inset) |
| `routes` | `1` / `0` / kinds like `road,river` | Draw the slot's routes: all of them, none, or only those kinds (see [Routes](#routes)). `pins=<map>` also draws that map's routes, and a map embed shows its own and its layers' routes |
| `year` | a date: a year (`1250`, `-40`) or year-month-day (`1250-3-14`) | The date shown at load (the slot's timeline date otherwise); see [Dates, calendars and the timeline](#dates-calendars-and-the-timeline) |
| `timeline` | `0` / `1` | `0` hides the timeline scrubber (the date still applies); `1` shows it even when nothing shown is dated |

How it moves: on load the globe spins slowly from the slot's default view. As soon as someone drags, pinches or scrolls, the spin stops for the rest of that visit, and the globe then moves only while they move it, with no drift or momentum. Nothing is remembered between visits. With "reduce motion" turned on in the OS, the globe starts still.

> **Transparent background tip:** browsers only keep an iframe transparent when its colour scheme matches the page's. If you see a white or black box around the globe, set `bg` to your theme's background colour, e.g. `bg=%23202020`.

## Maps

> **Words.** In the admin page and in this guide a **map** is a named set of borders (its *parts*), pins and routes, drawn over a **base map**: the image of the world. Behind the scenes a map is a `region` file in `content/regions/` and a base map is a `map` file in `content/maps/`; URLs, JSON fields and permission ids keep those older names (`?region=`, `properties.region`, `maps`).

A map is an outline (a kingdom, a province, a battlefield) drawn over a slot's base map. An embed can show one map: it outlines and labels it, centres the globe or flat map on it and starts locked there, so the note it sits in scrolls normally.

### Showing several maps in one embed

- **Under a map (set in the editor).** In the editor's **Legend** tab, **Map groups** lists other maps of the slot (a religion map, culture, trade goods…) to draw over it. Each gets a toggle in the embed's legend with a name you choose and a switch for whether it starts shown (by default only the first one does). You also set the heading of the toggle list. The map itself is always shown; under **This map's own switch**, tick **Readers can switch this map off too** to give it a toggle as well (with a name of its own). The layers are cut to the map's outline, so only what lies inside it shows (untick **Clip groups to this map** to show them whole). `?under=0` leaves them out of one embed.
- **Any maps (URL).** `v/<slot>/?regions=a,b,c` stacks up to 12 maps of the slot, the last on top. Each is drawn on its own: maps never mark each other as contested. `?toggle=0` hides the toggles.

**The fill under layers.** In the editor's **Legend** tab, under **Map groups**, the slider **This map's fill while a layer is on** sets how strongly the map's own fill shows while one of its layers is switched on. The **Automatic** button next to it clears the setting: Automatic hides the map's own fill under a layer that has parts, keeps it under layers that only have pins or routes, and keeps it when the groups are not clipped to the map. The setting is saved as `layerFill` (see [How maps are stored](#how-maps-are-stored)).

### The Maps list

The Maps tab is a list of maps and folders beside a pane with the picked map's details. To act on several maps, tick their boxes: a box shows on a row when you hover over it (or with the keyboard, `Space`), and the selection bar then offers **Move to…**, **Recolour…**, **Combine…**, **Edit together** and **Delete…**. **Esc** leaves the ticks. Maps can be dragged into folders. These keys work on the Maps tab when the cursor isn't in a field or a dialog; `?` (or **Keyboard shortcuts…** in the ⋮ menu) shows them too:

| Key | Does |
|---|---|
| `/` | Search maps |
| `N` | New map (with several slots, opens the list of slots) |
| `↑` `↓` | Previous or next map or folder (in Grid view, the map above or below) |
| `→` `←` | Open a folder, or close it; `←` on a map goes up to its folder |
| `Home` `End` | First or last one |
| `Space` | Tick or untick the map or folder |
| `Enter` | Open the map in the editor |
| `Delete` | Delete the ticked maps, the map in focus or the picked map (it always asks first) |
| `Esc` | Leave the ticks, then close the details |
| `?` | Show the keys |

![The Maps list with two maps ticked: the selection bar at the bottom offers the actions for both](docs/img/admin-maps-selection.png)

### Drawing and editing a map

1. Open the admin page and sign in, then pick the **Maps** tab (the address ends in `#regions`, so a reload stays there).
2. Choose a slot in the toolbar's **Slot** menu and press **New map** (with several slots, `N` opens the list of slots), or press **Edit** on a map's row (or select the row and press `Enter`).
3. Draw on the flat map. A new map starts on the freehand tool (drag to draw, let go to close); press `P` for the polygon tool. The map wraps round left and right, so a map can cross the ±180° edge.
4. Give it a **Name** in the **Map** tab of the side panel. Its id (lowercase letters, digits and dashes; embeds use it) is made from the name when you first save, and it stays the same after that. Colours are set in the **Parts** tab: each part can have its own label: type it into that part's row (in its colour's folder) and the embed shows it on that part. Leave a row empty for no label. The globe preview (bottom left of the map) updates as you draw, and its **Centre on map** button turns it to face the map.
5. Press **Save**. Each save is one commit that changes only `content/regions/<id>.json`. If someone changed the same file on GitHub since you opened it, the editor refuses to overwrite it and offers to reload.

![The Maps tab: the list of maps and folders on the left, the picked map's details on the right](docs/img/admin-maps.png)

The editor fills the window. Its top bar has **Back to Maps**, the map's name (click it to rename), the **Saved** or **Unsaved changes** chip, **Undo**, **Redo**, **Preview** (the embed as readers will see it, with your unsaved changes), **Save** and the ⋮ menu (**Embed code…**, **History**, **Help**, **Discard changes**). The tools are a palette on the left, with **Select** first and then four groups: **Draw** (Polygon, Freehand, Fill, Part), **Reshape** (Cut, Split, Combine, Extend, Border), **Tidy** (Simplify, Smooth) and **Place** (Pin, Route, Comment). A tool that can't be used yet is dimmed, and choosing it says why. On phones and tablets the four group names are buttons above one row of tools. The side panel has the tabs **Map**, **Parts**, **Pins**, **Routes** and **Legend** (a bottom sheet on phones and tablets).

![The editor on a map with 16 parts: the tool palette on the left, the Parts tab open with part 1 selected](docs/img/editor.png)

On a phone the same editor shows the tool groups as buttons above one row of tools:

![The editor on a phone: four tool-group buttons above one row of tools](docs/img/editor-phone.png)

| Keys and mouse | Does |
|---|---|
| `V` / `P` / `F` | Select, polygon and freehand tools |
| `B` / `I` / `R` | Fill tool (click inside an area to trace it out to the coast and to other parts' borders), Pin tool, Route tool |
| `K` | Freehand: keep the line open, so the next stroke continues from its end |
| `C` / `E` | Combine the picked parts (then `Enter`), Extend the selected part |
| `L` | Lock or unlock the selected part |
| `]` / `[` | Bring the selected part forward / send it backward |
| Click (polygon) | Add a point; double-click, `Enter` or click the first point to close (a split line: double-click or `Enter`) |
| `Backspace` or right-click while drawing | Remove the last point |
| `Esc` | Cancel the outline being drawn, or clear the selection (vertices first, then the selected part) |
| Drag a vertex | Move it, with any vertices attached to it; it snaps to vertices and lines of other parts and maps |
| `Ctrl`+drag a vertex | Move just that vertex, without snapping (pulls it off a shared border) |
| Drag a midpoint | Insert a vertex there (on a shared border, on both sides) |
| `S` | Snapping on or off (the **Snap** button); hold `Ctrl` to place one point freely |
| `O` | Coast snapping on or off (the **Coast** button): points also snap to the base map's coastline |
| Click two points on one border (polygon) | Fill in that border's vertices in between; `Tab` takes the other way round |
| `Alt`+click, right-click on a vertex | Delete the vertex |
| Right-click inside a part | Delete the part (it asks first) |
| `Shift`+click, box drag | Select several vertices |
| `Delete` / `Backspace` | Delete the selected vertices |
| Click inside a part, its badge or its row in the Parts list | Select that part (yellow outline, filled badge); its actions appear at the bottom of the Parts tab |
| `Alt`+click inside | Where parts overlap: select the next part under the pointer (the status line says "Part 3 (1 of 2 here…)") |
| Drag inside a part | Move that part (with its holes); `Ctrl`+drag (`Cmd` on macOS) moves the whole map |
| Arrow keys | Nudge the selected vertices, else the selected part, else the whole map, 1 px; `Shift` for 10 px |
| `Ctrl+Z`, `Ctrl+Shift+Z` / `Ctrl+Y` | Undo and redo (at least 100 steps; a whole drag is one step) |
| Wheel / pinch, `+` / `−`, `0` | Zoom around the cursor, zoom in and out, or fit the map's parts in view |
| `Space`+drag, middle drag | Pan |
| `G` | Grid |
| `?` | This list, in the editor |

| Keys and mouse | Does |
|---|---|
| `V` / `P` / `F` | Select, polygon and freehand tools |
| Click (polygon) | Add a point; double-click, `Enter` or click the first point to close (a split line: double-click or `Enter`) |
| `Backspace` or right-click while drawing | Remove the last point |
| `Esc` | Cancel the outline being drawn, or clear the selection (vertices first, then the selected part) |
| Drag a vertex | Move it, with any vertices attached to it; it snaps to vertices and lines of other parts and maps |
| `Ctrl`+drag a vertex | Move just that vertex, without snapping (pulls it off a shared border) |
| Drag a midpoint | Insert a vertex there (on a shared border, on both sides) |
| `S` | Snapping on or off (the **Snap** button); hold `Ctrl` to place one point freely |
| `O` | Coast snapping on or off (the **Coast** button): points also snap to the base map's coastline |
| Click two points on one border (polygon) | Fill in that border's vertices in between; `Tab` takes the other way round |
| `Alt`+click, right-click | Delete a vertex |
| `Shift`+click, box drag | Select several vertices |
| `Delete` / `Backspace` | Delete the selected vertices |
| Click inside a part, its badge or its row in the Parts list | Select that part (yellow outline, filled badge); its actions appear at the bottom of the Parts tab |
| `Alt`+click inside | Where parts overlap: select the next part under the pointer (the status line says "Part 3 (1 of 2 here…)") |
| Drag inside a part | Move that part (with its holes); `Ctrl`+drag (`Cmd` on macOS) moves the whole map |
| Arrow keys | Nudge the selected vertices, else the selected part, else the whole map, 1 px; `Shift` for 10 px |
| `Ctrl+Z`, `Ctrl+Shift+Z` / `Ctrl+Y` | Undo and redo (at least 100 steps; a whole drag is one step) |
| Wheel / pinch | Zoom around the cursor |
| `Space`+drag, middle drag | Pan |
| `G` | Grid |
| `?` | This list, in the editor |

**Add part** (the **Part** tool in the palette) draws another separate piece (islands). **Cut** cuts away the shape you draw: wholly inside a part it makes a hole (a lake), across a part's edge it bites a piece off, and right across a part it splits it into separate parts. **Split** does the same with a line: draw it right across one or more parts, from outside to outside, and each part it crosses falls into separate parts (a line that only goes partway in is refused). Both work with the freehand or polygon tool (with the polygon tool, `Enter` or a double-click finishes a split line), and across the ±180° edge. The largest piece keeps the part's number and label; the other pieces are added at the end (the top layer) with the same colour. A part cut away completely is removed. Each cut or split is one undo step. **Simplify…** removes vertices with a live preview and before/after counts, **Smooth** rounds the corners (one pass per click). An edit that would make an outline cross itself is refused and the vertex snaps back. The limit is 5,000 vertices per map.

**Colours and parts.** A map can use several colours, for example one per province or per faction. In the editor's **Parts** tab, every colour is a folder holding the parts drawn in it; fold a folder away with its ▾ button (or **Collapse all** in the tab's toolbar). The first folder is the map's own colour, called "Default colour" until you rename it: it works like any other colour. **+ Colour** in the toolbar adds a folder; **+ Part** in a folder's header draws a new part straight into that colour. Selecting a part shows its colour menu, **Centre**, **Contested**, **Lock**, **Delete** and its **Label shown in embed** switch docked at the bottom of the tab; the colour menu moves it to another folder (with several parts picked, all of them). A row shows small icons when its part is locked, its label is hidden, or it is a contested area. Each part has a numbered badge on the map that matches its row; pointing at either one highlights the other. Click a row to select its part, `Shift`+ or `Ctrl`+click rows to pick several (this never selects text in the panel). The embed lists every colour that has a label as a small legend in the top-left corner (the renamed default colour first), under the legend title you set (default "Legend"); readers can fold it away by clicking its header. On a small embed (under 480 px wide or under 360 px tall) it starts folded into a chip showing the title and the number of rows; tapping the chip opens the legend as a panel over the map (scrolling inside itself only when it cannot fit in 70% of the height), and a tap outside, Escape or the chip closes it. Up to 96 added colours per map. Removing a colour sends its parts to the default colour; undo brings it back.

![An embed on a phone: the legend folded into a chip at the top left, opened as a panel](docs/img/embed-phone.png)

**Other maps while you edit.** Other maps on the same slot are hidden while you edit. The **Other maps** button (one of the view switches at the top right of the map; a **View** button on phones) opens a panel to switch them on: search by ID, label or creator, filter by category and creator, sort, then tick the ones you want, or use **Show listed**, **Hide listed** and **Hide all**. Only maps that are on are drawn and snapped to. The choice is remembered in this browser.

**Shared borders: snapping, tracing and attached vertices.** Snapping is on by default (**Snap** in the toolbar, or `S`; remembered per browser). While you draw or drag, a point near a vertex or line of another part, or of another map on the same slot, lands exactly on it (a ring marks a vertex, a diamond a line); hold `Ctrl` to place a point freely. With the polygon tool, click a point on an existing border and then a later point on the same border, and every vertex of that border in between is filled in (the preview shows it in cyan; `Tab` takes the other way round); clicking the first point to close follows the border back to it too. With the freehand tool, a stroke drawn along a border follows that border's own vertices. Vertices of this map's parts that sit on the same spot are attached (drawn as cyan diamonds): dragging, nudging or deleting one does the same to the others, and dragging the midpoint of a shared line inserts an attached vertex on both sides. `Ctrl`+drag moves just the one vertex.

**Snapping to the coast.** Base maps have their coastline traced when they're processed, and the editor shows it as a thin amber line while **Coast** is on (the button, or `O`; remembered per browser; only with **Snap** on). A point near the coast lands on it, but a vertex or line of a part or map in reach always wins, so shared borders stay shared. With the polygon tool, click two points on the coast and the coast between them is filled in (`Tab` takes the other way round), with as many points as the zoom shows; freehand along the coast follows it the same way. `Ctrl` places a point freely. What counts as coast: only the open sea's shore. Rivers, river deltas, marsh channels and lakes count as land, even where they're painted in the sea colour (water narrower than about 5 px of a 16384 px base map is cut off from the sea, and everything behind it is land). Big inland seas that open to the ocean, however narrow the mouth, count as sea (the Stormy Sea). Sea names written in white over the water, name boxes standing in the sea and inked pictures in the sea (ships, mermaids, sea monsters, whirlpools) are not taken for islands; drifting ice and snow are kept as land.

**National borders and province borders.** By default parts that touch (even sharing a line exactly, drawn with snapping or tracing) just touch: you see the colour fills and nothing else, and where parts overlap the upper layer covers the lower one. Tick **National borders** in the **Map** tab, under *Appearance* (`properties.nationalBorders: true`) and a line two parts share exactly between different legend colours is drawn as a **national** border: a fine dark line on a light casing; between parts of the same colour the line isn't drawn at all, so the two read as one province. The **Border** tool (*Province border*, in the Reshape group) draws a separate line inside the map, with the polygon or freehand tool (`Enter` or a double-click finishes it; it snaps to outlines and to other borders, and following an existing border works as for outlines): the embed shows it as a fine dotted dark line, only inside the map's parts (and not under a part drawn on top). It doesn't change the parts. Click a province border in the editor to select it: its points edit like an outline's (drag a point, drag a midpoint to add one, `Alt`+click a point to remove it, all with snapping), drawing from one of its ends continues it, and `Delete` removes the whole border. A province border belongs to the part it lies in: moving or nudging that part moves it too, and a point on the part's outline stays on the outline when its vertices move (the border isn't pinned to a map position). Cutting, splitting, combining or extending parts leaves it where it is (it only shows inside the parts), and deleting the part deletes the borders in it. Province borders are saved as `properties.provinceBorders` (open lines, at most 5,000 points in all). Other maps aren't marked (each map is drawn on its own; combine maps to get national borders between them).

**Contested land.** Where parts of different colours overlap, the overlap is **contested**: it's filled with diagonal stripes of equal width cycling through every colour there (two, three or more), and the parts' borders through it are dashed in each of those colours in turn. The embed legend gets a "Contested" row. Two parts of the same colour just overlap. **Contested (occupied) areas** show land one side holds inside another's: draw one with a colour's **+ Contested** button, or turn any part into one (and back) with its **Contested** button (`properties.partOccupied`). It's striped and dash-bordered the same way, but the borders of the parts under it stay solid, exactly as they were, so the original border still shows. Maps saved with the older contested zones (`properties.partContested`) load with those zones as occupied areas; the editor writes `partOccupied` instead at the next save.

**Part order.** Parts are numbered in order; **Forward** and **Back** in the **Layer order** bar at the top left of the map while a part (or some of its vertices) is selected, or `]` and `[`, move a part past the next part it overlaps; it takes that part's number and the others shift along, keeping their colours, labels and locks. Clicking where parts overlap picks the highest-numbered one first. The order doesn't change how overlaps are drawn.

**Locked parts.** Every part starts locked: new drawings, and every part of a map you open, so nothing gets moved by accident. To move a part, select it and press **Locked** at the bottom of the **Parts** tab (or press `L`), which unlocks it; press it again to lock it. A locked part can't be dragged, nudged with the arrow keys, or moved with the whole map (`Ctrl`+drag refuses while any part is locked), but you can still drag its vertices and midpoints to reshape it; dragging inside it draws a selection box instead. Its badge on the map gets a small padlock. Parts you leave unlocked when you save stay unlocked when you reopen the map; everything else opens locked. The lock only affects the editor; the embed ignores it.

**Overlaps.** The **Parts** tab's footer counts the overlaps between this map's parts live (an "overlaps" chip, shown only when there are any); click it for the list (for example "Part 1 and part 2: contested, striped in both colours", or "Part 3 occupies part of part 2"). Parts that only touch along a shared edge or at a vertex (snapped) don't count, nor does a part sitting in another's hole. Only a map's own parts are compared: each map is drawn on its own (a kingdom's borders, a religion's spread), so other maps on the same slot never cover or mark it, even where they overlap. They're still drawn as grey outlines in the editor to trace against and snap to. To have two maps share layers, combine them into one map.

A map has a **Name** (in the **Map** tab; the Maps list shows it, or the id when there is none) and an id, which embeds use. Maps saved before part labels existed show their old name once, in the middle of the map, until you open and save them: the editor then moves that name into part 1's label. **Duplicate** opens an unsaved copy with a new id. **Delete** asks you to type the map's id; embeds of a deleted map fall back to the plain globe with a small "Map not found" note.

Tick maps in the Maps list (see [The Maps list](#the-maps-list)); the selection bar then offers **Combine…** and **Edit together**, two ways of working on the maps you ticked. **Combine…** (the *Combine maps* dialog) makes one new map from them. With **Keep linked to the originals** ticked (the default) it is a *linked combined map* (`properties.linked`, the ids it links): the site build and the admin page rebuild it from those maps as they are now, so editing one of them changes it, and **Edit** on it opens its maps together (below), so editing it edits them; its file also keeps a snapshot from its last save, used only if none of its maps exist. Unticked, Combine makes a separate copy and leaves the originals alone. **Edit together** opens the maps themselves in one editor: every part keeps track of the map it belongs to (its **Map** menu, at the bottom of the Parts tab while it is selected, moves it to another one), new parts go to the map picked under **New parts go to** (a colour folder's **+ Part** uses that colour's map), and **Save** writes every map that changed back to its own file, in one commit. Each map keeps its own fill, description, legend title, label setting and province borders (those aren't shown while editing together); its own colour and legend colours are folders tagged with its id, and a part that ends up in another map's colour gets that colour added to its own map's legend. Overlaps are only worked out within each map, as in the embed. **Maps…** in the editor adds maps to the view or takes them out (a map's unsaved changes are kept while it stays; taking it out discards them). Only maps on one slot that you may edit can be edited together, at most 24 at once. Maps combined earlier are ordinary maps and don't change.

### Gaps and slivers between neighbouring maps

Maps you draw next to each other (kingdoms, provinces) should share their borders exactly. The **Health** tab (and `npm run health`, which also writes the weekly job summary) looks for where they don't:

- a **gap** is a small or thin strip of unclaimed land between maps, or a small pocket enclosed by them (up to about 0.1° across, or about 0.12 square degrees);
- a **sliver** is a thin or tiny overlap of two *different* maps. Parts of one map overlapping each other are not looked at, and neither is a map lying inside another or a big overlap you drew on purpose.

Only maps of the same slot and the same **top-level folder** are compared (a country map and a religion map overlap by design, so they never meet), and a linked combined map is left out, as it repeats its members' borders. The sea and big unclaimed land are never reported, nor is a strait or river with big open land at both ends. Spots thinner than about 0.02° (one base map pixel on a 16,384 px wide base map) are not found: they are also too small to see. A narrow inlet or bay between two maps' coasts can look like a gap and be listed; ignore it.

![The Health tab: the notices for slivers where two maps overlap, each with a Fix in editor button](docs/img/admin-health.png)

Each finding names its maps, its size (km² when the slot has a **World radius**, else a share of the base map) and **Fix in editor**, which opens the map centred and zoomed on the spot with a dashed marker and a small bar at the map's top left. **Snap to neighbour** in that bar moves the vertices near the spot onto the neighbouring map's border (up to a tolerance that follows how thick the spot is), adding the neighbour's vertices where the new edge should follow a curving border, as one undo step; save as usual, then **Check again** on the Health tab. A vertex that is too far from the border stays where it is (draw it over the border by hand), and the map's province border lines are not moved along with it. **Hide marker** clears the dashed marker. Gaps and slivers are notices: they never block saving and never fail the weekly check.

### How maps are stored

Each map is a GeoJSON Feature in `content/regions/<id>.json`, checked against `schema/region.schema.json` by `npm run validate` and in CI:

- Coordinates are `[longitude, latitude]` in the **base map image's** frame: longitude −180 at the image's left edge to 180 at its right edge, latitude 90 at the top to −90 at the bottom. Pole padding and the prime-meridian shift are applied when drawing, so changing a slot's padding or shift keeps maps on the same land.
- An edge between two points always takes the shorter way round, so `170 → -170` crosses the ±180° line (20°), never the long way (340°). A single ring may span at most 180° of longitude and can't go round a pole; split anything bigger into parts.
- Outer rings run counter-clockwise and holes clockwise, every ring is closed, nothing crosses itself, and coordinates have at most 4 decimals.
- `properties.legend` is an optional list of `{ "label", "color" }` entries (at most 96), and `properties.partLegend` gives one number per part (per polygon, in order): the index of the legend entry that part is drawn in, or `-1` for the map's own `color`. Leave both out for a single-colour map. `properties.legendTitle` is the legend's heading.
- `properties.partLabels` is an optional list with one text per part (`""` for none), shown on each part in the embed. `properties.name` is the map's name, optional: the Maps list shows it, or the id when it is left out. Maps saved before part labels existed also show it on the map until they are saved again.
- `properties.colorLabel` is the legend label of the map's own `color` (the "Default colour" folder); leave it out for none. The parts' order in the geometry is their layer order (later on top).
- `properties.partLocked` is an optional list with one `true`/`false` per part: `true` for a part locked in the editor, `false` for one left unlocked. It doesn't change the embed. Locked is the default, so leave it out when every part is locked (a missing list or entry means locked).
- `properties.provinceBorders` is an optional list of open lines (each at least 2 `[lon, lat]` positions, in the base map image's frame; at most 5,000 positions in all) drawn dotted inside the map's normal parts. Leave it out when there are none.
- `properties.from` and `properties.to` are optional dates: the date the map starts at, and the first date it no longer exists. `from` must be before `to`. A date is one number: a year (−1,000,000 to 1,000,000), alone or with the month as hundredths and the day as ten-thousandths (`412.0314` is day 14 of month 3 of the year 412, in the slot's calendar; `412` is the start of that year).
- `properties.eraOf` makes the map another map (its base) at a different date: the base must exist, be on the same slot and not have `eraOf` itself. Validation fails otherwise, except that a map whose base was deleted only warns and shows as a map of its own. Each map of the group is tied to its `from` and shows until the next one starts, so none of them needs a `to`.
- `properties.slot` must name an existing slot. `properties.map` records which base map it was drawn on; if the slot now shows a different base map, validation warns (it doesn't fail) and the admin card says "drawn on a different base map".

### Embedding a map

Press **Embed code…** on a map's card in the Maps list (or in the editor's **Map** tab) and paste the snippet into a note:

```html
<iframe src="https://editor.garmeley.com/v/inara/?region=old-kingdom"
        width="100%" height="480" style="border:0;border-radius:8px;background:transparent"
        loading="lazy" allow="fullscreen" title="Old Kingdom (Inara)"></iframe>
```

![A map embed with its legend: the outlined map on the globe, the colour legend at the top left](docs/img/embed.png)

Map embeds take these parameters on top of the ones above:

| Param | Values | Meaning |
|---|---|---|
| `region` | a map id | The map to show (it must belong to this slot) |
| `view` | `globe` / `flat` | 3D globe (default) or the flat map; the flat view never loads Three.js |
| `label` | `0` / `1` | Part labels (default: the map's own "Show part labels in embed" setting) |
| `dim` | `0` / `1` | Dim everything outside the map |
| `lock` | `0` / `1` | `1` (default) starts locked on the map; `0` starts unlocked |
| `key` | `0` / `1` | `0` hides the map's colour legend (shown by default when the map has one), Not the same as `legend`, which is the grid legend |
| `inset` | `0` / `1` | `0` hides the locator inset (shown by default on map embeds) |
| `lat`, `lon`, `zoom` | as above | Override the automatic framing (in the flat view: centre in map degrees and a zoom multiplier) |

`rotate` defaults to off for map embeds. `year` and `timeline` (above) also work here; a map made at several dates shows the one of that date.

**View lock:** a map embed starts locked on the map. While locked, dragging, scrolling and pinching over it do nothing to the view and go to the page instead, so the note scrolls as usual. Press the padlock (bottom right) to unlock and move freely; press it again to glide back (in under 300 ms, instantly with "reduce motion") to the map and lock. Nothing is remembered: every load, reload or back-navigation starts locked again. The padlock shows even with `controls=0`.

### Locator inset

A map embed starts zoomed in on the map, so a small **locator inset** (top-right corner) keeps the wider picture: a mini globe of the whole world, turned to face the map, with the map filled in its own colour (a dot when it is too small to outline) and a white outline of what the main view shows right now. It follows the view as it moves, in the globe and the flat view alike, and uses the map's own pole padding and prime meridian shift, so it agrees with the main view.

- **When it shows.** On every map embed (`region=` and `regions=`) unless `inset=0`; on a plain slot embed only with `inset=1`. It hides itself while the whole planet is already in view (a globe not cut off by the embed's edge, a flat map zoomed out all the way), and when the embed is under 320 × 240 px or the corner buttons leave no room for at least 48 px. It is 96 px in a roomy embed, 80 px in a medium one and 64 px (or what fits) in a narrow or short one.
- **It stays out of the way.** The legend, the ruler panel and the map labels make room for it. While the view is locked it ignores the pointer and touch, so the note scrolls through it. While the view is unlocked it is a button (*Back to <map>*, also by keyboard) that presses the padlock: the view locks again and glides back to the map.
- **No extra cost.** It is drawn on a 2D canvas from the 1024 px base map texture the embed has already downloaded (no extra request, no Three.js in the flat view), after the map is up. It repaints only when the view moves.
- **Looks.** Its panel, border and focus ring follow `theme`, `accent` and `panel`; the base map, map and outline colours are data and do not change with the theme.

### Dates, calendars and the timeline

Maps, pins and routes can carry the dates they exist, so one embed can show the world as it was at any point of its history: readers scroll through a timeline and the map follows.

**Dates.** A date is typed as a year (`412`, `-40`), a year and month (`412-3`) or a year, month and day (`412-3-14`). Months and days are positions in the world's own calendar (below), so any calendar works. In files a date is one number, which is all the code ever compares: the year, plus the month as hundredths and the day as ten-thousandths (`412.0314`); a bare year is the start of that year. Months and days count upwards in years before 0 too, so `-40-3-14` is stored as `-39.9686`: type dates as year-month-day and let the admin page write the number.

**Dating a map, pin or route.** In the map editor's side panel (Map tab), **Dates** has a **From** date (when it starts) and an **Until (not included)** date (the first date it no longer exists); the Pin and Route tools' forms have the same two fields. Leave either empty for no limit. Under the fields the editor says how the dates read in the slot's calendar, and offers the timeline's dates as you type. Anything undated always shows. The Maps tab shows a map's dates as a badge on its row and card.

**The timeline and calendar of a slot.** Dates only matter on a slot with a timeline: on the **Base maps** tab, open the slot's **Settings…** page and, under **Scale and travel**, open **Timeline** and turn it on. Everything about it is edited there and saved with **Save to slot**:

- **Dates of the timeline**: the dates readers scroll through. Add as many as you like, in any order; each has its date and, optionally, a name of its own, which embeds show instead of the written date ("The Sundering", "Third Age 12", "The Year of Falling Stars"). Change a date or name, or remove a row, at any time. **Embeds open at** picks the date an embed starts on (left empty: the timeline's last date).
- **Calendar**: the world's months, in order, each with a name and, optionally, its number of days (with it, a day past the month's end is refused). Any number of months, of any length; a festival day outside the months is a month of its own. **Use Earth's months** fills in the usual twelve; an empty list is a calendar of years only (months, if dates have them, show as numbers). **What follows a year** is a short text written after every year ("AR").
- **How dates are written**: one pattern each for a full date, a month and a year, where `{d}` is the day, `{month}` the month's name, `{m}` its number and `{y}` the year, and anything else is kept as typed: `{month} the {d}th, year {y} of the Third Age`. Left empty, dates read "14 Frostmoon 412 AR", "Frostmoon 412 AR" and "412 AR". The settings show a sample as you type.

A date's month is its position in the list, so inserting or removing a month in the middle moves the dates after it; rename months freely. Without a timeline, embeds ignore dates unless the address has `?year=`.

**Scrolling through the timeline.** An embed of a slot with a timeline shows a scrubber at the bottom centre, between the corner buttons and the left-hand panels, whenever something it shows has dates: a `?regions=` stack, a map's layers, a map made at several dates, pins or routes. It has one stop per date, evenly spaced however far apart they are: the timeline's own dates, plus every date where something shown appears, disappears or changes, so no state of the map is out of reach. It shows the date (its name, when the timeline gives it one, with the written date on hover), and readers move through the dates by dragging, with the ‹ › buttons, with the keyboard (arrow keys, Home/End) or with the mouse wheel over it. Moving it hides and shows maps, layers and pins at once, without reloading anything; with "reduce motion" on nothing animates. `?year=1250` or `?year=1250-3-14` opens the embed at that date; `?timeline=0` hides the scrubber but still shows only what exists then; `?timeline=1` shows it even when nothing shown is dated.

**The same map at different dates.** When a kingdom's borders change, don't redraw its one outline: make the map again at another date. Each map is tied to one date and shows from then until the next one starts. Open the map in the editor and press **Add this map at another date…** under Dates. Type any date, before, between or after the ones the map already has (only not one it already has), and the new map's id (`<id>-<date>` by default; it's permanent, like any map id), and press **Save**: a copy of the map, a new map with `eraOf` set to the first one (the *base*), is tied to that date. Nothing else changes, whichever date you pick, and deleting a map or changing its date later needs no other map touched either. Open the new map from the Maps tab, where it's listed indented under its base, and redraw it. Add more from any of them; they all point at the same base. An embed of the base or of any of the others (`?region=old-kingdom` or `?region=old-kingdom-1300`) shows the map of the date chosen, and the scrubber swaps between them (each map's file is fetched the first time it's needed, then kept). Each is an ordinary map otherwise: its own colours, labels, layers and facts. A base without a date is there from the beginning.

## Pins

A pin marks one place (a city, a ruin, a battle site, a port…) on a slot's base map. Embeds draw pins as small round markers on top of the base map and of any map's borders, on both the globe and the flat map. Hover or focus a marker for its name; click it for a card with its kind, a short description and, if it has one, an **Open note** button that opens the place's note (an `https://` address, normally in the Obsidian vault) in a new tab.

**Showing pins.** Every pin belongs to a **map**: one with borders, or one with no parts that only holds pins, such as “Holy sites” or “Battles”. A map embed shows the map's own pins with no `?pins=` at all, and so do the pins of the maps in its layer groups (a layer's legend switch hides them with its borders, and a group that starts off starts with its pins hidden); stacked maps (`?regions=a,b`) show each one's own pins. A slot embed shows no pins unless it asks: `?pins=1` for every pin of the slot, `?pins=holy-sites` for the pins of one map, or a comma list such as `?pins=holy-sites,battles,city` that mixes map ids (also written `region:holy-sites`) and pin kinds. `?pins=0` turns them all off and `?pins=1` on a map embed shows every pin of the slot. A map with no parts frames its pins, or its layers when it has some. A pin's card names the map it is on. In the admin page a map's **Embed code…** has a **Show all of the slot's pins** option. Kinds: `city`, `town`, `fortress`, `port`, `temple`, `ruin`, `battle`, `landmark`, `mountain`, `other`. Pins appear after the next deploy, like maps.

**Placing pins.** Pins are placed in the map editor (an old `#pins` link opens the Maps tab). Open the map the pins go on (or make a new one: give it a name and **Save**; a map of pins only needs no parts), turn on the **Pin** tool and click the map. Give the pin a name, a kind (decides the icon), an optional custom colour, a description (up to 300 characters) and an optional `https://` link, then **Save pin**. A pin always goes on the map that is open. Drag a pin to move it, then **Save pin**. Every save is one commit that changes only `content/pins/<id>.json`, not part of the map's **Save** or undo. The same permissions as maps apply: *Create maps* places pins and edits or deletes your own; *Edit others' maps* edits anyone's; *Delete others' maps* deletes anyone's. Everyone can look.

**Pins on a map (the map editor).** A map that was never saved has no id yet, so save it first. The side panel's **Pins** section lists the map's own pins (icon, name, kind; hidden when there are none): click one to open it, search by name or kind, or **Select** several to **Move to another map…** or **Delete…** them. **Legend names…** there sets what this map's pin legend calls its panel and each kind (saved on the map as `pinLegend` with the map's **Save**). The slot's other pins show dimmed under **Show other pins** and can still be clicked. A map's pins show on another map by putting it in one of that map's layer groups (**Layers**). In the Maps tab a map's card counts its parts and pins ("3 parts · 5 pins"). **Change id…** moves the map's pins to the new id and **Delete** deletes them, each in the same commit as the map; restoring the map from **Recently deleted** brings its pins back. If you can't delete one of its pins (someone else placed it), the map can't be deleted until that pin is moved.

**How pins are stored.** Each pin is a GeoJSON Point Feature in `content/pins/<id>.json`, checked against `schema/pin.schema.json` by `npm run validate` and in CI. Coordinates are `[longitude, latitude]` in the base map image's own frame, exactly like maps, so a pin stays on the same spot of the land when the slot's pole padding or prime meridian shift change. The build bundles each slot's pins into `pins/<slot>.json` (without who placed them), which embeds fetch only when `?pins=` is given. At most 2,000 pins per slot; links must be `https://`. `properties.from` and `properties.to` are optional years, as for maps.

## Routes

A route is a line on a slot's base map: a road, a trade route, a river, a sea lane, an army's march or a pilgrim path. Embeds draw routes above the maps' borders and below the pins, on the globe and on the flat map, each leg as a great circle (so long routes bend on the flat map the way they run on the globe) and redrawn sharp at every zoom. Each kind has its own look: roads solid, trade routes dashed, rivers blue and thicker, sea lanes dotted, army marches with arrowheads in the direction of the march, pilgrim paths dash-dot; a route can have its own colour instead. Hover a route (or Tab to it) for its name; click it (or press Enter) for a card with its kind, its length in km and miles (from the slot's world radius), how long it takes at the slot's travel speeds, a short description and an **Open note** button. A **Routes** panel in the legend switches kinds on and off.

**Showing routes.** Routes are off unless the embed asks: `?routes=1` draws every route of the slot, `?routes=road,river` only those kinds (`road`, `trade`, `river`, `sea`, `march`, `pilgrimage`, `other`), `?routes=0` none. Every route belongs to a **map**, like a pin: a map embed shows its own routes and those of its layer groups' maps (a layer's switch hides them with its borders), `?pins=trade` (or `region:trade`) shows that map's routes along with its pins, and `?pins=0` hides them. `?pins=1` alone doesn't draw routes. Embeds that don't ask for routes (or whose slot has none) never download the route file or the route code.

**Drawing routes.** Routes are drawn in the map editor: open the map the route goes on (a never-saved map has to be saved first), turn on the **Route** tool (next to **Pin**, key R) and click the map to add points; double-click or press Enter to finish, Backspace removes the last point, Esc cancels. Points clicked next to a pin land exactly on it (**Snap to pins**, on by default). Then drag a point to move it, drag the small dot halfway along a leg to add a point there, and Alt+click or right-click a point to delete it; **+ Section** draws another separate line into the same route (a road broken by a ferry). Give it a name, a kind, an optional colour, description (up to 300 characters), https link and years, then **Save route**: one commit that changes only `content/routes/<id>.json`, not part of the map's **Save**. A route always goes on the map that is open; click a route with the tool on to edit it, copy its **Embed code…** or **Delete route** (it goes to Recently deleted like maps and pins). Other maps' routes show dimmed under **Show other pins**. The side panel's **Routes** section lists the map's own routes: click one to open it, search by name or kind, or **Select** several to **Move to another map…** or **Delete…** them. Routes follow their map like pins: the Maps tab's card counts them ("3 parts · 5 pins · 2 routes"), and **Change id…**, **Delete** and restoring from **Recently deleted** take them along in the same commit. Permissions are the pins': *Create maps* draws routes and edits or deletes your own; *Edit others' maps* edits anyone's; *Delete others' maps* deletes anyone's.

**Dates.** A route can have **From** and **Until** years in its form, like pins and maps (see [Dates, calendars and the timeline](#dates-calendars-and-the-timeline)): in a slot with a timeline it shows only at those dates, and the timeline scrubber moves it in and out.

**How routes are stored.** Each route is a GeoJSON LineString (or MultiLineString, one line per section) Feature in `content/routes/<id>.json`, checked against `schema/route.schema.json` by `npm run validate`, in CI and by the admin API. Coordinates are `[longitude, latitude]` in the base map image's frame like pins and maps; a leg takes the short way round, so a route can cross the ±180° edge. At most 2,000 points per route and 500 routes per slot. The build bundles each slot's routes into `routes/<slot>.json` (without who drew them).

## How to change the base map (no coding needed)

### Option A: GitHub website

**1. Upload the image**

1. Open the repo on GitHub and go into the folder **`content/incoming`**.
2. Click **Add file → Upload files** and drag in your base map: an equirectangular PNG, JPEG or WebP. 2:1 (e.g. 4096×2048) looks best, but anything from square up to 4:1 is accepted. The globe stretches it to fit, and pole padding can fill in the rest (see below).
   - The file name becomes the base map's id: `Inara v2.png` becomes `inara-v2`.
   - Images 8192 px wide or more also get an extra-sharp 8192 px version, which zoomed-in embeds (especially map embeds) load after the 4096.
   - Images 16384 or 32768 px wide or more also get **close-up tiles** at that size: the base map cut into 2048 px squares, of which an embed at (or near) its closest zoom loads only the few under the view. Anything wider than 32768 is used for the 32768 tiles, so there's no point going bigger.
   - GitHub refuses files over 100 MB, and the web upload stops at 25 MB, so for a big base map use the admin page (below) or `npm run import-map` (see "Very large base maps").
   - Big images make the repo bigger. If you don't need the close-ups, downscale to 4096 or 8192 px first.
3. Leave **Commit directly to the `main` branch** selected and click **Commit changes**.
4. Open the **Actions** tab. A run called **Process maps** converts the image (usually 1 to 2 minutes). Once it's green, there's a new file `content/maps/inara-v2.json`.
   - If it's red, open the run to see why (for example a portrait image, or one wider than 4:1). Delete your file from `content/incoming`, fix the image and try again. **The site won't redeploy while a rejected image is still sitting in `content/incoming`.**

**2. Point the embed at it**

1. Open **`content/slots.json`** and click the pencil icon (**Edit this file**).
2. Find your slot and change its `"map"` value to the new id:
   ```json
   "inara": { "map": "inara-v2", "title": "Inara", ... }
   ```
3. Click **Commit changes…** and then **Commit changes**.
4. The **Deploy** run in the Actions tab publishes it. Allow up to about 10 minutes for GitHub Pages caching.

You don't need to wait for step 1 to finish before doing step 2. If the base map isn't processed yet, the deploy waits for it. If you mistype a base map id, the deploy fails with a message like `slot "inara" points at map "inara-v3", which doesn't exist. Did you mean "inara-v2"?` and the live site stays as it was. Fix the typo the same way.

**To add a new embed (slot)**, add another entry to `content/slots.json`. Slot names use lowercase letters, digits and dashes. Its address is `/v/<slot name>/`.

### Option B: admin page

Open `/admin/` on the site and **Sign in with GitHub** (see [Admin access](#admin-access)). The page opens on the **Maps** tab; the rail on the left (a bottom bar on phones) also has **Base maps**, **Health** and **Users**. Every tab has its own address (`#regions`, `#maps`, `#health`, `#users`), so a reload or a bookmark comes back to it and Back returns to the tab before. Depending on what you've been allowed to do, you can:

- see every base map (with thumbnails) and every slot;
- **switch a slot's base map** on the slot's settings page, with a live preview;
- **upload a base map**, optionally switching a slot to it in the same commit (up to 16384 px wide the image is re-encoded in your browser first, which also strips its metadata. Wider images go up as they are, with their metadata stripped, in 8 MB parts that process-maps joins again, and must be under 100 MB: save them as JPEG at quality 80–90. A 32768 px wide base map is usually 40–70 MB);
- **preview** any base map from its **Preview** button, on the page itself as a real, spinnable globe. A slot's settings page (**Settings…** on the **Base maps** tab) shows it live: you can adjust the north/south pole padding, pole colour and prime meridian, use **Fit padding to image** for base maps wider than 2:1, see whether the base map is stretched or squashed, and press **Save to slot**;
- copy each slot's embed code;
- follow the latest workflow runs, so you can see when your change is live: while saved changes wait for the deploy the save chip in the header says "3 waiting · ~4 min" (its tooltip: "3 changes waiting to go live · about 4 min"; click it for Activity, Deploys and Checks), and the things you saved carry a **Not live yet** badge (see [Not live yet](#not-live-yet));
- see which Obsidian notes embed a map or slot, before you delete or rename it (see [Which notes use what](#which-notes-use-what)).

Each action is a single commit made under your own GitHub account.

![A slot's settings page: the live preview on the left, the settings in groups on the right](docs/img/admin-slot.png)

### Slot settings (`content/slots.json`)

| Field | Default | |
|---|---|---|
| `map` | (required) | Base map id, the file name in `content/maps/` without `.json` |
| `title` | the base map's name | Page title, and the iframe title in copied embed codes |
| `view` | `"globe"` | `"flat"` opens the embed on the flat map. Set it with **Opens as** on the slot's settings page. Readers can still switch with the corner button. Embed codes don't carry it, so changing it updates embeds you've already pasted |
| `grid` | `false` | Grid overlay on load |
| `legend` | `false` | Grid legend |
| `rotate` | `true` | Auto-spin on load |
| `controls` | `true` | Show the globe/flat switch, grid and fullscreen buttons |
| `bg` | `"transparent"` | Or a hex colour like `"#202020"` |
| `lat`, `lon` | `15`, `0` | Point facing the viewer at load |
| `zoom` | `1` | Initial zoom |
| `north`, `south` | `0` | Pole padding: percent of the globe's height left unmapped at each pole, as in the desktop app |
| `pole` | `"#e8dcc8"` | Colour of the padded polar areas |
| `shift` | `0` | Prime meridian: degrees to move the base map east (+) or west (−) so its own prime meridian lines up with the grid's red line (the desktop app's "Horizontal Shift") |
| `timeline` | none | `{ "year": 412, "label": "AR", "months": [{ "name": "Thaw", "days": 30 }, …], "formats": { "day": "{d} {month} {y}" }, "dates": [{ "at": 0, "name": "The Founding" }, { "at": 412.0314 }] }` turns on dates and the timeline scrubber in this slot's embeds: `year` is the date embeds open at (the only part that is required), `label` up to 12 characters written after each year, `months` the calendar (up to 60, `days` optional), `formats` how a full date (`day`), a `month` and a `year` are written, and `dates` the timeline's dates (up to 200, none twice, `name` optional). Dates are numbers (see [Dates, calendars and the timeline](#dates-calendars-and-the-timeline)). `start` and `end`, from when this was a year slider, are still accepted and ignored. Set it under **Timeline** on the slot's settings page |

The schema is in `schema/slots.schema.json`. Editors like VS Code use it for autocomplete and error highlighting. To rename a base map, edit `"name"` in its `content/maps/<id>.json` (or use **Rename…** in the Base maps tab). Leave the other fields alone.

### Pole padding

As in the desktop app, padding leaves part of the globe unmapped at the north and/or south pole and fills it with a solid colour. This is useful when a base map doesn't reach the poles. A base map wider than 2:1 keeps its proportions when the padding adds up to `100 × (1 − 2 / ratio)` percent (e.g. 33% total for a 3:1 base map), and the admin page's **Fit padding to image** button works that out for you. A base map narrower than 2:1 (like 6000×3465) is squashed a little north–south to fit, the same as in the desktop app.

### Which notes use what

Deleting a map, or changing its id, silently breaks every Obsidian note that embeds it. The admin page shows who that would be:

- Map cards (Maps tab) and slots (Base maps tab) say **Used in 3 notes** (a map embedded with `?pins=<its id>` counts too); open the line to see the notes, each a link to the published note, and when the notes were last read.
- **Delete…** and **Change id…** for a map warn "These 3 notes will show a broken embed" and name the notes. It never blocks: you can still go ahead.
- **Health → Broken embeds** lists embeds in published notes that already point at a slot or map that no longer exists, with a link to the note.

The list comes from `usage.json` on the site. `scripts/embed-usage.ts` reads the published Obsidian site (`https://wiki.garmeley.com`, or `$EMBED_USAGE_SITE`: its file list, then each note as the site serves it, a few at a time with a generic User-Agent), finds every `<iframe>` or link to `editor.garmeley.com/v/…` (or the old `flanz1.github.io/world-globe-embed/v/…`) and writes what it found: per note its path, title, address and embeds (slot, `region`, `regions`, pins, routes, view, and any other parameter as written). It runs in the Deploy workflow, after the build: an ordinary deploy keeps a `usage.json` younger than 12 hours (reading about 1,250 notes takes about 3 minutes), and Deploy also runs once a day on a schedule with no code change, which re-reads the notes and publishes the site as it is (no e2e suites run, nothing is committed). It only reads: if Obsidian Publish can't be reached it logs a warning and the previous live `usage.json` stays (or there is none, and the page simply shows no usage and says so in the Health tab). `usage.json` is a public file, with only what the published notes already show. Notes are read as published: a note you haven't published yet, or an embed added since the last read (at most a day), doesn't show.

### Not live yet

Saving in the admin page commits to `main`, and the embeds only change once the deploy that follows has published the site. Until then the things you saved show a **Not live yet** badge (map cards and rows, pin rows and markers, slot rows), and the save chip in the header says how many saved changes are waiting and about how long it takes (from the last few successful deploys, counting a deploy queued behind a running one). Every deploy writes its commit to `version.txt` on the live site; a save is live once that commit is the save or a later one. While something waits the page re-reads `version.txt` every 20 to 60 seconds (not while the tab is hidden) and the badges disappear as the site catches up. On a test branch nothing is flagged, since changes there never go live from the page.

### Who changed what

The history is the activity log:

```fish
git log --stat -- content/
```

On GitHub, open `content/` (or `content/slots.json`) and click **History**.

## One-time setup (repo owner)

1. **Enable Pages:** go to **Settings → Pages → Build and deployment → Source** and pick **GitHub Actions**. On a free account the repo has to be public for Pages.
2. **Allow the workflows to commit:** go to **Settings → Actions → General → Workflow permissions**. The default read-only setting is fine, because each workflow asks for the permissions it needs. If your account forces something stricter, choose **Read and write permissions**.
3. **First deploy:** push to `main`, or run **Actions → Deploy → Run workflow**.
4. **Add collaborators:** go to **Settings → Collaborators → Add people**. On a personal account, collaborators get write access to the whole repo, which is why the embed lives in its own repo and not in the app's.
5. **Custom domain (optional):** go to **Settings → Pages → Custom domain**. The build only uses relative URLs, so nothing in the code needs to change.

### Admin access

People sign in with their GitHub account; there are no tokens to create. Each person gets permissions in the admin page's **Users** tab: **Base maps & slots** (only for people you tick it for), **Create maps** (and change their own), **Edit others' maps**, **Delete others' maps** and **Manage users**. Every map records who created it, and the Maps tab can filter and sort by creator.

The rules are enforced by the admin API (`worker/`, a Cloudflare Worker), which is the only thing that writes to the repository, as the site's GitHub App. The page keeps only the API's 12-hour session, in `sessionStorage`, refuses to run inside a frame, and ships a strict Content-Security-Policy. Setup, the permission rules and how to add people: [docs/admin-access.md](docs/admin-access.md).

## Local development

Requires Node 22+. On Fedora: `sudo dnf install nodejs`. All commands are for the fish shell.

```fish
git clone https://github.com/Flanz1/world-globe-embed.git
cd world-globe-embed
npm ci

npm run dev                  # http://localhost:5173/v/inara/ and /admin/
npm run check                # typecheck + lint + tests
npm run validate             # check content/slots.json and content/maps
npm run build                # production build into dist/
npm run preview              # serve dist/ at http://localhost:4173/v/inara/

# Process images sitting in content/incoming/ locally (CI normally does this)
npm run process-maps

# Regenerate the procedural sample map
npm run sample

# Retake the screenshots in docs/img/ (headless Chromium against a throwaway copy of the site; a few minutes)
node --import tsx scripts/readme-shots.mjs

# Build as the workflow does, with an explicit base path
env BASE_PATH=./ npm run build

# Cold-load timings in headless Chromium, with the embed in a cross-origin iframe
# (needs Playwright + Chromium installed globally)
npm run build; and npm run measure

# The admin page's repo comes from GITHUB_REPOSITORY (set automatically in Actions)
set -x GITHUB_REPOSITORY Flanz1/world-globe-embed
npm run build
set -e GITHUB_REPOSITORY

# Find the embeds of this site in the published Obsidian notes (what the admin page's "Used in N notes" shows); reads only
env EMBED_USAGE_SITE=https://wiki.garmeley.com npx tsx scripts/embed-usage.ts --out dist/usage.json

# Point the admin page at an admin API (worker/). The branch it writes to is the API's BRANCH setting;
# the save chip in the page's header shows a "Branch …" tag when that isn't the default branch.
env VITE_ADMIN_API=https://admin-api.garmeley.com npm run build

# Timings for a region embed (globe, then flat)
env SLUG=inara QUERY='region=old-kingdom' npm run measure
env SLUG=inara QUERY='region=old-kingdom&view=flat' npm run measure

# Browser checks for regions: builds a throwaway copy with test content (removed again when the suite exits) and
# drives the embeds and the admin editor in headless Chromium against a fake GitHub API (nothing is pushed).
# Screenshots and report.json go to .e2e/<suite>/. `npm run e2e` runs every suite, `npm run e2e -- <name> …` just those named.
npm run e2e -- regions
npm run e2e -- layers     # layered parts and colour folders (embeds and editor), moving parts; .e2e/layers/
npm run e2e -- cut        # Cut and Split in the region editor (holes, splits, zones, antimeridian); .e2e/cut/
npm run e2e -- locks      # locked parts in the region editor: no moving, vertices and midpoints still edit; .e2e/locks/
npm run e2e -- snap       # snapping, border tracing, attached vertices, national/provincial borders; .e2e/snap/
npm run e2e -- coast      # coast snapping and tracing on a test island (river, lake, sea lettering); .e2e/coast/
npm run coast             # (re)trace the coastline of base maps already processed: npm run coast -- <map-id> [--mask mask.png]
npm run e2e -- tiers      # which texture sizes load, and in what order (1024 → 4096 → 8192 when zoomed in)
npm run e2e -- tiles      # close-up tiles at max zoom (synthetic 32768 map; env TILES_MAP=your.jpg for your own)
npm run e2e -- upload     # a big admin upload in 8 MB parts, with the progress bar (env UPLOAD_FILE=your.jpg for your own)
npm run e2e -- view       # a slot's default view (globe or flat) in the embed and the admin preview
npm run e2e -- ruler      # the real-size ruler in the embed, and the world size in the admin preview
npm run e2e -- inset      # the locator inset of region embeds: params, globe and flat, corners, theme; .e2e/inset/
```

### Layout

```
content/
  slots.json            which base map each embed shows, plus per-slot defaults
  maps/<map-id>.json    base map metadata (written by process-maps)
  regions/<id>.json     maps (GeoJSON Features: borders, if any; written by the admin editor; the admin page calls these "maps")
  pins/<id>.json        map pins (one GeoJSON Point per file, each on a map; placed with the map editor's Pin tool)
  routes/<id>.json      routes (one GeoJSON LineString or MultiLineString per file, each on a map; drawn with the map editor's Route tool)
  categories.json       map folders (admin only)
  access.json           who may use the admin page and what they may do
  incoming/             drop new images here
public/maps/<map-id>/   processed WebPs: <hash>-1024.webp, -2048, -4096, -8192, tiles <hash>-16384-<col>-<row>.webp, -32768-…, and the coast file (written by process-maps)
schema/                 JSON schemas for every content file
src/viewer/             the embed: boot.ts (tiny inline script), globe.ts (Three.js, loaded with import()), flat.ts (2D, no Three.js), pins, routes, ruler
src/shared/             code used by the viewer, admin page, Worker and build: geometry, region painting, access rules, page template
src/admin/              the admin page (admin/index.html is the page); editor/ is the map editor
worker/                 the admin API (Cloudflare Worker): sign-in, permission checks, the only writer to the repo
scripts/                processing, validation, page generation, sample, measurement; scripts/e2e/ are the browser suites
tests/                  unit tests (vitest)
docs/                   see below
.github/workflows/      ci.yml (PR checks), e2e.yml, deploy.yml, process-maps.yml, admin-api.yml
```

### More documentation

- [docs/architecture.md](docs/architecture.md): how the viewer, admin page, Admin API and build fit together, and how data flows.
- [docs/content-model.md](docs/content-model.md): every content file and how slots, base maps, maps, pins, routes, categories and access relate.
- [docs/worker-api.md](docs/worker-api.md): the Admin API's routes, rules, bindings and limits.
- [docs/modules.md](docs/modules.md): one line per source file.
- [docs/admin-access.md](docs/admin-access.md): setting up and using contributor roles.
- [docs/parallel-work.md](docs/parallel-work.md): working on several branches at once, adding e2e suites.
- [docs/design-guide.md](docs/design-guide.md): the admin page's design rules.

### How a page loads

1. `v/<slot>/index.html` is generated at build time. Its CSS, the slot config and a blurred LQIP of the base map (about 1 KB) are inlined, so the first paint shows a globe-shaped poster with no extra request.
2. After first paint, the inline boot script creates the WebGL context and `import()`s the viewer (Three.js and the globe code). The 1024px texture is already downloading thanks to `<link rel="preload">`. For a map embed, `regions/<id>.json` is fetched at the same time, and the first frame is already centred on the map (its centre and zoom are inlined in the page).
3. The globe crossfades in over the poster with the 1024px texture. It then loads the 2048px texture, or 4096px on large, high-DPI desktop screens or when zoomed in, and crossfades to it.
   - Zoomed in further (a small map embed, or zooming in by hand), it loads in two stages: the 4096px texture first, then the 8192px one, if the base map has it. The flat view (`view=flat`) does the same.
   - At (or near) the closest zoom, it then loads the close-up tiles under the view, if the base map has them: the 16384 tiles first, then the 32768 ones on big or high-DPI screens. Only the few tiles on screen load (2048 px each, usually 50–300 KB), at most 16 are kept, and panning loads the next ones.
   - 8192 and the tiles are desktop only. Phones, devices that report under 4 GB of memory (Brave's randomized value is ignored), and GPUs whose largest texture is under 8192 stay at 4096. If the GPU runs out of memory, the embed keeps what it has.
   - Once the base map is up and the browser is idle, a map embed draws its [locator inset](#locator-inset) from the 1024px texture already downloaded (no extra request).
4. It renders only while something moves, and pauses completely when it's scrolled out of view or the tab is hidden.
5. Without WebGL, it shows the flat 2048px base map.

## Very large base maps

Originals over 100 MB (for example a 49152 px PNG) are too big for the admin page. Process them on your own computer instead; only the small outputs get committed, and the original stays where it is:

```fish
cd world-globe-embed
npm ci
npm run import-map -- ~/Maps/world_map.png my-map   # path, then the map id (optional)
git add content/maps/my-map.json public/maps/my-map
git commit -m "Add map my-map"
git push
```

It needs several GB of free memory for a 30000+ px image and takes a few minutes. On Windows the same commands work in PowerShell.

## GitHub Pages limits and pruning old base maps

- The published site can be up to **1 GB**, a single file up to **100 MB**, and there's a soft cap of **100 GB/month** of bandwidth. A 4096×2048 base map is usually 0.3 to 3 MB for all three sizes, so hundreds of base maps fit. An 8192×4096 upload adds an 8192 texture, typically 2 to 4 times the size of its 4096 one (so a few MB), which only zoomed-in desktop viewers download. Close-up tiles add about 6 MB (16384) and 23 MB (32768) per detailed base map on the site, but a viewer only downloads the few under the view.
- The **repo** should stay under about 1 GB too. Every upload stays in git history, which is why the admin page downscales before uploading.

**To remove a base map you no longer use:** make sure no slot uses it (`npm run validate` or the deploy will tell you), then delete both `content/maps/<id>.json` and the folder `public/maps/<id>/`. On GitHub, open the file or folder, click **⋯ → Delete**, and commit. The next deploy drops it from the site.

Deleting files doesn't shrink git history. If the repo itself ever gets too big, the history can be rewritten with `git filter-repo`, but that's a last resort, and every collaborator has to re-clone afterwards.

## License

MIT. The globe and grid code is ported from Fantasy-World-Visualizer (MIT).
