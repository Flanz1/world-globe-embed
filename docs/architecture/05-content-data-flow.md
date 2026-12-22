# 5. Content data flow

**How to read it.** Content lives as JSON files in `content/` and images in `public/maps/`. It reaches readers by one
path (left to right along the top: validate, build, publish, fetch) and changes by one path (bottom: the admin page
builds a commit, the Admin API checks it, `main` moves, and the top path runs again). Schemas in `schema/` are
checked in three places: the build, the Worker (compiled validators) and the unit tests. The build and the Worker share
the per-file content rules and the wording of schema errors (the `src/shared/` box).

```mermaid
flowchart LR
  subgraph repo["Repository (main)"]
    content[("content/<br/>slots.json, maps/*.json,<br/>regions/*.json, pins/*.json,<br/>routes/*.json, categories.json, access.json")]
    images[("public/maps/{map}/<br/>webp sizes, tiles, LQIP, coast,<br/>vector map (SVG uploads)")]
    incoming[("content/incoming/<br/>uploaded images,<br/>*.align.json sidecars")]
    schema[("schema/*.schema.json")]
  end

  schema -- "npm run worker:validators<br/>(table: scripts/lib/schemas.ts)" --> validators["worker/src/generated/<br/>validators.js + validators.d.ts"]
  schema --> load
  rules["src/shared/<br/>content-rules.ts fileProblems<br/>schema-errors.ts (wording)"] --> load

  subgraph build["Build (deploy.yml: validate, then build:site)"]
    load["scripts/lib/content.ts loadContent<br/>(schemas, per-file + cross-file rules)"]
    vite["vite build<br/>(viewer + admin bundles)"]
    gen["scripts/generate-pages.ts"]
    usage["scripts/embed-usage.ts"]
  end
  content --> load --> gen
  vite --> gen
  gen --> dist[("dist/<br/>v/{slot}/index.html, atlas, preview,<br/>regions/{id}.json, pins/{slot}.json,<br/>routes/{slot}.json, facts/{id}.json, landing")]
  usage --> dist
  images --> dist
  dist -- "GitHub Pages" --> viewer["Viewer (reader)<br/>config inline; fetches regions, pins,<br/>routes, facts, textures"]

  incoming -- "process-maps.yml<br/>scripts/process-maps.ts" --> images
  incoming -- "re-upload: maps/{id}.json alignments,<br/>regions, pins, routes moved" --> content

  subgraph write["Writing (admin page → Admin API)"]
    adminp["Admin page<br/>src/admin/github.ts commit():<br/>blobs → tree → commit"]
    review["worker/src/review.ts reviewCommit<br/>access (src/shared/access.ts), schema,<br/>per-file rules (non-owners)"]
  end
  content -- "read through the /gh proxy" --> adminp
  adminp -- "PATCH refs/heads/main" --> review
  validators --> review
  rules --> review
  review -- "fast-forward" --> content
```

## Steps, with the code

**Validate.** [`scripts/validate-content.ts`](../../scripts/validate-content.ts) calls `loadContent()` in
[`scripts/lib/content.ts`](../../scripts/lib/content.ts), which has one loader per kind and runs them in order: maps
(and that their textures, coast and tiles exist; a missing kept previous image of an `alignments` entry is a warning), slots, regions (then eras, linked regions, underlay warnings), pins
(and the per-slot cap), routes (and the per-slot cap), the maps that pins and routes name, `access.json`,
`categories.json`, and the alignment sidecars waiting in `content/incoming/` (schema `align.schema.json`, each next to
its image). It returns content only when there are no errors. The schemas it compiles are the table in
[`scripts/lib/schemas.ts`](../../scripts/lib/schemas.ts), the per-file rules are `fileProblems` in
[`src/shared/content-rules.ts`](../../src/shared/content-rules.ts), schema errors are worded by
[`src/shared/schema-errors.ts`](../../src/shared/schema-errors.ts), and the one id pattern, `ID_PATTERN`, is in
[`src/shared/ids.ts`](../../src/shared/ids.ts).

**Build.** `npm run build` = `validate`, then `build:site`: `vite build` and
[`scripts/generate-pages.ts`](../../scripts/generate-pages.ts) (`deploy.yml` runs the two as separate steps, so it
validates once). The generator loads content again and writes the slot pages
(through [`scripts/lib/pages.ts`](../../scripts/lib/pages.ts) and [`src/shared/page.ts`](../../src/shared/page.ts)),
the atlas and preview pages, `regions/`, `facts/` ([`scripts/lib/facts.ts`](../../scripts/lib/facts.ts)), `pins/`,
`routes/` and the landing page ([`scripts/lib/landing.ts`](../../scripts/lib/landing.ts)). The dev server builds the
same output on the fly ([`vite.config.ts`](../../vite.config.ts)). After the build, `deploy.yml` runs
[`scripts/embed-usage.ts`](../../scripts/embed-usage.ts) for `usage.json` and writes `version.txt`.

**Read.** The page carries its slot config inline. The viewer fetches `regions/{id}.json`
([`src/viewer/boot.ts`](../../src/viewer/boot.ts)), `pins/{slot}.json` ([`features.ts`](../../src/viewer/features.ts),
[`pins.ts`](../../src/viewer/pins.ts)), `routes/{slot}.json` ([`routes.ts`](../../src/viewer/routes.ts)) and, on a
click, `facts/{id}.json` ([`region-card.ts`](../../src/viewer/region-card.ts)). Order: [diagram 8](08-embed-page-load.md).

**Maps.** Uploads land in `content/incoming/`;
[`process-maps.yml`](../../.github/workflows/process-maps.yml) runs
[`scripts/process-maps.ts`](../../scripts/process-maps.ts) ([`scripts/lib/process.ts`](../../scripts/lib/process.ts))
to make WebP sizes, tiles, an LQIP and the coast file, commits them, then calls `deploy.yml`. An SVG upload (a vector map,
[`scripts/lib/svg-map.ts`](../../scripts/lib/svg-map.ts)) is converted to `<hash>-vector.json`
([`src/shared/vector.ts`](../../src/shared/vector.ts)) and an 8192 px raster rendered from it, which then goes through
the same steps as an image (the viewers draw the vector map; everything else uses the raster). A replacement image for an
existing map id can come with a sidecar, `content/incoming/<image file name>.align.json` (`AlignRequest` in
[`src/shared/types.ts`](../../src/shared/types.ts), [`schema/align.schema.json`](../../schema/align.schema.json)): where
the old image sits in the new one (`placement`), or `keep: true`. In the same commit process-maps moves the map's
regions, pins and routes to the new image and records it in the map file's `alignments` (newest first, at most 10). An
upload that fails at any step leaves the map, its images and its content as they were
([`scripts/lib/replace-files.ts`](../../scripts/lib/replace-files.ts)).

**Write.** The admin page builds a Git commit in the browser
([`src/admin/github.ts`](../../src/admin/github.ts) `commit()`), through the Worker's `/gh/…` proxy, then asks to move
`main`. The Worker ([`worker/src/review.ts`](../../worker/src/review.ts)) re-reads `access.json`, and for every
changed file checks permission ([`src/shared/access.ts`](../../src/shared/access.ts)), the schema
([`worker/src/generated/validators.js`](../../worker/src/generated/validators.js), built with its `.d.ts` by
[`scripts/build-worker-validators.ts`](../../scripts/build-worker-validators.ts)) and, for non-owners, the per-file
content rules (the same `fileProblems` the build runs). A save refused for a schema also gets `schemaErrors` back, worded
as the build words them. Rules that span files (eras, slot links, per-slot caps) are left to the deploy's validate step.
Full sequence, including conflicts: [diagram 7](07-save.md).

Where the content types are defined: [`docs/content-model.md`](../content-model.md).
