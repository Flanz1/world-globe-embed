// e2e-suite: roots=VIEWER,src/shared/tiers.ts,src/shared/tiles.ts,src/shared/raster.ts weight=19
/** The in-between sizes and failed requests of the tiles checks (see tiles.mjs), a suite of its own so that CI runs it beside the others. */
process.env.TILES_PART = "fetch";
await import("./tiles.mjs");
