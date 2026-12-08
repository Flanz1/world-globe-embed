# 9. Map editor internals

**How to read it.** This is the editor as built after the first five G1 PRs (#303–#307): one function, `openEditor`
in [`src/admin/editor/editor.ts`](../../src/admin/editor/editor.ts), builds the dialog and holds the shared state in
local variables; the boxes on the left are modules it calls out to, and the boxes inside it are its main concerns.
Arrows into the state box are writes; arrows out are reads. The preview on the right is a separate page (the real
embed) in an iframe, driven by `postMessage`. The rest of the split plan (steps 6–9: groups panel, then state objects
for save, view, tool and gesture) is in [review.md](review.md) (finding G1); redraw this diagram as each step lands.

```mermaid
flowchart LR
  subgraph shell["Admin shell"]
    regions["Maps tab: regions-open.ts,<br/>regions-actions.ts → openEditor(options)"]
    route["editor-route.ts<br/>#regions/{id}/edit"]
  end

  subgraph ed["openEditor (editor.ts, ~5,160 lines)"]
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

  subgraph split["Split out of editor.ts (G1 steps 1–5)"]
    shortcuts["shortcuts.ts<br/>key lists + ? dialog"]
    prev["preview-sync.ts (globeSync)<br/>coalesced per frame"]
    lists["lists-panel.ts<br/>Pins / Routes tab lists"]
    combine["combine-tool.ts<br/>Combine parts mode"]
    hook["test-hook.ts<br/>dlg.wgeEditor for scripts/e2e"]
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
  ed --> factories
  ed --> ui
  state -- "getters" --> prev
  state -- "getters" --> lists
  combine -- "setSelPart, setPicked" --> state
  state -- "getters" --> hook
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
| Options type `EditorOptions` | 166 | `gh`, `maps`, `slots`, `neighbourMeta`, `takenIds`, `afterCommit`, `live`, `suggest`, `spot`, `openComments` |
| Setup, `hist = new History(...)`, saved state, drafts | 268–482 | `History` from [`model.ts`](../../src/admin/editor/model.ts); drafts in [`draft.ts`](../../src/admin/editor/draft.ts) |
| Dialog DOM, legend sections, dates and era, owner, dock | 483–789 | era dialog in [`era.ts`](../../src/admin/editor/era.ts) |
| Combine tool and lists panel created | 790–895 | [`combine-tool.ts`](../../src/admin/editor/combine-tool.ts), [`lists-panel.ts`](../../src/admin/editor/lists-panel.ts) |
| Pin, comment and route tool wiring | 896–1212 | [`pin-tool.ts`](../../src/admin/editor/pin-tool.ts), [`comments.ts`](../../src/admin/editor/comments.ts), [`route-tool.ts`](../../src/admin/editor/route-tool.ts) |
| View transform (`view`, `fitView`, `zoomAt`), tiles | 1213–1339 | |
| Tool, selection and gesture state | 1340–1507 | |
| Render pipeline | 1508–2252 | painter from [`src/shared/raster.ts`](../../src/shared/raster.ts) |
| Preview sync created (`globeSync`) | 2253–2324 | [`preview-sync.ts`](../../src/admin/editor/preview-sync.ts); message types in [`src/viewer/contract.ts`](../../src/viewer/contract.ts) |
| Side panel: groups, legend, parts, colours | 2325–3075 | [`sheet.ts`](../../src/admin/editor/sheet.ts), [`palette.ts`](../../src/admin/editor/palette.ts); G1 step 6 |
| `setTool`, drawing, cut, fill, borders, extend | 3076–3420 | [`fill.ts`](../../src/admin/editor/fill.ts), [`merge.ts`](../../src/admin/editor/merge.ts) |
| Hit tests, snapping, edits, undo/redo | 3421–3840 | [`snap.ts`](../../src/admin/editor/snap.ts) |
| Pointer handlers | 3841–4300 | |
| Context menu, keyboard (`?` → [`shortcuts.ts`](../../src/admin/editor/shortcuts.ts)) | 4301–4522 | |
| Save, propose, review, new era | 4523–4763 | |
| Live editing (several maps) | 4764–5002 | [`live.ts`](../../src/admin/editor/live.ts), [`presence.ts`](../../src/admin/editor/presence.ts) |
| Conflict dialog, presence, close, test hook | 5003–5158 | [`test-hook.ts`](../../src/admin/editor/test-hook.ts) builds `dlg.wgeEditor` |

## How a concern is pulled out (the pattern to copy)

[`pin-tool.ts`](../../src/admin/editor/pin-tool.ts) and [`route-tool.ts`](../../src/admin/editor/route-tool.ts) are
factories: `createPinTool(o)` / `createRouteTool(o)` take an options object of constants (`slot`, `mapId`, `canvas`),
**getters** over the editor's state (`view.get`, `size()`, `offsets()`, `home()`), coordinate transforms (`local`,
`lonLat`, `toScreen`) and **effect callbacks** (`refuse` → the message line, `onSaved`, `onToggle`, `changed`,
`beforeOn`). They return a small handle (`button`, `active`, `toggle`, `okToLeave`, `escape`, `reposition`, …). The
tool keeps its own state private and never writes the editor's variables; the editor changes its own state inside the
callbacks it passes.

The five modules split out in G1 steps 1–5 follow the same pattern: [`preview-sync.ts`](../../src/admin/editor/preview-sync.ts),
[`lists-panel.ts`](../../src/admin/editor/lists-panel.ts) and [`combine-tool.ts`](../../src/admin/editor/combine-tool.ts)
are factories; [`combine-tool.ts`](../../src/admin/editor/combine-tool.ts) is the one that writes editor state, and only
through the two setters it is given (`setSelPart`, `setPicked`).
