/**
 * Prints the CI job matrix for the given suites (none = every suite that runs by default), as JSON:
 *
 *   node scripts/e2e/shards.mjs [--max N] [suite ...]   →   [{"shard":1,"name":"1: layers +2","suites":"layers pan header"}, …]
 *
 * Each entry is one parallel job in e2e.yml; select.mjs's shard() balances them by suite weight.
 */
import { ALL, shard } from "./select.mjs";

const args = process.argv.slice(2);
// Nine were no faster than eight when measured (2026-12-26), and two full runs at once fit the account's 20 jobs.
let max = 8;
const names = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--max") max = Math.max(1, Number(args[++i]) || 1);
  else names.push(args[i]);
}
const groups = shard(names.length ? names : ALL, max);
console.log(JSON.stringify(groups.map((g, i) => ({ shard: i + 1, name: `${i + 1}: ${g[0]}${g.length > 1 ? ` +${g.length - 1}` : ""}`, suites: g.join(" ") }))));
