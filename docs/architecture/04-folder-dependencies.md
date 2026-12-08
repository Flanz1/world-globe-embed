# 4. Folder dependencies

**How to read it.** Each box is a folder; an arrow means "files here may import files there". Arrows only point
down or sideways into a lower layer, so nothing in a lower box knows about a higher one. Dashed arrows are the allowed
exceptions, each with its reason. Anything not drawn is forbidden. Counts are today's import statements between the
folders (relative imports, `import type` included), measured with every architecture-review PR merged (#296–#308).

```mermaid
flowchart TB
  tests["tests/<br/>(unit tests: may import anything)"]
  e2e["scripts/e2e/<br/>(browser suites + harness)"]
  scripts["scripts/ + scripts/lib/<br/>(build, content, preflight)"]
  admin["src/admin/<br/>(admin shell: tabs, session, GitHub client, dialogs, utilities)"]
  editor["src/admin/editor/<br/>(map editor)"]
  viewer["src/viewer/<br/>(embed)"]
  worker["worker/src/<br/>(Admin API)"]
  shared["src/shared/<br/>(no imports outside itself)"]

  admin -- "129" --> shared
  admin -- "openEditor + 4 helpers/types (6)" --> editor
  editor -- "67" --> shared
  editor -- "generic admin utilities (57)" --> admin
  viewer -- "72" --> shared
  worker -- "15 (Worker-safe files only)" --> shared
  scripts -- "48" --> shared
  e2e -- "9" --> shared
  e2e -- "fixture builders (4)" --> scripts
  admin -. "type-only: contract.ts (2)" .-> viewer
  editor -. "type-only: contract.ts (1)" .-> viewer
  e2e -. "admin-api.mjs runs the real handler (2)" .-> worker
  scripts -. "preflight + readme-shots reuse e2e helpers (9)" .-> e2e
```

## The rules

| From | May import | Why |
|---|---|---|
| `src/shared/` | only `src/shared/` and npm packages | Runs in every runtime ([diagram 3](03-runtimes-and-deploys.md)). |
| `src/viewer/` | `src/shared/` | The embed must stay small and must not pull in admin code. |
| `src/admin/` | `src/shared/`, `src/admin/editor/`, and **types only** from `src/viewer/contract.ts` | The admin page drives the preview iframe with the viewer's message types; it never runs viewer code. |
| `src/admin/editor/` | `src/shared/`, **types only** from `src/viewer/contract.ts`, and `src/admin/` utility modules — but **not** a `src/admin/` file that imports `src/admin/editor/`, directly or through other `src/admin/` files | The editor reuses the admin page's DOM helpers, dialogs, session and GitHub client. It must not reach back into the screens that open it, or the two form a cycle. |
| `worker/src/` | `src/shared/`, but none of the files that use the DOM or a canvas (`pin-icons.ts`, `route-draw.ts`, `raster.ts`, `flat-tiles.ts`) | Cloudflare Workers have no DOM. |
| `scripts/` | `src/shared/`; `scripts/e2e/` only from `preflight.mjs` (suite registry) and `readme-shots.mjs` (reuses the e2e fixture) | Build tools never import browser app code. |
| `scripts/e2e/` | `src/shared/`, `scripts/`, and `worker/src/` only from `admin-api.mjs` (serves the real handler against a fake GitHub) | Suites drive pages in a browser; they do not import app code. |
| `tests/` | anything | Unit tests reach into every layer on purpose. |

Folder-wide, the arrows above are acyclic, and since G4 (#308) no file-level cycle crosses the admin/editor line
either: the editor takes `regionPath` from [`regions-store.ts`](../../src/admin/regions-store.ts), `stamp` from
[`helpers.ts`](../../src/admin/helpers.ts) and `serialize` from [`src/shared/json.ts`](../../src/shared/json.ts), none
of which reaches the editor. "Opens the editor" counts indirect paths: `regions.ts` re-exports
`regions-open.ts`, so it is an opener too.

## Where the edges are

- `admin → editor`: the Maps tab's [`regions-open.ts`](../../src/admin/regions-open.ts) (`openEditor`,
  `EditorOptions`, `SpotFocus`, `OverlayMeta`), [`regions-actions.ts`](../../src/admin/regions-actions.ts)
  (`EditorOptions`, `MAX_LIVE`) and [`regions-render.ts`](../../src/admin/regions-render.ts) (`joinNames`).
- `editor → admin`: mostly [`dom.ts`](../../src/admin/dom.ts) (17) and `region-dialogs.ts` (7), then `session.ts`,
  `pins.ts`, `routes.ts`, `github.ts`, `dates.ts`, `preview-pins.ts`, `more-menu.ts`, and one each from `router`,
  `regions-store`, `region-history`, `region-filter`, `legend-names`, `images`, `helpers`, `editor-route`,
  `editing`, `comments`, `bulk`, plus `routes.css`.
- `admin/editor → viewer`: [`region-dialogs.ts`](../../src/admin/region-dialogs.ts),
  [`slot-settings.ts`](../../src/admin/slot-settings.ts) and [`editor.ts`](../../src/admin/editor/editor.ts), all
  `import type` from [`src/viewer/contract.ts`](../../src/viewer/contract.ts).
- `worker → shared`: `access` (7, one per split-out handler module), `history` (2), `categories`, `geo`, `pins`, `region`,
  `routes`, `timeline`.

[`tests/layers.test.ts`](../../tests/layers.test.ts) enforces these rules (its list of known exceptions is empty since G4;
a new exception goes there with the finding that removes it). The test is the authority; a PR that changes a rule changes this diagram in the same PR.
