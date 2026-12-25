# Development

Working on the code: local commands, the repository layout, how a page loads, and where the other developer docs are.

Part of the World globe embed documentation: [README](../README.md) · [User manual](manual.md) · [Setup](setup.md) · [Development](development.md).

## Local development

Requires Node 22+. On Fedora: `sudo dnf install nodejs`. All commands are for the fish shell.

```fish
git clone https://github.com/Flanz1/world-globe-embed.git
cd world-globe-embed
npm ci

npm run dev                  # http://localhost:5173/v/inara/ and /admin/
npm run check                # typecheck + lint + tests
npm run validate             # check content/slots.json and content/maps
npm run build                # production build into dist/ (validate, then build:site; CI runs the two apart)
npm run preview              # serve dist/ at http://localhost:4173/v/inara/

# Process images sitting in content/incoming/ locally (CI normally does this)
npm run process-maps

# After re-uploading a map image: where the old image sits in the new one, drift check, manual fix or undo (see --help)
npm run align -- detect old.png new.png --preview preview.png
npm run align -- check <map-id>

# Regenerate the procedural sample map
npm run sample

# Retake the screenshots in docs/img/ (headless Chromium against a throwaway copy of the site; a few minutes)
node --import tsx scripts/readme-shots.mjs

# Build as the workflow does, with an explicit base path
env BASE_PATH=./ npm run build

# Cold-load timings in headless Chromium, with the embed in a cross-origin iframe
# (Playwright is a dev dependency; Chromium once with `npx playwright install chromium`)
npm run build; and npm run measure

# The admin page's repo comes from GITHUB_REPOSITORY (set automatically in Actions)
set -x GITHUB_REPOSITORY Flanz1/world-globe-embed
npm run build
set -e GITHUB_REPOSITORY

# Find the embeds of this site in the wiki's published notes (what the admin page's "Used in N notes" shows); reads only
env EMBED_USAGE_SITE=https://wiki.garmeley.com npx tsx scripts/embed-usage.ts --out dist/usage.json

# Point the admin page at an admin API (worker/). The branch it writes to is the API's BRANCH setting;
# the save chip in the page's header shows a "Branch …" tag when that isn't the default branch.
env VITE_ADMIN_API=https://admin-api.garmeley.com npm run build

# Timings for a region embed (globe, then flat)
env SLUG=inara QUERY='region=old-kingdom' npm run measure
env SLUG=inara QUERY='region=old-kingdom&view=flat' npm run measure

# Browser checks: each suite builds a throwaway copy with test content (removed again when the suite exits) and drives
# the embeds or the admin page in headless Chromium against a fake GitHub API (nothing is pushed).
# Screenshots and report.json go to .e2e/<suite>/. `npm run e2e` runs every suite, `npm run e2e -- <name> …` just those named.
npm run e2e -- regions       # the Maps tab and the region editor: draw, save, combine, history, conflicts; .e2e/regions/
npm run e2e -- region-embed  # region embeds in a page on another origin: label, lock, legend, alignment shots; .e2e/region-embed/
npm run e2e -- layers     # layered parts and colour folders (embeds and editor), moving parts; .e2e/layers/
npm run e2e -- cut        # Cut and Split in the region editor (holes, splits, zones, antimeridian); .e2e/cut/
npm run e2e -- locks      # locked parts in the region editor: no moving, vertices and midpoints still edit; .e2e/locks/
npm run e2e -- snap       # snapping, border tracing, attached vertices, national/provincial borders; .e2e/snap/
npm run e2e -- coast      # coast snapping and tracing on a test island (river, lake, sea lettering); .e2e/coast/
npm run coast             # (re)trace the coastline of base maps already processed: npm run coast -- <map-id> [--mask mask.png]
npm run e2e -- tiers      # which texture sizes load, and in what order (1024 → 4096 → 8192 when zoomed in)
npm run e2e -- tiles tiles-flat tiles-fetch  # close-up tiles at max zoom: globe, flat, failed requests (synthetic 32768 map; env TILES_MAP=your.jpg for your own)
npm run e2e -- upload     # a big admin upload in 8 MB parts, with the progress bar (env UPLOAD_FILE=your.jpg for your own)
npm run e2e -- view       # a slot's default view (globe or flat) in the embed and the admin preview
npm run e2e -- ruler      # the real-size ruler in the embed, and the world size in the admin preview
npm run e2e -- inset      # the locator inset of region embeds: params, globe and flat, corners, theme; .e2e/inset/
```

### Layout

```
content/
  slots.json            which base map each embed shows, plus per-slot defaults
  maps/<map-id>.json    base map metadata (written by process-maps)
  regions/<id>.json     maps (GeoJSON Features: borders, if any; written by the admin editor; the admin page calls these "maps")
  pins/<id>.json        map pins (one GeoJSON Point per file, each on a map; placed with the map editor's Pin tool)
  routes/<id>.json      routes (one GeoJSON LineString or MultiLineString per file, each on a map; drawn with the map editor's Route tool)
  categories.json       map folders (admin only)
  access.json           who may use the admin page and what they may do
  incoming/             drop new images here
public/maps/<map-id>/   processed WebPs: <hash>-1024.webp, -2048, -4096, -8192, tiles <hash>-16384-<col>-<row>.webp, -32768-…, and the coast file (written by process-maps)
schema/                 JSON schemas for every content file
src/viewer/             the embed: boot.ts (tiny inline script), globe.ts (Three.js, loaded with import()), flat.ts (2D, no Three.js), pins, routes, ruler
src/shared/             code used by the viewer, admin page, Worker and build: geometry, region painting, access rules, page template
src/admin/              the admin page (admin/index.html is the page); editor/ is the map editor
worker/                 the admin API (Cloudflare Worker): sign-in, permission checks, the only writer to the repo
scripts/                processing, validation, page generation, sample, measurement; scripts/e2e/ are the browser suites, scripts/e2e/lib/ their shared helpers
tests/                  unit tests (vitest)
docs/                   see below
.github/workflows/      ci.yml (PR checks), e2e.yml, e2e-nightly.yml, deploy.yml, process-maps.yml, admin-api.yml (Worker tests on PRs, deploy on main), health.yml, diagrams.yml, copies.yml, wiki-theme.yml
.github/actions/setup/  the Node + npm ci setup every workflow job runs after its checkout
```

### More documentation

- [docs/architecture.md](architecture.md): how the viewer, admin page, Admin API and build fit together, and how data flows.
- [docs/architecture/](architecture/README.md): the architecture diagrams (system context, embed contract, runtimes, folder rules, data flow, sign-in, save, page load, editor) and the architecture review.
- [docs/content-model.md](content-model.md): every content file and how slots, base maps, maps, pins, routes, categories and access relate.
- [docs/worker-api.md](worker-api.md): the Admin API's routes, rules, bindings and limits.
- [docs/modules.md](modules.md): one line per source file.
- [docs/admin-access.md](admin-access.md): setting up and using contributor roles.
- [docs/parallel-work.md](parallel-work.md): working on several branches at once, adding e2e suites.
- [docs/design-guide.md](design-guide.md): the admin page's design rules.

### How a page loads

1. `v/<slot>/index.html` is generated at build time. Its CSS, the slot config and a blurred LQIP of the base map (about 1 KB) are inlined, so the first paint shows a globe-shaped poster with no extra request.
2. The inline boot script reads the page's config and the URL parameters and starts what can load in parallel: the 1024px texture (already requested thanks to `<link rel="preload">`), `regions/<id>.json` for a map embed and `pins/<slot>.json` when pins show. It also preloads the code of the viewer it is about to start and of the optional parts this embed uses. A map's centre and zoom are inlined in the page, so the first frame is already centred on it.
3. After first paint it `import()`s one of two viewers. With `view=flat` that is the flat 2D viewer (`flat.ts`: a 2D canvas, no WebGL and no Three.js). Otherwise it creates a WebGL2 context and imports the globe (`globe.ts` and Three.js). Without WebGL2 it opens the same page with `view=flat` instead, minus the *Show globe* button. If a viewer fails to load, it shows the 2048px base map as a plain image.
4. The viewer imports the optional parts only when the embed uses them: the region UI (`region-kit.ts`), pins and the locator inset alongside the first texture, the route code when the embed shows routes, and the ruler in the background when the slot has a world radius. `facts/<id>.json` is fetched only when a reader clicks a part of a map. The whole sequence is in [diagram 8](architecture/08-embed-page-load.md).
5. The viewer crossfades in over the poster with the 1024px texture. It then loads the 2048px texture, or 4096px on large, high-DPI desktop screens or when zoomed in, and crossfades to it.
   - Zoomed in further (a small map embed, or zooming in by hand), it loads in two stages: the 4096px texture first, then the 8192px one, if the base map has it. This holds for both viewers. The globe asks for each stage as early as it can: the first before its first frame, the next while the one before still fades in (unless the embed is off screen).
   - At (or near) the closest zoom, a base map with close-up tiles goes from the 4096px texture straight to the tiles under the view, without the 8192px one. So does a view a little further out if at most four tiles fill it, as in a small embed, because they take far less memory (`closeUp` in `src/shared/tiers.ts`). The 16384 tiles load first, then the 32768 ones on big or high-DPI screens. Only the few tiles on screen load (2048 px each, usually 50–300 KB), at most 16 are kept, and panning loads the next ones. A tile that fails is asked for once more, then left out.
   - 8192 and the tiles are desktop only. Phones, devices that report under 4 GB of memory (Brave's randomized value is ignored), and GPUs whose largest texture is under 8192 stay at 4096. If the GPU runs out of memory, the embed keeps what it has.
   - Once the base map is up and the browser is idle, a map embed draws its [locator inset](manual.md#locator-inset) from the 1024px texture already downloaded (no extra request).
6. The globe renders only while something moves, and pauses completely when it's scrolled out of view or the tab is hidden. The flat view draws only when something changes.
