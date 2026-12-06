import { afterAll } from "vitest";
import { removeTemps } from "../scripts/e2e/temp.mjs";

/** A new temp folder, removed when the test file that asked for it is done. */
export { tempDir } from "../scripts/e2e/temp.mjs";

// A script's temp folders go when its process exits, but a test worker is stopped without that event. So each
// test file removes its own once its tests are done (this module is loaded per test file, while it is collected).
afterAll(removeTemps);
