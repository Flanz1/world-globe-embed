# Architecture review (December 2026)

This is the read-only review behind the [architecture diagrams](README.md) and the structure-only fix PRs that
follow it. It covers this repository and its seam with
[fantasy-timeline](https://github.com/Flanz1/fantasy-timeline). Line numbers refer to `main` at `effcbe3`
(2026-12-08), before any fix.

**Scope.** Structure only. No feature, no visible change, no content or schema change, no framework or bundler
change. Anything that would change behaviour is listed with the verdict **Later** and left alone.

**Method.** One area at a time, in order, each read by its domain agent (`.claude/agents/`):
schema and content → worker → `src/shared` → `src/viewer` → `src/admin` + `src/admin/editor` → build, deploy and e2e
→ the seam with fantasy-timeline. Each area was read against nine checks: file and function size, import direction,
state ownership, duplicated logic, names that hide what a thing does, dead code, where errors end up, missing tests,
and docs that disagree with code. Import counts come from a whole-tree scan of relative imports (`import type`
included).

**Verdicts.** *Fixed in #N*: done in that PR, in the first round (see "Fix PRs") or the second (see "Round 2").
*Decided*: Marko chose how it is handled. *Leave*: looked at and fine as it is, with the reason. *Withdrawn*: the finding
did not hold.

## Ranked findings

Severity: **High** blocks the goal ("a person can find the diagram and follow it into files they can read in one
sitting"); **Med** makes it noticeably harder or risks drift; **Low** is a nit or a local improvement.
Size: S < 1 h, M ≈ half a day, L = several PRs.

| # | ID | Sev | Finding | Evidence | Proposed fix | Size | Risk | Verdict |
|---|---|---|---|---|---|---|---|---|
| 1 | G1 | High | `openEditor` is one closure of ~5,240 lines: ~150 nested functions sharing 86 `let`s | `src/admin/editor/editor.ts:350-5589` (after round 2: `openEditor` at `:262-4643`) | Move-only extraction PRs, one concern each, in the `pin-tool.ts` factory style; then named state objects (plan below) | L | Med | Fixed: steps 1–6 in #303–#307 and #311, steps 7–9 in #349, #350 and #351; done with the last state objects and the functions they freed in #361–#367 (`editor.ts` 1,943 lines; where it stops: see the G1 plan below) |
| 2 | G3 | Med | `handler.ts` (1,032 lines) mixes eleven concerns: types, HTTP helpers, GitHub App client, session, sign-in, prefs, save log, presence routing, proposals/comments routing, commit review, `/gh` proxy | `worker/src/handler.ts:1-1032` | Move-only split into `types`, `http`, `github`, `session`, `auth`, `account-routes`, `collab-routes`, `review`, `gh-proxy`; `handler.ts` keeps the router (plan below) | M | Low | Fixed in #297 |
| 3 | G2 | Med | `regions.ts` (2,056 lines, 74 top-level functions) mixes 8 concerns: store, rows, drag-drop, tree render, open, actions, bulk, wiring | `src/admin/regions.ts` | Move-only split (plan below) | M | Low | Fixed in #301 (the store's state) and #302 (the split) |
| 4 | G4 | Med | File-level cycle across the admin/editor line: the editor imports `regionPath`, `serialize`, `stamp` from the Regions tab, which imports `openEditor` | `editor.ts:90`, `regions.ts:26`, re-export at `regions.ts:82-84` | Import `stamp` from `helpers.ts`, `serialize` from `shared/json.ts`, and `regionPath` from a small module below both | S | Low | Fixed in #308 (the layer test's G4 exception from #299 went with it) |
| 5 | G5 | Med | The README (72 KB, ~540 lines of prose) is the user manual, setup guide and developer guide at once | `README.md` | Split into `docs/manual.md`, `docs/setup.md`, `docs/development.md`; README keeps the overview and links | M | Low | Fixed in #309 |
| 6 | G6 | Med | The docs describe files (`modules.md`) but not relationships: no diagram of runtimes, folders, flows or the seam | `docs/architecture.md`, `docs/modules.md` | Diagrams 1–9 in `docs/architecture/` + the overview page | M | None | Fixed in #309 |
| 7 | S1 | Med | `worker/src/crypto.ts`, `worker/src/ratelimit.ts` and `src/shared/embed-theme.ts` are hand-kept copies shared with fantasy-timeline; none names its counterpart | `crypto.ts:1`, `ratelimit.ts:1-2`, `embed-theme.ts:1-15`; diffs in [diagram 2](02-embed-contract.md#hand-kept-copies) | A header comment on each copy naming the other (Marko's decision 2: they stay copies) | S | None | Fixed in #298 (a header on each copy); #346 adds the fantasy-timeline commit each was last compared at |
| 8 | S2 | Med | The cross-site contract (URL params, `year`, `wge-theme`, `wge-theme-request`, `ft-select`) existed only as prose in two READMEs | `boot.ts:41-57`, timeline `src/view/links.ts:69`, `src/main.ts:332,702` | [Diagram 2](02-embed-contract.md), mirrored in both repos | S | None | Fixed in #309 (diagram 2, mirrored in fantasy-timeline) |
| 9 | S3 | Med | Two date models: the timeline resolves to absolute days, the globe uses `year + month/100 + day/10000`; only the year number crosses, month/day are lost and calendars are not reconciled | timeline `src/core/calendar.ts` `yearOf`, `links.ts:80-87`; globe `src/shared/timeline.ts:78,82-85,204` | Document (done in diagram 2). Sending `year-month-day` and mapping calendars is a behaviour change | M | Med | Decided: leave as documented (diagram 2) |
| 10 | SC1 | Med | The build and the Worker each keep their own copy of the per-file content rules | `scripts/lib/content.ts:167-180,246-254,289-297` vs `handler.ts:806-818` (comment says it copies them) | One `fileProblems(kind, rel, data)` in `src/shared/content-rules.ts`, called by both | S | Low (keep messages) | Fixed in #326 |
| 11 | SH1 | Med | `src/shared/region.ts` (796 lines, 61 exports) holds five concerns: types, normalizers, geometry parsing, framing/flat view, ids | `region.ts:627` framing, `:710` flat view, `:736` ids | Move 627-735 to `region-frame.ts`, 736-796 to `region-id.ts`, re-export from `region.ts` | M | Low | Fixed in #318 |
| 12 | V1 | Med | `globe.ts` is one `start()` closure of ~950 lines | `src/viewer/globe.ts:137-1088`, sections at 179, 269, 543, 630, 676, 808, 873, 881, 911, 962 | Move the overlay painting (269-518) to `globe-overlay.ts` behind a small host object | M | Med (hot file, closure vars) | Fixed in #313 |
| 13 | SH2 | Med | Intra-`src/shared` import cycles: `health ↔ health-gaps`, `access → routes → access`, `types → pins → params → types`, `pins → access → routes → pins` | imports in those files | Move shared types/constants into leaf modules; let the layer test forbid value cycles | M | Low | Fixed in #317 (every listed cycle goes through an `import type`, so no module moved) |
| 14 | SH3 | Med | DOM-using files sit among Worker-safe ones with no marker; `architecture.md` says "no DOM unless a file says so", but only `route-draw.ts` says so | `pin-icons.ts:23`, `route-draw.ts:58,65`, `raster.ts:295-312`, `flat-tiles.ts:22` | The layer test lists them and forbids the Worker from importing them; one-line header in each | S | Low | Fixed in #299: the layer test lists the four files and keeps the Worker away from them; each header says it builds DOM or draws on a canvas |
| 15 | W1 | Med | Type-only cycle: `proposals.ts` and `comments.ts` import `KV` from `handler.ts`, which imports them | `proposals.ts:18`, `comments.ts:23`, `handler.ts:25-26` | `KV`/`Env` move to `worker/src/types.ts` in the G3 split | S | None | Fixed in #297 (`KV` and `Env` are in `worker/src/types.ts`) |
| 16 | W5 | Med | Unexpected Worker errors vanish in production: the catch returns 500 and logs only with `ADMIN_API_DEBUG` | `handler.ts:1027-1029` | Always `console.error(e.name)` (no body, no token) | S | Low | Fixed in #323 |
| 17 | B6 | Med | Deploy failures are silent: a failed e2e or build skips the deploy and nothing notifies; `process-maps` push failures only write `::error::` | `deploy.yml:75-76`, `process-maps.yml:100-158` | A final `if: failure()` job that opens an issue (as `health.yml` does) | S | Low | Fixed in #333; the issue closes itself on the next run that goes through since #360 |
| 18 | W6 | Med | `tests/admin-api.test.ts` is 1,727 lines; no unit tests for `crypto.ts` or `ratelimit.ts`; `session-token.test.ts` is 24 lines | `tests/` | Split by the new worker files; add crypto/ratelimit tests | M | Low | Fixed in #322 |
| 19 | A5 | Med | `src/admin/warp.ts` has one 680-line `openWarp` closure, and nothing tests it (`tests/warp.test.ts` covers `shared/warp.ts`) | `warp.ts:360-1040` | Extract preview panes and the apply step | M | Med | Fixed in #329 |
| 20 | B1 | Med | `select.mjs` mixes registry, rules, import graph and dependency diff; its graph is private, per suite, and skips `import type` | `scripts/e2e/select.mjs:54-157,208-267` | The layer test uses its own whole-tree scan; extracting `scripts/lib/import-graph.mjs` is optional | M | Low | Fixed in #320 |
| 21 | V3 | Low | `globe.ts` and `flat.ts` repeat their `start()` preamble and "interactive" tail | `globe.ts:146-149` = `flat.ts:37-40`; `globe.ts:971-982` = `flat.ts:610-621` | Two helpers in `common.ts` | S | Low | Fixed in #314 |
| 22 | V5 | Low | Embed message types are partly inline: `wge-pins`, `wge-pins-wanted` and the theme messages have no type in `contract.ts` | `pins.ts:103-117`, `route-load.ts:32`, `boot.ts:55,178` | Add the types to `contract.ts` (types only) | S | Low | Fixed in #330 |
| 23 | W2/W7/W8 | Low | Inside `handler.ts`: `schemaError` and `regionInfo` are shared by unrelated routes; module caches are cleared from two places; comments reach the Durable Object through a fake URL | `handler.ts:507,572,598,747`; `:109-115,982`; `:634-661` | Settle each in the G3 split (`http.ts`, `collab-routes.ts`, `clearAccessCache()`) | S | Low | Fixed in #297: `schemaError` is in `http.ts`, `regionInfo` in `github.ts`, and the proxy clears the access cache through `clearAccessCache()`; comments reach the editing room with `stub.fetch(new Request(…))`, the Durable Object's own calling convention |
| 24 | W3/SC5 | Low | `Prefs` is declared in the Worker and again in `src/shared/theme-prefs.ts` | `handler.ts:84`, `theme-prefs.ts:5` | `import type { Prefs }` from shared | S | Low | Fixed in #323 |
| 25 | A2 | Low | Reported: no caller for `card()` and its helpers (~130 lines) in `regions.ts` | `regions.ts:155-165,247-390` | None | S | Low | Withdrawn: not dead (called from `regionInspector`, `regions-rows.ts:304`) |
| 26 | A8 | Low | Exports with no importer: `base-maps.slotHash`, `dates.datesProblem`, `editor-route.editHash`, `images.loadImage`, `live.readLiveCommit`, `live.notLive`, `live.NOT_LIVE_HINT`, `region-history.restoredFeature`; shared: `params.parseView`, `geo.capEdge`, several `hct` helpers, `page.scriptJson`; viewer: `timeline.anyDated`; worker: `diffTrees`, `reviewCommit`, `export type { Editing }` | grep across `src`, `worker`, `scripts`, `tests` | Un-export or delete after a per-symbol check | S | Low | Fixed in #312, #323, #328 and #332. The `src/shared` names stay exported: the tests from #331 import `parseView`, `scriptJson` and the `hct` helpers; `geo.capEdge` (now in `geo-caps.ts`) still has no importer |
| 27 | A4 | Low | The pin and route tool wiring repeat the same `view.pan` and `home()` closures | `editor.ts:987-1009` vs `1068-1089` | Two small helpers | S | Low | Fixed in #312 |
| 28 | A5b | Low | Two different `openCombine`s (bulk merge of maps vs merging parts) and a duplicated `hex6` with different behaviour | `regions.ts:1463`, `editor.ts:3680`; `regions.ts:1819` vs `shared/combine.ts:65` | Rename the editor one; reuse the shared `hex6` after checking 3-digit input | S | Low | Fixed in #312 and #328 |
| 29 | SC3 | Low | Hand-written TS types mirror the schemas with no test that they still match (they do today) | `region.ts:180`, `pins.ts:21,54`, `routes.ts:29,77`, `types.ts:74-109` | A test comparing schema keys/enums with the TS constants | S | None | Fixed in #319 |
| 30 | SC2 | Low | `loadContent` is one ~275-line function with three near-identical loops | `scripts/lib/content.ts:83-357` | Split into per-kind loaders | M | Low | Fixed in #327 |
| 31 | SC6/SC7/SC8 | Low | `validators.d.ts` is hand-written inside `generated/`; the schema list is kept twice; the id regex is copied ~17 times | `build-worker-validators.ts:14,18-20,60`; `content.ts:25-31`; `region.ts:26`, `pins.ts:13`, `handler.ts:769`, … | Generate the `.d.ts`; one schema table; one `ID_PATTERN` | S | Low | Fixed in #325 |
| 32 | SC9 | Low | The Worker returns only the first Ajv message, so admins get a vaguer schema error than the build gives | `handler.ts:747-751`, `build-worker-validators.ts:17` vs `content.ts:33-46` | Share `describe()` | S | Behaviour | Fixed in #324 |
| 33 | B3 | Low | `scripts/lib/coast-mask.ts` is 888 lines (sea, lettering, mask, trace) | `coast-mask.ts:75-888` | Move-only split into four files | M | Low | Fixed in #336 |
| 34 | B5/B7 | Low | Repeated CI setup steps; `validate` runs twice per build; e2e helpers sit beside suites | `ci.yml:25-35`, `deploy.yml:103-131`, `select.mjs:94` | Composite action; `scripts/e2e/lib/` | S | Low | Fixed in #334 and #335 |
| 35 | V9/SH4 | Low | No unit tests for the boot script's region planner (a top-level IIFE), `compact.ts`, `route-draw.ts`, or directly for `params`, `page`, `hct`, `region-paint` | `boot.ts:90-390`, `tests/` | Extract the planner as a pure function, then test; add small direct tests | M | Med | Fixed in #331 |
| 36 | — | Low | Doc mismatches (listed under "Docs that disagree with code" below) | — | Fix in the docs PR or the PR that touches the area | S | None | Fixed in #316 and #325 |
| 37 | S4 | Low | `ft-select` and the "set year" message are one-sided: the timeline posts `ft-select`, nobody listens; "set year" is a README follow-up, built on neither side | timeline `main.ts:231`, `README.md:102` | Build or document as unsupported | M | Med | Fixed in #316: "set year" is documented as unsupported (diagram 2) and `ft-select` as an outbound hook that is kept (Marko's decision) |
| 38 | S6 | Low | The wiki theme script answers only `editor.garmeley.com`, so a timeline embedded on the wiki gets no theme | `docs/obsidian-theme.md` (`EMBED` check; the file is now `docs/wiki-theme.md`) | Allow a list of embed origins in `publish.js` | S | Low | Decided: done in #309; superseded when the wiki moved to Quartz, which runs no `publish.js`: the globe embed's defaults are now generated from the wiki's `custom.scss` (`docs/wiki-theme.md`) |

### Leave (looked at, fine)

| Where | Why it stays |
|---|---|
| `src/shared/gaps.ts` (623) | Large but readable: no function over ~130 lines, pure and tested. It is one pipeline (find the blocks where two borders nearly meet, draw them, measure the strips) whose stages share about a dozen grid constants; splitting it would need a third module just for those constants, which reads worse than one file. `raster.ts` (603), left here in the first round, was split after all in #369: the tracing and culling it calls are `raster-trace.ts`. |
| `src/viewer/globe.ts` (851) | One `start()` closure whose sections read and write the same `let`s: the texture upgrade writes `fade` (read by `frame()`), `texLimit` (read by the overlay) and `tiles` (read by the band and resize code), and reads the `geo` that `buildBand` replaces; the input and controls write `ease`, `spinning`, `touched` and `dirty`, which `frame()` and `goHome()` read. No section can move without wrappers or a state object for the render loop, which is a behaviour-risky change in the hottest viewer file, not a structure-only one. Its clean seams already left in #313 (`globe-overlay.ts`) and with `globe-tiles.ts`. |
| `src/shared/region.ts` (621), `src/admin/editor/groups-panel.ts` (657) | Split along their sections in the size pass: #370 (`region-limits.ts`, `region-parse.ts`; `region.ts` re-exports them and keeps 473 lines) and #371 (`groups-panel-layers.ts`, `-colours.ts`, `-dock.ts`; the hub keeps 95). |
| `src/viewer/flat.ts` (622), `region-ui.ts` (687) | Left in the first round, then split in round 2 after all (#315, #332). |
| `src/admin/editor/model.ts` (952), `snap.ts` (676) | Left in the first round as pure, cohesive and unit-tested; split after all with the G1 steps, as Marko prefers many small modules: Fixed in #352 (ten `model-*.ts` parts) and #353 (six `snap-*.ts` parts). |
| `src/admin/editor/route-tool.ts` (955) | Revisited after the editor split: Fixed in #354 (a state object and six parts, `route-*.ts`; `route-tool.ts` keeps 289 lines). |
| e2e suites over 600 lines (`regions`, `layers`, `roles`, `routes`, `pins`) | One scenario per file; splitting costs registry headers and shard weights for no reader benefit. `regions` was split after all, for time: its embed half is `region-embed`, so neither sets the length of a full run. |
| Module state in `src/shared` | Only `WeakMap` caches and constant sets; no mutable globals. |
| `src/viewer/timeline.ts` module state | A page has one viewer; `initTimeline` owns it. |
| Silent `.catch(() => {})` for optional viewer parts | Pins, routes, inset, facts and ruler are extras; the base map always stays. Texture failures do warn. |
| Editor `setMsg` vs shell snackbar | Two error surfaces, each used consistently on its own screen. |
| `scripts/` imports only `src/shared` | Already the rule in diagram 4. |
| `wge-theme-request` to `"*"`, `wge-theme` accepted from any origin | Intentional and documented: only colours are taken, each parsed. |

## Split plans

### G3: `worker/src/handler.ts` (move-only)

| Lines today | Contents | New file |
|---|---|---|
| 29-108 | `KV`, `Env`, `Upstream`, `Session`, `Prefs`, `HttpError`, limits | `types.ts` |
| 119-243 + `schemaError` (747) | `json`, `allowedUrls`, `returnAllowed`, `corsHeaders`, request readers | `http.ts` |
| 69-70, 109-115, 245-300 | `API`, `WEB`, `installToken`, `resetCaches`, `appToken`, `gh`, `ghJson`, blob helpers | `github.ts` |
| 74, 303-365 | `sessionSeconds`, `loadAccess`, `cachedAccess` (owns `accessCache`), `actorOf`, `session`, waiting list, `canWriteAnything` | `session.ts` |
| 369-422 | `authLogin`, `authCallback`, `refreshSession` | `auth.ts` |
| 424-570 | save log (`history`), `sessionInfo`, prefs, users, waiting list routes, `editingLive` | `account-routes.ts` |
| 572-697 | `regionInfo`, proposals and comments routes, `commentsKV` | `collab-routes.ts` |
| 699-900 | `diffTrees`, `checkMapsFile`, `SCHEMA_OF`, `contentProblems`, `reviewCommit` | `review.ts` |
| 902-989 | `proxy` (`/gh/…`) | `gh-proxy.ts` |
| 992-1032 | `handle`: router, CORS, 429, 500 | stays in `handler.ts`, which re-exports what tests and `index.ts` import |

Unsafe-to-move points, kept as they are: `installToken` and `accessCache` stay single module variables in their owner
(the proxy clears the access cache through an exported function rather than writing the variable); `editingLive` is
not wrapped in CORS (WebSocket upgrade); route order in `handle` is unchanged; `scripts/e2e/select.mjs` keeps
`handler.ts` as the WORKER root, and new files are found through its imports.

### G2: `src/admin/regions.ts` (move-only)

| Lines today | Concern | New file |
|---|---|---|
| 60-154 | types, `deps`, `entries`, `loadRegions`, parsed cache | `regions-store.ts` |
| 155-390 | `card` and helpers, `thumbnail` | `regions-card.ts` |
| 390-612 | folder collapse, drag-drop, pin order, pick | `regions-dnd.ts` |
| 614-880 | row, tile, folder, inspector | `regions-rows.ts` |
| 900-1130 | editing presence, tree build, `renderRegions` | `regions-render.ts` |
| 1164-1300 | open, edit, suggest, review, `newRegion` | `regions-open.ts` |
| 1298-1956 | change id, duplicate, combine, edit together, transfer, delete/undo, bulk selection | `regions-actions.ts`, `regions-bulk.ts` |
| 1957-2056 | `initRegions` wiring | stays in `regions.ts`, which re-exports its public API |

Module `let`s (`entries`, `dragging`, `picked`, `healthNow`, `shownNow`, `editingNow`, …) move with the module that
writes them; other modules reach them through accessor functions. Files split out of `regions.ts` that the editor does
not import stay cut for the editor e2e suites; any the editor imports directly are added to `EDITOR_CUT` in
`scripts/e2e/select.mjs`.

### G1: `src/admin/editor/editor.ts` (stacked PRs)

Groups of the 86 `let`s, as proposed state objects:

| Group | Members | Count |
|---|---|---|
| identity / save | `id`, `sha`, `isNew`, `lastFeature`, `saved`, `creator`, `saving`, `draftHold`, `draftTimer`, `newOwner`, `newPartOwner`, `ownSet` | 12 |
| view | `view`, `touched`, `cssSize`, `fullFit`, `lastArea`, `areaOf` | 6 |
| tiles | `img`, `imgW`, `upgrading`, `tileVersion` | 4 |
| tool / selection | `tool`, `target`, `drawTool`, `newPartStyle`, `newPartOccupied`, `selPart`, `picked`, `pickedVersion`, `selLine`, `cycle`, `pickHint`, `selection`, `hoverPart`, `problem` | 14 |
| gesture | `drawing`, `cursor`, `drawSnaps`, `snapHint`, `traceFlip`, `strokeAt`, `extendTarget`, `spaceHeld`, `drag`, `edgePick`, `pinch` | 11 |
| snap prefs | `snapOn`, `keepOpen`, `coast`, `coastOn`, `gridOn`, `ringCache`, `glueCache` | 7 |
| combine / simplify | `combine`, `combineTimer`, `simplifyPreview` | 3 |
| render-private | `g`, `raf`, `clashCache`, `dragBase`, … | 15 |
| preview-private | `previewRaf`, `previewTimer`, `lastSent`, `underSig`, `pinsSig` | 5 |
| panel-private | `underKey`, `underShape`, `groupPatches`, `colourSig`, `dockShown`, `typingTimer`, `chipTimer`, `pinsVersion`, `routesVersion` | 9 |

Order (smallest risk first). Steps 1-6 need no state objects, because each concern owns its `let`s privately:

1. Shortcut lists and help dialog → `shortcuts.ts` (data + `showHelp`).
2. Preview sync → `preview-sync.ts` (its five `let`s become private).
3. Pins and Routes list panels → `lists-panel.ts`.
4. Combine tool → `combine-tool.ts`.
5. Test hook → `test-hook.ts` (keep the `dlg.wgeEditor` shape: e2e suites use it).
6. Groups, legend and parts panel → `groups-panel.ts` (largest safe one, ~700 lines).
7. State objects for identity/save, then `save.ts` and `live-save.ts`.
8. State objects for view, tool/selection, gesture, snap prefs, then `render.ts`.
9. `hit-test.ts`, `draw-tools.ts`, `pointer.ts`, `keys.ts`.

After step 9 `editor.ts` would be ~1,800-2,200 lines of wiring and dialog DOM. Each state-object PR comes with a unit
test for its object.

**Done: steps 1–5** (#303–#307), 5,589 → 5,158 lines, **and step 6** (#311), which with the tool-wiring helpers of
#312 leaves 4,643. **Done: steps 7–9** (#349, #350, #351, stacked on a clean `main`): the identity/save, view, tool,
gesture and snap-prefs groups became the state objects `doc`, `cam`, `tsel`, `gest` and `prefs`; the tiles group stays
as `let`s that `render.ts` reads through getters, and the render-private group moved into `render.ts`. `editor.ts` is
now 2,449 lines. Splitting `model.ts`, `snap.ts` and `route-tool.ts` followed in #352, #353 and #354; diagram 9
shows the result.

**Done: the rest** (#361–#367, stacked, one concern each). The tiles group became `baseMap`, the Simplify preview
`simp` and the panel-private timers and counters `panel`, so `openEditor` keeps no `let` of its own. The functions
those `let`s had held in the closure then moved out as factories: `base-map.ts`, `tidy-tools.ts`, `snap-targets.ts`,
`part-actions.ts`, `edits.ts` and `globe-preview.ts`. Each was checked the same way: verbatim moves, unchanged export
lists, no setup-time read of a later `const`, and a review confirming that every read and write maps one-to-one.
`editor.ts` is now 1,943 lines (from 5,589 before the review).

**Where it stops.** What is left has no clean seam. The dialog's DOM is about 500 lines, built once in page order.
Creating the parts and passing each its host is wiring. The edit hub (`changed`, `typed`, `chipSoon`) and the small
helpers around it (`parts`, `setParts`, `selectPart`, `setMsg`, …) are called from about 40 places, many of them
hosts created before the hub, so moving it would turn each into a wrapper without making anything clearer. The coast
and grid switches, the line base and the drag snaps stay next to the pointer and render hosts that use them.

### Expected rebase pain

Unmerged branches that touch the split files (`git diff origin/main...<branch>`):

| Branch | `editor.ts` | `regions.ts` | `handler.ts` |
|---|---|---|---|
| `origin/claude/project-thread-bh75xg-2` | +75 / −10 | — | — |
| `origin/claude/project-thread-mbzw26` | +8 / −1 | — | — |
| `origin/agent/redesign-editor-tools-fixes` | +3 / −1 | — | — |
| `origin/agent/regions-phone` | — | +19 | — |

No branch changes `handler.ts`. The ten local `agent/*` worktrees are all level with `main` (nothing ahead). The only
real rebase cost is `claude/project-thread-bh75xg-2` (~85 lines of `editor.ts`): after the split it has to re-apply its
hunks in whichever new module now holds that code. None of these branches were changed.

## Docs that disagree with code

| Doc | Says | Code | Status |
|---|---|---|---|
| `docs/architecture.md` (Data flow) | build writes regions, pins, facts, landing | also `routes/{slot}.json`, atlas and preview pages | Fixed |
| `docs/architecture.md` (Deploy) | `admin-api.yml` runs for `worker/**`, `src/shared/access.ts`, schemas | also ten more named `src/shared` files and the workflow itself (`admin-api.yml:9-24`); the build also runs `npm run check` | Fixed |
| `docs/architecture.md` (runtimes) | `src/shared` has no DOM "unless a file says so" | four files use the DOM or a canvas | Fixed |
| `docs/architecture.md` (The editor) | `editor.ts` is "the DOM, canvas and input layer" | no mention of the extracted tools and panels | Fixed |
| `docs/modules.md` | — | missing rows: `embed-theme.ts`; viewer `features`, `region-cache`, `region-kit`, `gpu-sync`, `ruler-lazy`; admin `map-badges`, `map-saves`, `map-thumb`, `maps-address`, `maps-overview`, `maps-toolbar`; `content.ts` loads more than slots/maps/regions | Fixed |
| `docs/content-model.md` | content is "validated … on every admin save" | the Worker checks schemas and some rules for everyone, most per-file rules for non-owners only, and few cross-file rules; the 2,000-pins-per-slot cap and `prefs.schema.json` were undocumented | Fixed |
| `docs/admin-access.md:60` | sessions last 12 hours, one tab | 12 hours, or 30 days with "Keep me signed in" | Fixed |
| `docs/worker-api.md` | `EDITING_ROOM` "no storage"; `/history` params; commit message cap 2,000 | the comments instance uses storage; `/history` also takes `page`; `AUTH_RATE_LIMITER` missing; the cap is 1,900 + trailer | Fixed |
| `.claude/agents/schema.md:11` | contract types live in `types.ts` | also other `src/shared` files | Fixed |
| `README.md` "How a page loads" (now in `docs/development.md`) | boot creates the WebGL context and imports the viewer | omits the flat branch and the lazy imports (see [diagram 8](08-embed-page-load.md)) | Fixed |
| `README.md:491` (now in `docs/development.md`) | lists five workflows | `health.yml` missing | Fixed |
| `scripts/build-worker-validators.ts:5` | "tests run this" `--check` | tests call `generateValidators()`; CI runs `--check` | Fixed (#325) |

These rows were fixed in #316 (the `health.yml` one already by the README split, #300, which landed in #309), except the validators-comment
row, fixed in #325, which rewrites `scripts/build-worker-validators.ts`.

## Fix PRs

Each PR is one concern. Merge in this order; a stacked PR (base not `main`) is retargeted to `main` by GitHub when
its base merges. A trial merge of all of them onto `main` (in this order) has no conflicts, tsc is clean and the
targeted unit tests pass (178/178). The docs PRs #296, #300 and #310 landed together as #309, which combines them; the
others merged as listed.

| Order | PR | Branch | Base | Concern | Proof |
|---|---|---|---|---|---|
| 1 | #296 | `arch/diagrams` | `main` | this review, diagrams 1–9, index, overview page; AGENTS.md and playbooks point here | docs only |
| 2 | #299 | `arch/layer-rules` | `main` | `tests/layers.test.ts`: the diagram 4 rules, run by `npm run check` in CI | new test |
| 3 | #298 | `arch/s1-copy-headers` | `main` | S1: headers on the three hand-kept copies; no `GENERAL` difference (the timeline was matched to 900) (needs the paired fantasy-timeline PR) | comments only |
| 4 | #297 | `arch/handler-split` | `main` | G3: `handler.ts` 1,032 → 79-line router + 10 modules | move-only; worker tests (161); review |
| 5 | #300 | `arch/readme-split` | #296 | G5: README → `manual.md`, `setup.md`, `development.md` | docs only; link check |
| 6 | #301 | `arch/regions-state` | `main` | G2 1/2: the Maps tab's shared state → `regions-state.ts` | setters + unit test |
| 7 | #302 | `arch/regions-split` | #301 | G2 2/2: `regions.ts` 2,056 → 197 + 8 modules | move-only |
| 8 | #308 | `arch/g4-import-direction` | #302 (+ merges #299) | G4: the editor imports from the files that define the names; no admin/editor cycle | layer test, empty `KNOWN` |
| 9–13 | #303–#307 | `arch/editor-1-shortcuts` … `arch/editor-5-test-hook` | `main`, then each on the one before | G1 steps 1–5: shortcuts, preview sync, lists panel, Combine, test hook | move-only |
| 14 | #309 | `arch/as-built` | #296 | diagrams 4, 5, 6, 7, 9 and this file as built; `parallel-work.md` hot-file note | docs only |
| 15 | #310 | `arch/wiki-theme-origins` | #296 | S6 (decided): the wiki `publish.js` snippet lists both embed origins; Marko pastes it into the wiki | docs only; headless test of the snippet |

Every code PR runs CI (`ci.yml`) and the e2e suites preflight selects for its diff (`e2e.yml`); a live sign-in and
save check after #297 merges is still to do (the Worker deploys from `main`).

## Round 2

Round 2 took up the findings the first round left. Within a stack, merge left to right (GitHub retargets each PR as its
base merges); no stack is based on another, apart from the close-out on #316.

| Stack | Merge order | Closes |
|---|---|---|
| Editor | #311 → #312 | G1 step 6; A4, A5b (`openCombineParts`), A8 |
| Viewer | #313 → #314 → #315 | V1, V3; the `flat.ts` split |
| Shared | #317 → #320 | SH2, B1 |
| Shared | #318 → #321 | SH1; the `geo.ts` split |
| Shared | #319 | SC3 |
| Worker | #322 → #323 → #324 → #325 → #326 → #327 | W6; W5, W3/SC5, A8; SC9; SC6–SC8; SC1; SC2 |
| Admin | #328 and #329 (either order) | A5b (`hex6`), A8; A5 |
| Boot | #330 → #331, and #332 | V5, V9/SH4; the `region-ui.ts` split, A8 |
| CI | #333 → #334 → #335, and #336 | B6, B5/B7; B3 |
| Docs | #316, then the close-out PR (this section) last | the doc mismatches, S4 |

**Merge note.** #322 and #335 both touch `tests/admin-api.test.ts` (#322 replaces it with `tests/worker-*`), so
whichever lands second needs a small fix: keep the file deleted and point the `mock-github` imports of the new tests at
`scripts/e2e/lib/`. A trial merge also shows text conflicts to resolve in `docs/admin-access.md` (the Worker stack
and #335), `.github/workflows/admin-api.yml` (#321 and #326), `docs/architecture.md` (#316 and #333–#335) and
`docs/modules.md` (#316, and the viewer and boot stacks).

**Editor split (after round 2).** One stack, merged left to right: #349 → #350 → #351 → #352 → #353 → #354.
It closes G1 steps 7, 8 and 9, then the `model.ts`, `snap.ts` and `route-tool.ts` splits (see "Leave" above). Every PR
is move-only; each says how that was checked.

**Left open.**

- Splitting the e2e suites: not doing (see "Leave" above).
- The issues B6 opens are never closed automatically: done in #360 (the next green run closes them, as
  `health.yml` does).

## Before and after

The first round only. Measured on `main` before the review and on the trial merge of the PRs under "Fix PRs" (`src/`,
`worker/src/`, `scripts/`, `tests/`; generated validators excluded).

| | Before | After |
|---|---|---|
| Largest file | `src/admin/editor/editor.ts`, 5,589 lines | `src/admin/editor/editor.ts`, 5,158 lines |
| `worker/src/handler.ts` | 1,032 lines | 79 lines (largest Worker module now `review.ts`, 212) |
| `src/admin/regions.ts` | 2,056 lines | 197 lines (largest part `regions-actions.ts`, 536) |
| Files over 600 lines | 21 | 19 (`regions.ts` and `handler.ts` left the list) |
| Imports against the layering (diagram 4) | 1 (G4: `editor.ts → regions.ts`) | 0, enforced by `tests/layers.test.ts` |
| Hand-kept copies with a header naming the source | 0 of 3 | 3 of 3 |
| README | ~560 lines, three audiences | 25 lines + manual, setup and developer guides |

Still over 600 lines: `editor.ts` (G1 steps 6–9); three Medium findings not started in this review, `globe.ts` (V1,
1,088), `tests/admin-api.test.ts` (W6, 1,727) and `warp.ts` (A5, 1,060); `model.ts`, `snap.ts` and `route-tool.ts`,
which the Leave table keeps as they are; and a dozen files of 600–920 lines (geometry in `src/shared/`, e2e suites,
`coast-mask.ts`).

On a trial merge of round 2, `editor.ts` is 4,643 lines, `globe.ts` 851 and `warp.ts` 465, `admin-api.test.ts` is gone,
and 15 files are over 600 lines.

After the editor split, `editor.ts` is 2,449 lines; `model.ts` and `snap.ts` are re-export hubs of 23 and 19 lines,
`route-tool.ts` is 289, and none of their parts reaches 300. `render.ts` (929 lines) was then split the same way: it keeps
the frame loop and the painting of the parts (546 lines), and its six `render-*.ts` parts are 74–155 lines. `pointer.ts`
(601) followed: it keeps the options, the double-click and the wheel (264 lines), and its press, move, release and menu
parts are 81–253 lines. No module split out of `editor.ts` is over 600 lines now, so 12 files are over 600 lines.

**Size list: done.** After G1's last steps (#361–#367) and the size pass (#369 `raster.ts`, #370 `region.ts`, #371
`groups-panel.ts`), 9 files are over 600 lines: `editor.ts` (1,943; see "Where it stops" under the G1 plan),
`globe.ts` (851) and `gaps.ts` (623), which the Leave table keeps whole with the reasons, `tests/worker-review.test.ts`
(680), and the five e2e suites the Leave table keeps as one scenario each.

## Private copy of the overview page

A copy of `docs/architecture/` (with the overview page) is served privately on Marko's own network; it is not public.
The address and the refresh steps are in his private notes. The page loads Mermaid and Panzoom (pinned versions) from
jsdelivr in the viewer's browser, so the host only serves static files.

## Questions for Marko

1. **Wiki theme for the timeline (S6).** Decided: yes, with a `publish.js` snippet listing both embed origins.
   Superseded: the wiki is now a Quartz site, which runs no `publish.js`. The globe embed's default colours are
   generated from the wiki's `quartz/styles/custom.scss` instead, kept in step by a daily pull request
   ([`docs/wiki-theme.md`](../wiki-theme.md)); the timeline is to port that. The one gap: an embed follows the
   reader's system light/dark setting, not Quartz's own toggle.
2. **Rate limit asymmetry.** Decided: drift, timeline matched to 900. The globe's 900/min has been right since
   fd13066; the timeline raises its copy to 900 in a paired fantasy-timeline PR, and the `ratelimit.ts` header (#298)
   no longer lists a difference.
3. **A private copy of the overview page.** Answered: approved and done; served privately (see "Private copy of the
   overview page" above).
4. **Later items that change behaviour.** Answered: W5, B6 and SC9 are built in round 2 (Marko picked fixes for every
   open finding); S3 stays as documented.
5. **Dead code (A2, A8).** Answered: delete `card()` and its helpers; un-export or delete the unused exports after a
   per-symbol check. The per-symbol check found that `card()` is called, so A2 is withdrawn and it stays.
