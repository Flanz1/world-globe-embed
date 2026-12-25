# Module map

One line per source file: what it is for. The first comment in each file says more. Files are grouped by where they run; see [architecture.md](architecture.md) for how the parts fit together, and the [diagrams in architecture/](architecture/README.md) for how they depend on and talk to each other. Test files are not listed (`tests/` mirrors `src/` by name); each `scripts/e2e/*.mjs` starts with a header describing its suite, and the helpers the suites share (fixture, browser harness, in-memory GitHub, ports, Regions-tab steps, CI timeouts) are in `scripts/e2e/lib/`.


## Viewer (`src/viewer/`)

| File | Purpose |
|---|---|
| `src/viewer/boot.ts` | Tiny inline boot script, compiled to an IIFE and inlined into every slot page: poster, query params, starts loading the viewer. |
| `src/viewer/common.ts` | What the globe and flat viewers both need: decoding a texture, releasing a bitmap, the phone check, changes of the screen's pixel density, the fullscreen button, the "hires" state, and the start and end of `start()`: `loadParts()` (the lazy region kit, pins and inset) and `showInteractive()`. |
| `src/viewer/contract.ts` | The JSON inlined into each slot page (`#wge-data`): the shape the page generator writes and the boot script and viewers read; and the `wge-` postMessage types (preview, region, pins, theme). Types only: the admin page imports it with `import type`. |
| `src/viewer/flat-grid.ts` | The flat viewer's grid: the globe's 15° lines drawn where they fall on the map image, and the grid button that turns them (and the grid legend) on and off. |
| `src/viewer/flat-input.ts` | The flat viewer's input: drag to pan, pinch and wheel to zoom about the pointer, while the view is unlocked; no inertia. |
| `src/viewer/flat-textures.ts` | The flat viewer's map image: the first 1024 px texture, sharper textures as the view asks for them, and close up the tiles under the view. |
| `src/viewer/flat.ts` | The flat (2D) viewer for view=flat. |
| `src/viewer/globe-overlay.ts` | The globe's region overlay: the region painted into the map's UV space on a patch of the map's sphere band around it (`overlay-patch.ts`), or on all of it with `?dim=1`, near a pole or right round the world (by `overlay-worker.ts`, or on the main thread without workers), and the region's labels, legend and visibility switches. |
| `src/viewer/globe-tiles.ts` | The globe's tile layers above 8192 (see shared/tiles.ts). |
| `src/viewer/globe.ts` | The 3D globe, ported from GlobePanel in Fantasy-World-Visualizer (src/App.jsx) as plain TypeScript with no React. |
| `src/viewer/gpu-sync.ts` | Checks a big texture upload for GPU out-of-memory without stalling the page (a WebGL fence, then `getError()` once it has signalled), one upload at a time. |
| `src/viewer/overlay-patch.ts` | Which part of the globe the region overlay covers (the globe mesh's cells around what is painted), how many pixels it gets, and painting that cut of the world picture; for `globe-overlay.ts` and `overlay-worker.ts`. |
| `src/viewer/overlay-worker.ts` | Paints the globe's region overlay off the main thread (`OffscreenCanvas`), so rasterising fills, hatching and borders never blocks dragging or zooming. |
| `src/viewer/inset.ts` | The locator inset: a small orthographic globe in the corner of a region embed (or any embed with ?inset=1) showing where the region lies and what the main view shows, drawn on a 2D canvas from the 1024 px texture the embed already has; shared by the globe and flat viewers through one hook each. |
| `src/viewer/pins.ts` | Map pins in the embed, shared by the globe and flat viewers: ?pins=1 (or a region's id, ?pins=holy-sites, for that map's own pins; a region embed shows its own pins and its layers' by itself, stacked regions each one's own) fetches pins/<slot>.json and draws each pin as a small round marker on top of the map and the regions. |
| `src/viewer/route-load.ts` | Loads the embed's route layer only when the embed shows routes the slot has (a map's own and its layers', ?pins=<map id>, ?routes=) (the slot page's route summary), so embeds without routes never fetch routes/<slot>.json or the route code. |
| `src/viewer/routes.ts` | Routes in the embed, shared by the globe and flat viewers: lines drawn on a 2D canvas over the map (great circles, styled by kind, redrawn sharp every frame, wrapped on the flat map), a focusable handle per route, the hover name, the card (kind, length, travel times, description, note link) and the legend's kind switches. |
| `src/viewer/region-cache.ts` | The flat map's region layer, kept on its own canvas and repainted only when the region, the view or the canvas size changes (moved or scaled into place while a drag or a zoom is under way). |
| `src/viewer/region-card.ts` | Region cards: clicking a part of a region embed opens a small card (a sheet from the bottom edge on phones) with its area (km² and share of the world), the regions it borders and the pins inside it, read from the build-time facts/<region>.json. |
| `src/viewer/region-kit.ts` | Everything a region embed adds to both viewers (lock, labels, legend and layer switches, facts card, region painting), in one chunk that plain embeds never load. |
| `src/viewer/region-labels.ts` | The region labels in the embed (globe and flat): an HTML label per labelled part, placed from its label point, sized to the part, kept clear of the buttons, the legend and each other, with one layout read per frame. |
| `src/viewer/region-layers.ts` | Stacked regions and layers in the embed (globe and flat): which members exist in the embed's year and which are switched off (the region to paint), the main legend list, and the legend's layer switches. |
| `src/viewer/region-legend.ts` | The region legend in the embed (globe and flat): colour rows and layer switches in the left-edge stack, a chip with its row count that opens as a panel over the map on small embeds. |
| `src/viewer/region-plan.ts` | The boot script's region planner (pure, bundled into the inline boot script): from the slot's region index, the start year and the URL (`?region=`, `?regions=`, `?under=`, `?pins=`, …), which region or era and which stacked regions and underlays to fetch, the pins they bring, the legend's layers and the framing. |
| `src/viewer/region-ui.ts` | Region embed UI shared by the globe and flat viewers: the view lock and the "Map not found" note; re-exports the labels, legend and layer switches (`region-labels.ts`, `region-legend.ts`, `region-layers.ts`), so importers use this one file. |
| `src/viewer/ruler-lazy.ts` | The ruler button without the ruler: shows it when the slot has a world radius and loads `ruler.ts` only then, in the background. |
| `src/viewer/ruler.ts` | The embed's ruler: a reader tool (corner button) that measures distance along the globe's surface and the area of a shape, in km or miles, using the world radius an admin set for the slot. |
| `src/viewer/timeline.ts` | The embed's date: the current date and its listeners, and the timeline scrubber at the bottom centre (one evenly spaced stop per timeline date and per change of what is shown, the date's name or written date as the readout, earlier/later buttons, keyboard, mouse wheel) shown when the slot has a timeline and something shown is dated; swaps the maps of a region made at several dates, fetching each file once. |
| `src/viewer/compact.ts` | What small embeds share: asking and watching a media query, and closing a popup on a press outside or Escape. The thresholds themselves (under 480 px wide or 360 px tall: the legend is a chip; 480 px wide or less: the part card is a sheet) are in `src/shared/compact.ts`. |
| `src/viewer/stack.ts` | The left-edge stack (top-left on phones) of "what's shown" panels in the embed: keeps the region legend and pin kind filter in one column so they never overlap. |

## Shared (`src/shared/`)

| File | Purpose |
|---|---|
| `src/shared/access.ts` | Who may do what on the admin page: the permission names, the presets the Users tab offers, and the rules the admin API (worker/) applies to every change before it reaches the repository. |
| `src/shared/activity.ts` | Pure helpers for the admin Activity tab (kept apart from the DOM code so they can be unit tested). |
| `src/shared/borders.ts` | Shared borders: lines two parts of a region share exactly. |
| `src/shared/categories.ts` | Region categories: the folders the admin page's Regions tab sorts regions into (content/categories.json), and which top-level folder a region is in. |
| `src/shared/clash.ts` | Where parts overlap ("clash"): shared by the editor, the build and the renderers. |
| `src/shared/coast.ts` | Coastlines of a map, for snapping region edges to the shore in the admin editor. |
| `src/shared/combine.ts` | Combining several saved regions into one new region. |
| `src/shared/content-rules.ts` | `fileProblems`: the rules a region, pin or route file must follow beyond its schema (geometry, legend, parts, dates; pin and route checks), used by both `npm run validate` and the admin API's commit review. |
| `src/shared/eras.ts` | A map at several dates: region files of one group (`eraOf` its base), each tied to the date it starts at and shown until the next starts. Finding the group and the map of a date, the derived ends for the build, copying a map to another date ("Add this map at another date…"), and the validation rules. |
| `src/shared/embed-theme.ts` | The embed's own UI colours (corner buttons, legend, cards, ruler): four base tokens, taken from the URL, the host page's `wge-theme` message or the reader's light/dark setting, with defaults built from `wiki-theme.gen.ts`. No DOM; hand-kept copy shared with fantasy-timeline. |
| `src/shared/embed.ts` | Embed snippets for regions. |
| `src/shared/facts.ts` | Region facts, worked out at build time: each part's share of the world, the regions it borders (shared edges) and the pins inside it; also parses the file the embed fetches. |
| `src/shared/flat-tiles.ts` | The close-up tile layer of a flat map on a 2D canvas (tile levels above 8192, see tiles.ts), for the flat embed and the admin region editor. |
| `src/shared/gaps.ts` | Gaps and slivers between neighbouring regions of one group: unclaimed strips and small pockets, thin overlaps. Draws only the blocks of the map where two borders nearly meet, at half a map pixel, and measures how thick each unclaimed or overlapping stretch is. Pure; also runs in small steps for the page. |
| `src/shared/geo-caps.ts` | Polar caps for geo.ts: rings that wind around a pole (cap edges, closing over the pole), hole shifts and longitude bounds. Re-exported from geo.ts. |
| `src/shared/geo-lon.ts` | Longitude wrapping for geo.ts: wrapping, unwrapped rings, rounding to the stored decimals. Re-exported from geo.ts. |
| `src/shared/geo-planar.ts` | Planar helpers for geo.ts (on unwrapped rings: area, crossings, point in ring) and winding. Re-exported from geo.ts. |
| `src/shared/geo-simplify.ts` | Simplification and smoothing for geo.ts (Douglas-Peucker, Chaikin), keeping polar cap edges. Re-exported from geo.ts. |
| `src/shared/geo-sphere.ts` | Spherical helpers for geo.ts: unit vectors, angles, areas, centroid and bounding cap on the sphere. Re-exported from geo.ts. |
| `src/shared/geo.ts` | Small geometry toolkit for regions, shared by the validator, the page generator, the viewer and the admin editor. |
| `src/shared/compact.ts` | The two size thresholds of a small embed, as media queries, read by the embed's CSS and scripts. |
| `src/shared/groups.ts` | Layer groups: hand-picked sets of underlay regions shown as one legend section with one switch, each bringing its own pins (replacing the older flat `under` list while still loading it). |
| `src/shared/hct.ts` | HCT colour space (hue and chroma from CAM16, tone = CIE L*) and the Material You (M3) colour scheme the admin page and editor use. |
| `src/shared/health.ts` | Content health check: finds regions on another map than their slot shows, pins that belong to no map or to a map that doesn't exist, regions in no folder, empty colour folders and regions near the vertex limit; gaps and slivers when asked for. Pure; the Health tab and scripts/content-health.ts both use it. |
| `src/shared/health-gaps.ts` | The gap and sliver check of the health check: which regions are compared (same slot, map and top-level folder; linked regions left out) and how a finding is worded, with km² from the slot's radius. |
| `src/shared/history.ts` | The save log: who changed what in content/, and when, as the admin API's GET /history serves it. |
| `src/shared/ids.ts` | `ID_PATTERN`: what a map, pin, route, slot, base map or folder id may be (the pattern the schemas spell as a string); the build, the pages and the admin API all test ids with it. |
| `src/shared/inset.ts` | The locator inset's maths: its size for an embed, the orthographic projection, a region's rings on the disc, and the outline of what the globe or flat view shows. |
| `src/shared/json.ts` | Region files as text: pretty-printed JSON, except that a position stays on one line. |
| `src/shared/label-place.ts` | Where and how a region label sits: visual centre of each part (with size and long-axis direction for narrow parts) in flat lon/lat, projected by both viewers. |
| `src/shared/live.ts` | "Not live yet": which saves came after the live commit (version.txt), what they changed (regions, pins, slots), the deploy-time estimate and the re-check delay. |
| `src/shared/measure.ts` | Real-size maths for the embed's ruler and the editor's area readout. |
| `src/shared/page.ts` | Renders the static HTML for one slot (/v/<slug>/index.html). |
| `src/shared/outline.ts` | A map drawn small: its outline as one SVG path (`outlinePath`) or its pins as dots (`pinDots`) in a 160×100 box, plus the names tiles show (`displayName`, `tileTitle`). Used by the atlas page and the admin page; no DOM. |
| `src/shared/params.ts` | Reads and normalises the embed's query parameters (`grid`, `bg`, `zoom`, pole padding, …) and the slot defaults they override. |
| `src/shared/pin-icons.ts` | Pin icons: line drawings in a 24×24 box, built as SVG elements (never from strings of markup). |
| `src/shared/pins.ts` | Map pins: single places (a city, a ruin, a battle site…) on a slot's map. |
| `src/shared/route-draw.ts` | Drawing routes on a canvas (a kind's stroke, its dark casing, march arrowheads) and the small SVG line samples for legends and lists; shared by the embed and the admin page. |
| `src/shared/routes.ts` | Routes: lines on a slot's map (roads, trade routes, rivers, sea lanes, army marches, pilgrim paths). Kinds and their line styles, the checks the schema can't express, the embed file, great-circle paths, length, midpoint and wrapping maths. |
| `src/shared/raster.ts` | Draws a region onto a 2D canvas: fills, layered parts, contested stripes and borders. |
| `src/shared/raster-trace.ts` | Traces a region onto a canvas path for raster.ts: rings unwrapped across the antimeridian, once per copy of the world, with the copies off the canvas culled. |
| `src/shared/region-frame.ts` | Framing a region: where the globe faces and how far in for a region or some pins, the inline index entry, and the flat view's fit. Re-exported from region.ts. |
| `src/shared/region-id.ts` | Region ids: slugs from names, free ids (unique, random, copies) and the name shown for an id. Re-exported from region.ts. |
| `src/shared/region-limits.ts` | A region's id pattern, colour pattern and size limits (name, legend, labels, province borders), in a leaf module so region.ts and region-parse.ts share them without a cycle. Re-exported from region.ts. |
| `src/shared/region-parse.ts` | Region data from outside the page (a fetched file, a postMessage, province borders): checked and copied, or null. Re-exported from region.ts. |
| `src/shared/region-paint.ts` | Turns a region into what raster.ts paints: a colour per part, which parts overlap which, and the contested land where parts of different colours overlap. |
| `src/shared/region.ts` | Region types and helpers shared by the build, the viewer and the admin page. |
| `src/shared/rename.ts` | Changing a region's id (its file name, and so the `?region=<id>` of every embed that shows it), rewriting the references to it, its pins' `region` included. |
| `src/shared/schema-errors.ts` | Schema errors in words: where in a file and what is wrong, as `npm run validate` lists them and the admin API returns them with a refused save or suggestion. Typed by shape, so it imports no Ajv (the Worker bundles it). |
| `src/shared/timeline.ts` | Dates on regions, pins and routes (`from` inclusive, `to` exclusive) and a slot's timeline. Date numbers (year, month and day in one number), typed dates and `?year=`, the slot's calendar (months, formats) and the names its timeline gives dates, `activeAt`, overlap, the scrubber's stops, and the checks. Pure, generic over anything with `from`/`to`. |
| `src/shared/storage.ts` | `tryStorage(fn, fallback)`: every localStorage and sessionStorage use goes through it, so blocked storage (a private window, blocked site data, a sandboxed frame), which throws even when `localStorage` is only read, falls back instead. No DOM of its own. |
| `src/shared/theme-prefs.ts` | The colour theme of an account (accent seed + light/dark/system), as the admin page and the admin API both see it. |
| `src/shared/tiers.ts` | Which texture to load next, and when tiles take over from whole textures. |
| `src/shared/tiles.ts` | Tile levels above 8192: the map at 16384 (and 32768) px wide, cut into square tiles, so a zoomed-in view loads only the few tiles it shows instead of a whole texture of half a gigabyte or more. |
| `src/shared/trash.ts` | The trash for deleted regions and map pins (a region's pins deleted with it are listed under it and restored with it). |
| `src/shared/types.ts` | Shapes shared by the viewer, the build scripts and the admin page. |
| `src/shared/usage.ts` | Embed usage: parses embed addresses of this site found in Obsidian notes (slot, region, regions, pins, routes, view, other params), the usage.json shape, which notes use what, and which embeds are broken. |
| `src/shared/wiki-theme.gen.ts` | Generated by scripts/sync-wiki-theme.mjs, never edited by hand: the wiki's colours (panel, text, accent, text on the accent, light and dark) read from its `quartz/styles/custom.scss`, and the wiki commit they come from. The embed's default colours are built from them (docs/wiki-theme.md). |
| `src/shared/warp.ts` | Warping regions and pins from one drawing of a world onto another: a thin-plate spline (or straight affine fit) from matched point pairs, with edges split only where the bend needs it. |

## Admin page (`src/admin/`)

| File | Purpose |
|---|---|
| `src/admin/account-menu.ts` | Account menu behind one header button (signed-in account / repository info and Sign out). |
| `src/admin/activity.ts` | Activity: who saved, moved or deleted what, from the admin API's save log (GET /history). |
| `src/admin/admin.css` | The admin page's one stylesheet link: imports the files under `src/admin/css/` in cascade order. |
| `src/admin/css/tokens.css` | The Material You (M3) colour roles (the Rosé Pine default, light and dark, checked against `src/shared/hct.ts` by tests/theme.test.ts) and the `:root` helpers: state layers, the tick, the shadow, the map background. |
| `src/admin/css/base.css` | Shared components: page basics, cards, buttons, text fields, menus, badges, dialogs, switches, Not live yet and usage lines, and the touch hit areas. |
| `src/admin/css/shell.css` | The frame: header with the save chip, theme controls and Account; the navigation rail (a bottom bar on phones); the Activity · Deploys · Checks popup; Back to top, the snackbar and the error banner. |
| `src/admin/css/maps.css` | The Maps tab: folder tree, inspector, map cards, bulk selection bar, Combine, history, suggestions, Recently deleted and Change id. |
| `src/admin/css/editor.css` | The map editor: its dialog, tool rail, inspector sheet, panels on the map, pins, routes, comments, legend names and Help. |
| `src/admin/css/base-maps.css` | The Base maps tab: slots, base maps, the upload form, the slot preview dialog and Warp. |
| `src/admin/css/health.css` | The Health tab. |
| `src/admin/css/users.css` | The Users tab. |
| `src/admin/css/signin.css` | The sign-in and Waiting for access cards. |
| `src/admin/back-to-top.ts` | "Back to top" pill on phones that appears after scrolling past the first screen of the Regions tab. |
| `src/admin/base-maps.ts` | The Base maps tab: the slot cards and base map cards, the slot settings page (`#maps/slot/<slug>`, followed with `onRoute`), the + Slot… and Upload base map… dialogs and renaming a base map. `main.ts` hands it the loaded slots and base maps with `initBaseMaps`. |
| `src/admin/slot-settings.ts` | The form of the slot settings page: live preview iframe, View / Base map / Scale and travel groups, the unsaved-changes bar and *Save to slot* (hands a `SlotPatch` to `base-maps.ts`). `preview.ts` is only a base map card's Preview. |
| `src/admin/blob-store.ts` | The map, pin and route files this browser has already downloaded, kept in IndexedDB between visits (per repository, by blob SHA, only while the branch lists them; emptied on sign-out). Optional: without it, or with an entry that isn't what its SHA names, the page downloads as before. |
| `src/admin/bulk.ts` | Bulk-selection mode (state and bottom action bar) shared by the Regions tab and the region editor's Pins list. |
| `src/admin/categories.ts` | Region folders (categories) on the admin page: the state (content/categories.json), who may change what, and the dialogs to add, rename, reorder, move and delete folders and to move regions between them. |
| `src/admin/comments.ts` | Reviewer comments on the admin page: one list read once and kept up to date by the person's own actions (never polled). |
| `src/admin/dates.ts` | From/Until date fields shared by the region editor and the pin and route forms: typed dates, how they read in the slot's calendar, and the timeline's dates as suggestions. |
| `src/admin/timeline-settings.ts` | The slot settings' Timeline row: the timeline's dates and their names, the calendar's months, how dates are written, and the date embeds open at. |
| `src/admin/dom.ts` | Tiny DOM helpers for the admin page. |
| `src/admin/editing.ts` | A live link to the admin API's "who has a region open" room (worker/src/presence.ts). |
| `src/admin/editor-route.ts` | The map editor's address (`#regions/<id>/edit`): `enterEditor` (openEditor puts the address in place and leaves it on close), `initEditorRoute` (a reload, a link or Forward opens the map through regions.ts `openRegionById`; browser Back asks the editor to close), `focusMapRow`. |
| `src/admin/folder-dialogs.ts` | What region folders share: reading and optimistically saving their file, the name and move-folder dialogs, the delete confirmation text. |
| `src/admin/github.ts` | Minimal GitHub REST client for the admin page. |
| `src/admin/health.ts` | Health tab: lists what the content health check finds, from the regions, pins and folders already loaded (no extra requests); the gap and sliver search runs in slices after the tab is drawn, and each row names its maps and has one button, Fix in editor. |
| `src/admin/helpers.ts` | Small helpers with no DOM in them that several admin tabs share: the `updated` stamp, plural counts, the region colour fallback, a bounded-parallel loop and the blob-SHA parse cache regions and pins load through. |
| `src/admin/images.ts` | Same-origin map images for the admin page's canvases (thumbnails and the region editor), cached. |
| `src/admin/legend-names.ts` | "Legend names" dialog for a map's own `pinLegend` (the embed legend's title and per-kind labels), opened from the region editor's Pins section. |
| `src/admin/live.ts` | "Not live yet": reads the live site's version.txt and the save log, keeps what is waiting (re-checking version.txt while something waits), and gives the badges and the strip's "N changes waiting to go live · about 4 min". |
| `src/admin/main.ts` | Admin page: tabs, sign-in, the save chip, and loading what the tabs share (base maps, slots, then the tabs' own data). |
| `src/admin/map-badges.ts` | What needs a look on the Maps tab: Health notices, waiting suggestions and open comments counted per map and per folder, from what the page has already loaded. |
| `src/admin/map-saves.ts` | "Recent saves" in a picked map's detail pane: the last few saves of its file from the save log, and *Full history…*. |
| `src/admin/map-thumb.ts` | A map drawn small for the Maps tab (list rows, Grid tiles, folder pane): its outline in its own colour, or its pins as dots, as inline SVG. |
| `src/admin/maps-address.ts` | The Maps tab's part of the address: `#regions/<id>` picks that map, also on a reload or Back; `…/edit` belongs to the editor. |
| `src/admin/maps-keys.ts` | The Maps list's keyboard and touch handling, DOM only: the page keys (`/` search, `N` New map, `Delete`, `?`), the list keys (arrows, Home / End, Space, Enter, folders opening and closing), the roving Tab stop and `holdFocus` (keeps the focused row across a redraw), and the long press that ticks a row. |
| `src/admin/maps-overview.ts` | The Maps tab's detail pane when nothing is picked: one slot's (or every slot's) counts, what needs a look and the latest saves. |
| `src/admin/maps-toolbar.ts` | The Maps tab's toolbar row: New map, + Folder, search, Filter, Sort, the List / Grid switch (remembered per browser) and the ⋮ menu. |
| `src/admin/more-menu.ts` | Shared "More…" popover menu used by region and folder rows (keyboard navigation and viewport flipping). |
| `src/admin/optimistic.ts` | Optimistic saves for the admin page. |
| `src/admin/pins.ts` | Map pins on the admin page: places (cities, ruins, battle sites…) that belong to a map; loads them and saves, moves and deletes them (one commit per pin, batched for several) for the region editor, the Regions tab and Health. |
| `src/admin/routes.ts` | Routes on the admin page: lines that belong to a map; loads them and saves, moves and deletes them (one commit per route, batched for several) for the region editor, the Regions tab and Health. |
| `src/admin/routes.css` | Styles for the editor's Route tool: its form and the Routes list (imported by `editor/route-tool.ts`). |
| `src/admin/preview-pins.ts` | Sends this slot's pins and routes to a same-origin preview iframe, so the preview shows what the embed will (they aren't deployed yet), and works out which a map's preview shows (its own, and its layers' that start on). |
| `src/admin/preview.ts` | The admin page's preview dialog: shows the real viewer (preview/?map=<id>) in a same-origin iframe and adjusts pole padding live with postMessage, then optionally saves to a slot. |
| `src/admin/region-dialogs.ts` | Small dialogs for regions: embed code, rename, delete, preview, and a generic confirm. |
| `src/admin/region-eras.ts` | Dates on the Maps tab: the dates badge, a map's other dates listed indented under it, and the card's line about them. |
| `src/admin/region-filter.ts` | Search, creator filter and sorting for lists of regions. |
| `src/admin/region-history.ts` | Version history of one region: the saves that changed its file (who, when), a preview of an old outline dashed over the current one, and a one-click restore. |
| `src/admin/router.ts` | Addresses inside the admin page (`#<tab>/<part>…` in the URL hash): `parseHash`, `routeHash`, `currentRoute`, `navigate` (a new history entry, or `replace`) and `onRoute` for the screens that follow them. |
| `src/admin/regions-actions.ts` | The Maps tab's actions on one map: change its id (with the maps, pins and routes that refer to it), duplicate, the Combine dialog, edit together and linked maps, transfer, delete and its Undo. |
| `src/admin/regions-bulk.ts` | The Maps tab's selection: ticking several maps, the selection bar's Move to…, Recolour…, Combine…, Edit together and Delete…, the Delete key, and More → Rename… (a map's display name). |
| `src/admin/regions-card.ts` | The Maps tab's map card, the body of the detail pane: the thumbnail (outline, pins and routes over the base map), its facts, Edit / Suggest changes, Embed code, Preview and the More… menu. |
| `src/admin/regions-dnd.ts` | The Maps tab's folder arrows (open or shut, remembered in localStorage), dragging maps and folders onto folders, and pinning maps to the top of a folder. |
| `src/admin/regions-open.ts` | The Maps tab's ways into the editor: edit, suggest changes, review a suggestion, a new map (filed into the picked folder), and `openRegionById` for the Activity and Health tabs; fetches the editor in the background once the page has loaded. |
| `src/admin/regions-render.ts` | The Maps tab's list drawing: who has a map open in an editor, the folder tree and the Grid view's groups, filters, `renderRegions`, Collapse all, and what the search sees of a map. |
| `src/admin/regions-rows.ts` | The Maps tab's list items and detail pane: map rows, Grid tiles and folders, picking (`pick`), the folder pane, the map pane and the overview. |
| `src/admin/regions-state.ts` | The Maps tab's shared state: the variables several regions-*.ts modules assign (the loaded maps, what is picked, what is dragged…), read as live bindings and set through one setter each. |
| `src/admin/regions-store.ts` | The Maps tab's data: `RegionEntry`, `RegionsDeps`, `regionPath`, `regionEntries` and the parse cache the list loads through. |
| `src/admin/regions.ts` | The Maps tab (`#regions`) entry point: `initRegions` (selection bar, clicks, keys, dragging, suggestions, folders) and `loadRegions`; re-exports what other screens use from the regions-*.ts modules, so no importer changed when they were split out. |
| `src/admin/session-token.ts` | Reads expiry and the "Keep me signed in" flag from the signed session token so the admin page knows where to store it and when to renew it. |
| `src/admin/session.ts` | Who is signed in to the admin page and what they may do. |
| `src/admin/shortcuts-help.ts` | The Maps tab's "Keyboard shortcuts" dialog (`?` and the ⋮ menu): the list of keys, in the shared `modal`. |
| `src/admin/snackbar.ts` | Bottom-of-screen snackbar for brief action confirmations and Undo actions (pauses on hover or keyboard focus). |
| `src/admin/status.ts` | The save chip in the admin header (saved / saving / deploying / failed, branch tag; only its icon on phones) and its Activity · Deploys · Checks popup. |
| `src/admin/suggestions.ts` | Suggested changes, on the Regions tab. |
| `src/admin/theme.ts` | The account's colour theme: an accent colour (a seed the whole palette is made from, src/shared/hct.ts) and light / dark / follow the system. |
| `src/admin/trash.ts` | "Recently deleted": regions and map pins deleted in the last few days, with a Restore button. |
| `src/admin/unread.ts` | Files that couldn't be downloaded in the latest load: how many there are, and the Health check without them (a failed download isn't a broken file). |
| `src/admin/upload-image.ts` | Getting an upload ready in the browser. |
| `src/admin/usage-health.ts` | Health tab section "Broken embeds": embeds in published notes that point at a slot or region that no longer exists. |
| `src/admin/usage.ts` | Embed usage on the admin page: reads usage.json, gives cards "Used in N notes" and the delete / change-id dialogs their "These N notes will show a broken embed" warning. |
| `src/admin/users.ts` | The Users tab: who may use the admin page and what they may do (content/access.json), plus the people who signed in but aren't on the list yet (Asked for access); + Add person… is a dialog. |
| `src/admin/warp-apply.ts` | The Warp dialog's Apply step: checks the ticked maps against the full warp, asks to confirm, then rewrites each region, pin and route file (re-read fresh) onto the new base map in batched saves, with "Try the rest again" after a failed save. |
| `src/admin/warp-pane.ts` | The Warp dialog's map pane: a pannable, zoomable flat map on a canvas with a layer of point markers (drag, wheel, pinch and keys), and its screen ↔ map coordinate maths. |
| `src/admin/warp-preview.ts` | The Warp dialog's two panes: the old base map with the shapes as drawn, the new one with the ticked shapes warped and the old outlines as an onion skin, and the numbered point markers over both. |
| `src/admin/warp.ts` | "Warp regions…" (a slot's More… menu in Maps & slots): match points on the old and new map, preview, and move every region and pin of the slot onto the redrawn map in batched saves. The dialog: its head bar, the point list, What moves and the footer; the panes and Apply are in warp-preview.ts and warp-apply.ts. |

## Region editor (`src/admin/editor/`)

| File | Purpose |
|---|---|
| `src/admin/editor/base-map.ts` | The editor's base map under the parts: the map image (2048 first, then a sharper tier as the view zooms in) and the close-up tiles past 8192, only those under the view. |
| `src/admin/editor/base-map-state.ts` | What the base map has loaded so far (`BaseMapState`: the image, its width, an upgrade under way, the tiles' version). One object, shared by base-map.ts and render.ts; no DOM, so its unit test needs no page. |
| `src/admin/editor/clash-cache.ts` | Which of the region's own parts overlap, kept up to date: after an edit only the pairs with a changed part are worked out again (shared/clash.ts, same answer as a full run). Pure. |
| `src/admin/editor/coast.ts` | The map's coastline as snap targets for the region editor (data: shared/coast.ts, made by scripts/lib/coast-mask.ts). |
| `src/admin/editor/combine-tool.ts` | The Combine parts mode: its panel (Fill gaps up to), the picked parts and the merged preview drawn on the map, and Combine (one undo step). The parts to combine are worked out with merge.ts. |
| `src/admin/editor/ctx.ts` | The editor context (`EditorCtx`) every part is handed: `EditorBase` (constants, state objects, the DOM controls in `ui`, view transforms and the edit hub, all there before any part is made), the pieces the editor stores on it (tools, lists, side panel, dialog), and each part's API, merged in as it is made. Also `EditorOptions`, what `openEditor` is called with. |
| `src/admin/editor/comments.ts` | The region editor's Comment tool: click the map to leave a comment, numbered markers, a popover to read, resolve, reopen or delete. |
| `src/admin/editor/doc-state.ts` | The editor's identity and save state (`DocState`): which map is open, what was last saved, and the crash-recovery draft's timing. One object, shared by editor.ts, draft-keeper.ts, save.ts and live-save.ts. |
| `src/admin/editor/draft.ts` | Local copy of the editor's unsaved work, so a crash, a reload or a closed tab doesn't lose it: reading, checking, writing and removing it in IndexedDB. |
| `src/admin/editor/draft-keeper.ts` | When that copy is written, removed and offered back: work found when the editor opened is only removed once the person has chosen Restore or Discard, and a new edit before that moves it aside instead of overwriting it. |
| `src/admin/editor/draw-tools.ts` | The editor's drawing tools: picking a tool, starting and ending an outline or line, and what a finished one does (a new part, a cut, a split, a province border, land added by Extend, a filled area); and the province border edits (delete a point or a border). |
| `src/admin/editor/editor.ts` | The region editor: a flat equirectangular canvas for drawing and editing, with the real globe (the preview page) beside it, updated live by postMessage. `openEditor` builds the dialog and its DOM, keeps the edit hub (`changed`, `typed`) and the small helpers the other parts share, and creates the parts below where their code used to be (state objects, base map, render, globe preview, side panel, part actions, tools, hit tests, snapping, edits, pointer, keys, save), handing each the one editor context (ctx.ts). |
| `src/admin/editor/edits.ts` | The edits on vertices and parts: deleting vertices (with the ones attached to them) or a whole part (after a warning), Snap to neighbour at the health spot, nudging with the arrow keys, and undo/redo. Each is one undo step and says what it did on the status line. |
| `src/admin/editor/era.ts` | The editor's Dates section (side panel): the region's dates and the "Add this map at another date…" dialog (editor.ts saves the copy, and the open map's unsaved edits, in one commit). |
| `src/admin/editor/fill.ts` | The fill tool: click inside an area and get its outline, traced out to the coast and to the borders of other parts and regions. |
| `src/admin/editor/gesture-state.ts` | The editor's gesture in progress (`GestureState`): the outline being drawn and where it snapped, a drag (vertices, a border point, a shape, the view, a box, a freehand stroke), a pinch, and the keys held for it. |
| `src/admin/editor/globe-preview.ts` | What the globe preview shows: the region as it would be stored (the legend cut to what one region may show, province borders within their cap), the pins the embed would show by default and their legend words, and the sync that sends them to the preview iframe (one update per frame, or when a drag rests) and loads that page. |
| `src/admin/editor/groups-panel.ts` | The inspector's side panel: the Legend tab's map groups and the map's own switch, and the Parts tab's colour folders, part rows and the dock that follows the selected part. It puts together its three sections (the `groups-panel-*.ts` files below); the part actions it offers are part-actions.ts. |
| `src/admin/editor/groups-panel-layers.ts` | The Legend tab's map groups: their cards, members, the fill under them and the map's own switch (a section of groups-panel.ts). |
| `src/admin/editor/groups-panel-colours.ts` | The Parts tab's colour folders and their part rows, and the legend entries they stand for (a section of groups-panel.ts). |
| `src/admin/editor/groups-panel-dock.ts` | The Parts tab's dock: the selected part's name, colour (and map), Contested, Lock and label (a section of groups-panel.ts). |
| `src/admin/editor/hint.ts` | The hint bar at the bottom centre of the editor's map: the tool's name, the next step with its keys (`{Key}` in `TOOL_HINTS`), then the selected part's vertex count; `note()` shows a dimmed tool's reason in its place for a few seconds. |
| `src/admin/editor/hit-test.ts` | What is under the pointer on the editor's map, in screen pixels and at the nearest copy of each point: vertices, edge midpoints, edges, province borders and their points; and picking a whole ring. |
| `src/admin/editor/icons.ts` | Custom 20 px SVG line icons used by the editor toolbar, the inspector tabs, the minimap's Centre button, the Parts dock and the part rows' state icons. |
| `src/admin/editor/keys.ts` | The editor's keyboard: the shortcuts on the dialog (keydown), Space-to-pan (keyup), and Esc (cancel), which takes back the outline being drawn before it closes the editor. The list the help dialog shows is in shortcuts.ts. |
| `src/admin/editor/lists-panel.ts` | The inspector's Pins and Routes tabs: this map's own pins and routes listed (search, Select to tick several, Move to another map…, Delete…), with their badges and empty states. |
| `src/admin/editor/live.ts` | Editing several saved regions together ("Edit together" in the Combine regions dialog): their parts load into one editor state, each part tagged with the region it belongs to (`owners`), and saving splits the state back into one… |
| `src/admin/editor/live-save.ts` | Saving several maps edited together (live.ts): only the maps that changed, a big save in several commits, the linked map rebuilt from them; a save that lost to a change on GitHub; and "Maps…", which reopens the editor on another set of maps. |
| `src/admin/editor/map-controls.ts` | Controls floating on the editor's map: the view switches (top right, one View button on phones) and the zoom controls (bottom right: −, percent, +, Fit). |
| `src/admin/editor/merge.ts` | Combining parts and extending a part with a drawn shape: polygon unions that also close small gaps between the shapes. |
| `src/admin/editor/model.ts` | The region editor's data model: pure functions on an immutable-ish state, plus an undo/redo command stack. Re-exports the ten `model-*.ts` parts, so importers use this one path. |
| `src/admin/editor/model-state.ts` | The model's state: parts, rings and vertex references, the editor state read from a region file and its copies, and the geometry it saves. |
| `src/admin/editor/model-validity.ts` | Whether a ring is valid: the first problem it has (too few points, crossing itself or another ring, a hole outside its part). |
| `src/admin/editor/model-edits.ts` | Shape edits, each returning new parts: move, insert and delete vertices, delete parts, pick whole rings, translate, add a part or a hole. |
| `src/admin/editor/model-cut.ts` | Cutting and splitting parts: cut shapes and split lines (polygon clipping), and which parts lie under a point. |
| `src/admin/editor/model-locks.ts` | Locked parts: locking a part, and which parts a move may take along. |
| `src/admin/editor/model-contested.ts` | Contested zones: the zones of a part, keeping them in step when parts are removed, and setting one. |
| `src/admin/editor/model-shape.ts` | Tidying shapes: simplify and smooth parts, and trim the overshoot at the end of a freehand stroke. |
| `src/admin/editor/model-labels.ts` | Part labels: showing or hiding one part's label, or several at once. |
| `src/admin/editor/model-legend.ts` | Part colours and the legend: the stored geometry with its per-part fields, legend entries (remove, move, next colour) and the order parts are painted in. |
| `src/admin/editor/model-history.ts` | Undo/redo: a command stack of whole states, merging quick edits of the same kind. |
| `src/admin/editor/overlay-filter.ts` | The editor's "Other maps" tool: the last of the view switches at the map's top right, opening a panel below them to choose which other regions are drawn as outlines (and used as snap targets). |
| `src/admin/editor/palette.ts` | The editor's tool palette (DOM only): a rail two columns wide with Select first, then the Draw, Reshape, Tidy and Place groups and their headings; on phones and tablets four group tabs over one row of tools. One toolbar (roving Tab stop, arrow keys, Home / End). A tool that needs something first is dimmed with `aria-disabled`, its reason is its tooltip and description, and choosing it shows the reason in the hint bar. |
| `src/admin/editor/panel-state.ts` | The panel bookkeeping (`PanelState`): the timers that wait for typing and edits to pause, and the pin and route counters the globe preview watches. |
| `src/admin/editor/part-actions.ts` | The actions on one part (or every picked part): its colour, its layer, contested, owner, lock and label, and centring the view on it. Each is one undo step and says what it did on the status line. |
| `src/admin/editor/pin-tool.ts` | The region editor's Pin tool: click the map to drop a pin, click to edit, or drag to move pins from inside the editor (each pin saved on its own through admin/pins.ts). A new pin belongs to the open map; the last kind is remembered. |
| `src/admin/editor/pins-layer.ts` | Pins overlay painted on the editor canvas beneath region handles: the open map's own pins always, the slot's other pins dimmed under the "Show other pins" switch. |
| `src/admin/editor/pointer.ts` | The editor's pointer input: press, move and release on the map (draw, drag vertices, border points and shapes, box-select, pan, pinch), double-click, the wheel zoom, and the right-click menu. This file keeps the options, the double-click and the wheel; the `pointer-*.ts` files below are its parts, attached in the order their listeners always registered. |
| `src/admin/editor/pointer-down.ts` | Pressing on the map: starts a pinch or pan, adds a point to the outline being drawn, starts a freehand stroke or a fill, or (Select) grabs a border point, vertex, midpoint, part or selection box. |
| `src/admin/editor/pointer-move.ts` | Moving over the map: the snap hint and hover, then the gesture under way (pinch, pan, box, stroke, border point, shape or vertex drag, with snapping). Exports `SNAP_PX`. |
| `src/admin/editor/pointer-up.ts` | Releasing (or cancelling) the pointer: ends the gesture, committing it or refusing and undoing it; the stroke is simplified or follows borders; and the pointer leaving the map. |
| `src/admin/editor/pointer-menu.ts` | The right-click menu on the map (Delete a vertex, the selected vertices or a part), and taking the last drawn point back. |
| `src/admin/editor/presence.ts` | "Someone is editing this": an editor tab tells the admin API's editing room which regions it has open (../editing.ts keeps a WebSocket to it), and hears straight away who else has regions open. |
| `src/admin/editor/render.ts` | The editor's map painting: the frame loop (`draw` → `render`), the cached background and its pan snapshot, then the parts, the selection, province borders, the Combine preview and the line being drawn. It reads the editor's state objects and keeps only its own caches and the frame it has scheduled; the `render-*.ts` files below are its parts, created in order and handed the canvas context as `g`. |
| `src/admin/editor/render-clashes.ts` | Overlaps between the region's own parts: worked out once per change (clash-cache.ts), with the paint spec, and the side panel's list of them. |
| `src/admin/editor/render-underlays.ts` | The regions shown under this one: painted into their own layer once per view and underlay change, then cut to the region's outline. |
| `src/admin/editor/render-layer.ts` | A painted canvas kept until what it shows changes (`keptLayer`): the shapes and the handles use one each, so moving the pointer or panning doesn't paint them again. |
| `src/admin/editor/render-badges.ts` | Each part's colour, the numbered part badges with their padlocks, and which badge a click hits. |
| `src/admin/editor/render-handles.ts` | Vertex handles: the selected province border's points and midpoints, and every ring's (thinned when many are on screen, diamonds where glued). Exports the snap colour. |
| `src/admin/editor/render-backdrop.ts` | The grid and the coastline, painted on the cached background layer. |
| `src/admin/editor/render-status.ts` | The hint bar (the tool, the next step and its keys), the zoom level, the tool and option buttons, and the vertex and area figures. |
| `src/admin/editor/ring-box.ts` | A ring's bounds, worked out once per ring, and the quick test that a point can't be inside it. |
| `src/admin/editor/route-tool.ts` | The region editor's Route tool: click the map to draw a route on the open map (double-click or Enter finishes), click a route to edit it: drag points, add one from a midpoint, Alt+click to delete, snap to pins, + Section, the form with years and Embed code (each route saved on its own through admin/routes.ts). This file keeps the options, opening and closing a route, toggle and the returned API; the `route-*.ts` files below are its parts. |
| `src/admin/editor/route-state.ts` | The Route tool's state object: the open route and its sections, what the last draw put on screen, and the gesture under way; `prefs` (the last kind, Snap to pins) outlives the tool. |
| `src/admin/editor/route-geometry.ts` | Where the Route tool draws on the flat map: a section along its great circles, an edge's midpoint, the copy of a longitude nearest the view. |
| `src/admin/editor/route-layer.ts` | Paints the routes: this map's at full strength, other maps' dimmed, the open route on top with its points, midpoints and, while drawing, the line to the pointer; records what it drew, for the pointer. |
| `src/admin/editor/route-pointer.ts` | The Route tool's pointer and keys: add points, open a route, drag or delete a point, add one from a midpoint, pan and pinch; double-click, Enter and Backspace while drawing. Capture listeners, ahead of the editor's own while the tool is on. |
| `src/admin/editor/route-form.ts` | The Route tool's popover: the instructions while a line is drawn, else the route's form (name, kind, colour, description, link, years), and where the popover sits. |
| `src/admin/editor/route-save.ts` | Saving and deleting the open route, one commit each (../routes.ts); only the route a save was for, if it is still open, takes its result. |
| `src/admin/editor/route-embed.ts` | The Route tool's Embed code dialog: the iframe for the route's kind, every route of the slot, or the route's map. |
| `src/admin/editor/save.ts` | Saving one map (the editor's Save): the file it writes, the commit, a suggestion sent or accepted, "Add this map at another date…", and a save that lost to a change on GitHub. |
| `src/admin/editor/sheet-math.ts` | Pure calculations for the editor's inspector: the bottom sheet's heights and snap points (`peek` holds the handle, the group tabs, one row of tools and the tabs; `half`, `full`) and the tab it opens on (`startTab`: a stale remembered tab falls back to the first). |
| `src/admin/editor/sheet.ts` | The editor's tabbed inspector (Map, Parts, Pins, Routes, Legend; every tab shows its icon and name): docked beside the map on wide screens (its left edge drags it narrower or wider, Fold leaves an icon strip), a bottom sheet (peek / half / full) on phones and tablets; each tab can have a toolbar above and a docked bar below its scrolling body. Also the globe minimap. |
| `src/admin/editor/shortcuts.ts` | The map editor's keyboard and mouse shortcuts (`SHORTCUT_GROUPS`, `SHORTCUT_NOTES`) and the "?" help dialog that lists them with the toolbar's icons. |
| `src/admin/editor/spot.ts` | Gaps and slivers in the editor, the maths: where to look when the Health tab opens the editor on a spot, and Snap to neighbour (vertices near the spot onto the neighbour's border, the border's own vertices added along it). Pure. |
| `src/admin/editor/spot-ui.ts` | The marker (a dashed ring or box on the canvas) and the bar (what it is, Snap to neighbour, Hide marker) for a spot. |
| `src/admin/editor/snap.ts` | Snapping, border tracing and attached (glued) vertices for the region editor. Re-exports the six parts below (`snap-rings`, `snap-index`, `snap-find`, `snap-trace`, `snap-glue`, `snap-lines`), so importers use this one path. |
| `src/admin/editor/snap-rings.ts` | Snap targets: a ring or line as a target, the snap found on it, and the screen scale distances are measured in. |
| `src/admin/editor/snap-index.ts` | The snap rings' spatial index: a grid of each big ring's edges (cached per ring), so findSnap looks only at the edges near the pointer. |
| `src/admin/editor/snap-find.ts` | `findSnap`: the nearest vertex or edge of the snap rings within the snap distance of a point. |
| `src/admin/editor/snap-trace.ts` | Tracing along a border: the path along a ring between two snaps, the shorter way or the other, and following borders from snap to snap. |
| `src/admin/editor/snap-glue.ts` | Attached (glued) vertices: the region's own vertices on the same spot, the edges two parts share, and inserting a point on them. |
| `src/admin/editor/snap-lines.ts` | Province borders follow their part: which part each border belongs to, where its points sit on outlines, and carrying the borders along when parts move. |
| `src/admin/editor/snap-prefs.ts` | The editor's snapping and drawing aids (`SnapPrefs`, not part of snap.ts): snapping, the coastline, the open freehand line and the grid (the first three remembered per browser), and the snap-target caches built from the parts. |
| `src/admin/editor/snap-targets.ts` | The snap targets and what is built on them: the rings a point can snap to (the region's own parts and province borders, the neighbours shown, the coast), the nearest snap, tracing between two snaps, attached vertices, and the Snap and Keep open switches. The finding and tracing themselves are snap.ts. |
| `src/admin/editor/test-hook.ts` | `dlg.wgeEditor`, the editor's hook for the browser tests (scripts/e2e): reads the editor's state, and sets the view. Exposes nothing the page doesn't already have. |
| `src/admin/editor/tidy-tools.ts` | The Tidy tools on the whole region: Simplify (previewed while its panel is open, in the `SimplifyState` it exports, then one undo step) and Smooth. |
| `src/admin/editor/tool-groups.ts` | The palette's logic, pure: the 15 tools and their four groups, the tool that is current, why a tool can't be used now (`toolWhy`: the conditions the tools already check, in the words they use), and the arrow-key target. |
| `src/admin/editor/tool-state.ts` | The editor's tool and selection (`ToolState`): which tool is on and what it draws, the selected part, picks, vertices and border, and the part under the pointer. |
| `src/admin/editor/topbar.ts` | The editor's top bar: Back, the map's name (click to rename) over slot · base map, the Saved / Unsaved changes chip, who else has it open, Undo, Redo, Preview, Save and ⋮ (Embed code…, History, Help, Discard changes). |
| `src/admin/editor/view-state.ts` | The editor's view of the flat map (`ViewState`): where it looks, how big the canvas is, and what the status line last measured. |

## Admin API (`worker/src/`)

| File | Purpose |
|---|---|
| `worker/src/account.ts` | The signed-in person's session info and colour theme, and the Users tab's routes (look up an account, the waiting list). |
| `worker/src/auth.ts` | Sign-in with GitHub (the App's user authorization) and session renewal. |
| `worker/src/collab.ts` | Working together: the live "X is editing" socket, suggested changes (proposals.ts) and reviewer comments (comments.ts). |
| `worker/src/comments.ts` | Reviewer comments: anyone on the admin list can drop a short comment at a spot on a region; people who may edit the region see it and tick it off. Kept in one KV value, never listed. |
| `worker/src/crypto.ts` | Signing helpers for the admin API: HMAC-signed session and state tokens, and the GitHub App's RS256 JWT. |
| `worker/src/gh-proxy.ts` | `/gh/...`: the admin page's whole GitHub vocabulary, passed on as the App, and the branch move that runs the commit review. |
| `worker/src/github.ts` | GitHub as the site's App: the installation token (cached per Worker instance), API calls, and reading files and regions. |
| `worker/src/handler.ts` | The admin API: a Cloudflare Worker that is the only thing allowed to write to the repository. This file is the router; the routes and helpers are in the files below. |
| `worker/src/http.ts` | Request and response helpers: JSON responses, CORS, the sign-in return check, capped body readers, schema errors and the size check before the schema (`sizeProblem`). |
| `worker/src/index.ts` | Cloudflare Worker entry for the admin API (see handler.ts), and the Durable Object behind "X is editing" (presence.ts). |
| `worker/src/presence.ts` | "Who has a region open", kept live in one Durable Object (the EditingRoom class in index.ts) that every admin tab holds a WebSocket to. |
| `worker/src/proposals.ts` | Suggested changes: someone who can't edit a region (they didn't create it and lack "Edit others' regions") edits it anyway in the editor and sends the result as a proposal. |
| `worker/src/ratelimit.ts` | Rate limits for the public admin API, kept apart from the handler so the endpoints other features add only have to be listed in `limitFor`. |
| `worker/src/review.ts` | The checks on a commit before the branch moves to it: changed files, permissions, schemas and per-file content rules. |
| `worker/src/save-log.ts` | `GET /history`: the save log (commits on the content branch), shaped for the admin page. |
| `worker/src/session.ts` | Who is calling: the session token, the access list (cached per Worker instance), the waiting list, and what a person may write. |
| `worker/src/types.ts` | The admin API's shared types: its bindings (`Env`), the upstream fetch, the session token's payload, and `HttpError`. |

## Build and content scripts (`scripts/`)

| File | Purpose |
|---|---|
| `scripts/build-worker-validators.ts` | Generates worker/src/generated/validators.js: the region, pin, route, access, categories, slots, map and prefs JSON schemas compiled to plain functions, because Cloudflare Workers can't compile schemas at run time (no eval); and validators.d.ts, their types. Ajv's error gathering is made linear (`appendErrors`). |
| `scripts/check-copies.mjs` | Compares the hand-kept copies listed in `scripts/hand-kept-copies.json` with their twins in fantasy-timeline (fetched from its public files), comments left out (`#` lines in a workflow, where a copy may be one step); differences are warnings, never a failure. Run by `copies.yml` on pull requests that touch a copy and weekly. Itself a hand-kept copy; types in `check-copies.d.mts`. |
| `scripts/coast.ts` | Builds (or rebuilds) the coast file of maps that are already processed, from their textures: npm run coast                 every map npm run coast -- my-map    one map npm run coast -- my-map --mask out/mask.png   also write the… |
| `scripts/content-health.ts` | CLI: the content health check over content/, with gaps and slivers, as a Markdown report (also to the Actions job summary): npm run health, add --fail to exit 3 when a problem is found (any other non-zero exit is a crash) (notices, such as gaps and slivers, never fail it). |
| `scripts/already-tested.mjs` | What a pull request already proved about the commit a deploy publishes (the same git tree): the e2e suites and the `npm run check` that passed on it, which the deploy then leaves out. Used by deploy.yml. |
| `scripts/deploy-scope.mjs` | Whether a deploy may leave out the typecheck, lint and unit tests: compares the commit with the live one (`version.txt`), and says yes only when nothing but content changed. Used by deploy.yml. |
| `scripts/embed-usage.ts` | CLI: finds every embed of this site in the wiki's published notes and writes usage.json; fetch-only, never fatal (keeps the previous live file when the wiki can't be read, and tells Deploy so for its "Embed usage scan failed" issue). |
| `scripts/generate-pages.ts` | Post-build step: writes dist/v/<slug>/index.html for every slot, plus the landing page. |
| `scripts/import-map.ts` | Adds a map straight from a local image, for originals too big to upload to GitHub (over 100 MB, or wider than the admin page can take). |
| `scripts/lib/atlas.ts` | Generates the static atlas page (`v/<slot>/atlas/index.html`): every map of a slot by folder (a folder list that follows the admin page's tree, a menu on phones), as tiles with inline SVG previews drawn by `src/shared/outline.ts` (outline, or dots for a map with only pins), Load live view and Copy embed code. Linked from the landing page. |
| `scripts/lib/build-boot.ts` | Compiles `src/viewer/boot.ts` into a small minified IIFE for inlining. |
| `scripts/lib/coast-build.ts` | Builds a map's coast file (public/maps/<id>/<hash>-coast.bin) from its textures, and the pieces process-maps and `npm run coast` share. |
| `scripts/lib/coast-lettering.ts` | Tells white sea names from ice and snow, for the mask. |
| `scripts/lib/coast-mask.ts` | Finds land and open sea in a painted map (`buildLandMask`): rivers, inland seas, name boxes, lettering and pictures in the sea. |
| `scripts/lib/coast-sea.ts` | The mask's building blocks: per-pixel state bits, the sea colour, the distance transform and the flood fill. |
| `scripts/lib/coast-trace.ts` | Traces the land/sea mask into simplified coast lines (`traceCoast`). |
| `scripts/lib/content.ts` | Loads and validates `content/`: `slots.json`, base maps, maps (regions), pins, routes, `access.json` and `categories.json`. |
| `scripts/lib/facts.ts` | Writes facts/<region>.json for every region (borders only count between regions in the same top-level category folder). |
| `scripts/lib/import-graph.mjs` | The repo's relative import graph (a regex scan of every source file, reachability with cuts, cycles), shared by `tests/layers.test.ts` and `scripts/e2e/select.mjs`; types in `import-graph.d.mts`. |
| `scripts/lib/landing.ts` | The landing page (`/`, unindexed): one card per slot with a lazy live globe, Open, Copy embed code and Browse the atlas, and an Admin page button in the top right. |
| `scripts/lib/pages.ts` | Generates the static files for a build: slot pages, the preview page, region and pin JSON. |
| `scripts/lib/paths.ts` | Repository paths (content, regions, pins, maps) shared by the scripts. |
| `scripts/lib/public-style.ts` | The look of the landing page and the atlas: the admin page's Material You roles (from `schemeFromSeed()`, same property names, light and dark), buttons, and the Copy embed code script, generated at build time so neither page imports the admin stylesheet. |
| `scripts/lib/process.ts` | Turns an uploaded equirectangular image into WebP textures + LQIP + metadata. `MAP_ENCODING=draft` (tests and e2e only) encodes them the quick way. |
| `scripts/lib/room.mjs` | How many test jobs a local run may start, from the cores and memory this machine has left, and waiting for room. Used by vite.config.ts (vitest) and `scripts/e2e/run.mjs`; CI runs as many as it is told. |
| `scripts/lib/replace-files.ts` | Writes, moves in and removes a set of files as one step (`replaceFiles`): all of it happens, or the files are back as they were. Used by map uploads and `npm run align`. |
| `scripts/lib/schemas.ts` | The JSON schemas by name (schema/<file>): the one table `npm run validate` and the Worker's generated validators are compiled from. |
| `scripts/lib/wiki-theme.mjs` | Reads the wiki's theme stylesheet by role (`--background-primary`, `--text-normal`, `--interactive-accent`, with Quartz fallbacks), following `var()` chains per light and dark, and writes and reads back `wiki-theme.gen.ts`. Pure and dependency-free (fantasy-timeline ports it). |
| `scripts/lib/usage-scan.ts` | Reads the wiki: the Quartz content index for the published notes, then each note's Markdown from the wiki's repository (LoopSimon/Garmeley); and decides which usage.json to publish. `fetch` is a parameter so tests use a fake wiki. |
| `scripts/make-sample.ts` | Generates a procedural equirectangular test world (seamless, sampled on the sphere) and runs it through the same processing as uploads. |
| `scripts/measure.mjs` | Cold-load measurement in a headless browser, with the embed in a cross-origin iframe. |
| `scripts/preflight.mjs` | Pre-merge checks for a feature branch: run it before saying a PR is ready, and again after a rebase. |
| `scripts/process-maps.ts` | CLI used by process-maps.yml: joins split uploads, validates every file in content/incoming/, removes any rejected upload (reporting why), and converts each valid image to WebP textures + metadata before deleting the original. |
| `scripts/readme-shots.mjs` | Retakes the user manual's screenshots (`docs/img/`) against a throwaway copy of the site; run by hand, never by CI. |
| `scripts/check-diagrams.mjs` | Draws every architecture diagram through `docs/architecture/overview/` in a headless browser and fails on a Mermaid error; `--shots <dir>` saves screenshots. Run by `diagrams.yml`. |
| `scripts/sync-wiki-theme.mjs` | CLI for the wiki-theme workflow: fetches the wiki's `custom.scss` (LoopSimon/Garmeley, read only) and rewrites `src/shared/wiki-theme.gen.ts` when its colours changed; leaves it untouched and exits 1 when they can't be read. No dependencies. |
| `scripts/validate-content.ts` | CLI: validate content/ and exit non-zero with readable errors. |

## Other

| Path | Purpose |
|---|---|
| `admin/index.html` | The admin page's HTML (built by Vite with `src/admin/main.ts`). |
| `public/admin-theme-boot.js` | Tiny script that paints the cached colour theme before the admin page loads. |
| `schema/*.schema.json` | JSON schemas for every content file; compiled to `worker/src/generated/validators.js`. |
| `worker/src/generated/validators.js`, `validators.d.ts` | Generated; never edit or merge by hand (`npm run worker:validators`). |
| `vite.config.ts` | Build config plus the dev-server middleware that serves slot pages and regions from `content/`. |
| `.github/workflows/` | `ci.yml` (PR checks), `e2e.yml` (browser suites), `e2e-nightly.yml` (all of them on `main` every night it changed and every Sunday, with an issue when one fails), `deploy.yml` (build and publish), `process-maps.yml` (image processing), `admin-api.yml` (Worker tests on pull requests and pushes; Worker deploy from `main` only), `health.yml` (weekly content health check), `diagrams.yml` (draws the architecture diagrams), `copies.yml` (compares the hand-kept copies with fantasy-timeline), `wiki-theme.yml` (daily: a pull request when the wiki's colours change, docs/wiki-theme.md). |
| `.github/actions/setup/` | Composite action every workflow job uses after its checkout: Node 22 with the npm cache, then `npm ci` (extra flags through `install-args`). |
