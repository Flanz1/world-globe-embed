/**
 * Temp folders for the suites and, through tests/temp.ts, the unit tests: made here and removed again here, so
 * runs don't pile up folders in the system temp folder. A helper, not a suite (a change here selects every suite).
 *
 * A fixture links the real node_modules and map tiles into its copy of the repo (fixture.mjs, linkShared). So a
 * folder is removed links first and no link is ever followed: deleting a copy must not reach what it links to.
 */
import { lstatSync, mkdtempSync, readdirSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** Removes a temp folder. One that can't be removed (a file in it is still open) is left for the OS to clear. */
export function removeTemp(dir) {
  const unlinkIn = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      // A Windows junction must count as a link, never as a folder to go into: lstat is asked too before going in.
      if (e.isSymbolicLink() || (e.isDirectory() && lstatSync(p).isSymbolicLink())) unlinkSync(p);
      else if (e.isDirectory()) unlinkIn(p);
    }
  };
  try {
    unlinkIn(dir);
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch { /* still in use, or already gone */ }
}

const made = [];
/** Removes every folder tempDir() has made so far. */
export function removeTemps() {
  for (const dir of made.splice(0)) removeTemp(dir);
}
process.on("exit", removeTemps);

/** A new temp folder, removed when this process exits. `keep`: for a folder handed to whoever ran the script. */
export function tempDir(prefix, { keep = false } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  if (!keep) made.push(dir);
  return dir;
}
