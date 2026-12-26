// e2e-suite: roots=VIEWER,src/shared/tiers.ts,src/shared/tiles.ts,src/shared/raster.ts weight=19
/** The flat view's part of the tiles checks (see tiles.mjs), a suite of its own so that CI runs it beside the others. */
process.env.TILES_PART = "flat";
await import("./tiles.mjs");
