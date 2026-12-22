# 7. Save (including a conflict)

**How to read it.** Time runs downwards. A save is one Git commit built in the browser and pushed through the Admin
API's `/gh/…` proxy, which acts as the site's GitHub App. Only the last step, moving `main`, is checked: it must be a
fast-forward, authored by the caller, and every changed file must pass the access and schema checks. A conflict
(someone else moved `main` first) shows up as a 422 "not a fast forward", and the page rebuilds the commit on the new
head and tries again. A real conflict (the same map's file changed since it was opened) is caught earlier, by the
editor's own `build()` callback, which compares the file's blob SHA with the one it loaded and asks the person what to
do. The pin and route saves and deletes (`feature-store.ts`) check in `build()` too, against the very commit the attempt
builds on, and are refused with the reason; a file as the page's own last commit left it is not a conflict.

```mermaid
sequenceDiagram
  autonumber
  participant E as Editor / admin page<br/>optimistic.ts, map-saves.ts
  participant C as GithubClient.commit<br/>src/admin/github.ts
  participant A as Admin API /gh proxy<br/>worker/src/gh-proxy.ts, review.ts
  participant GH as GitHub (as the App)

  E->>C: commit(message, build)
  loop up to 3 attempts
    C->>A: GET git/ref/heads/main, GET commit
    A->>GH: same (App token)
    C->>E: build(head) on top of head
    alt the map's file changed since it was opened (blob sha differs)
      E-->>C: throw Conflict
      C-->>E: Conflict
      Note over E: editor conflict() / liveConflict():<br/>"Changed on GitHub" — reload or keep editing
    end
    C->>A: POST git/blobs (4 at a time)
    C->>A: POST git/trees
    C->>A: POST git/commits
    A->>A: force author = caller's noreply address
    A->>GH: create blobs / tree / commit
    C->>A: PATCH git/refs/heads/main {sha}
    A->>A: right branch? no force?
    alt parent is not the current head
      A-->>C: 422 "Update is not a fast forward"
      Note over C: conflict: loop again on the new head
    else author is not the caller
      A-->>C: 403
    else
      par
        A->>GH: read access.json at head (fresh)
      and
        A->>GH: read both trees (changedFiles)
      end
      Note over A: a caller no longer listed gets a 403 here
      A->>GH: read the changed files, 6 ahead of the check
      A->>A: reviewCommit: for each file, in order<br/>access (src/shared/access.ts), id changes,<br/>maps file, schema (generated validators),<br/>fileProblems (non-owners)
      alt problems
        A-->>C: 403 {message, errors, schemaErrors}
      else ok
        A->>GH: PATCH ref (force: false)
        A->>A: clear access cache, sync comment owners
        A-->>C: 200
      end
    end
  end
  C-->>E: sha, or GitHubError (shown in the editor's message line)
  Note over GH: push to main → deploy.yml (diagram 3)
```

## Code

| Step | Where |
|---|---|
| Starting a save, optimistic list update | [`src/admin/optimistic.ts`](../../src/admin/optimistic.ts), [`src/admin/map-saves.ts`](../../src/admin/map-saves.ts); pins and routes in [`src/admin/feature-store.ts`](../../src/admin/feature-store.ts); the editor's own save in [`src/admin/editor/editor.ts`](../../src/admin/editor/editor.ts) (`save`, `saveLive`, `conflict`) |
| Commit loop, 422 retry | [`src/admin/github.ts`](../../src/admin/github.ts) `GithubClient.commit` |
| `/gh/…` proxy: read routes, blobs, tree, commit, ref PATCH | `proxy` in [`worker/src/gh-proxy.ts`](../../worker/src/gh-proxy.ts) (routed from [`handler.ts`](../../worker/src/handler.ts)) |
| Commit review | `changedFiles` (`diffTrees`), `reviewCommit`, `checkMapsFile`, `SCHEMA_OF` in [`review.ts`](../../worker/src/review.ts); the per-file rules are `fileProblems` in [`src/shared/content-rules.ts`](../../src/shared/content-rules.ts), shared with the build |
| Permission per file | [`src/shared/access.ts`](../../src/shared/access.ts) |
| Schemas | [`schema/`](../../schema), compiled to [`worker/src/generated/validators.js`](../../worker/src/generated/validators.js) and its generated `.d.ts` (one table: [`scripts/lib/schemas.ts`](../../scripts/lib/schemas.ts)) |
| Schema errors | `sizeProblem` and `schemaError` in [`worker/src/http.ts`](../../worker/src/http.ts), worded by [`src/shared/schema-errors.ts`](../../src/shared/schema-errors.ts) as `npm run validate` words them |

**A refused save** lists its reasons in `errors`. When a file fails its schema, `schemaErrors` is there too: one line per
schema error (at most 100), where `message` names only the first and how many more. A file too big to check (a list over
its cap, or over 100,000 list entries and fields in all) is refused before the schema runs, with one such line.

**What the Worker reads together.** Reads that don't depend on each other are sent at the same time (the head with the
commit, the access list with the trees, files ahead of the check), but their answers are used in the order above: which
refusal the person gets, and that a failed read stops the save, doesn't depend on which answer comes first
(`early` in [`worker/src/github.ts`](../../worker/src/github.ts)).

**Several saves in a row** (a bulk action over more files than one save may change, `saveInBatches` in
[`src/admin/bulk.ts`](../../src/admin/bulk.ts)) read everything back once, after the last one; a save that fails or is
refused stops the rest and reads back at once.

**Live editing** (several maps at once) uses the same commit path with all the maps' files in one commit; its
`build()` checks every map's SHA, and `liveConflict` offers to reload every map from GitHub.
**Suggestions** from people who may not write go to `/proposals` (stored in KV by
[`worker/src/proposals.ts`](../../worker/src/proposals.ts)) instead; an owner accepting one makes an ordinary save, then marks the version they saw as accepted.
