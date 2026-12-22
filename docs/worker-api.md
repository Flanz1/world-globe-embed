# Admin API reference

`worker/` is a Cloudflare Worker at `https://admin-api.garmeley.com` (config: `worker/wrangler.toml`; auto-deployed by `.github/workflows/admin-api.yml`). It is the only thing that writes to the repository. The code is in `worker/src/`: `handler.ts` (the router), `auth.ts` (sign-in), `account.ts` (session info, theme, users), `save-log.ts` (`/history`), `collab.ts` (live editing, proposals, comments), `gh-proxy.ts` (`/gh/…`) with `review.ts` (the checks before the branch moves), helpers in `types.ts`, `http.ts`, `github.ts`, `session.ts`, and `proposals.ts`, `comments.ts`, `presence.ts`, `ratelimit.ts`, `crypto.ts`; `index.ts` is the Worker entry and the Durable Object class.

Authentication: `Authorization: Bearer <session token>`, a token signed with `SESSION_KEY`, issued after GitHub sign-in (valid for 12 hours, or 30 days and rolled forward by `POST /session/refresh` when signed in with "Keep me signed in"). The WebSocket route sends the token in `Sec-WebSocket-Protocol` instead. Every route except `/`, `/auth/*` and `OPTIONS` needs a session. Errors are JSON `{ "message": "…" }` with the HTTP status; a route that takes a JSON object refuses a body that isn't JSON, or isn't an object, with `400`. CORS allows the origins in `ADMIN_URLS`.

Rate limit, per caller IP (`ratelimit.ts`): 20 requests a minute on `/auth/*` and 900 a minute on everything else. A per-instance counter always applies; on top of it, a Cloudflare binding counts across instances when set: `AUTH_RATE_LIMITER` for `/auth/*` (20/min in `wrangler.toml`; without it `/auth/*` uses `RATE_LIMITER`) and `RATE_LIMITER` for the rest (900/min). Over the limit the API answers `429` with `Retry-After: 60`, except a sign-in (`GET /auth/login` with the admin page's `return`, or `GET /auth/callback` with a state this API signed): that one goes back to the admin page with `#signin-error=<reason>&nonce=…` and `Retry-After: 60`.

## Routes

| Method and path | Who | What |
|---|---|---|
| `GET /` | anyone | Plain-text hello. Every plain-text answer carries `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. |
| `GET /auth/login` | anyone | Starts GitHub sign-in (redirects to GitHub; pass `remember=1` for a rolling 30-day "Keep me signed in" session instead of 12 hours). A `return` that isn't the admin page's gets a plain-text 400; a missing or malformed `nonce` goes back to the admin page with `#signin-error=…&nonce=` (empty, so the page ignores it). |
| `GET /auth/callback` | anyone | Finishes sign-in and redirects back to the admin page with `#session=<token>&nonce=…`. A sign-in that fails goes back with `#signin-error=<reason>&nonce=…` instead: cancelled, GitHub not confirming the code or the account, GitHub unreachable (logged by error name only), or a state this API signed that is past its 10 minutes. A state that wasn't signed here, or names another address, gets a plain-text 400 and is never redirected. |
| `GET /session` | signed in | Who you are: `{ id, login, owner, permissions, repo, branch, prefs }`. Signing in as someone not on the list adds them to the waiting list (`noteWaiting`). |
| `POST /session/refresh` | signed in | Renews a still-valid session from now and returns `{ session, exp }` (stateless, no KV use): a "Keep me signed in" one for another 30 days, a tab-only one for another 12 hours, still tab-only. Only the signed token decides which; an expired or forged one gets 401. The admin page asks only for remembered sessions (`keepFresh` in `src/admin/main.ts`). |
| `GET /users/<login>` | `users` | Looks a GitHub username up: `{ id, login }`. People only, not orgs or bots. The three `users` routes read the access list fresh, not from the 30-second cache, so a permission taken away applies at once. |
| `PUT /prefs` | listed user | Saves the account's colour theme `{ seed, mode }` (KV). |
| `GET /history` | listed user | The save log (commits touching `content/`), for the activity feed, version history and trash. Query: `path`, `since` (ISO time), `limit` (up to 50, or 20 with `files=1`), `page` (further back in time), `files=1` (each save's changed files). |
| `GET /waiting` | `users` | People who signed in but aren't on the list. |
| `DELETE /waiting/<id>` | `users` | Dismisses one from that list. |
| `GET /editing/live` | listed user | WebSocket upgrade to the "X is editing" room (Durable Object). `501` if not bound. |
| `GET /proposals`, `POST /proposals` | listed user; sending needs `regions` | List suggested changes visible to you / send one (`{ region, feature, note }`). |
| `GET /proposals/<id>` | proposer or reviewer | One suggestion. |
| `POST /proposals/<id>/accepted`, `…/declined` | reviewer, never of their own | Mark a suggestion decided: `{ at, reason }`, where `at` is the `at` of the version the reviewer looked at and `reason` is for declining. `409` when that isn't the version stored now (the sender sent it again) or it was already decided. Without `at`, as admin pages loaded before it existed send it, whatever is stored is decided. Accepting only records it, after the reviewer saved the region normally. |
| `DELETE /proposals/<id>` | proposer; or a reviewer once it is decided | Withdraw a suggestion, or clear a decided one. |
| `GET /comments` | listed user | Reviewer comments you may see (your own, and those on regions you may edit). Query `region` narrows it. One read of the comment list, never a KV list. |
| `POST /comments` | listed user | Drops a comment `{ region, text (240 chars), lon, lat }`. Up to 20 open per person. |
| `POST /comments/<id>/resolved`, `…/open` | may edit the region | Ticks a comment off / reopens it. |
| `DELETE /comments/<id>` | author, or may edit the region | Deletes a comment. |
| `GET/POST/PATCH /gh/repos/<repo>/…` | see below | Allow-listed copy of the GitHub REST API. |

## `/gh/` proxy

The proxy is in `gh-proxy.ts`. Reads (any listed user): `GET` repo info, `contents/<path>`, `git/ref/heads/<branch>`, `git/blobs/<sha>`, `git/trees/<sha>`, `git/commits/<sha>`, `commits` (`path`, `sha`, `per_page`), `actions/runs` (`per_page`, `branch`, `event`). Blobs and trees are returned with long-lived cache headers because they are named by hash. Nothing else is passed on.

Writes (need at least one change permission): `POST git/blobs` (size capped), `POST git/trees` (only `100644` blob entries, only under `content/`, capped number of files), `POST git/commits` (exactly one parent; the author is forced to the signed-in person's noreply address, message cut to 1,900 characters, then a `Made-with: admin-page` trailer is added unless it is already there). None of these change a branch.

`PATCH git/refs/heads/<branch>` is the step that publishes a change, and where rules are enforced. It must be the configured branch, `force` must be false, and the new commit must be a fast-forward of the current head (otherwise `422 Update is not a fast forward` and the admin page rebuilds on the new head and retries). The commit must be credited to the caller. Then the API diffs the commit against the head and, using permissions read fresh at the head (`content/access.json`), checks the commit (`review.ts`):

- who may change each file (`src/shared/access.ts`: creators edit their own regions; `editOthers`, `deleteOthers`, `renameIds`, `maps`, `users` for the rest);
- that it matches its JSON schema (regions, pins, routes, access, categories, slots, maps), and for routes the limits the schema can't count (2,000 points across all sections, no leg spanning half the world: `routeShapeProblem` in `src/shared/routes.ts`);
- per-file content rules for regions, pins and routes (geometry, legend, parts, dates and the like), skipped for the repository owner;
- for `slots.json` and base maps: slot timelines, an id that matches the file name, and slots that name an existing base map;
- across files: an id change needs `renameIds`, a map put in a folder must exist (not checked for the owner), and one commit may change at most 400 files, 16 of them regions, pins, routes, access or categories files (32 for the owner), and move 24 maps between folders (not limited for the owner).

The other cross-file rules are only checked by the build; see [content-model.md](content-model.md).

Problems come back as `403` with `errors: [...]`; a clean commit moves the branch and clears the permissions cache.

When GitHub refuses the App's own token (`401`), the call is made once more with a new one, and a second refusal is answered with `502`: a `401` from the API always means the person's own session, and signs them out.

**Schema failures** (`schemaError` in `http.ts`, also used for suggestions, which answer `422`) add `schemaErrors`: one line per error as `npm run validate` words it, at most 100 (`MAX_SCHEMA_ERRORS`), each cut to 300 characters; `message` names the first and counts them all. Before the schema runs, `sizeProblem` refuses a file too big to check, as a schema failure of one line: a list over its cap (the schema's `maxItems`, or one no real file comes near), an object with over 100 fields (5,000 for the slots map), or over 100,000 list entries and fields in all, where a geometry position counts once. Lists under fields no schema knows, and anything deeper than 8 levels, aren't counted: the schema refuses them without looking inside. `PUT /prefs` runs the same check before its schema. The limits are ported from fantasy-timeline's `worker/src/check.ts`; the caps are this repository's (`MAX_ITEMS` and `GEOMETRY_ITEMS` in `http.ts`, checked against `schema/` by `tests/worker-size.test.ts`).

## Bindings and settings

| Name | Kind | Purpose |
|---|---|---|
| `REPO`, `BRANCH`, `OWNER_ID`, `ADMIN_URLS` | vars | Content repo, branch it writes, owner account id (always has every permission), allowed sign-in return URLs. |
| `APP_ID`, `APP_CLIENT_ID`, `APP_PRIVATE_KEY`, `APP_CLIENT_SECRET` | App credentials | The site's GitHub App. |
| `SESSION_KEY` | secret (32+ chars) | Signs sessions. Changing it signs everyone out. |
| `WAITING` (KV) | optional | Waiting list; also the fallback store for prefs, proposals and comments. |
| `PREFS`, `PROPOSALS` (KV) | optional | Themes, suggested changes. |
| `COMMENTS` (KV) | optional | Where reviewer comments were before they moved into the Durable Object (one value, `comments`; falls back to `PROPOSALS`, then `WAITING`): copied over on first use, and used only when `EDITING_ROOM` isn't bound. |
| `RATE_LIMITER`, `AUTH_RATE_LIMITER` | optional bindings | Cross-instance rate limits: everything else, and `/auth/*`. |
| `EDITING_ROOM` | optional Durable Object | Two instances of the `EditingRoom` class. `editing` holds the "X is editing" sockets and stores no list (pings are auto-answered while hibernating). `comments` keeps the reviewer comments in its storage. |

KV has a small daily write/list limit on the free plan: never put or list KV per poll or per keystroke (see the 2026-11-16 incident, fixed by moving presence to the Durable Object).

## Generated validators

`worker/src/generated/validators.js` is built from `schema/*.json` by `npm run worker:validators` (Workers can't compile schemas at run time). Never merge it by hand; see [parallel-work.md](parallel-work.md). They list every error (Ajv's `allErrors`); the build replaces Ajv's `vErrors.concat(...)`, which copies the list once per failing item, with an `appendErrors` helper that adds in place, and refuses to build if Ajv gathers errors in a form it doesn't replace.

## Tests

`tests/worker-*.test.ts` (one file per Worker module, setup in `tests/worker-harness.ts`) run `handle()` against an in-memory GitHub; `tests/presence.test.ts` runs the room against fake sockets; `scripts/e2e/admin-api.mjs` fronts the admin page with the real handler for the browser suites.
