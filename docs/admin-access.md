# Admin access: sign-in, permissions and setup

The admin page doesn't use personal GitHub tokens any more. People **sign in with GitHub**, and every
save goes through the **admin API**, a small Cloudflare Worker in `worker/`. The API is the only thing
that can write to the repository: it checks each change against `content/access.json` and then commits
it as the site's **GitHub App**. Hiding tabs and buttons on the page is only a convenience; the rules
are enforced in the API (`src/shared/access.ts`, tested in `tests/worker-review.test.ts`).

## Permissions

| Permission | Lets someone |
|---|---|
| **Maps & slots** | open the Maps & slots tab: upload or replace map images, add slots, change slot settings |
| **Create regions** | draw new regions, and edit or delete the regions they created; also add, rename, reorder and delete region categories, and sort any region into one (see below); place pins and draw routes on their maps |
| **Edit others' regions** | change regions other people created |
| **Delete others' regions** | delete regions other people created |
| **Manage users** | open the Users tab and add or change people, but only with permissions they hold themselves, and never their own entry or the owner's |

The presets are shortcuts. **Contributor** gives Create regions. **Editor** gives Create regions and Edit others' regions. **Admin** gives everything. The repository owner (`OWNER_ID` in `worker/wrangler.toml`) can always do everything, whatever `access.json` says. Nobody else gets Maps & slots unless it's ticked for them.

Map pins (the region editor's Pin tool, `content/pins/<id>.json`) follow the same rules as regions: Create regions places pins and edits or deletes your own, Edit others' regions edits anyone's, Delete others' regions deletes anyone's. A pin records `createdBy` and `updatedBy` just like a region does. Routes (the region editor's Route tool, `content/routes/<id>.json`) follow exactly the same rules as pins.

Every region records who created it (`createdBy`), when (`created`) and who saved it last (`updatedBy`).
The API fills nothing in by itself. It checks those fields instead: a new region must name the person
saving it as its creator, and only the owner or an admin (anyone with Manage users) can change a region's creator, with the Transfer button on the region's card. A region file without a creator (an old
one restored from history) belongs to the owner.

## Region categories

The Regions tab can group regions into collapsible folders (**New category…**). Folders are saved in
`content/categories.json` (checked against `schema/categories.schema.json`): an ordered list of
`{ id, name, regions: [region ids] }`. A region is in at most one category; regions in none
show under **Uncategorized**, and with no categories at all the list is flat as before. Categories are for the
admin page only: the public embed doesn't read them.

No extra permission is needed:

- Folders have no owner. **Create regions** is enough to add, rename, move, reorder and delete any folder and to put any region in any folder (its **Category** menu); the region files themselves don't change. Older folders may still carry a creator in the file; nothing reads it.
- A region card in a folder has **Pin**: it keeps the region at the top of the folder (saved as the folder's `pinned` list, in order). Pinned cards show ↑ ↓ (or drag one onto another pinned card) to reorder the pins; **Unpin** puts it back among the rest, which keep the list's sort. Moving or deleting a region drops its pin. Same permission as sorting: **Create regions**.
- Deleting a category doesn't delete its regions; they become uncategorized.
- Deleting a region leaves its id in `categories.json` until the next category change tidies it up (the build only warns about it).

The API checks all of this on save, like the other rules.

## Suggested changes

Someone with "Create regions" who can't edit a region (they didn't create it and lack "Edit others' regions") sees **Suggest changes** on its card instead of Edit. It opens the normal editor; **Send suggestion** (with an optional note) stores their version, and nothing is written to the repository or the site.

Someone who can edit a region (including editors) also has **Propose changes** on its card, to send changes for somebody else to approve: nobody can accept or decline their own proposal (they can withdraw it), so the final say is always another person who may edit that region.

People who may edit that region (its creator, editors, admins, the owner) see it under **Suggestions to review** on the Regions tab. **Review** opens the editor on the suggested version with the current region drawn as a grey outline; **Accept suggestion** saves it as the reviewer, through the same permission checks as any save (the region's creator stays the same, the commit message names the suggester). **Decline** takes an optional reason. Both are about the version that was opened: if the sender sent a newer one meanwhile, that one stays in the list and the reviewer is told. The sender sees the outcome under **Your suggestions**.

Suggestions are kept in Cloudflare KV (the `PROPOSALS` binding if present, otherwise the same namespace as the waiting list, keys starting `p:`), one pending suggestion per person per region (sending again replaces it), at most 15 waiting per person, up to 90 days; decided ones stay 30 days. Endpoints: `/proposals` (list, send), `/proposals/<id>` (read, withdraw), `/proposals/<id>/accepted|declined`.

## Adding someone

1. **Users** tab → type their GitHub username → choose a preset → **Add person** → **Save changes**.
2. Send them the admin page link. They click **Sign in with GitHub**. That's all they need: a free GitHub account, no token, no repository invite.

If someone signs in before they're added, they're told they're waiting, and they appear under **Asked for access** in the Users tab, where you can approve them in one click. Removing someone takes effect on their next save, even while they're still signed in. A session lasts 12 hours and only lives in that browser tab, or, with **Keep me signed in** ticked, 30 days in that browser, renewed as they keep using the page.

Each account's colour theme (the accent colour and light/dark/system choice from the header) is one small KV value, key `pref:<GitHub account id>` (the `PREFS` binding if present, otherwise the waiting list's namespace). The sign-in check (`GET /session`) returns it, which costs one KV read per sign-in, and `PUT /prefs` replaces it (schema `schema/prefs.schema.json`); the page sends it a moment after the last change and the Worker skips the write when nothing changed, so a few dozen writes a day at most against the free plan's 1,000.

While a region is open in the editor, that tab keeps a WebSocket open to the admin API's `EditingRoom` Durable Object (`/editing/live`, `worker/src/presence.ts`) and says which regions it has open. The editor then warns "Ann has this region open", and the Regions tab shows who is editing each card. A tab that closes, reloads or crashes drops off at once; one that loses its network drops off within about 3 minutes (it stops pinging). Nothing is stored and no KV is used; Cloudflare answers the pings without waking the room. It's only a hint: saving is still checked against the branch.

## One-time setup (repository owner)

You do this once. Until it's done, the Admin API workflow skips its deploy with a notice (it checks all four secrets and three variables of step 3) and the admin page says sign-in isn't set up.

### 1. Cloudflare

The admin API lives at `https://admin-api.garmeley.com` (set under `[[routes]]` in `worker/wrangler.toml`). `garmeley.com` must be a site in the same Cloudflare account; the first deploy creates the DNS record and certificate.

1. **My Profile → API Tokens → Create Token → "Edit Cloudflare Workers"** template. Under **Account Resources** pick your account; under **Zone Resources** pick *Specific zone → garmeley.com* (the template's *Workers Routes: Edit* is what attaches the address). Create it and copy the token.
2. Copy your **Account ID** (on the Workers & Pages overview, right-hand side).

(The KV namespace for the waiting list, `world-globe-admin-waiting`, already exists and is set in `worker/wrangler.toml`.)

### 2. GitHub App

**GitHub → Settings → Developer settings → GitHub Apps → New GitHub App:**

- **Name:** for example `World Globe Admin` (people see it on the sign-in screen).
- **Homepage URL:** `https://editor.garmeley.com/admin/`
- **Callback URL:** `https://admin-api.garmeley.com/auth/callback`
- Leave **Expire user authorization tokens** on. Leave **Request user authorization (OAuth) during installation** off.
- **Webhook:** untick **Active**.
- **Repository permissions:** Contents **Read and write**, Actions **Read-only** (Metadata read-only is added automatically). Nothing else, and no account permissions.
- **Where can this GitHub App be installed?** **Any account.** This makes the App public, which other people need in order to sign in with it (GitHub answers 404 to anyone but the owner for a private App). It doesn't give anyone access to this repository: the admin API only works with `REPO` and checks every save against `content/access.json`. An App created as private can be switched under **Advanced → Make public**.

Then, on the App's page:

1. Note the **App ID** and the **Client ID**.
2. **Generate a new client secret** and copy it.
3. **Generate a private key**. A `.pem` file downloads.
4. **Install App** → your account → **Only select repositories → world-globe-embed**.

### 3. Repository secrets and variables

**world-globe-embed → Settings → Secrets and variables → Actions.**

Secrets:

| Name | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | the Cloudflare token from step 1 |
| `APP_PRIVATE_KEY` | the whole contents of the `.pem` file |
| `APP_CLIENT_SECRET` | the App's client secret |
| `SESSION_KEY` | a long random string (at least 32 characters). Changing it later signs everyone out. |

Variables:

| Name | Value |
|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | your Cloudflare account id |
| `APP_ID` | the App ID |
| `APP_CLIENT_ID` | the Client ID |
| `ADMIN_API_URL` | `https://admin-api.garmeley.com` |
| `API_DEPLOY_REQUIRED` | `true` once the API is live: `admin-api.yml` then fails on `main` when a secret or variable above is missing, instead of skipping its deploy with a notice. Optional |

### 4. Site address (editor.garmeley.com)

The whole site (viewer, embeds and admin page) is served at `editor.garmeley.com`. The build uses relative paths, so nothing in the code changes.

1. **Cloudflare → garmeley.com → DNS → Add record:** type `CNAME`, name `editor`, target `flanz1.github.io`, proxy status **DNS only** (grey cloud), so GitHub can issue the certificate.
2. **GitHub → your profile Settings → Pages → Add a domain:** `editor.garmeley.com`. Add the TXT record GitHub shows in Cloudflare DNS, then **Verify**. This stops anyone else's Pages site from claiming the name.
3. **world-globe-embed → Settings → Pages → Custom domain:** `editor.garmeley.com` → **Save**. Once the certificate is ready (a few minutes up to an hour), tick **Enforce HTTPS**.

Old `https://flanz1.github.io/world-globe-embed/...` links, including iframes already pasted into notes, are redirected by GitHub to the same path on `editor.garmeley.com`, so they keep working. Embed codes copied from the admin page from now on use the new address.

### 5. Deploy

**Actions → Admin API → Run workflow** (on `main`: a run on another branch only tests), then **Actions → Deploy → Run workflow** (so the admin page is rebuilt with `ADMIN_API_URL`). Open the admin page and sign in.

### 6. Lock it down

Once you've signed in through the new page:

1. **Settings → Collaborators:** remove everyone except yourself. Contributors don't need write access any more; the repository is public, so they can still read and fork it.
2. **Settings → Rules → Rulesets:** protect `main` (require a pull request, block force pushes and deletion) with the GitHub App as the only bypass. The admin page and Process maps both push as the App, so they keep working.

## Running the API locally or in tests

`tests/worker-*.test.ts` (one file per Worker module, setup in `tests/worker-harness.ts`) run the real handler in Node against the in-memory GitHub in `scripts/e2e/lib/mock-github.mjs`, through the admin page's own client. The browser checks (`npm run e2e:*`) do the same inside Playwright. The schema validators the Worker uses are generated: after changing `schema/region.schema.json` or `schema/access.schema.json`, run `npm run worker:validators` (a test fails if you forget).

## Trash (Recently deleted)

Deleting a region, a map pin or a route is a commit that removes its file, so nothing extra is stored for the trash: the Regions tab's "Recently deleted…" button lists the deletes of the last 3 days from the save log (`src/shared/trash.ts`, `src/admin/trash.ts`) and "Restore" saves the file back as it was in the commit before the delete (a normal save, so the usual rules apply). After 3 days an item just drops off the list; the file stays in git history, where the repository owner can still recover it. A restored region keeps its creator: its creator can restore it, and so can anyone who has both "Edit others' regions" and "Delete others' regions" (the owner too); the legacy-region case (no creator recorded) is the owner's. A new region with the same id, or one that was deleted and saved again, blocks the restore.

## Save log (`GET /history`)

The admin API serves the saves (commits) on the content branch, shaped for the admin page: `GET /history?path=content/regions/<id>.json&limit=20&page=1&files=1`. Everything is optional: `path` (anything under `content/`, default all of it), `limit` (up to 50, or 20 with `files=1`), `page` to go back in time, and `files=1` to include each save's changed files, and `since` (an ISO time) to leave out older saves. The answer is `{ entries: [{ sha, parent, date, author: { login, id }, message, files? }], next }` (types and helpers in `src/shared/history.ts`; client `GitHub.history()`), newest first. Anyone on the admin list may read it. `GitHub.readFileAt(path, sha)` reads a file as it was in one of those saves. The Regions tab's version history and the activity feed both build on this.
