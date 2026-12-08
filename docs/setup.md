# Setup (repository owner)

One-time setup of the repository, the admin API and the site, and keeping GitHub Pages within its limits.

Part of the World globe embed documentation: [README](../README.md) · [User manual](manual.md) · [Setup](setup.md) · [Development](development.md).

## One-time setup (repo owner)

1. **Enable Pages:** go to **Settings → Pages → Build and deployment → Source** and pick **GitHub Actions**. On a free account the repo has to be public for Pages.
2. **Allow the workflows to commit:** go to **Settings → Actions → General → Workflow permissions**. The default read-only setting is fine, because each workflow asks for the permissions it needs. If your account forces something stricter, choose **Read and write permissions**.
3. **First deploy:** push to `main`, or run **Actions → Deploy → Run workflow**.
4. **Add collaborators:** go to **Settings → Collaborators → Add people**. On a personal account, collaborators get write access to the whole repo, which is why the embed lives in its own repo and not in the app's.
5. **Custom domain (optional):** go to **Settings → Pages → Custom domain**. The build only uses relative URLs, so nothing in the code needs to change.

### Admin access

People sign in with their GitHub account; there are no tokens to create. Each person gets permissions in the admin page's **Users** tab: **Base maps & slots** (only for people you tick it for), **Create maps** (and change their own), **Edit others' maps**, **Delete others' maps** and **Manage users**. Every map records who created it, and the Maps tab can filter and sort by creator.

The rules are enforced by the admin API (`worker/`, a Cloudflare Worker), which is the only thing that writes to the repository, as the site's GitHub App. The page keeps only the API's 12-hour session, in `sessionStorage`, refuses to run inside a frame, and ships a strict Content-Security-Policy. Setup, the permission rules and how to add people: [docs/admin-access.md](admin-access.md).

## GitHub Pages limits and pruning old base maps

- The published site can be up to **1 GB**, a single file up to **100 MB**, and there's a soft cap of **100 GB/month** of bandwidth. A 4096×2048 base map is usually 0.3 to 3 MB for all three sizes, so hundreds of base maps fit. An 8192×4096 upload adds an 8192 texture, typically 2 to 4 times the size of its 4096 one (so a few MB), which only zoomed-in desktop viewers download. Close-up tiles add about 6 MB (16384) and 23 MB (32768) per detailed base map on the site, but a viewer only downloads the few under the view.
- The **repo** should stay under about 1 GB too. Every upload stays in git history, which is why the admin page downscales before uploading.

**To remove a base map you no longer use:** make sure no slot uses it (`npm run validate` or the deploy will tell you), then delete both `content/maps/<id>.json` and the folder `public/maps/<id>/`. On GitHub, open the file or folder, click **⋯ → Delete**, and commit. The next deploy drops it from the site.

Deleting files doesn't shrink git history. If the repo itself ever gets too big, the history can be rewritten with `git filter-repo`, but that's a last resort, and every collaborator has to re-clone afterwards.
