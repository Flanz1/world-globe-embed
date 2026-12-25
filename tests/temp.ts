import { afterAll } from "vitest";
import { removeTemps } from "../scripts/e2e/temp.mjs";

/** A new temp folder, removed when the test file that asked for it is done. */
export { tempDir } from "../scripts/e2e/temp.mjs";

// A script's temp folders go when its process exits, but a test worker is stopped without that event. So each
// test file removes its own once its tests are done (this module is loaded per test file, while it is collected).
afterAll(removeTemps);

// Test maps are thrown away: encode them the quick way (encoding() in scripts/lib/process.ts), here and in every script a test
// starts. Every test that makes a map imports this file for its folder.
process.env.MAP_ENCODING ??= "draft";
