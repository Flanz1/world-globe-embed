# 9. Map editor internals

**How to read it.** This is the editor after all nine G1 steps (#303–#307, #311, #349–#351), the `model.ts`,
`snap.ts` and `route-tool.ts` splits (#352, #353, #354), and the last state objects and the functions they freed
(#361–#367), and the shared editor context that replaced the per-module option bags. One function, `openEditor` in
[`src/admin/editor/editor.ts`](../../src/admin/editor/editor.ts), builds the dialog and its DOM, keeps the shared state
in a few named state objects, and creates the modules that work on that state where their code used to be, handing
each the one context `c` ([`ctx.ts`](../../src/admin/editor/ctx.ts)). The boxes
inside it are what it still does itself; the boxes on the left are modules it creates or calls. Arrows into the state
box are writes; arrows out are reads. The preview on the right is a separate page (the real embed) in an iframe, driven
by `postMessage`.

```mermaid
flowchart LR
  subgraph shell["Admin shell"]
    regions["Maps tab: regions-open.ts,<br/>regions-actions.ts → openEditor(options),<br/>fetched once the page is idle (regions-open.ts<br/>warmEditor), or on first open (openIn)"]
    route["editor-route.ts<br/>#regions/{id}/edit"]
  end

  subgraph ed["openEditor (editor.ts, ~1,350 lines)"]
    direction TB
    state[("State objects: hist (History, model.ts),<br/>doc (doc-state), cam (view-state),<br/>tsel (tool-state), gest (gesture-state),<br/>prefs (snap-prefs), baseMap (base-map-state),<br/>simp (tidy-tools), panel (panel-state)")]
    dom["Dialog DOM: toolbar, side panel,<br/>legend, dates, field handlers"]
    hub["Edit hub: changed, typed, chipSoon;<br/>parts, selection and message helpers,<br/>Combine and Extend, coast and grid switches"]
    ctx["EditorCtx c (ctx.ts): state, DOM controls,<br/>hub, then each part's API as it is made"]
    dom --> state
    hub --> state
    state --> ctx
    hub --> ctx
  end

  subgraph steps1["Split out in G1 steps 1–6"]
    shortcuts["shortcuts.ts<br/>key lists + ? dialog"]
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
    gprev["globe-preview.ts<br/>what the preview shows,<br/>postMessage coalesced per frame"]
    partacts["part-actions.ts<br/>colour, layer, owner, lock, label"]
    snaptg["snap-targets.ts<br/>snap rings, nearest snap, glue"]
    editmod["edits.ts + tidy-tools.ts<br/>delete, nudge, undo/redo; Simplify, Smooth"]
  end

  subgraph mods["Other modules (src/admin/editor/)"]
    pure["Pure: model.ts (10 model-*.ts parts),<br/>snap.ts (6 snap-*.ts parts),<br/>fill.ts, merge.ts, coast.ts, sheet-math.ts"]
    factories["Factories: pin-tool.ts, comments.ts, pins-layer.ts,<br/>route-tool.ts (route-state, -layer, -pointer,<br/>-form, -save, -embed, -geometry),<br/>compose-state/render/tools/panel.ts"]
    ui["UI parts: sheet, palette, topbar,<br/>tool-groups, era, spot-ui, hint,<br/>map-controls, overlay-filter, icons"]
    persist["draft-keeper.ts, draft.ts (IndexedDB),<br/>presence.ts, live.ts"]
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
  ed -- "panBy, toolHome" --> factories
  ed --> ui
  state -- "getters" --> lists
  combine -- "tsel.selPart, tsel.picked" --> state
  state -- "getters" --> hook
  dom -- "its controls" --> groups
  groups -- "undo steps, tsel / doc fields" --> state
  partacts -- "entryName" --> groups
  dom -- "dock buttons" --> partacts
  input -- "L, layer keys" --> partacts
  input -- "?" --> shortcuts
  combine --> pure
  state --> persist
  state --> save
  gprev -- "wge-region, wge-pins" --> frame
  frame -- "wge-pins-wanted" --> gprev
  save -- "GithubClient.commit" --> api
  persist -- "presence WebSocket" --> api
```

## Where things are in `editor.ts` now

| Concern | Approx. lines | Notes |
|---|---|---|
| Options type `EditorOptions` | — | in [`ctx.ts`](../../src/admin/editor/ctx.ts), re-exported by `editor.ts`: `gh`, `maps`, `slots`, `neighbourMeta`, `takenIds`, `afterCommit`, `live`, `suggest`, `spot`, `openComments` |
| Setup: `hist = new History(...)`, `doc` | 102–166 | [`model.ts`](../../src/admin/editor/model.ts), [`doc-state.ts`](../../src/admin/editor/doc-state.ts) |
| State objects; view (screen ↔ `[lon, lat]`, fit, zoom, pan); pins layer, other maps | 167–282 | [`view-state.ts`](../../src/admin/editor/view-state.ts), [`tool-state.ts`](../../src/admin/editor/tool-state.ts), [`gesture-state.ts`](../../src/admin/editor/gesture-state.ts), [`snap-prefs.ts`](../../src/admin/editor/snap-prefs.ts), [`panel-state.ts`](../../src/admin/editor/panel-state.ts), [`base-map-state.ts`](../../src/admin/editor/base-map-state.ts) |
| Crash recovery | 283–351 | [`draft-keeper.ts`](../../src/admin/editor/draft-keeper.ts), [`draft.ts`](../../src/admin/editor/draft.ts) |
| Dialog DOM, legend sections, dates and era, owner, dock | 352–689 | era dialog in [`era.ts`](../../src/admin/editor/era.ts) |
| The context: `ui` (the controls parts use) and `base` (everything that exists before any part) | 690–711 | [`ctx.ts`](../../src/admin/editor/ctx.ts) `EditorUi`, `EditorBase` |
| Combine tool, lists panel, inspector; Pin, Comment and Route tools; palette, top bar, dialog assembled | 712–939 | [`combine-tool.ts`](../../src/admin/editor/combine-tool.ts), [`lists-panel.ts`](../../src/admin/editor/lists-panel.ts), [`pin-tool.ts`](../../src/admin/editor/pin-tool.ts), [`comments.ts`](../../src/admin/editor/comments.ts), [`route-tool.ts`](../../src/admin/editor/route-tool.ts), [`palette.ts`](../../src/admin/editor/palette.ts) |
| Base map created | 940–950 | [`base-map.ts`](../../src/admin/editor/base-map.ts) |
| Parts, selection and status-line helpers | 951–1031 | |
| Rendering and globe preview created | 1032–1035 | [`render.ts`](../../src/admin/editor/render.ts), [`globe-preview.ts`](../../src/admin/editor/globe-preview.ts); message types in [`src/viewer/contract.ts`](../../src/viewer/contract.ts) |
| Side panel ↔ state: field handlers, groups panel created | 1036–1090 | [`groups-panel.ts`](../../src/admin/editor/groups-panel.ts) |
| Part actions created; the edit hub (`typed`, `chipSoon`, `changed`) | 1091–1151 | [`part-actions.ts`](../../src/admin/editor/part-actions.ts) |
| Drawing tools created; Combine and Extend helpers | 1152–1168 | [`draw-tools.ts`](../../src/admin/editor/draw-tools.ts), [`merge.ts`](../../src/admin/editor/merge.ts) |
| Hit tests, snap targets, edits and Tidy tools created; coast and grid switches, the line base and drag snaps | 1169–1218 | [`hit-test.ts`](../../src/admin/editor/hit-test.ts), [`snap-targets.ts`](../../src/admin/editor/snap-targets.ts), [`edits.ts`](../../src/admin/editor/edits.ts), [`tidy-tools.ts`](../../src/admin/editor/tidy-tools.ts) |
| Pointer input and keyboard attached; `?` help, embed, preview, history, discard | 1219–1249 | [`pointer.ts`](../../src/admin/editor/pointer.ts), [`keys.ts`](../../src/admin/editor/keys.ts), [`shortcuts.ts`](../../src/admin/editor/shortcuts.ts) |
| Save and live save created | 1250–1253 | [`save.ts`](../../src/admin/editor/save.ts), [`live-save.ts`](../../src/admin/editor/live-save.ts), [`live.ts`](../../src/admin/editor/live.ts) |
| Presence, close, startup, test hook | 1254–1353 | [`presence.ts`](../../src/admin/editor/presence.ts); [`test-hook.ts`](../../src/admin/editor/test-hook.ts) builds `dlg.wgeEditor` |

## How a concern is pulled out (the pattern to copy)

Every part takes the one **editor context**, `c: EditorCtx` ([`ctx.ts`](../../src/admin/editor/ctx.ts)), instead of an
options object of its own. The context is built in three layers:

- **`EditorBase`**: what exists before any part is made. The constants (`slot`, `map`, `ky`, `live`, …), the state
  objects (`hist`, `doc`, `cam`, `tsel`, `gest`, `prefs`, `simp`, `panel`, `baseMap`), the canvas, `c.ui` (the DOM
  controls parts use: the message line, the toolbar buttons, the Legend tab's fields, the dock…), the view transforms
  (`sx`, `wx`, `lonLat`, `local`, `panBy`, `zoomAt`) and the edit hub (`changed`, `typed`, `setMsg`, `setParts`,
  `selectPart`, …). `openEditor` writes this as one `base: EditorBase` literal, so the compiler checks it is complete.
- **`EditorPieces`**: handles the editor makes itself and stores on `c` as it goes (`c.combineTool`, `c.lists`,
  `c.side`, `c.pinTool`, `c.commentTool`, `c.routeTool`, `c.palette`, `c.top`, `c.dlg`, `c.address`).
- **Part APIs**: each `create…(c)` returns its functions under a named interface (`Render`, `GlobePreview`,
  `GroupsPanel`, `PartActions`, `DrawTools`, `HitTest`, `SnapTargets`, `Edits`, `TidyTools`, `Pointer`, `Save`,
  `LiveSave`, `BaseMap`), and `openEditor` merges it in with `Object.assign(c, createX(c))`.

The one rule that keeps this order-proof: **a part destructures only `EditorBase` members (and `c.ui`) at the top of
its factory; anything a piece or another part provides is read as `c.x()` when it runs**. So a part made early can
call one made later (the renderer calls `c.combineTool.draw`, the pointer calls `c.snapAt`, the tools call
`c.setTool`), and nothing needs a forwarding wrapper. Parts write the shared state directly through the state objects
(`tsel.selPart = p`, `doc.newPartOwner = k`), so there are no setter callbacks either.

Parts are still created where their code used to be, so listeners register in the same order as before. A part's
returned handle stays small; a tool keeps its own state private. Wiring the tools share is written once in the
editor: `c.toolHome(noun)` is where a new pin or route goes, `c.otherToolsOff(tool)` turns the other placing tools off
before one turns on, and `c.placeToolToggled(on)` stops drawing and Combine while one is on.

Before the context, each of these modules took a flat options object listing what its code read (about 50 of them,
some 1,100 lines), and `openEditor` filled each one in, wrapping every function it declared later
(`(t) => setTool(t)`). The context removed those bags, the wrappers and the re-forwarding in `pointer.ts` and
`render.ts`; `editor.ts` went from 1,943 to about 1,350 lines. `preview-sync.ts` (the `postMessage` link) was folded
into `globe-preview.ts`, its only user, and the Legend names button and the Pins and Routes tabs' "show on map" moved
into `lists-panel.ts`.

The state objects came first, in G1 steps 7–9 and #361–#367: the editor's `let`s became `doc`, `cam`, `tsel`, `gest`,
`prefs`, `baseMap`, `simp` and `panel`, each made by a `create…()` in its own module, so `openEditor` keeps no `let` of
its own.

**Where the split stops.** What is left in `editor.ts` has no clean seam: the dialog's DOM (built once in the order the
page shows it); creating the parts in order; and the edit hub, `changed`, `typed` and `chipSoon`, with the small
parts, selection and status-line helpers (`parts`, `setParts`, `selectPart`, `setMsg`, …), which are part of
`EditorBase` because almost every part calls them. The coast and grid switches, the line base and the drag snaps stay
next to them.

The Route tool is split the same way inside its own closure: [`route-state.ts`](../../src/admin/editor/route-state.ts)
is its state object, and its drawing, pointer, form, save and embed sections are factories that `createRouteTool`
creates in order. [`render.ts`](../../src/admin/editor/render.ts) is split the same way: its overlaps, underlays,
badges, handles, background grid and coast, and status line are `render-*.ts` factories that `createRender` creates
where their code was; each paints on `c.mainCtx` (the cached background layer is painted with its own context,
passed to the grid and coast as an argument). [`pointer.ts`](../../src/admin/editor/pointer.ts) attaches its press, move,
release and right-click menu listeners from `pointer-*.ts` parts, in the order they always registered. [`model.ts`](../../src/admin/editor/model.ts) and [`snap.ts`](../../src/admin/editor/snap.ts) are
pure, so they split along their section banners into `model-*.ts` and `snap-*.ts` files; each keeps its path as a hub
that re-exports exactly what it exported before, and the parts import one another, never the hub.
