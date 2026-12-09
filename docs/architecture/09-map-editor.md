# 9. Map editor internals

**How to read it.** This is the editor after all nine G1 steps (#303–#307, #311, #349–#351) and the `model.ts`,
`snap.ts` and `route-tool.ts` splits (#352, #353, #354). One function, `openEditor` in
[`src/admin/editor/editor.ts`](../../src/admin/editor/editor.ts), builds the dialog and its DOM, keeps the shared state
in a few named state objects, and creates the modules that work on that state where their code used to be. The boxes
inside it are what it still does itself; the boxes on the left are modules it creates or calls. Arrows into the state
box are writes; arrows out are reads. The preview on the right is a separate page (the real embed) in an iframe, driven
by `postMessage`.

```mermaid
flowchart LR
  subgraph shell["Admin shell"]
    regions["Maps tab: regions-open.ts,<br/>regions-actions.ts → openEditor(options)"]
    route["editor-route.ts<br/>#regions/{id}/edit"]
  end

  subgraph ed["openEditor (editor.ts, ~2,450 lines)"]
    direction TB
    state[("State objects: hist (History, model.ts),<br/>doc (doc-state), cam (view-state),<br/>tsel (tool-state), gest (gesture-state),<br/>prefs (snap-prefs)")]
    dom["Dialog DOM: toolbar, side panel,<br/>legend, dates, field handlers"]
    edits["Edits, snapping glue, colours,<br/>Combine and Extend, undo/redo"]
    dom --> state
    edits --> state
  end

  subgraph steps1["Split out in G1 steps 1–6"]
    shortcuts["shortcuts.ts<br/>key lists + ? dialog"]
    prev["preview-sync.ts (globeSync)<br/>coalesced per frame"]
    lists["lists-panel.ts<br/>Pins / Routes tab lists"]
    combine["combine-tool.ts<br/>Combine parts mode"]
    hook["test-hook.ts<br/>dlg.wgeEditor for scripts/e2e"]
    groups["groups-panel.ts<br/>groups + legend, parts list, dock"]
  end

  subgraph steps7["Split out in G1 steps 7–9"]
    render["render.ts (6 render-*.ts parts)<br/>frame loop, canvas painting"]
    input["pointer.ts (4 pointer-*.ts parts) + keys.ts<br/>pointer, wheel, menu, keyboard"]
    drawtools["draw-tools.ts + hit-test.ts<br/>tools, drawing, what is under the pointer"]
    save["save.ts + live-save.ts<br/>Save, propose, new era, live save, conflict"]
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
  edits --> pure
  ed -- "panBy, toolHome" --> factories
  ed --> ui
  state -- "getters" --> prev
  state -- "getters" --> lists
  combine -- "setSelPart, setPicked" --> state
  state -- "getters" --> hook
  dom -- "its controls" --> groups
  groups -- "undo steps, setters" --> state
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
| Options type `EditorOptions` | 135 | `gh`, `maps`, `slots`, `neighbourMeta`, `takenIds`, `afterCommit`, `live`, `suggest`, `spot`, `openComments` |
| Setup: `hist = new History(...)`, `doc`, pins layer, other maps | 204–345 | [`model.ts`](../../src/admin/editor/model.ts), [`doc-state.ts`](../../src/admin/editor/doc-state.ts) |
| Crash recovery | 346–414 | [`draft.ts`](../../src/admin/editor/draft.ts) |
| Dialog DOM, legend sections, dates and era, owner, dock | 415–719 | era dialog in [`era.ts`](../../src/admin/editor/era.ts) |
| Combine tool and lists panel created | 720–841 | [`combine-tool.ts`](../../src/admin/editor/combine-tool.ts), [`lists-panel.ts`](../../src/admin/editor/lists-panel.ts) |
| Pin, comment and route tools; Pins and Routes sections; palette, top bar, dialog assembled | 842–1132 | [`pin-tool.ts`](../../src/admin/editor/pin-tool.ts), [`comments.ts`](../../src/admin/editor/comments.ts), [`route-tool.ts`](../../src/admin/editor/route-tool.ts), [`palette.ts`](../../src/admin/editor/palette.ts) |
| View (`cam`), map image, close-up tiles | 1133–1255 | [`view-state.ts`](../../src/admin/editor/view-state.ts) |
| Tool, gesture and snap state (`tsel`, `gest`, `prefs`) | 1256–1341 | [`tool-state.ts`](../../src/admin/editor/tool-state.ts), [`gesture-state.ts`](../../src/admin/editor/gesture-state.ts), [`snap-prefs.ts`](../../src/admin/editor/snap-prefs.ts) |
| Rendering created | 1342–1407 | [`render.ts`](../../src/admin/editor/render.ts); painter from [`src/shared/raster.ts`](../../src/shared/raster.ts) |
| Preview sync created (`globeSync`) | 1408–1479 | [`preview-sync.ts`](../../src/admin/editor/preview-sync.ts); message types in [`src/viewer/contract.ts`](../../src/viewer/contract.ts) |
| Side panel ↔ state: field handlers, groups panel created | 1480–1590 | [`groups-panel.ts`](../../src/admin/editor/groups-panel.ts) |
| Colours and legend | 1591–1734 | |
| Drawing tools created; Combine and Extend | 1735–1794 | [`draw-tools.ts`](../../src/admin/editor/draw-tools.ts), [`merge.ts`](../../src/admin/editor/merge.ts) |
| Hit tests created | 1795–1805 | [`hit-test.ts`](../../src/admin/editor/hit-test.ts) |
| Snapping, tracing along borders, attached vertices | 1806–1916 | [`snap.ts`](../../src/admin/editor/snap.ts) |
| Edits, undo/redo | 1917–2118 | |
| Pointer input and keyboard attached; `?` help | 2119–2262 | [`pointer.ts`](../../src/admin/editor/pointer.ts), [`keys.ts`](../../src/admin/editor/keys.ts), [`shortcuts.ts`](../../src/admin/editor/shortcuts.ts) |
| Save and live save created | 2263–2330 | [`save.ts`](../../src/admin/editor/save.ts), [`live-save.ts`](../../src/admin/editor/live-save.ts), [`live.ts`](../../src/admin/editor/live.ts) |
| Presence, close, test hook | 2331–2449 | [`presence.ts`](../../src/admin/editor/presence.ts); [`test-hook.ts`](../../src/admin/editor/test-hook.ts) builds `dlg.wgeEditor` |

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
panel's controls are built by the editor, in its DOM order, and passed in.

Steps 7–9 first turned the editor's `let`s into **state objects**, one per group of the plan in [review.md](review.md)
(finding G1): `doc`, `cam`, `tsel`, `gest` and `prefs`, each made by a `create…()` in its own module. A module that
needs the state is handed the object and reads and writes its fields (`tsel.tool`, `gest.drag`), so nothing has to be
passed back. `render.ts`, `save.ts`, `live-save.ts`, `hit-test.ts`, `draw-tools.ts`, `pointer.ts` and `keys.ts` are then
factories of the same kind (`createRender(host)`, `attachPointer(host)`, …): the host lists what the moved code reads.
A function the editor declares later is passed as a wrapper (`(t) => setTool(t)`), and a `let` the editor still keeps
as a getter, read as `img()`. Each factory is created where its code was, so listeners register in the same order and
nothing runs before what it reads exists.

The Route tool is split the same way inside its own closure: [`route-state.ts`](../../src/admin/editor/route-state.ts)
is its state object, and its drawing, pointer, form, save and embed sections are factories that `createRouteTool`
creates in order. [`render.ts`](../../src/admin/editor/render.ts) is split the same way: its overlaps, underlays,
badges, handles, background grid and coast, and status line are `render-*.ts` factories that `createRender` creates
where their code was, handed the canvas context as `g` (the cached background layer is painted with its own context,
passed to the grid and coast as an argument). [`pointer.ts`](../../src/admin/editor/pointer.ts) attaches its press, move,
release and right-click menu listeners from `pointer-*.ts` parts, in the order they always registered. [`model.ts`](../../src/admin/editor/model.ts) and [`snap.ts`](../../src/admin/editor/snap.ts) are
pure, so they split along their section banners into `model-*.ts` and `snap-*.ts` files; each keeps its path as a hub
that re-exports exactly what it exported before, and the parts import one another, never the hub.
