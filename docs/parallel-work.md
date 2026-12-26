# Working on several branches at once

Many feature branches are open at the same time. These habits keep them merging cleanly.

## Before you say a PR is ready, and after every rebase

```sh
npm run preflight            # behind main? conflicts? generated validators fresh? which e2e suites?
```

`npm run preflight -- --fix` regenerates `worker/src/generated/validators.js` (and its `validators.d.ts`) if it is stale. Leave `e2e` to the PR's GitHub Actions (run `npm run e2e -- <name>` locally only when debugging a specific suite, subject to the `AGENTS.md` idle gate).

Several agents often share one machine. Local runs therefore look at what it has left (`scripts/lib/room.mjs`): `vitest` takes at
most half the cores and only idle ones, and `npm run e2e` picks its number of parallel suites by free CPU and memory and waits
(up to 10 minutes) before a suite when the machine is full. `--maxWorkers N` and `--jobs N` set the number yourself. CI is not affected.

`npm run e2e` also works on a Linux server that can't start Chromium (missing system libraries, or no browser installed): it then
runs the suites in the container image CI uses, with podman or docker (`scripts/e2e/container.mjs`). No script or browser install
of your own is needed. Name the suites you are debugging and run them in the foreground, or in the background and end your turn; don't
poll the log with `sleep`.

## Generated files

`worker/src/generated/validators.js` is built from `schema/*.json`. Never resolve a conflict in it by hand:
take either side, run `npm run worker:validators`, and commit the result. CI fails early if it is out of date.

## Adding an e2e suite

Create `scripts/e2e/<name>.mjs` with this first line, and you're done:

```js
// e2e-suite: roots=VIEWER,src/admin/preview.ts weight=2
```

- `roots`: the entry files the suite's page loads. Use the groups `ADMIN`, `EDITOR`, `VIEWER` and `WORKER`
  (defined in `scripts/e2e/select.mjs`) or repo paths. A suite with `EDITOR` counts as an editor suite.
- `weight`: its runtime on a CI job in seconds, divided by 5 (at least 1). Slow suites start first and CI splits its
  jobs by it; a CI run warns when a suite takes more than twice its weight (and 15 s more).
- `cut`: optional files where the import graph stops for this suite (changes there don't select it), for a
  suite that loads a page but tests only part of it. See `pins.mjs`.

There's no shared list to edit, so two branches that each add a suite don't conflict. Only files directly in
`scripts/e2e/` can be suites: the helpers they share (`makeFixture()`, the browser harness, the in-memory GitHub, ports,
Regions-tab steps) are in `scripts/e2e/lib/`, and a change there runs every suite. Run a suite with
`npm run e2e -- <name>` (package.json has no per-suite `e2e:<name>` scripts). A browser check that
is only run by hand starts with `// e2e-tool: <why>` instead, and says in its head comment how to run it.

A `WAITED OUT 120s: click at regions.mjs:144` line under a suite's result is a wait of 5 s or more that never got what it
waited for, though the suite went on: the selector is stale, or the check needs no wait. It costs that time on every run, so fix it.

A suite's fixture (`makeFixture()`) is removed when the suite exits. A suite or test that needs another temp
folder gets it from `tempDir()` (`scripts/e2e/temp.mjs`, `tests/temp.ts` for unit tests), which removes it the
same way; lint refuses `mkdtempSync`.

## Hot files

These files are touched by most features, so a change to them conflicts most often: `src/viewer/globe.ts`,
`src/viewer/flat.ts`, `src/admin/main.ts`, `src/admin/editor/editor.ts`, `admin/index.html`, `worker/src/handler.ts`. The admin stylesheet is one file
per area under `src/admin/css/` (`admin.css` only imports them), so put a screen's rules in its own area's file.
Keep the edits there small (an import and a one-line hook call) and put the feature's code in its own module.
`worker/src/handler.ts` is only the route table since the G3 split: put a route's code in its module (`auth.ts`,
`account.ts`, `collab.ts`, `review.ts`, `gh-proxy.ts`, …; see [modules.md](modules.md)) and add one line there.
When two open PRs touch the same hot file, they merge one at a time, and the second rebases before it merges.
