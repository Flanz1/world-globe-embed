/**
 * Runs the e2e suites in parallel, each with its own port range (E2E_PORT_BASE) so they can't collide.
 *
 *   npm run e2e                       all suites
 *   npm run e2e -- snap locks         just those
 *   npm run e2e -- --changed          only the suites this branch's changes need (select.mjs vs origin/main)
 *   npm run e2e -- --changed main     …against another base
 *   npm run e2e -- --jobs 2           limit concurrency (default: 1–4, by the CPU and memory the machine has left; software GL is CPU-hungry and screenshots time out when oversubscribed)
 *
 * Output of each suite goes to .e2e/logs/<suite>.log; a failing suite's log tail is printed.
 * Exits non-zero if any suite fails.
 */
import { spawn } from "node:child_process";
import { mkdirSync, createWriteStream, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Slowest first, so the long ones start immediately and short ones fill the gaps.
import { ALL, QUARANTINED, changes, explain, underweight } from "./select.mjs";
import { TEMPLATE_ENV, makeTemplate } from "./lib/fixture.mjs";
import { room, waitForRoom } from "../lib/room.mjs";
import { WAITED_OUT } from "./lib/waited-out.mjs";
import { inContainer } from "./container.mjs";

const args = process.argv.slice(2);
/** What one suite takes: a browser drawing with software GL, and a build. */
const SUITE = { cores: 2, gb: 1.5 };
let jobs = room({ ...SUITE, max: 4 });
const names = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--jobs") jobs = Math.max(1, Number(args[++i]) || 1);
  else if (args[i] === "--changed") {
    const base = args[i + 1] && !args[i + 1].startsWith("--") ? args[++i] : "origin/main";
    const { files, ctx } = changes(base, process.cwd());
    const why = explain(files, ctx);
    const picked = [...why.keys()];
    if (!picked.length) {
      console.log(`No e2e suites needed for the changes since ${base}.`);
      process.exit(0);
    }
    console.log(`Suites for the changes since ${base}:`);
    for (const [s, r] of why) console.log(`  ${s.padEnd(12)} ← ${r.join("; ")}`);
    names.push(...picked);
  } else names.push(args[i]);
}
const suites = names.length ? names : ALL;
for (const s of suites) {
  if (ALL.includes(s) || s in QUARANTINED) continue;
  console.error(`unknown suite: ${s} (have: ${ALL.join(", ")})`);
  process.exit(2);
}
// A machine that can't start the browser runs them in CI's container instead (container.mjs), with the suites picked here.
const elsewhere = await inContainer(process.cwd(), [...(args.includes("--jobs") ? ["--jobs", String(jobs)] : []), ...names]);
if (elsewhere !== null) process.exit(elsewhere);
for (const [s, issue] of Object.entries(QUARANTINED)) {
  if (!suites.includes(s)) console.log(`SKIP ${s} (quarantined, see issue #${issue}; run it by name to try it)`);
}

// Per-suite wall-clock limit and the point after which failed suites are no longer retried (both in minutes).
const SUITE_LIMIT_MS = (Number(process.env.E2E_SUITE_MINUTES) || 20) * 60000;
const RETRY_UNTIL_MS = (Number(process.env.E2E_RETRY_UNTIL_MINUTES) || 22) * 60000;
const MAX_RETRIES = Number(process.env.E2E_MAX_RETRIES ?? 3);
const LOGS = path.resolve(".e2e/logs");
mkdirSync(LOGS, { recursive: true });
const t00 = Date.now();

// Every suite starts from the same fixture (test map rendered and processed, test regions written): make it once
// and let each suite copy it (fixture.mjs, TEMPLATE_ENV) instead of re-running the map pipeline per suite.
// It is removed when this process exits, as each suite's copy is when the suite does (temp.mjs).
if (suites.length > 1 && !process.env[TEMPLATE_ENV]) {
  try {
    process.env[TEMPLATE_ENV] = await makeTemplate();
    console.log(`Shared fixture ready in ${((Date.now() - t00) / 1000).toFixed(1)}s`);
  } catch (e) {
    console.log(`Shared fixture failed, each suite makes its own: ${e.message}`);
  }
}
const results = [];

function runSuite(name, index) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const logFile = path.join(LOGS, `${name}.log`);
    const log = createWriteStream(logFile);
    const child = spawn(process.execPath, ["--import", "tsx", "--import", pathToFileURL(path.join(HERE, "lib/ci-timeouts.mjs")).href, path.join(HERE, `${name}.mjs`)], {
      env: { ...process.env, E2E_PORT_BASE: String(20000 + index * 20) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    // A suite that hangs must not eat the whole CI budget: kill it and report it as failed.
    const killer = setTimeout(() => { log.write(`\nE2E: suite exceeded ${SUITE_LIMIT_MS / 60000} min, killed\n`); child.kill("SIGKILL"); }, SUITE_LIMIT_MS);
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    child.on("close", async (code) => {
      clearTimeout(killer);
      const secs = (Date.now() - t0) / 1000;
      // end() only queues the last writes: read the log once they are on disk, or the summary and the
      // "Timeout … exceeded" line (which decides the retry) can be missing.
      await new Promise((done) => { log.once("close", done); log.once("error", done); log.end(); });
      const text = readFileSync(logFile, "utf8");
      const summary = (text.match(/\d+\/\d+ checks passed/g) ?? []).pop() ?? "";
      const timedOut = code !== 0 && /Timeout \d+ms exceeded/.test(text);
      results.push({ name, code, secs, summary, timedOut });
      console.log(`${code === 0 ? "PASS" : "FAIL"} ${name.padEnd(12)} ${secs.toFixed(1).padStart(6)}s  ${summary}`);
      const waits = text.split("\n").filter((l) => l.startsWith(WAITED_OUT));
      if (code === 0 && waits.length) console.log(waits.map((l) => `     ${l}`).join("\n"));
      if (code !== 0) console.log(text.split("\n").filter((l) => /✗|Error|threw/.test(l)).slice(-15).join("\n") + `\n  full log: ${logFile}`);
      resolve();
    });
  });
}

const queue = suites.map((name, i) => [name, i]);
await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    // Others may have filled the machine since the last suite: starting a browser then ends in timeouts, or in one being killed.
    if (!process.env.CI) await waitForRoom(SUITE.gb);
    await runSuite(...next);
  }
}));
// Software-GL browsers time out on screenshots when suites compete for CPU: give each failed suite
// one more go on its own before calling it failed.
// Only when suites really did compete (jobs > 1 and more than one suite), and only the ones that timed out:
// a deterministic failure fails the same way again, so retrying it just doubles the runtime.
// Retries are bounded so they can't multiply the runtime: at most MAX_RETRIES suites, and none once the run
// is already past RETRY_UNTIL_MS (a run that slow has a machine problem, not a flaky suite).
const wantRetry = jobs > 1 && suites.length > 1 ? results.filter((r) => r.code !== 0 && r.timedOut).map((r) => r.name) : [];
const retry = Date.now() - t00 > RETRY_UNTIL_MS ? [] : wantRetry.slice(0, MAX_RETRIES);
if (wantRetry.length > retry.length) console.log(`\nNot retrying (limit): ${wantRetry.filter((n) => !retry.includes(n)).join(", ")}`);
if (retry.length) {
  console.log(`\nRetrying alone: ${retry.join(", ")}`);
  for (const name of retry) {
    results.splice(results.findIndex((r) => r.name === name), 1);
    await runSuite(name, suites.indexOf(name));
  }
}
const failed = results.filter((r) => r.code !== 0);
// Weights are times on a CI job, so only CI can tell that one is off.
if (process.env.GITHUB_ACTIONS) {
  for (const s of underweight(results.filter((r) => r.code === 0))) console.log(`::warning title=E2E suite weight::${s.name} took more than twice as long as its weight says: set weight=${s.fits} (now ${s.weight}) in the first line of scripts/e2e/${s.name}.mjs`);
}
console.log(`\n${results.length - failed.length}/${results.length} suites passed in ${((Date.now() - t00) / 1000).toFixed(1)}s (${jobs} parallel)`);
process.exit(failed.length ? 1 : 0);
