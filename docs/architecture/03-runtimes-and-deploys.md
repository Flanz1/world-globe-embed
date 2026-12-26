# 3. Runtimes and deploys

**How to read it.** The top half is where code runs (four runtimes); the bottom half is the GitHub Actions workflows
that build and ship it. A solid arrow from a workflow is "produces or deploys"; a dashed arrow is "calls another
workflow". Code under `src/shared/` runs in more than one runtime, which is why it must stay free of DOM and
Node-only APIs unless a file says so (the matrix below says which).

```mermaid
flowchart TB
  subgraph run["Where code runs"]
    direction LR
    viewer["Viewer (embed)<br/>reader's browser<br/>src/viewer/ + inline boot"]
    admin["Admin page + map editor<br/>contributor's browser<br/>src/admin/, admin/index.html"]
    worker["Admin API<br/>Cloudflare Worker + Durable Object<br/>worker/src/"]
    build["Build + content scripts<br/>Node (Actions or local)<br/>scripts/"]
  end
  shared["src/shared/<br/>(geometry, region painting, access rules, types, page template)"]
  viewer --> shared
  admin --> shared
  worker --> shared
  build --> shared
  admin -- "types only: src/viewer/contract.ts" --> viewer

  subgraph wf[".github/workflows/"]
    ci["ci.yml (Checks)<br/>PRs: static (validators --check, validate,<br/>typecheck, build:site) + lint + tests → check"]
    copies["copies.yml (Hand-kept copies)<br/>PRs touching a copy, weekly:<br/>compare with fantasy-timeline → annotations"]
    e2e["e2e.yml (E2E)<br/>PRs (paths), dispatch, or called:<br/>pick → shards → result"]
    nightly["e2e-nightly.yml<br/>nightly: every suite → report (on failure)"]
    deploy["deploy.yml<br/>push main, daily, dispatch, called:<br/>target → e2e + build → deploy<br/>→ report (on failure)"]
    pm["process-maps.yml<br/>push content/incoming/**:<br/>process (re-upload: moves content)<br/>→ push (refuses if main changed those files)<br/>→ deploy → report (on failure)"]
    api["admin-api.yml<br/>PRs + push worker/**, schema, some src/shared:<br/>test (validators --check, worker tests)<br/>→ deploy (main only: secrets gate → wrangler deploy)"]
    health["health.yml<br/>weekly: content-health → issue"]
    diagrams["diagrams.yml<br/>PRs touching docs/architecture:<br/>check-diagrams.mjs (Playwright)"]
    wikit["wiki-theme.yml<br/>daily: sync-wiki-theme.mjs (no npm)<br/>→ pr (colours changed) → report"]
  end
  pages[("GitHub Pages<br/>editor.garmeley.com")]
  cf[("Cloudflare<br/>admin-api.garmeley.com")]
  mainb[("main")]
  issues[("GitHub issues")]
  botpr[("bot/wiki-theme<br/>pull request")]
  setup[".github/actions/setup<br/>node + cache + npm ci"]

  deploy -.calls.-> e2e
  nightly -.calls.-> e2e
  pm -.calls.-> deploy
  deploy -- "dist/ + version.txt + usage.json" --> pages
  pm -- "commit maps/ + public/maps/" --> mainb
  api -- "wrangler deploy worker/" --> cf
  deploy -- "failed run on main" --> issues
  pm -- "failed run on main" --> issues
  nightly -- "failed run on main" --> issues
  health -- "content problems" --> issues
  wikit -- "new wiki colours" --> botpr
  wikit -. "dispatches the checks on bot/wiki-theme" .-> ci
  wikit -. "dispatches" .-> e2e
  wikit -- "sync failed" --> issues
  ci & e2e & deploy & pm & api & health -.uses.-> setup
  pages --> viewer
  pages --> admin
  cf --> worker
```

## Runtimes

| Runtime | Entry files | Runs in | Notes |
|---|---|---|---|
| Viewer | [`src/viewer/boot.ts`](../../src/viewer/boot.ts) (inlined into each page by [`scripts/lib/build-boot.ts`](../../scripts/lib/build-boot.ts)), then [`globe.ts`](../../src/viewer/globe.ts) or [`flat.ts`](../../src/viewer/flat.ts) | Reader's browser | Imports only `src/shared/`. Page template: [`src/shared/page.ts`](../../src/shared/page.ts). Load order: [diagram 8](08-embed-page-load.md). |
| Admin page | [`src/admin/main.ts`](../../src/admin/main.ts), [`admin/index.html`](../../admin/index.html) | Contributor's browser | Static; talks only to the Admin API. Editor: [diagram 9](09-map-editor.md). |
| Admin API | [`worker/src/index.ts`](../../worker/src/index.ts) → [`handler.ts`](../../worker/src/handler.ts) | Cloudflare Worker, Durable Object `EditingRoom` | The only writer to the repository. Bindings in [`worker/wrangler.toml`](../../worker/wrangler.toml). |
| Build + scripts | [`scripts/generate-pages.ts`](../../scripts/generate-pages.ts), [`validate-content.ts`](../../scripts/validate-content.ts), [`process-maps.ts`](../../scripts/process-maps.ts), [`embed-usage.ts`](../../scripts/embed-usage.ts), [`content-health.ts`](../../scripts/content-health.ts) | Node 22 | Import only `src/shared/`. |

## Which `src/shared/` files each runtime uses (direct imports, main ones)

| Used by | Files |
|---|---|
| Worker (must stay DOM-free) | `access`, `categories`, `geo`, `region`, `pins`, `routes`, `timeline`, `history` |
| Viewer and admin (browser; may use DOM or canvas) | `raster`, `raster-trace`, `region-paint`, `flat-tiles`, `pin-icons`, `route-draw`, `tiers`, `measure`, `params`, `embed-theme` |
| Admin only | `activity`, `clash`, `history`, `json`, `live`, `rename`, `trash`, `warp`, `health-gaps`, `storage` |
| Build + scripts | `geo`, `region`, `pins`, `routes`, `timeline`, `types`, `page`, `facts`, `tiles`, `combine`, `health`, `outline`, `groups`, `usage`, `theme-prefs`, `hct`, `embed` |

Files that touch the DOM or a canvas: `pin-icons.ts`, `route-draw.ts`, `raster.ts`, `raster-trace.ts`, `flat-tiles.ts`. The Worker
imports none of them, directly or indirectly.

## Workflows

| Workflow | Triggers | Does | Writes to |
|---|---|---|---|
| [`ci.yml`](../../.github/workflows/ci.yml) "Checks" | pull request, dispatch | `static` (`node_modules` guard, validators `--check`, `validate`, typecheck, `build:site`) and, at the same time, `lint` and `tests` (vitest, split over parallel jobs) → `check` (the one result, required by the ruleset on `main`) | nothing |
| [`copies.yml`](../../.github/workflows/copies.yml) "Hand-kept copies" | pull request touching a copy (path filter), Mondays 06:17, dispatch | [`check-copies.mjs`](../../scripts/check-copies.mjs): compares the copies in `scripts/hand-kept-copies.json` with fantasy-timeline's public files; warning annotations, never a failure ([diagram 2](02-embed-contract.md#hand-kept-copies)) | nothing |
| [`e2e.yml`](../../.github/workflows/e2e.yml) "E2E" | pull request (path filter), dispatch, `workflow_call` | `version` ([`playwright-version.mjs`](../../scripts/playwright-version.mjs): the `playwright` version `package-lock.json` installs, no `npm ci`) and `pick` ([`select.mjs`](../../scripts/e2e/select.mjs) + [`shards.mjs`](../../scripts/e2e/shards.mjs)) → `shard` (Playwright, in the container `mcr.microsoft.com/playwright:v<version>-noble`, so a Dependabot bump moves the image too) → `result` (fails when `version` did) | logs as artifacts |
| [`e2e-nightly.yml`](../../.github/workflows/e2e-nightly.yml) "Nightly E2E" | nightly 03:00, dispatch | `changed` (a night on which `main` is still the commit the last run passed on runs nothing, except Sundays) → `e2e` (calls e2e.yml without a base: every suite) → `report` ("Nightly E2E failed" issue, the same step as Deploy's, closed by the next run that passes). Apart from e2e.yml because Deploy calls that one with read access only, and a called workflow can't ask for more | issues |
| [`deploy.yml`](../../.github/workflows/deploy.yml) | push to `main`, daily 04:23, dispatch, `workflow_call` | `target` (finds base) → `e2e` (calls e2e.yml with that base) and, at the same time, `build` (validate, check, `build:site`, `embed-usage.ts`, `version.txt`; on a push that changed only content since the live commit, [`deploy-scope.mjs`](../../scripts/deploy-scope.mjs) cuts the check down to the unit tests that read the content) → `deploy` (only when both succeeded); `report` opens or comments on a "Deploy failed" issue when a job on `main` failed or timed out, and closes it when a later `deploy` succeeds; it also opens or comments on an "Embed usage scan failed" issue when `embed-usage.ts` couldn't read the wiki, closed by the next scan that could | GitHub Pages, issues |
| [`process-maps.yml`](../../.github/workflows/process-maps.yml) | push to `main` under `content/incoming/**`, dispatch | `process` (sharp; a replacement of a map with content also moves its regions, pins, routes and slot views, and records the SHA of `main` it ran on) → `push` (commit as the App, 5 retries; fails without committing when a file it writes or deletes changed on `main` after that SHA, so edits made through the admin page meanwhile are not overwritten) → `deploy` (calls deploy.yml when the push used the workflow token; grants it `issues: write`) → `report` ("Process maps failed" issue, for `process` or `push` on `main`, closed by the next run whose `push` succeeds; a failed Deploy reports itself) | `main`, then Pages; issues |
| [`admin-api.yml`](../../.github/workflows/admin-api.yml) | push to `main` and pull request under `worker/**`, `schema/*.schema.json`, the `src/shared/` files the Worker bundle imports (named one by one), `scripts/build-worker-validators.ts`, itself; dispatch | `test` (no secrets: validators `--check`, four worker test files) → `deploy` (`main` only, not on pull requests: checks the four secrets and three variables, then `wrangler deploy` with wrangler 4.171.1; with any missing it skips with a notice, or fails once the variable `API_DEPLOY_REQUIRED` is `true`) | Cloudflare |
| [`health.yml`](../../.github/workflows/health.yml) | Mondays 06:00, dispatch, PRs touching it | [`content-health.ts`](../../scripts/content-health.ts) → open/update/close the "Content health" issue | issues |
| [`wiki-theme.yml`](../../.github/workflows/wiki-theme.yml) "Wiki theme" | daily 05:23, dispatch, PRs touching the sync | `sync` ([`sync-wiki-theme.mjs`](../../scripts/sync-wiki-theme.mjs), no `npm ci`: reads the wiki's `custom.scss` from LoopSimon/Garmeley) → `pr` (colours changed: commit `src/shared/wiki-theme.gen.ts` to `bot/wiki-theme`, open or update its pull request, dispatch `ci.yml` and `e2e.yml` on it, since pushes with the workflow token start no workflows; never merges; closes it when the colours match main again) → `report` ("Wiki theme sync failed" issue, the same step as Deploy's, closed by the next run that reads the colours) ([`docs/wiki-theme.md`](../wiki-theme.md)) | `bot/wiki-theme` and its pull request, issues |
| [`diagrams.yml`](../../.github/workflows/diagrams.yml) "Diagrams" | pull request under `docs/architecture/**` or touching the check, dispatch | `version` (as in e2e.yml) → `draw`: [`check-diagrams.mjs`](../../scripts/check-diagrams.mjs) (Playwright, same container) draws every diagram through the overview page | screenshots as an artifact |

Concurrency: pushes to `main` share one Deploy group (one running, one waiting; a newer push replaces the waiting
one), and the `deploy` job uses group `pages`. `admin-api` deploys share one group and are never cancelled; its
pull request runs get a group per branch, and a newer push cancels the older run. `process-maps` and
`content-health` each have one group. Every job that runs steps has a `timeout-minutes` (jobs that call another
workflow can't take one; the called workflow's jobs have their own).
Every job that installs dependencies uses the composite action
[`.github/actions/setup`](../../.github/actions/setup/action.yml) (setup-node, npm cache, `npm ci` with optional
`install-args`). The admin-api path list is pinned by [`tests/admin-api-paths.test.ts`](../../tests/admin-api-paths.test.ts).
