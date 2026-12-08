# 9. Map editor internals

**How to read it.** This is the editor as built after the first six G1 steps (#303–#307, #311): one function, `openEditor`
in [`src/admin/editor/editor.ts`](../../src/admin/editor/editor.ts), builds the dialog and holds the shared state in
local variables; the boxes on the left are modules it calls out to, and the boxes inside it are its main concerns.
Arrows into the state box are writes; arrows out are reads. The preview on the right is a separate page (the real
embed) in an iframe, driven by `postMessage`. The rest of the split plan (steps 7–9: state objects for save, view,
tool and gesture, and the modules that follow them) is in [review.md](review.md) (finding G1); redraw this diagram as
each step lands.

```mermaid
flowchart LR
  subgraph shell["Admin shell"]
    regions["Maps tab: regions-open.ts,<br/>regions-actions.ts → openEditor(options)"]
    route["editor-route.ts<br/>#regions/{id}/edit"]
  end

  subgraph ed["openEditor (editor.ts, ~4,640 lines)"]
    direction TB
    state[("State: History hist (model.ts)<br/>+ local lets: view, tool, selection,<br/>drawing / drag gesture, snap prefs,<br/>save / identity, caches")]
    dom["Dialog DOM: toolbar, side panel,<br/>groups + legend, parts list, dock"]
    render["Render: draw() → rAF render()<br/>canvas 2D, raster.ts painter"]
    input["Input: pointer down/move/up,<br/>wheel, keys, context menu"]
    tools["Built-in tools: select, polygon,<br/>freehand, border, cut, fill,<br/>extend, simplify"]
    save["Save, propose, review, new era,<br/>live save, conflict"]
    input --> tools --> state
    dom --> state
    state --> render
    state --> save
  end

  subgraph split["Split out of editor.ts (G1 steps 1–6)"]
    shortcuts["shortcuts.ts<br/>key lists + ? dialog"]
    prev["preview-sync.ts (globeSync)<br/>coalesced per frame"]
    lists["lists-panel.ts<br/>Pins / Routes tab lists"]
    combine["combine-tool.ts<br/>Combine parts mode"]
    hook["test-hook.ts<br/>dlg.wgeEditor for scripts/e2e"]
    groups["groups-panel.ts<br/>groups + legend, parts list, dock"]
  end

  subgraph mods["Other modules (src/admin/editor/)"]
    pure["Pure: model.ts (state + undo), snap.ts,<br/>fill.ts, merge.ts, coast.ts, sheet-math.ts"]
    factories["Factories: pin-tool.ts, route-tool.ts,<br/>comments.ts, pins-layer.ts"]
    ui["UI parts: sheet, palette, topbar,<br/>tool-groups, era, spot-ui, hint,<br/>map-controls, overlay-filter, icons"]
    persist["draft.ts (IndexedDB),<br/>presence.ts, live.ts"]
  end

  frame["Preview iframe<br/>/preview page (src/viewer)"]
  api["Admin API<br/>(diagram 7)"]

  regions --> ed
  route --> ed
  tools --> pure
  ed -- "panBy, toolHome" --> factories
  ed --> ui
  state -- "getters" --> prev
  state -- "getters" --> lists
  combine -- "setSelPart, setPicked" --> state
  state -- "getters" --> hook
  dom -- "its controls" --> groups
  groups -- "undo steps, setters" --> state
  dom --> shortcuts
  combine --> pure
  state --> persist
  prev -- "wge-region, wge-pins" --> frame
  frame -- "wge-pins-wanted" --> prev
  save -- "GithubClient.commit" --> api
  persist -- "presence WebSocket" --> api
```

## Where things are in `editor.ts` now

| Concern | Approx. lines | Notes |
|---|---|---|
| Options type `EditorOptions` | 160 | `gh`, `maps`, `slots`, `neighbourMeta`, `takenIds`, `afterCommit`, `live`, `suggest`, `spot`, `openComments` |
| Setup, `hist = new History(...)`, saved state, drafts | 262–476 | `History` from [`model.ts`](../../src/admin/editor/model.ts); drafts in [`draft.ts`](../../src/admin/editor/draft.ts) |
| Dialog DOM, legend sections, dates and era, owner, dock | 477–782 | era dialog in [`era.ts`](../../src/admin/editor/era.ts) |
| Combine tool, lists panel and side panel created | 783–888 | [`combine-tool.ts`](../../src/admin/editor/combine-tool.ts), [`lists-panel.ts`](../../src/admin/editor/lists-panel.ts), [`sheet.ts`](../../src/admin/editor/sheet.ts) |
| Pin, comment and route tool wiring; tool palette, top bar, dialog assembled | 889–1194 | `panBy` and `toolHome`, shared by the tools; [`pin-tool.ts`](../../src/admin/editor/pin-tool.ts), [`comments.ts`](../../src/admin/editor/comments.ts), [`route-tool.ts`](../../src/admin/editor/route-tool.ts), [`palette.ts`](../../src/admin/editor/palette.ts) |
| View transform (`view`, `fitView`, `zoomAt`), tiles | 1195–1321 | |
| Tool, selection and gesture state | 1322–1489 | |
| Render pipeline | 1490–2234 | painter from [`src/shared/raster.ts`](../../src/shared/raster.ts) |
| Preview sync created (`globeSync`) | 2235–2306 | [`preview-sync.ts`](../../src/admin/editor/preview-sync.ts); message types in [`src/viewer/contract.ts`](../../src/viewer/contract.ts) |
| Side panel ↔ state: field handlers, groups panel created, part actions, `changed()` | 2307–2560 | [`groups-panel.ts`](../../src/admin/editor/groups-panel.ts) |
| `setTool`, drawing, cut, fill, borders, extend | 2561–2905 | [`fill.ts`](../../src/admin/editor/fill.ts), [`merge.ts`](../../src/admin/editor/merge.ts) |
| Hit tests, snapping, edits, undo/redo | 2906–3325 | [`snap.ts`](../../src/admin/editor/snap.ts) |
| Pointer handlers | 3326–3785 | |
| Context menu, keyboard (`?` → [`shortcuts.ts`](../../src/admin/editor/shortcuts.ts)) | 3786–4007 | |
| Save, propose, review, new era | 4008–4248 | |
| Live editing (several maps) | 4249–4487 | [`live.ts`](../../src/admin/editor/live.ts), [`presence.ts`](../../src/admin/editor/presence.ts) |
| Conflict dialog, presence, close, test hook | 4488–4643 | [`test-hook.ts`](../../src/admin/editor/test-hook.ts) builds `dlg.wgeEditor` |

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
