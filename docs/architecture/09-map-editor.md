# 9. Map editor internals

**How to read it.** This is the editor as it is today: one function, `openEditor` in
[`src/admin/editor/editor.ts`](../../src/admin/editor/editor.ts), builds the dialog and holds all shared state in
local variables; the boxes on the left are modules it already calls out to, and the boxes inside it are its main
concerns. Arrows into the state box are writes; arrows out are reads. The preview on the right is a separate page
(the real embed) in an iframe, driven by `postMessage`. The split plan for this file is in [review.md](review.md)
(finding G1); this diagram is redrawn as the split lands.

```mermaid
flowchart LR
  subgraph shell["Admin shell"]
    regions["src/admin/regions.ts<br/>openEditor(options)"]
    route["editor-route.ts<br/>#regions/{id}/edit"]
  end

  subgraph ed["openEditor (editor.ts)"]
    direction TB
    state[("State: History hist (model.ts)<br/>+ ~86 local lets: view, tool, selection,<br/>drawing / drag gesture, snap prefs,<br/>save / identity, caches")]
    dom["Dialog DOM: toolbar, side panel,<br/>groups + legend, parts list, dock"]
    render["Render: draw() → rAF render()<br/>canvas 2D, raster.ts painter"]
    input["Input: pointer down/move/up,<br/>wheel, keys, context menu"]
    tools["Built-in tools: select, polygon,<br/>freehand, border, cut, fill,<br/>combine, extend, simplify"]
    save["Save, propose, review, new era,<br/>live save, conflict"]
    prev["Preview sync<br/>(coalesced per frame)"]
    input --> tools --> state
    dom --> state
    state --> render
    state --> prev
    state --> save
  end

  subgraph mods["Extracted modules (src/admin/editor/)"]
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
  state --> persist
  prev -- "wge-region, wge-pins" --> frame
  frame -- "wge-pins-wanted" --> prev
  save -- "GithubClient.commit" --> api
  persist -- "presence WebSocket" --> api
```

## Where things are in `editor.ts` today

| Concern | Approx. lines | Notes |
|---|---|---|
| Options type `EditorOptions` | 164 | `gh`, `maps`, `slots`, `neighbourMeta`, `takenIds`, `afterCommit`, `live`, `suggest`, `spot`, `openComments` |
| Keyboard shortcut lists | 267–349 | data only |
| Setup, `hist = new History(...)`, saved state, drafts | 350–680 | `History` from [`model.ts`](../../src/admin/editor/model.ts); drafts in [`draft.ts`](../../src/admin/editor/draft.ts) |
| Legend sections, dates and era, owner, dock | 678–980 | era dialog in [`era.ts`](../../src/admin/editor/era.ts) |
| Pin, comment and route tool wiring | 983–1110 | [`pin-tool.ts`](../../src/admin/editor/pin-tool.ts), [`comments.ts`](../../src/admin/editor/comments.ts), [`route-tool.ts`](../../src/admin/editor/route-tool.ts) |
| Pins and Routes list panels | 1111–1290 | |
| Toolbar and dialog DOM | 1291–1436 | |
| View transform (`view`, `fitView`, `zoomAt`), tiles | 1437–1560 | |
| Tool, selection and gesture state | 1564–1735 | |
| Render pipeline | 1736–2430 | painter from [`src/shared/raster.ts`](../../src/shared/raster.ts) |
| Preview sync (`sendPreview`) | 2514–2604 | message types in [`src/viewer/contract.ts`](../../src/viewer/contract.ts) |
| Side panel: groups, legend, parts, colours | 2605–3300 | [`sheet.ts`](../../src/admin/editor/sheet.ts), [`palette.ts`](../../src/admin/editor/palette.ts) |
| `setTool`, drawing, cut, fill, borders, combine, extend | 3301–3820 | [`fill.ts`](../../src/admin/editor/fill.ts), [`merge.ts`](../../src/admin/editor/merge.ts) |
| Hit tests, snapping, delete, nudge, undo/redo | 3821–4135 | [`snap.ts`](../../src/admin/editor/snap.ts) |
| Coast, grid, simplify | 4136–4230 | [`coast.ts`](../../src/admin/editor/coast.ts) |
| Pointer handlers | 4245–4700 | |
| Context menu, keyboard | 4701–4895 | |
| Save, propose, review, new era | 4954–5200 | |
| Live editing (several maps) | 5201–5430 | [`live.ts`](../../src/admin/editor/live.ts), [`presence.ts`](../../src/admin/editor/presence.ts) |
| Conflict dialog, presence, close, test hook | 5430–5589 | `dlg.wgeEditor` is the e2e suites' handle |

## How a concern is pulled out (the pattern to copy)

[`pin-tool.ts`](../../src/admin/editor/pin-tool.ts) and [`route-tool.ts`](../../src/admin/editor/route-tool.ts) are
factories: `createPinTool(o)` / `createRouteTool(o)` take an options object of constants (`slot`, `mapId`, `canvas`),
**getters** over the editor's state (`view.get`, `size()`, `offsets()`, `home()`), coordinate transforms (`local`,
`lonLat`, `toScreen`) and **effect callbacks** (`refuse` → the message line, `onSaved`, `onToggle`, `changed`,
`beforeOn`). They return a small handle (`button`, `active`, `toggle`, `okToLeave`, `escape`, `reposition`, …). The
tool keeps its own state private and never writes the editor's variables; the editor changes its own state inside the
callbacks it passes.
