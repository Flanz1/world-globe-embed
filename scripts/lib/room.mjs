// How much a local test run may start at once, from what this machine has left right now. Several agents (and people) work on one
// machine: runs that each take all of its cores starve each other (load 43 on 12 cores, 2026-12-22) until tests time out, and
// browsers that don't fit in memory get killed (two sessions on the 4-core server, 2026-12-06). Not for CI: a runner has one job.
import { availableParallelism, freemem, loadavg } from "node:os";

const GB = 1024 ** 3;

/** The machine now: cores, the 1-minute load (always 0 on Windows) and the memory that is still available, in GB. */
export const machine = () => ({ cores: availableParallelism(), load: loadavg()[0], freeGb: freemem() / GB });

/**
 * How many jobs fit: at most half the cores and `max`, each taking `cores` of those that are idle and `gb` of the free memory
 * (1 GB stays free). Always at least one.
 */
export function room({ cores = 1, gb = 1, max = Infinity } = {}, m = machine()) {
  const idle = Math.max(0, m.cores - m.load);
  return Math.max(1, Math.floor(Math.min(max, m.cores / 2, idle / cores, (m.freeGb - 1) / gb)));
}

/** Why another job that needs `gb` shouldn't start yet, or "" when it may. */
export function crowded(gb, m = machine()) {
  if (m.freeGb < gb) return `${m.freeGb.toFixed(1)} GB of memory free`;
  if (m.load > 1.5 * m.cores) return `load ${m.load.toFixed(0)} on ${m.cores} cores`;
  return "";
}

/** Resolves once the machine isn't crowded any more, or after `minutes` whatever it is; `say` hears once that it waits. */
export async function waitForRoom(gb, { minutes = 10, everyMs = 5000, say = (/** @type {string} */ why) => console.log(why), look = machine } = {}) {
  const until = Date.now() + minutes * 60_000;
  for (let told = false; Date.now() < until; told = true) {
    const why = crowded(gb, look());
    if (!why) return;
    if (!told) say(`Waiting up to ${minutes} min for room on this machine (${why})`);
    await new Promise((r) => setTimeout(r, everyMs));
  }
}
