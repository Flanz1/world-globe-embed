# 5. Content data flow

**How to read it.** Content lives as JSON files in `content/` and images in `public/maps/`. It reaches readers by one
path (left to right along the top: validate, build, publish, fetch) and changes by one path (bottom: the admin page
builds a commit, the Admin API checks it, `main` moves, and the top path runs again). Schemas in `schema/` are
checked in three places: the build, the Worker (compiled validators) and the unit tests.

```mermaid
flowchart LR
  subgraph repo["Repository (main)"]
    content[("content/<br/>slots.json, maps/*.json,<br/>regions/*.json, pins/*.json,<br/>routes/*.json, categories.json, access.json")]
    images[("public/maps/{map}/<br/>webp sizes, tiles, LQIP, coast")]
    incoming[("content/incoming/<br/>uploaded images")]
    schema[("schema/*.schema.json")]
  end

  schema -- "npm run worker:validators" --> validators["worker/src/generated/validators.js"]
  schema --> load

  subgraph build["Build (deploy.yml → npm run build)"]
    load["scripts/lib/content.ts loadContent<br/>(schemas + cross-file rules)"]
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

  subgraph write["Writing (admin page → Admin API)"]
    adminp["Admin page<br/>src/admin/github.ts commit():<br/>blobs → tree → commit"]
    review["worker/src/handler.ts reviewCommit<br/>access (src/shared/access.ts), schema,<br/>per-file rules (non-owners)"]
  end
  content -- "read through the /gh proxy" --> adminp
  adminp -- "PATCH refs/heads/main" --> review
  validators --> review
  review -- "fast-forward" --> content
```

## Steps, with the code

**Validate.** [`scripts/validate-content.ts`](../../scripts/validate-content.ts) calls `loadContent()` in
[`scripts/lib/content.ts`](../../scripts/lib/content.ts), which checks, in order: maps (and that their textures,
coast and tiles exist), slots, regions, eras, linked regions, underlay warnings, pins (and the per-slot cap), routes
(and the per-slot cap), cross-references between regions, `access.json`, `categories.json`. It returns content only
when there are no errors.

**Build.** `npm run build` = validate, `vite build`, then
[`scripts/generate-pages.ts`](../../scripts/generate-pages.ts), which loads content again and writes the slot pages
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
to make WebP sizes, tiles, an LQIP and the coast file, commits them, then calls `deploy.yml`.

**Write.** The admin page builds a Git commit in the browser
([`src/admin/github.ts`](../../src/admin/github.ts) `commit()`), through the Worker's `/gh/…` proxy, then asks to move
`main`. The Worker ([`worker/src/handler.ts`](../../worker/src/handler.ts)) re-reads `access.json`, and for every
changed file checks permission ([`src/shared/access.ts`](../../src/shared/access.ts)), the schema
([`worker/src/generated/validators.js`](../../worker/src/generated/validators.js), built by
[`scripts/build-worker-validators.ts`](../../scripts/build-worker-validators.ts)) and, for non-owners, the per-file
content rules. Rules that span files (eras, slot links, per-slot caps) are left to the deploy's validate step. Full
sequence, including conflicts: [diagram 7](07-save.md).

Where the content types are defined: [`docs/content-model.md`](../content-model.md).
