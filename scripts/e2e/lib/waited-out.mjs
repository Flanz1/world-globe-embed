/**
 * A wait that ran out without failing the suite (`.catch(() => {})`, or a helper that leaves it to the next check) costs its
 * whole time on every run and nobody sees it: a click on a renamed tab took 2 minutes of every regions run that way. So each
 * one prints a line with its place, which run.mjs repeats under the suite's PASS.
 */

/** The start of the line: run.mjs looks for it. */
export const WAITED_OUT = "WAITED OUT";
/** Shorter ones are left alone: often a deliberate "this must not appear". */
const MIN_MS = 5000;

/** Reports that `what`, called where the error `at` was made, waited `ms` for something that never came. */
export function waitedOut(what, ms, at) {
  if (ms < MIN_MS) return;
  const place = /scripts[\\/]e2e[\\/]([\w-]+\.mjs:\d+)/.exec(at.stack ?? "")?.[1] ?? "somewhere";
  // Not Playwright's own words ("Timeout … exceeded"): run.mjs retries a failed suite whose log has those.
  console.log(`${WAITED_OUT} ${(ms / 1000).toFixed(0)}s: ${what} at ${place}`);
}
