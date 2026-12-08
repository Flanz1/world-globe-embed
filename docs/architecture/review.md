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

**Verdicts.** *Fix*: in scope, done in a PR from this review (see "Fix PRs"). *Later*: worth doing, but it changes
behaviour or is outside tonight's structural plan; recorded, not done. *Leave*: looked at and fine as it is, with the
reason.

## Ranked findings

Severity: **High** blocks the goal ("a person can find the diagram and follow it into files they can read in one
sitting"); **Med** makes it noticeably harder or risks drift; **Low** is a nit or a local improvement.
Size: S < 1 h, M ≈ half a day, L = several PRs.

| # | ID | Sev | Finding | Evidence | Proposed fix | Size | Risk | Verdict |
|---|---|---|---|---|---|---|---|---|
| 1 | G1 | High | `openEditor` is one closure of ~5,240 lines: ~150 nested functions sharing 86 `let`s | `src/admin/editor/editor.ts:350-5589` | Move-only extraction PRs, one concern each, in the `pin-tool.ts` factory style; then named state objects (plan below) | L | Med | Fix |
| 2 | G3 | Med | `handler.ts` (1,032 lines) mixes eleven concerns: types, HTTP helpers, GitHub App client, session, sign-in, prefs, save log, presence routing, proposals/comments routing, commit review, `/gh` proxy | `worker/src/handler.ts:1-1032` | Move-only split into `types`, `http`, `github`, `session`, `auth`, `account-routes`, `collab-routes`, `review`, `gh-proxy`; `handler.ts` keeps the router (plan below) | M | Low | Fix |
| 3 | G2 | Med | `regions.ts` (2,056 lines, 74 top-level functions) mixes 8 concerns: store, rows, drag-drop, tree render, open, actions, bulk, wiring | `src/admin/regions.ts` | Move-only split (plan below) | M | Low | Fix |
| 4 | G4 | Med | File-level cycle across the admin/editor line: the editor imports `regionPath`, `serialize`, `stamp` from the Regions tab, which imports `openEditor` | `editor.ts:90`, `regions.ts:26`, re-export at `regions.ts:82-84` | Import `stamp` from `helpers.ts`, `serialize` from `shared/json.ts`, and `regionPath` from a small module below both | S | Low | Fix |
| 5 | G5 | Med | The README (72 KB, ~540 lines of prose) is the user manual, setup guide and developer guide at once | `README.md` | Split into `docs/manual.md`, `docs/setup.md`, `docs/development.md`; README keeps the overview and links | M | Low | Fix |
| 6 | G6 | Med | The docs describe files (`modules.md`) but not relationships: no diagram of runtimes, folders, flows or the seam | `docs/architecture.md`, `docs/modules.md` | Diagrams 1–9 in `docs/architecture/` + the overview page | M | None | Fix (done on `arch/diagrams`) |
| 7 | S1 | Med | `worker/src/crypto.ts`, `worker/src/ratelimit.ts` and `src/shared/embed-theme.ts` are hand-kept copies shared with fantasy-timeline; none names its counterpart | `crypto.ts:1`, `ratelimit.ts:1-2`, `embed-theme.ts:1-15`; diffs in [diagram 2](02-embed-contract.md#hand-kept-copies) | A header comment on each copy naming the other (Marko's decision 2: they stay copies) | S | None | Fix |
| 8 | S2 | Med | The cross-site contract (URL params, `year`, `wge-theme`, `wge-theme-request`, `ft-select`) existed only as prose in two READMEs | `boot.ts:41-57`, timeline `src/view/links.ts:69`, `src/main.ts:332,702` | [Diagram 2](02-embed-contract.md), mirrored in both repos | S | None | Fix (done) |
| 9 | S3 | Med | Two date models: the timeline resolves to absolute days, the globe uses `year + month/100 + day/10000`; only the year number crosses, month/day are lost and calendars are not reconciled | timeline `src/core/calendar.ts` `yearOf`, `links.ts:80-87`; globe `src/shared/timeline.ts:78,82-85,204` | Document (done in diagram 2). Sending `year-month-day` and mapping calendars is a behaviour change | M | Med | Later |
| 10 | SC1 | Med | The build and the Worker each keep their own copy of the per-file content rules | `scripts/lib/content.ts:167-180,246-254,289-297` vs `handler.ts:806-818` (comment says it copies them) | One `fileProblems(kind, rel, data)` in `src/shared/content-rules.ts`, called by both | S | Low (keep messages) | Later |
| 11 | SH1 | Med | `src/shared/region.ts` (796 lines, 61 exports) holds five concerns: types, normalizers, geometry parsing, framing/flat view, ids | `region.ts:627` framing, `:710` flat view, `:736` ids | Move 627-735 to `region-frame.ts`, 736-796 to `region-id.ts`, re-export from `region.ts` | M | Low | Later (after the hot-file splits) |
| 12 | V1 | Med | `globe.ts` is one `start()` closure of ~950 lines | `src/viewer/globe.ts:137-1088`, sections at 179, 269, 543, 630, 676, 808, 873, 881, 911, 962 | Move the overlay painting (269-518) to `globe-overlay.ts` behind a small host object | M | Med (hot file, closure vars) | Later |
| 13 | SH2 | Med | Intra-`src/shared` import cycles: `health ↔ health-gaps`, `access → routes → access`, `types → pins → params → types`, `pins → access → routes → pins` | imports in those files | Move shared types/constants into leaf modules; let the layer test forbid value cycles | M | Low | Later |
| 14 | SH3 | Med | DOM-using files sit among Worker-safe ones with no marker; `architecture.md` says "no DOM unless a file says so", but only `route-draw.ts` says so | `pin-icons.ts:23`, `route-draw.ts:58,65`, `raster.ts:295-312`, `flat-tiles.ts:22` | The layer test lists them and forbids the Worker from importing them; one-line header in each | S | Low | Fix (in the layer test) |
| 15 | W1 | Med | Type-only cycle: `proposals.ts` and `comments.ts` import `KV` from `handler.ts`, which imports them | `proposals.ts:18`, `comments.ts:23`, `handler.ts:25-26` | `KV`/`Env` move to `worker/src/types.ts` in the G3 split | S | None | Fix (with G3) |
| 16 | W5 | Med | Unexpected Worker errors vanish in production: the catch returns 500 and logs only with `ADMIN_API_DEBUG` | `handler.ts:1027-1029` | Always `console.error(e.name)` (no body, no token) | S | Low | Later (behaviour) |
| 17 | B6 | Med | Deploy failures are silent: a failed e2e or build skips the deploy and nothing notifies; `process-maps` push failures only write `::error::` | `deploy.yml:75-76`, `process-maps.yml:100-158` | A final `if: failure()` job that opens an issue (as `health.yml` does) | S | Low | Later (new behaviour; needs approval) |
| 18 | W6 | Med | `tests/admin-api.test.ts` is 1,727 lines; no unit tests for `crypto.ts` or `ratelimit.ts`; `session-token.test.ts` is 24 lines | `tests/` | Split by the new worker files; add crypto/ratelimit tests | M | Low | Later |
| 19 | A5 | Med | `src/admin/warp.ts` has one 680-line `openWarp` closure, and nothing tests it (`tests/warp.test.ts` covers `shared/warp.ts`) | `warp.ts:360-1040` | Extract preview panes and the apply step | M | Med | Later |
| 20 | B1 | Med | `select.mjs` mixes registry, rules, import graph and dependency diff; its graph is private, per suite, and skips `import type` | `scripts/e2e/select.mjs:54-157,208-267` | The layer test uses its own whole-tree scan; extracting `scripts/lib/import-graph.mjs` is optional | M | Low | Leave (layer test does not need it) |
| 21 | V3 | Low | `globe.ts` and `flat.ts` repeat their `start()` preamble and "interactive" tail | `globe.ts:146-149` = `flat.ts:37-40`; `globe.ts:971-982` = `flat.ts:610-621` | Two helpers in `common.ts` | S | Low | Later (hot files) |
| 22 | V5 | Low | Embed message types are partly inline: `wge-pins`, `wge-pins-wanted` and the theme messages have no type in `contract.ts` | `pins.ts:103-117`, `route-load.ts:32`, `boot.ts:55,178` | Add the types to `contract.ts` (types only) | S | Low | Later |
| 23 | W2/W7/W8 | Low | Inside `handler.ts`: `schemaError` and `regionInfo` are shared by unrelated routes; module caches are cleared from two places; comments reach the Durable Object through a fake URL | `handler.ts:507,572,598,747`; `:109-115,982`; `:634-661` | Settle each in the G3 split (`http.ts`, `collab-routes.ts`, `clearAccessCache()`) | S | Low | Fix (with G3) |
| 24 | W3/SC5 | Low | `Prefs` is declared in the Worker and again in `src/shared/theme-prefs.ts` | `handler.ts:84`, `theme-prefs.ts:5` | `import type { Prefs }` from shared | S | Low | Later (not move-only) |
| 25 | A2 | Low | Dead code in `regions.ts`: `card()` and its helpers (~130 lines) have no caller | `regions.ts:155-165,247-390` | Delete (own PR; not move-only) | S | Low | Later |
| 26 | A8 | Low | Exports with no importer: `base-maps.slotHash`, `dates.datesProblem`, `editor-route.editHash`, `images.loadImage`, `live.readLiveCommit`, `live.notLive`, `live.NOT_LIVE_HINT`, `region-history.restoredFeature`; shared: `params.parseView`, `geo.capEdge`, several `hct` helpers, `page.scriptJson`; viewer: `timeline.anyDated`; worker: `diffTrees`, `reviewCommit`, `export type { Editing }` | grep across `src`, `worker`, `scripts`, `tests` | Un-export or delete after a per-symbol check | S | Low | Later |
| 27 | A4 | Low | The pin and route tool wiring repeat the same `view.pan` and `home()` closures | `editor.ts:987-1009` vs `1068-1089` | Two small helpers | S | Low | Later (edit, not move) |
| 28 | A5b | Low | Two different `openCombine`s (bulk merge of maps vs merging parts) and a duplicated `hex6` with different behaviour | `regions.ts:1463`, `editor.ts:3680`; `regions.ts:1819` vs `shared/combine.ts:65` | Rename the editor one; reuse the shared `hex6` after checking 3-digit input | S | Low | Later |
| 29 | SC3 | Low | Hand-written TS types mirror the schemas with no test that they still match (they do today) | `region.ts:180`, `pins.ts:21,54`, `routes.ts:29,77`, `types.ts:74-109` | A test comparing schema keys/enums with the TS constants | S | None | Later |
| 30 | SC2 | Low | `loadContent` is one ~275-line function with three near-identical loops | `scripts/lib/content.ts:83-357` | Split into per-kind loaders | M | Low | Later |
| 31 | SC6/SC7/SC8 | Low | `validators.d.ts` is hand-written inside `generated/`; the schema list is kept twice; the id regex is copied ~17 times | `build-worker-validators.ts:14,18-20,60`; `content.ts:25-31`; `region.ts:26`, `pins.ts:13`, `handler.ts:769`, … | Generate the `.d.ts`; one schema table; one `ID_PATTERN` | S | Low | Later |
| 32 | SC9 | Low | The Worker returns only the first Ajv message, so admins get a vaguer schema error than the build gives | `handler.ts:747-751`, `build-worker-validators.ts:17` vs `content.ts:33-46` | Share `describe()` | S | Behaviour | Later |
| 33 | B3 | Low | `scripts/lib/coast-mask.ts` is 888 lines (sea, lettering, mask, trace) | `coast-mask.ts:75-888` | Move-only split into four files | M | Low | Later |
| 34 | B5/B7 | Low | Repeated CI setup steps; `validate` runs twice per build; e2e helpers sit beside suites | `ci.yml:25-35`, `deploy.yml:103-131`, `select.mjs:94` | Composite action; `scripts/e2e/lib/` | S | Low | Later |
| 35 | V9/SH4 | Low | No unit tests for the boot script's region planner (a top-level IIFE), `compact.ts`, `route-draw.ts`, or directly for `params`, `page`, `hct`, `region-paint` | `boot.ts:90-390`, `tests/` | Extract the planner as a pure function, then test; add small direct tests | M | Med | Later |
| 36 | — | Low | Doc mismatches (listed under "Docs that disagree with code" below) | — | Fix in the docs PR or the PR that touches the area | S | None | Fix (docs) |
| 37 | S4 | Low | `ft-select` and the "set year" message are one-sided: the timeline posts `ft-select`, nobody listens; "set year" is a README follow-up, built on neither side | timeline `main.ts:332`, `README.md:102` | Build or document as unsupported | M | Med | Later |
| 38 | S6 | Low | The wiki theme script answers only `editor.garmeley.com`, so a timeline embedded on the wiki gets no theme | `docs/obsidian-theme.md` (`EMBED` check) | Allow a list of embed origins in `publish.js` | S | Low | Question for Marko |

### Leave (looked at, fine)

| Where | Why it stays |
|---|---|
| `src/shared/geo.ts` (844), `gaps.ts` (623), `raster.ts` (603) | Large but readable: banner sections, no function over ~130 lines, pure and tested. `geo.ts` could later split along its banners. |
| `src/viewer/flat.ts` (622), `region-ui.ts` (687) | `flat.ts` is one coherent closure at the limit; `region-ui.ts` is a flat list of independent, cohesive functions. |
| `src/admin/editor/model.ts` (952), `snap.ts` (676) | Pure, cohesive and unit-tested. |
| `src/admin/editor/route-tool.ts` (955) | One factory closure, already the extracted pattern; revisit after the editor split. |
| e2e suites over 600 lines (`regions`, `layers`, `roles`, `routes`, `pins`, `palette`) | One scenario per file; splitting costs registry headers and shard weights for no reader benefit. |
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
| 155-390 | `card` and helpers (dead, kept in place by a move-only PR), `thumbnail` | stays until A2 |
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

**Done in this review: steps 1–5** (#303–#307), 5,589 → 5,158 lines. Steps 6–9 are open follow-ups; step 6
(groups panel) is the next safe move-only one, and steps 7–9 need the state objects above.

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

| Doc | Says | Code |
|---|---|---|
| `docs/architecture.md` (Data flow) | build writes regions, pins, facts, landing | also `routes/{slot}.json`, atlas and preview pages |
| `docs/architecture.md` (Deploy) | `admin-api.yml` runs for `worker/**`, `src/shared/access.ts`, schemas | also ten named `src/shared` files and the workflow itself (`admin-api.yml:9-24`); the build also runs `npm run check` |
| `docs/architecture.md` (runtimes) | `src/shared` has no DOM "unless a file says so" | four files use the DOM; one says so |
| `docs/architecture.md` (The editor) | `editor.ts` is "the DOM, canvas and input layer" | no mention of the extracted tools and panels |
| `docs/modules.md` | — | missing rows: `embed-theme.ts`; viewer `features`, `region-cache`, `region-kit`, `gpu-sync`, `ruler-lazy`; admin `map-badges`, `map-saves`, `map-thumb`, `maps-address`, `maps-overview`, `maps-toolbar`; `content.ts` loads more than slots/maps/regions |
| `docs/content-model.md` | content is "validated … on every admin save" | the Worker checks schemas for all, per-file rules for non-owners only, and no cross-file rules; the 2,000-pins-per-slot cap and `prefs.schema.json` are undocumented |
| `docs/admin-access.md:60` | sessions last 12 hours, one tab | 12 hours, or 30 days with "Keep me signed in" (`worker-api.md:5` is right) |
| `docs/worker-api.md` | `EDITING_ROOM` "no storage"; `/history` params; commit message cap 2,000 | the comments instance uses storage; `/history` also takes `page`; `AUTH_RATE_LIMITER` missing; the cap is 1,900 + trailer |
| `.claude/agents/schema.md:11` | contract types live in `types.ts` | also `region.ts`, `pins.ts`, `routes.ts`, `categories.ts`, `access.ts`, `theme-prefs.ts` |
| `README.md` "How a page loads" | boot creates the WebGL context and imports the viewer | omits the flat branch and the lazy imports (see [diagram 8](08-embed-page-load.md)) |
| `README.md:491` | lists five workflows | `health.yml` missing |
| `scripts/build-worker-validators.ts:5` | "tests run this" `--check` | tests call `generateValidators()`; CI runs `--check` |

These are fixed in the PR that touches the area: the diagrams PR (#296) links the new docs, and the README split (#300)
fixes the two README rows (and `development.md` now lists `health.yml`). The rest stays here as a checklist.

## Fix PRs

Each PR is one concern. Merge in this order; a stacked PR (base not `main`) is retargeted to `main` by GitHub when
its base merges. A trial merge of all of them onto `main` (in this order) has no conflicts, tsc is clean and the
targeted unit tests pass (178/178).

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
| 14 | this PR | `arch/as-built` | #296 | diagrams 4, 5, 6, 7, 9 and this file as built; `parallel-work.md` hot-file note | docs only |
| 15 | #310 | `arch/wiki-theme-origins` | #296 | S6 (decided): the wiki `publish.js` snippet lists both embed origins; Marko pastes it into the wiki | docs only; headless test of the snippet |

Every code PR runs CI (`ci.yml`) and the e2e suites preflight selects for its diff (`e2e.yml`); a live sign-in and
save check after #297 merges is still to do (the Worker deploys from `main`).

## Before and after

Measured on `main` before the review and on the trial merge of all the PRs above (`src/`, `worker/src/`, `scripts/`,
`tests/`; generated validators excluded).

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

## Overview page on the VPS (awaiting approval)

Not done: the devops playbook needs Marko's approval for anything that changes how a machine is reachable.

**What is there today** (read-only check on `fedora-8gb-nbg1-1`, 2026-12-08). Fedora 44. Caddy runs as the podman
container `caddy`, publishing `0.0.0.0:80/443` for one public site (`photos.flanz.store`), so **a new Caddy site
would be public; don't use it**. nginx is installed but inactive. No `tailscale serve` or funnel config. Tailnet name
`markovps` (100.75.122.105). firewalld zones: `public` on `eth0` (ssh, mdns), `tailnet` on `tailscale0` (not readable
without root). `/srv` is empty.

**Proposed steps** (tailnet-only, no firewall change, no public port):

```sh
# 1. Copy the docs out of git (not a working checkout agents use). Re-run to update.
mkdir -p ~/sites/wge-architecture
git -C ~/world-globe-embed fetch origin main
git -C ~/world-globe-embed archive origin/main docs/architecture \
  | tar -x -C ~/sites/wge-architecture --strip-components=2

# 2. Serve that folder on the tailnet only (HTTPS on the machine's ts.net name). Needs approval.
#    (If HTTPS certificates are not enabled for the tailnet, enable them in the admin console first,
#     or use --http=8088 instead of the default HTTPS.)
sudo tailscale serve --bg --set-path /architecture ~/sites/wge-architecture

# 3. Check
tailscale serve status        # shows /architecture -> the folder, tailnet only
tailscale funnel status       # must stay "No serve config" / off
curl -sI https://markovps.<tailnet>.ts.net/architecture/overview/   # 200, from the VPS or any tailnet device
curl -m5 -sI http://<public-ip>/architecture/                        # from outside: Caddy has no such site

# Roll back
sudo tailscale serve --https=443 --set-path /architecture off
```

Open the page at `https://markovps.<tailnet>.ts.net/architecture/overview/`. It loads Mermaid 11.4.1 from
jsdelivr in the viewer's browser, so the VPS serves only static files.

## Questions for Marko

1. **Wiki theme for the timeline (S6).** The wiki's `publish.js` (from `docs/obsidian-theme.md`) only answers
   `editor.garmeley.com`. Should the snippet take a list of embed origins (`https://editor.garmeley.com`,
   `https://timeline.garmeley.com`) and post to each frame's own origin? It is a change on the wiki, not in either repo.
2. **Rate limit asymmetry.** `ratelimit.ts` allows 900 requests/min here and 300 in fantasy-timeline. Intended? If
   so, should the limit become a parameter so the two copies can be byte-identical?
3. **Overview page on the VPS.** OK to run the steps in "Overview page on the VPS" above (`tailscale serve` on the
   tailnet only)? They change what the VPS serves over Tailscale, so nothing was run.
4. **Later items that change behaviour** (W5 always log Worker errors by name, B6 open an issue on a failed deploy,
   S3 send month/day in `year`, SC9 fuller schema errors to admins): which, if any, do you want as follow-ups?
5. **Dead code (A2, A8).** OK to delete `card()` (~130 lines; `regions-card.ts` after #302) and the unused exports in a cleanup PR?
