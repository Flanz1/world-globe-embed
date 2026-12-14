# 4. Folder dependencies

**How to read it.** Each box is a folder; an arrow means "files here may import files there". Arrows only point
down or sideways into a lower layer, so nothing in a lower box knows about a higher one. Dashed arrows are the allowed
exceptions, each with its reason. Anything not drawn is forbidden. Counts are today's import statements between the
folders (relative imports, `import type` included), measured on a trial merge of both rounds of architecture-review
PRs (up to #336); the two edges out of `src/admin/editor/` were counted again after the editor split (G1 steps 7–9
and the `model.ts`, `snap.ts`, `route-tool.ts`, `render.ts` and `pointer.ts` splits) and again after the last G1
modules and the `groups-panel.ts` split (#361–#367, #371), which spread the same imports over more files.

```mermaid
flowchart TB
  tests["tests/<br/>(unit tests: may import anything)"]
  e2e["scripts/e2e/<br/>(browser suites; shared helpers in lib/)"]
  scripts["scripts/ + scripts/lib/<br/>(build, content, preflight)"]
  admin["src/admin/<br/>(admin shell: tabs, session, GitHub client, dialogs, utilities)"]
  editor["src/admin/editor/<br/>(map editor)"]
  viewer["src/viewer/<br/>(embed)"]
  worker["worker/src/<br/>(Admin API)"]
  shared["src/shared/<br/>(no imports outside itself)"]

  admin -- "141" --> shared
  admin -- "openEditor, loaded on demand + 4 helpers/types (6)" --> editor
  editor -- "158" --> shared
  editor -- "generic admin utilities (85)" --> admin
  viewer -- "85" --> shared
  worker -- "18 (Worker-safe files only)" --> shared
  scripts -- "50" --> shared
  e2e -- "9" --> shared
  e2e -- "fixture builders, import graph (5)" --> scripts
  admin -. "type-only: contract.ts (3)" .-> viewer
  editor -. "type-only: contract.ts (1)" .-> viewer
  e2e -. "admin-api.mjs runs the real handler (2)" .-> worker
  scripts -. "preflight + readme-shots reuse e2e helpers (9)" .-> e2e
```

## The rules

| From | May import | Why |
|---|---|---|
| `src/shared/` | only `src/shared/` and npm packages, with no cycle of value imports among its files (a cycle through an `import type` is allowed) | Runs in every runtime ([diagram 3](03-runtimes-and-deploys.md)). A value cycle makes module start-up order matter. |
| `src/viewer/` | `src/shared/` | The embed must stay small and must not pull in admin code. |
| `src/admin/` | `src/shared/`, `src/admin/editor/`, and **types only** from `src/viewer/contract.ts` | The admin page drives the preview iframe with the viewer's message types; it never runs viewer code. |
| `src/admin/editor/` | `src/shared/`, **types only** from `src/viewer/contract.ts`, and `src/admin/` utility modules — but **not** a `src/admin/` file that imports `src/admin/editor/`, directly or through other `src/admin/` files | The editor reuses the admin page's DOM helpers, dialogs, session and GitHub client. It must not reach back into the screens that open it, or the two form a cycle. |
| `worker/src/` | `src/shared/`, but none of the files that use the DOM or a canvas (`pin-icons.ts`, `route-draw.ts`, `raster.ts`, `raster-trace.ts`, `flat-tiles.ts`) | Cloudflare Workers have no DOM. |
| `scripts/` | `src/shared/`; `scripts/e2e/` only from `preflight.mjs` (suite registry) and `readme-shots.mjs` (reuses the e2e fixture) | Build tools never import browser app code. |
| `scripts/e2e/` | `src/shared/`, `scripts/`, and `worker/src/` only from `admin-api.mjs` (serves the real handler against a fake GitHub) | Suites drive pages in a browser; they do not import app code. |
| `tests/` | anything | Unit tests reach into every layer on purpose. |

Folder-wide, the arrows above are acyclic, and since G4 (#308) no file-level cycle crosses the admin/editor line
either: the editor takes `regionPath` from [`regions-store.ts`](../../src/admin/regions-store.ts), `stamp` from
[`helpers.ts`](../../src/admin/helpers.ts) and `serialize` from [`src/shared/json.ts`](../../src/shared/json.ts), none
of which reaches the editor. "Opens the editor" counts indirect paths: `regions.ts` re-exports
`regions-open.ts`, so it is an opener too.

## Where the edges are

- `admin → editor`: the Maps tab's [`regions-open.ts`](../../src/admin/regions-open.ts) (`openEditor` through
  `import()`, so the editor is a chunk of its own; `EditorOptions`, `SpotFocus`, `OverlayMeta` as types),
  [`regions-actions.ts`](../../src/admin/regions-actions.ts) (`EditorOptions`) and
  [`regions-render.ts`](../../src/admin/regions-render.ts) (`joinNames`).
- `editor → admin`: mostly [`dom.ts`](../../src/admin/dom.ts) (26), `region-dialogs.ts` (12) and `session.ts` (8),
  then `pins.ts`, `helpers.ts`, `github.ts`, `routes.ts`, `regions-store.ts`, `editor-route.ts`, `dates.ts`,
  `preview-pins.ts`, `more-menu.ts`, and one each from `router`, `region-history`, `region-filter`, `legend-names`,
  `images`, `editing`, `comments`, `bulk`, plus `routes.css`.
- `admin/editor → viewer`: [`region-dialogs.ts`](../../src/admin/region-dialogs.ts),
  [`slot-settings.ts`](../../src/admin/slot-settings.ts), [`preview-pins.ts`](../../src/admin/preview-pins.ts) and the
  editor's [`globe-preview.ts`](../../src/admin/editor/globe-preview.ts), all `import type` from
  [`src/viewer/contract.ts`](../../src/viewer/contract.ts).
- `worker → shared`: `access` (7, one per split-out handler module), `ids` (4), `history` (2), `categories`,
  `content-rules`, `schema-errors`, `theme-prefs`, `timeline`.

[`tests/layers.test.ts`](../../tests/layers.test.ts) enforces these rules (its list of known exceptions is empty since G4;
a new exception goes there with the finding that removes it). It also fails on a value-import cycle inside `src/shared/`.
The test is the authority; a PR that changes a rule changes this diagram in the same PR.

The scan is [`scripts/lib/import-graph.mjs`](../../scripts/lib/import-graph.mjs) (reading imports, walking them, finding
cycles), which [`scripts/e2e/select.mjs`](../../scripts/e2e/select.mjs) shares to work out which e2e suites a diff
needs. The helpers the suites share (harness, ports, fixture, fake GitHub) are in
[`scripts/e2e/lib/`](../../scripts/e2e/lib); it is part of the `scripts/e2e/` box, with the same rules.
