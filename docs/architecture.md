# Architecture

World globe embed is a static site plus one small API. Everything readers see is static files on GitHub Pages; everything people edit is a commit to this repository, made through the API.

**Diagrams:** [docs/architecture/](architecture/README.md) has one Mermaid diagram per part (system context, embed contract, runtimes and deploys, folder dependencies, content data flow, sign-in, save, embed page load, map editor), each linking to the files it names, plus an interactive overview page and the architecture review.

```
 Wiki note (Quartz)
   └─ <iframe src="editor.garmeley.com/v/<slot>/">            reader (no sign-in)
                │
                ▼
 GitHub Pages  (dist/ built by .github/workflows/deploy.yml)
   v/<slot>/index.html   generated page: inline CSS, config, LQIP poster, boot script
   regions/<id>.json     region outlines     pins/<slot>.json   map pins
   maps/<map-id>/…webp   textures + tiles    admin/             the admin page
                ▲
                │ commit on main (every edit is one commit)
 Admin page (src/admin) ──HTTPS──► Admin API (worker/, Cloudflare Worker, admin-api.garmeley.com)
   people sign in with GitHub          checks permissions + schemas, then moves main
                                       as the site's GitHub App
```

## The three runtimes

| Part | Code | Runs in | Notes |
|---|---|---|---|
| Viewer (embed) | `src/viewer/`, page template in `src/shared/page.ts` | Reader's browser | `boot.ts` is inlined; the globe (Three.js) or flat view loads after first paint. See [How a page loads](development.md#how-a-page-loads). |
| Admin page + editor | `src/admin/`, `admin/index.html` | Contributor's browser | Static page, no server of its own. Talks to the Admin API only. |
| Admin API | `worker/src/` | Cloudflare Worker (+ one Durable Object) | The only writer to the repository. See [worker-api.md](worker-api.md). |
| Build and content scripts | `scripts/` | GitHub Actions, or locally | Validate content, process images, generate pages. |

`src/shared/` holds code used by more than one runtime (geometry, region painting, access rules, schemas' TypeScript types). It has no Node-only imports. Five of its files use the DOM or a canvas (`pin-icons.ts`, `route-draw.ts`, `raster.ts`, `raster-trace.ts`, `flat-tiles.ts`). Anything the Worker imports from `src/shared/`, directly or not, must stay Worker-safe (no `document`, no `fs`); [`tests/layers.test.ts`](../tests/layers.test.ts) lists those five and fails if the Worker reaches one.

## Data flow

**Reading.** `scripts/generate-pages.ts` (after `vite build`) reads `content/` and writes `dist/v/<slot>/index.html`, `dist/regions/<id>.json`, `dist/pins/<slot>.json`, `dist/routes/<slot>.json`, `dist/facts/<id>.json` (area, borders and pins per part; read only when a reader clicks a part), the atlas pages (`dist/v/<slot>/atlas/`), the preview page the admin page frames (`dist/preview/`) and the landing page (`scripts/lib/pages.ts`, `facts.ts`, `atlas.ts`, `landing.ts`). An embed only fetches the region, pin, route and facts files and the map textures.

**Writing.** The admin page builds a Git tree in the browser (blobs → tree → commit) through the API's `/gh/…` proxy, then asks to move `main` to that commit. The API checks, for every changed file, that the person may change it (`src/shared/access.ts`) and that the JSON matches its schema (`schema/*.json`, compiled to `worker/src/generated/validators.js`). Only then does it fast-forward `main`. `main` is also protected on GitHub (PR + `check` required, only the App and admins bypass). See [admin-access.md](admin-access.md).

**The admin page's own reading** goes through the same proxy: it lists the folders of `main`'s latest commit and reads each map, pin and route file by its blob SHA. A blob never changes, so the page keeps the files in the browser between visits (`src/admin/blob-store.ts`, IndexedDB) and downloads only those whose SHA is new. Reads are sent again when the network or GitHub hiccups; a file that still doesn't arrive is shown as not loaded (`src/admin/unread.ts`).

**Deploy.** A push to `main` runs `deploy.yml`: at the same time, the e2e suites for everything changed since the last deploy (`e2e.yml` called with that base; content-only pushes select none) and the build (validate, `npm run check`, build); only when both succeeded, publish to Pages. A push that changed nothing but `content/` and `public/maps/` since the live commit leaves out `npm run check` (typecheck, lint and unit tests), except the unit tests that read the content: `scripts/deploy-scope.mjs` decides, and runs everything when it isn't sure. What the pull request's checks already passed on exactly the same files (the same git tree: nothing else was merged in between) isn't run again: `scripts/already-tested.mjs` finds those e2e suites and that `npm run check`. An upload waiting in `content/incoming/` holds a deploy back only when the content doesn't validate without it. Each build writes its commit to `version.txt`; the deploy job publishes whenever its commit is newer than the live one (even if `main` has moved on), and skips only when the live site already includes it. Pushes queue: one Deploy run at a time plus one waiting, and a newer push replaces the waiting one, so a burst of region saves doesn't run e2e once per save. A scheduled run (daily) builds and publishes `main` as it is, so `usage.json` is refreshed; with nothing changed since the last deploy it selects no e2e suites. Pushes touching `worker/**`, a `src/shared/` file the Worker bundle imports (named one by one in `admin-api.yml`; `tests/admin-api-paths.test.ts` keeps the list complete), `schema/*.schema.json`, the validator generator or the workflow itself also run `admin-api.yml`: its `test` job (no secrets) checks the generated validators and runs the Worker tests, then its `deploy` job redeploys the Worker. Pull requests touching the same paths run only the `test` job. When a Deploy run on `main` fails (e2e, build or publish), its last job opens a "Deploy failed" issue, or comments on the open one; a cancelled run, or a deploy skipped on purpose, reports nothing. `e2e-nightly.yml` runs every suite on `main` each night on which `main` has changed since the last run that passed, and every Sunday, and opens a "Nightly E2E failed" issue the same way.

**Embed usage.** After the build, `scripts/embed-usage.ts` (`scripts/lib/usage-scan.ts`, parsing in `src/shared/usage.ts`) reads the wiki's published notes (the Quartz site's `static/contentIndex.json` lists them; each note's Markdown comes from the wiki's repository, LoopSimon/Garmeley) and writes `dist/usage.json`: per note, the embeds of this site in it. The admin page fetches it from the live site (`src/admin/usage.ts`) to show "Used in N notes", to warn before a delete or id change and to list broken embeds. It is fetch-only and never fails a deploy: if the wiki can't be read the previous live file is kept, with a warning and an "Embed usage scan failed" issue that the next good scan closes. An ordinary deploy keeps a file under 12 hours old; `deploy.yml` also runs on a daily schedule to refresh it without a code change. **Not live yet:** the admin page compares the live `version.txt` commit with the save log's newer saves (`src/shared/live.ts`, `src/admin/live.ts`) to badge what isn't published yet and to estimate the wait from recent deploy durations.

**Maps.** Uploads land in `content/incoming/`; `process-maps.yml` runs `scripts/process-maps.ts` (`scripts/lib/process.ts`) to make WebP sizes (1024 → 8192), tiles above that, a blurred LQIP and the coast file for snapping, commits them back and calls `deploy.yml`. A replacement image for an existing map id that has regions, pins, routes or slot views also finds where the old image sits in the new one (`src/shared/align.ts`; or takes the placement from an `<image>.align.json` sidecar), moves that content in the same commit and refuses the upload when it isn't sure; an upload that fails halfway is put back (`scripts/lib/replace-files.ts`); the push job fails instead of overwriting content edited on `main` meanwhile. If processing or the push fails, its last job opens a "Process maps failed" issue (or comments on the open one); a failed deploy from there is reported by Deploy's own issue.

## Content model in one paragraph

A **slot** (`content/slots.json`) is an embeddable address (`/v/<slot>/`) bound to a **map** (`content/maps/<id>.json`, processed images in `public/maps/<id>/`). **Regions** (`content/regions/<id>.json`, GeoJSON Features) and **pins** (`content/pins/<id>.json`, each on a region) belong to a slot and use the map image's own lon/lat frame. **Categories** and **access** (`content/categories.json`, `access.json`) are admin-only organisation and permissions. In the admin page a **map** is a `region` file and a **base map** is a `map` file; the code and the files keep those names. Details: [content-model.md](content-model.md).

## Region rendering

A region is parts (polygons) with colours, layers and optional labels. `region-paint.ts` decides what to paint (a colour per part, overlaps, contested land); `raster.ts` paints it on a 2D canvas. The same painter makes the globe overlay texture, the flat embed, admin thumbnails and the editor, so all of them trace the same shape the same way. Overlaps, borders and combined regions are covered by `clash.ts`, `borders.ts` and `combine.ts`.

## The editor

`src/admin/editor/` is the biggest module. `model.ts` is the pure state (parts, selection, undo/redo history) with unit tests, split into `model-*.ts` parts; `snap.ts` (split into `snap-*.ts`), `fill.ts`, `merge.ts`, `live.ts`, `coast.ts` are pure helpers; `editor.ts` (`openEditor`) builds the dialog, keeps the edit hub (`changed`, `typed`) and keeps the shared state in state objects (`doc-state.ts`, `view-state.ts`, `tool-state.ts`, `gesture-state.ts`, `snap-prefs.ts`, `base-map-state.ts`, `panel-state.ts`, and `tidy-tools.ts`'s Simplify state), which the base map (`base-map.ts`), the canvas painter (`render.ts` with its `render-*.ts` parts), the input (`pointer.ts` with its `pointer-*.ts` parts, `keys.ts`, `hit-test.ts`, `draw-tools.ts`) and the saves (`save.ts`, `live-save.ts`) work on. Tools and panels live in their own files: the Pin, Route and Comment tools (`pin-tool.ts`, `route-tool.ts` with its `route-*.ts` parts, `comments.ts`), Combine parts (`combine-tool.ts`), the Pins and Routes lists (`lists-panel.ts`), the side panel's groups, colour folders and dock (`groups-panel.ts` with its `groups-panel-*.ts` parts), the actions on a part (`part-actions.ts`), the vertex and part edits with undo/redo (`edits.ts`), Simplify and Smooth (`tidy-tools.ts`), the snap targets (`snap-targets.ts`), what the globe preview shows and its `postMessage` link (`globe-preview.ts`), the shortcuts dialog (`shortcuts.ts`), the browser tests' hook (`test-hook.ts`), and the inspector, tool palette and top bar (`sheet.ts`, `palette.ts`, `topbar.ts`). `draft.ts` keeps unsaved work in IndexedDB, and `draft-keeper.ts` decides when it is written, removed and offered back; `presence.ts` reports which regions you have open to the API's "X is editing" room. See [diagram 9](architecture/09-map-editor.md).

## Tests

- `npm test` (vitest, `tests/`): pure logic and the Worker handler against an in-memory GitHub.
- `npm run e2e`: headless Chromium suites in `scripts/e2e/`, each with a first-line `// e2e-suite:` header. See [parallel-work.md](parallel-work.md).
- `npm run check` = typecheck + lint + vitest.
