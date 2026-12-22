# 8. Embed page load

**How to read it.** Time runs downwards, from the reader's browser asking for `/v/{slot}/` to the globe being
interactive. Everything above the "first paint" line is in the HTML page itself (no extra request except the region
file and the first texture, which start in parallel). Everything below is loaded lazily, and each optional part
(pins, routes, inset, ruler, region card) fails quietly: the base map always stays.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant P as Page v/{slot}/index.html<br/>(src/shared/page.ts)
  participant Boot as Boot script (inline)<br/>src/viewer/boot.ts
  participant V as globe.ts or flat.ts
  participant OW as overlay-worker.ts
  participant S as Static files (Pages)

  B->>P: GET /v/{slot}/?…
  P-->>B: inline CSS, LQIP poster, #wge-data config,<br/>preload of the first texture, inline boot
  B->>Boot: run (synchronous)
  Boot->>Boot: read #wge-data + URL params (params.ts),<br/>theme (embed-theme.ts), ?year (timeline.ts)
  Boot->>Boot: planRegion (region-plan.ts): which regions,<br/>eras, underlays and pins to fetch
  Boot->>S: fetch regions/{id}.json (if a region is asked for, plus era / stacked variants)
  Boot->>S: fetch pins/{slot}.json (if wanted)
  Boot->>S: fetch first texture (reuses the preload)
  Boot->>S: fetch maps/{map}/{hash}-vector.json (vector maps only)
  Boot->>Boot: add modulepreload links
  Note over B,Boot: first paint (poster)
  Boot->>Boot: rAF → setTimeout → go(): WebGL2?
  alt view=flat
    Boot->>V: import(flat.ts)
  else WebGL2 available
    Boot->>V: import(globe.ts)
  else no WebGL2
    Boot->>B: open the same page with view=flat
  else import fails
    Boot->>B: fallback(): static 2048 px image
  end
  V->>OW: new Worker (globe with a region, globe-overlay.ts)
  par lazy parts: loadParts (common.ts)
    V->>V: import region-kit.ts (if a region)
    V->>V: import pins.ts (if pins)
    V->>V: import inset.ts (if inset)
    V->>V: import vector-map.ts (if the map is a vector map)
  end
  V->>V: await first texture decoded + region kit
  V->>OW: paint the patch around the region → bitmap (globe-overlay.ts)
  V->>B: first frame, then showInteractive (common.ts):<br/>poster cross-fade, mark wge-interactive, inset
  alt vector map, once vector-map.ts and the vector map are in
    V->>B: 2D canvas layer under the canvas instead of the texture (vector-map.ts)
  else raster map
    loop texture upgrade (the globe asks for the first one before its first frame)
      V->>S: 2048, or 4096 → 8192, or 4096 → tiles (globe-tiles.ts / flat-textures.ts)
    end
  end
  V->>V: import routes.ts (route-load.ts) if routes show,<br/>ruler.ts (ruler-lazy.ts) if the slot has a radius
  B->>V: click a region part
  V->>S: fetch facts/{id}.json (region-card.ts)
```

## Code

| Part | Where |
|---|---|
| Page template (CSS, config JSON, poster, preload, boot) | [`src/shared/page.ts`](../../src/shared/page.ts), written by [`scripts/lib/pages.ts`](../../scripts/lib/pages.ts) |
| Boot script, bundled as an inline IIFE | [`src/viewer/boot.ts`](../../src/viewer/boot.ts), [`scripts/lib/build-boot.ts`](../../scripts/lib/build-boot.ts) |
| Region planning (one region, several, eras, stacked) | `planRegion` in [`region-plan.ts`](../../src/viewer/region-plan.ts) (pure; bundled into the boot script), `boot.ts` fetches; caches in [`region-cache.ts`](../../src/viewer/region-cache.ts) |
| Globe (Three.js) / flat view | [`globe.ts`](../../src/viewer/globe.ts); [`flat.ts`](../../src/viewer/flat.ts) with [`flat-grid.ts`](../../src/viewer/flat-grid.ts), [`flat-input.ts`](../../src/viewer/flat-input.ts), [`flat-textures.ts`](../../src/viewer/flat-textures.ts); both start and finish with `loadParts` and `showInteractive` in [`common.ts`](../../src/viewer/common.ts) |
| Region overlay painting | the globe's overlay is [`globe-overlay.ts`](../../src/viewer/globe-overlay.ts) (a patch of the globe around the region: [`overlay-patch.ts`](../../src/viewer/overlay-patch.ts)) → [`overlay-worker.ts`](../../src/viewer/overlay-worker.ts) → [`src/shared/raster.ts`](../../src/shared/raster.ts), [`region-paint.ts`](../../src/shared/region-paint.ts); lock in [`region-ui.ts`](../../src/viewer/region-ui.ts), which re-exports [`region-labels.ts`](../../src/viewer/region-labels.ts), [`region-legend.ts`](../../src/viewer/region-legend.ts) and [`region-layers.ts`](../../src/viewer/region-layers.ts); [`region-kit.ts`](../../src/viewer/region-kit.ts) |
| Vector base maps (SVG uploads) | [`vector-map.ts`](../../src/viewer/vector-map.ts) paints [`src/shared/vector.ts`](../../src/shared/vector.ts) from its vectors on a 2D canvas at screen density (only shapes in view, coarser while moving when a frame is slow): on the globe with a d3-geo projection matching the camera (the WebGL globe keeps depth only), on the flat view in artboard units; the texture shows until it is in, and stays if it fails |
| Texture tiers and tiles | [`src/shared/tiers.ts`](../../src/shared/tiers.ts) (`closeUp`: the 8192 or tiles), [`globe-tiles.ts`](../../src/viewer/globe-tiles.ts), [`src/shared/flat-tiles.ts`](../../src/shared/flat-tiles.ts), [`gpu-sync.ts`](../../src/viewer/gpu-sync.ts) |
| Pins, routes, inset, ruler, timeline bar | [`features.ts`](../../src/viewer/features.ts), [`pins.ts`](../../src/viewer/pins.ts), [`route-load.ts`](../../src/viewer/route-load.ts), [`routes.ts`](../../src/viewer/routes.ts), [`inset.ts`](../../src/viewer/inset.ts), [`ruler-lazy.ts`](../../src/viewer/ruler-lazy.ts), [`timeline.ts`](../../src/viewer/timeline.ts) |
| Region card (facts) | [`region-card.ts`](../../src/viewer/region-card.ts) |

## URL parameters

| Params | Read in |
|---|---|
| `view`, `grid`, `rotate`, `controls`, `legend`, `bg`, `lat`, `lon`, `zoom`, `north`, `south`, `pole`, `shift`, `routes`, `inset` | [`src/shared/params.ts`](../../src/shared/params.ts) |
| `theme`, `accent`, `panel`, `text` | [`src/shared/embed-theme.ts`](../../src/shared/embed-theme.ts) |
| `region`, `regions`, `under`, `label`, `key`, `dim`, `toggle`, `lock` | `planRegion` in [`region-plan.ts`](../../src/viewer/region-plan.ts) |
| `year` (`412`, `-40`, `412-3`, `412-3-14`) | `boot.ts` → `startYear` in [`src/shared/timeline.ts`](../../src/shared/timeline.ts) |
| `timeline` | [`src/viewer/timeline.ts`](../../src/viewer/timeline.ts) |
| `pins` | `features.ts`, `pins.ts`, `region-card.ts`, `region-plan.ts` |
| `map`, `radius`, `travel` | preview page only (admin) |

Messages the embed sends and accepts: [diagram 2](02-embed-contract.md). The developer guide's
["How a page loads"](../development.md#how-a-page-loads) has the timings.
