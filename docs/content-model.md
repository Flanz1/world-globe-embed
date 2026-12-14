# Content model

Everything the site shows lives under `content/` and `public/maps/`. The schemas in `schema/*.schema.json` are the source of truth for field names; this page explains how the files relate.

**What is checked when.** Every build validates everything (`npm run validate`, `scripts/lib/content.ts`): the schemas, the rules a schema can't express and the rules that span files. An admin save is checked for less (`worker/src/review.ts`):

- **For everyone:** who may change each file (`src/shared/access.ts`), the schema of each changed content file, ids that match their file names (regions, pins, routes, base maps), route size limits, the extra rules of `access.json` and `categories.json`, slot timelines, and that every slot in a changed `slots.json` names a base map that exists.
- **Not for the repository owner:** the other per-file rules for regions, pins and routes (geometry, legend, parts, dates, pin and route fields), and that a map put in a folder exists.
- **Build only:** the other cross-file rules, such as eras, the slot a map, pin or route names, and the per-slot limits on pins and routes.

**Words.** In the admin page a **map** (borders, pins and routes in one folder tree) is a `region` file, and a **base map** (the image of the world) is a `map` file; the code, the files and the addresses (`content/regions/`, `?region=`, `properties.region`) keep those names.

| File | Written by | Schema | Holds |
|---|---|---|---|
| `content/slots.json` | admin page (Base maps & slots) or by hand | `slots.schema.json` | One entry per embeddable address `/v/<slot>/`: which `map`, `title`, default `view`, `grid`, `rotate`, `legend`, `controls`, `bg`, `lat`/`lon`/`zoom`, pole padding (`north`, `south`, `pole`), `shift` (prime meridian), `radius` (world radius in km, turns on the ruler), `timeline` (`year`, `label`, `months`, `formats`, `dates`: turns on dates, the world's calendar and the timeline readers scroll through). |
| `content/maps/<id>.json` | `process-maps` | `map.schema.json` | Metadata of a processed image: `hash`, `width`/`height`/`aspect`, `sizes` (WebP per width), `tiles` (levels above 8192), `coast` (coast file), `vector` (SVG uploads: the vector map the viewers draw, `src/shared/vector.ts`), `lqip` (blurred poster), `uploadedBy`, `date`, and `alignments` (the re-uploads that moved this map's regions, pins and routes onto a new image, newest first, at most 10: old and new `hash`, `placement`, how it was chosen, a match `score`, how many items moved, the items `flagged` to check by hand, and the 4096 px `reference` copy of the previous image). |
| `public/maps/<id>/` | `process-maps` | | `<hash>-1024.webp` … `-8192.webp`, tiles `<hash>-16384-<col>-<row>.webp`, `<hash>-coast.bin`, `<hash>-vector.json` (SVG uploads), `<hash>-ref.webp` (the previous image after a re-upload, kept until the next one). The hash is in the name so files can be cached for ever. |
| `content/regions/<id>.json` | region editor | `region.schema.json` | One GeoJSON Feature per region. See below. |
| `content/pins/<id>.json` | region editor (Pin tool) | `pin.schema.json` | One GeoJSON Point Feature per pin: `slot`, `map`, `name`, `kind`, `region` (required: the map it belongs to), `color`, `description`, `link`, `from`/`to` (years), creator/updater stamps. At most 2,000 pins per slot (`MAX_PINS_PER_SLOT`; the build fails over it, a save doesn't check it). |
| `content/routes/<id>.json` | region editor (Route tool) | `route.schema.json` | One GeoJSON LineString (or MultiLineString, one line per section) Feature per route: `slot`, `map`, `name`, `kind` (`road`, `trade`, `river`, `sea`, `march`, `pilgrimage`, `other`), `region` (required: the map it belongs to), `color`, `description`, `link`, `from`/`to` (years), creator/updater stamps. See below. |
| `content/categories.json` | Maps tab | `categories.schema.json` | Map folders: nested, each lists region ids (the ids of maps). A map is in at most one; others show as "Uncategorized". |
| `content/access.json` | Users tab | `access.schema.json` | Who may use the admin page: GitHub account id + login + permissions. See [admin-access.md](admin-access.md). |
| `content/incoming/` | uploads | | Drop folder for new images; emptied by `process-maps`. |
| `content/incoming/<image file name>.align.json` | upload dialog (replacing a base map) | `align.schema.json` | Exactly one of `placement` (where the old image sits in the new one: `u0`, `su`, `v0`, `sv`) or `keep: true` (leave every item where it is). Sent in the same commit as the image and used up by `process-maps`; `npm run validate` checks it and that its image is next to it. |

Accounts store the permanent numeric GitHub **id** next to the login, because logins can be renamed.

One schema is not for a content file: `schema/prefs.schema.json` is an account's colour theme (`seed`, `mode`), which the admin API keeps in Cloudflare KV, not in the repository (see [admin-access.md](admin-access.md)).

## Regions

`id` (equals the file name, lowercase letters, digits, dashes; embeds use `?region=<id>`, so it only changes through More… → Rename…) and `geometry` (Polygon or MultiPolygon, one polygon per **part**) plus `properties`. A region is also a **map** that can hold pins: it may have no parts at all, stored as `{"type":"MultiPolygon","coordinates":[]}` (only a MultiPolygon can be empty), and then its embed frames its own pins, or the whole slot when it has none either.

- **Where it lives:** `slot`, `map`. Coordinates are `[lon, lat]` in the map image's own frame, not adjusted for pole padding or `shift` (viewers apply those; `shared/geo.ts` has `imageToGlobe`).
- **Look:** `color`, `colorLabel`, `fillOpacity`, `label`, `description`, `nationalBorders`, `provinceBorders`.
- **Parts (arrays indexed like the polygons):** `partLabels`, `partLabelHidden`, `partLocked`, `partContested`, `partOccupied`, `partLegend`. Parts are layers: a later part covers an earlier one; where parts of different colours overlap the land is contested (`shared/clash.ts`, `region-paint.ts`). Colour folders group parts by colour (`colorLabel`, `partLegend`, `legend`, `legendTitle`).
- **Combining:** `linked`, `linkedNames` for a combined region that follows other regions.
- **Showing other things in the embed:** `under` (regions drawn under this one), `underClip`, `underTitle`, `ownToggle`, `layerLabel`, `layerFill` (0 to 1: the fill opacity of this map's own parts while a layer is shown; left out, the fill is hidden under a layer that has parts and kept under layers that only have pins or routes, or that are not cut to the map because `underClip` is false), and the newer `layerGroups` (up to 8 groups of up to 16 regions; a region in a group brings its own pins and routes, and the group's `on` says whether it starts shown).
- **Own pins and routes:** the pins and routes whose `properties.region` is this region's id show on its embed by default (`?pins=0` hides them, `?pins=1` shows every pin of the slot, `?pins=<id>` picks the pins of that region, and a comma list mixes ids and kinds). `pinLegend` (`title` plus a label per kind) is the legend wording for those pins. The regions in a region's layer groups bring their own pins too, and a layer's legend switch hides them along with its borders. `scripts/lib/pages.ts` lists them in the slot page's index (`rp`, with each map's `pinLegend` in `pl` under its id). Stacked regions (`?regions=`) show each one's own pins. A region with no parts but with layer groups is framed on its layers.
- **Dates:** `from` (the date it starts at) and `to` (the first date it no longer exists), `from < to`, either optional. A date is one number (`shared/timeline.ts`): the year, plus the month as hundredths and the day as ten-thousandths (`412.0314`), month and day being positions in the slot's calendar; whole years are dates too. `eraOf` names the base region this one is another date of (same slot, the base itself without `eraOf`): each map of such a group is tied to its `from` and shows until the next one starts, so no file stores another one's start (`shared/eras.ts`; the build writes the derived end into the embed's `regions/<id>.json` and the page index). The embed of any region of a group shows the one of the date chosen. Facts don't count two regions as neighbours when their dates never overlap.
- **Stamps:** `created`, `createdBy`, `updated`, `updatedBy`. `createdBy` decides who may edit or delete it (`shared/access.ts`).

`shared/json.ts` writes region files with each `[lon, lat]` on one line, which keeps files and diffs small. Always save through it.

## IDs

**Files from before pin maps became maps** only come back through **Recently deleted** (`src/shared/trash.ts`): restoring a pin or route turns its old `pinMap` into `region` (when that map still exists), and restoring a region turns its old `pinGroups` and `pinMaps` into layer groups (each pin map becomes a group named after it, within the group limits) and drops `pinLegends`; the admin page says what was dropped before it saves.

Slot, map, region, pin, route and category ids all match `^[a-z0-9][a-z0-9-]{0,63}$`. A map's file name must equal its `id`; the Worker rejects a mismatch.

## Routes

A route is a line on a slot's map (roads, trade routes, rivers, sea lanes, army marches, pilgrim paths). Its coordinates are `[lon, lat]` in the **map image's frame**, like pins and regions, so it stays on the land when the slot's pole padding or prime meridian shift change. Between two points the route follows the great circle on the globe (embeds and the admin page interpolate it; the file keeps only the points), and each leg takes the shorter way round, so a route may cross the ±180° edge. A leg that spans exactly half the world is refused (which way round would be a guess).

Limits: 2–2000 points per section, at most 50 sections and 2,000 points per route in all (the schema checks each section; `routeShapeProblem` in `src/shared/routes.ts` checks the total and runs in the Worker too), 500 routes per slot (checked by `npm run validate`; the admin page refuses the 501st). Every route belongs to one map (`region`), like a pin: the map's embed shows it, and so do the embeds that have that map in a layer group (its switch hides the route with the map's pins); `?pins=<map id>` shows it with that map's pins, and `?routes=1` or `?routes=<kind>,…` show more. A map with no parts is framed on its pins and routes. Permissions are the pins' (`src/shared/access.ts`).

The build writes `routes/<slot>.json` (no creator info; with the names of the maps the routes are on) for each slot that has routes, and inlines a summary (`routes: {k: kinds, m: maps with routes}`) into the slot page so an embed fetches the file and the route code only when it can show some.
