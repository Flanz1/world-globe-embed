# 9. Map editor internals

**How to read it.** This is the editor after all nine G1 steps (#303–#307, #311, #349–#351), the `model.ts`,
`snap.ts` and `route-tool.ts` splits (#352, #353, #354), and the last state objects and the functions they freed
(#361–#367). One function, `openEditor` in
[`src/admin/editor/editor.ts`](../../src/admin/editor/editor.ts), builds the dialog and its DOM, keeps the shared state
in a few named state objects, and creates the modules that work on that state where their code used to be. The boxes
inside it are what it still does itself; the boxes on the left are modules it creates or calls. Arrows into the state
box are writes; arrows out are reads. The preview on the right is a separate page (the real embed) in an iframe, driven
by `postMessage`.

```mermaid
flowchart LR
  subgraph shell["Admin shell"]
    regions["Maps tab: regions-open.ts,<br/>regions-actions.ts → openEditor(options),<br/>fetched on first open (regions-open.ts openIn)"]
    route["editor-route.ts<br/>#regions/{id}/edit"]
  end

  subgraph ed["openEditor (editor.ts, ~1,940 lines)"]
    direction TB
    state[("State objects: hist (History, model.ts),<br/>doc (doc-state), cam (view-state),<br/>tsel (tool-state), gest (gesture-state),<br/>prefs (snap-prefs), baseMap (base-map-state),<br/>simp (tidy-tools), panel (panel-state)")]
    dom["Dialog DOM: toolbar, side panel,<br/>legend, dates, field handlers"]
    hub["Edit hub: changed, typed, chipSoon;<br/>parts, selection and message helpers,<br/>Combine and Extend, coast and grid switches"]
    dom --> state
    hub --> state
  end

  subgraph steps1["Split out in G1 steps 1–6"]
    shortcuts["shortcuts.ts<br/>key lists + ? dialog"]
    prev["preview-sync.ts (globeSync)<br/>coalesced per frame"]
    lists["lists-panel.ts<br/>Pins / Routes tab lists"]
    combine["combine-tool.ts<br/>Combine parts mode"]
    hook["test-hook.ts<br/>dlg.wgeEditor for scripts/e2e"]
    groups["groups-panel.ts (3 groups-panel-*.ts parts)<br/>groups + legend, parts list, dock"]
  end

  subgraph steps7["Split out in G1 steps 7–9"]
    render["render.ts (6 render-*.ts parts)<br/>frame loop, canvas painting"]
    input["pointer.ts (4 pointer-*.ts parts) + keys.ts<br/>pointer, wheel, menu, keyboard"]
    drawtools["draw-tools.ts + hit-test.ts<br/>tools, drawing, what is under the pointer"]
    save["save.ts + live-save.ts<br/>Save, propose, new era, live save, conflict"]
  end

  subgraph after["Split out after G1 (#361–#367)"]
    basemap["base-map.ts<br/>map image tiers, close-up tiles"]
    gprev["globe-preview.ts<br/>what the preview shows"]
    partacts["part-actions.ts<br/>colour, layer, owner, lock, label"]
    snaptg["snap-targets.ts<br/>snap rings, nearest snap, glue"]
    editmod["edits.ts + tidy-tools.ts<br/>delete, nudge, undo/redo; Simplify, Smooth"]
  end

  subgraph mods["Other modules (src/admin/editor/)"]
    pure["Pure: model.ts (10 model-*.ts parts),<br/>snap.ts (6 snap-*.ts parts),<br/>fill.ts, merge.ts, coast.ts, sheet-math.ts"]
    factories["Factories: pin-tool.ts, comments.ts, pins-layer.ts,<br/>route-tool.ts (route-state, -layer, -pointer,<br/>-form, -save, -embed, -geometry)"]
    ui["UI parts: sheet, palette, topbar,<br/>tool-groups, era, spot-ui, hint,<br/>map-controls, overlay-filter, icons"]
    persist["draft.ts (IndexedDB),<br/>presence.ts, live.ts"]
  end

  frame["Preview iframe<br/>/preview page (src/viewer)"]
  api["Admin API<br/>(diagram 7)"]

  regions --> ed
  route --> ed
  input -- "setTool, startDraw, hit tests" --> drawtools
  input --> state
  drawtools --> state
  state --> render
  drawtools --> pure
  hub --> pure
  partacts -- "undo steps" --> state
  editmod -- "undo steps" --> state
  editmod --> pure
  snaptg --> pure
  input -- "snapAt, traceTo" --> snaptg
  basemap --> state
  state -- "getters" --> gprev
  gprev -- "regionNow, pinShow" --> prev
  ed -- "panBy, toolHome" --> factories
  ed --> ui
  state -- "getters" --> lists
  combine -- "setSelPart, setPicked" --> state
  state -- "getters" --> hook
  dom -- "its controls" --> groups
  groups -- "undo steps, setters" --> state
  partacts -- "entryName" --> groups
  dom -- "dock buttons" --> partacts
  input -- "L, layer keys" --> partacts
  input -- "?" --> shortcuts
  combine --> pure
  state --> persist
  state --> save
  prev -- "wge-region, wge-pins" --> frame
  frame -- "wge-pins-wanted" --> prev
  save -- "GithubClient.commit" --> api
  persist -- "presence WebSocket" --> api
```

## Where things are in `editor.ts` now

| Concern | Approx. lines | Notes |
|---|---|---|
| Options type `EditorOptions` | 112 | `gh`, `maps`, `slots`, `neighbourMeta`, `takenIds`, `afterCommit`, `live`, `suggest`, `spot`, `openComments` |
| Setup: `hist = new History(...)`, `doc`, pins layer, other maps | 181–322 | [`model.ts`](../../src/admin/editor/model.ts), [`doc-state.ts`](../../src/admin/editor/doc-state.ts) |
| Crash recovery | 323–391 | [`draft.ts`](../../src/admin/editor/draft.ts) |
| Dialog DOM, legend sections, dates and era, owner, dock; `panel` | 392–696 | era dialog in [`era.ts`](../../src/admin/editor/era.ts); [`panel-state.ts`](../../src/admin/editor/panel-state.ts) |
| Combine tool and lists panel created | 697–818 | [`combine-tool.ts`](../../src/admin/editor/combine-tool.ts), [`lists-panel.ts`](../../src/admin/editor/lists-panel.ts) |
| Pin, comment and route tools; Pins and Routes sections; palette, top bar, dialog assembled | 819–1105 | [`pin-tool.ts`](../../src/admin/editor/pin-tool.ts), [`comments.ts`](../../src/admin/editor/comments.ts), [`route-tool.ts`](../../src/admin/editor/route-tool.ts), [`palette.ts`](../../src/admin/editor/palette.ts) |
| View (`cam`) | 1106–1155 | [`view-state.ts`](../../src/admin/editor/view-state.ts) |
| Base map created (`baseMap`) | 1156–1167 | [`base-map.ts`](../../src/admin/editor/base-map.ts), [`base-map-state.ts`](../../src/admin/editor/base-map-state.ts) |
| Tool, gesture, snap and Simplify state (`tsel`, `gest`, `prefs`, `simp`); parts, selection and status-line helpers | 1168–1253 | [`tool-state.ts`](../../src/admin/editor/tool-state.ts), [`gesture-state.ts`](../../src/admin/editor/gesture-state.ts), [`snap-prefs.ts`](../../src/admin/editor/snap-prefs.ts) |
| Rendering created | 1254–1317 | [`render.ts`](../../src/admin/editor/render.ts); painter from [`src/shared/raster.ts`](../../src/shared/raster.ts) |
| Globe preview created (`globeSync`) | 1318–1320 | [`globe-preview.ts`](../../src/admin/editor/globe-preview.ts), [`preview-sync.ts`](../../src/admin/editor/preview-sync.ts); message types in [`src/viewer/contract.ts`](../../src/viewer/contract.ts) |
| Side panel ↔ state: field handlers, groups panel created | 1321–1431 | [`groups-panel.ts`](../../src/admin/editor/groups-panel.ts) |
| Part actions created; the edit hub (`typed`, `chipSoon`, `changed`) | 1432–1492 | [`part-actions.ts`](../../src/admin/editor/part-actions.ts) |
| Drawing tools created; Combine and Extend | 1493–1552 | [`draw-tools.ts`](../../src/admin/editor/draw-tools.ts), [`merge.ts`](../../src/admin/editor/merge.ts) |
| Hit tests and snap targets created | 1553–1566 | [`hit-test.ts`](../../src/admin/editor/hit-test.ts), [`snap-targets.ts`](../../src/admin/editor/snap-targets.ts) (finding and tracing in [`snap.ts`](../../src/admin/editor/snap.ts)) |
| Edits and Tidy tools created; coast and grid switches, the line base and drag snaps the pointer uses | 1567–1612 | [`edits.ts`](../../src/admin/editor/edits.ts), [`tidy-tools.ts`](../../src/admin/editor/tidy-tools.ts) |
| Pointer input and keyboard attached; `?` help, embed, preview, history, discard | 1613–1756 | [`pointer.ts`](../../src/admin/editor/pointer.ts), [`keys.ts`](../../src/admin/editor/keys.ts), [`shortcuts.ts`](../../src/admin/editor/shortcuts.ts) |
| Save and live save created | 1757–1824 | [`save.ts`](../../src/admin/editor/save.ts), [`live-save.ts`](../../src/admin/editor/live-save.ts), [`live.ts`](../../src/admin/editor/live.ts) |
| Presence, close, test hook | 1825–1943 | [`presence.ts`](../../src/admin/editor/presence.ts); [`test-hook.ts`](../../src/admin/editor/test-hook.ts) builds `dlg.wgeEditor` |

## How a concern is pulled out (the pattern to copy)

[`pin-tool.ts`](../../src/admin/editor/pin-tool.ts) and [`route-tool.ts`](../../src/admin/editor/route-tool.ts) are
factories: `createPinTool(o)` / `createRouteTool(o)` take an options object of constants (`slot`, `mapId`, `canvas`),
**getters** over the editor's state (`view.get`, `size()`, `offsets()`, `home()`), coordinate transforms (`local`,
`lonLat`, `toScreen`) and **effect callbacks** (`refuse` → the message line, `onSaved`, `onToggle`, `changed`,
`beforeOn`). They return a small handle (`button`, `active`, `toggle`, `okToLeave`, `escape`, `reposition`, …). The
tool keeps its own state private and never writes the editor's variables; the editor changes its own state inside the
callbacks it passes. Wiring the tools share is written once in the editor: `panBy` is `view.pan` for the Pin, Comment
and Route tools, and `toolHome` is `home()` for the pin and route tools.

The six modules split out in G1 steps 1–6 follow the same pattern: [`preview-sync.ts`](../../src/admin/editor/preview-sync.ts),
[`lists-panel.ts`](../../src/admin/editor/lists-panel.ts), [`combine-tool.ts`](../../src/admin/editor/combine-tool.ts) and
[`groups-panel.ts`](../../src/admin/editor/groups-panel.ts) are factories. The last two change the map: they apply undo
steps to the shared `History` and set the editor's variables only through the setters they are given (`setSelPart` and
`setPicked` for Combine; `setPicked`, `setHoverPart` and the three `setNewPart…` for the groups panel). The groups
panel's controls are built by the editor, in its DOM order, and passed in. It builds its three sections from
`groups-panel-layers.ts`, `groups-panel-colours.ts` and `groups-panel-dock.ts` (#371), in the order they ran as one
function.

Steps 7–9 first turned the editor's `let`s into **state objects**, one per group of the plan in [review.md](review.md)
(finding G1): `doc`, `cam`, `tsel`, `gest` and `prefs`, each made by a `create…()` in its own module. A module that
needs the state is handed the object and reads and writes its fields (`tsel.tool`, `gest.drag`), so nothing has to be
passed back. `render.ts`, `save.ts`, `live-save.ts`, `hit-test.ts`, `draw-tools.ts`, `pointer.ts` and `keys.ts` are then
factories of the same kind (`createRender(host)`, `attachPointer(host)`, …): the host lists what the moved code reads.
A function the editor declares later is passed as a wrapper (`(t) => setTool(t)`). Each factory is created where its
code was, so listeners register in the same order and nothing runs before what it reads exists.

#361–#363 made state objects of the last `let` groups: `baseMap` (the map image and tiles, [`base-map-state.ts`](../../src/admin/editor/base-map-state.ts)),
`simp` (the Simplify preview, [`tidy-tools.ts`](../../src/admin/editor/tidy-tools.ts)) and `panel` (timers and counters,
[`panel-state.ts`](../../src/admin/editor/panel-state.ts)), so `openEditor` keeps no `let` of its own. The functions
that only those `let`s had kept in the closure then moved out the same way: the base map, the Tidy tools, the snap
targets, the part actions, the edits and the globe preview (#361–#367). `editor.ts` went from 2,449 to 1,943 lines.

**Where the split stops.** What is left has no clean seam: the dialog's DOM (about 500 lines, built once in the order
the page shows it); creating the parts and passing each its host; and the edit hub, `changed`, `typed` and `chipSoon`,
with the small parts, selection and status-line helpers (`parts`, `setParts`, `selectPart`, `setMsg`, …). About 40
places call the hub, many of them hosts created before it, so moving it would turn every one of those into a wrapper
without making anything easier to read. The coast and grid switches, the line base and the drag snaps stay next to
the pointer and render hosts that use them.

The Route tool is split the same way inside its own closure: [`route-state.ts`](../../src/admin/editor/route-state.ts)
is its state object, and its drawing, pointer, form, save and embed sections are factories that `createRouteTool`
creates in order. [`render.ts`](../../src/admin/editor/render.ts) is split the same way: its overlaps, underlays,
badges, handles, background grid and coast, and status line are `render-*.ts` factories that `createRender` creates
where their code was, handed the canvas context as `g` (the cached background layer is painted with its own context,
passed to the grid and coast as an argument). [`pointer.ts`](../../src/admin/editor/pointer.ts) attaches its press, move,
release and right-click menu listeners from `pointer-*.ts` parts, in the order they always registered. [`model.ts`](../../src/admin/editor/model.ts) and [`snap.ts`](../../src/admin/editor/snap.ts) are
pure, so they split along their section banners into `model-*.ts` and `snap-*.ts` files; each keeps its path as a hub
that re-exports exactly what it exported before, and the parts import one another, never the hub.
