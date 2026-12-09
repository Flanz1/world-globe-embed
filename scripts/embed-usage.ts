/**
 * CLI: finds every embed of this site in the wiki's published notes and writes usage.json (the admin page reads it to show
 * which notes use a region or slot). The wiki is Quartz: its content index lists the notes, and each note's Markdown is read
 * from the wiki's repository (scripts/lib/usage-scan.ts). Fetch-only and never fatal: if the wiki can't be read it logs a
 * warning and publishes the previous live usage.json instead (or none), and always exits 0. With $GITHUB_OUTPUT set it also
 * writes source=scanned|kept|previous|none and warning=<why the scan failed> there, for Deploy's failure issue.
 *
 *   npx tsx scripts/embed-usage.ts --out dist/usage.json --previous https://editor.garmeley.com/usage.json --max-age-hours 12
 *
 *   --site <url>           the wiki (default https://wiki.garmeley.com, or $EMBED_USAGE_SITE)
 *   --repo <owner/name>    the wiki's source repository (default LoopSimon/Garmeley); --ref <branch|commit> (default HEAD)
 *   --out <file>           where to write it (default dist/usage.json)
 *   --previous <url>       the live usage.json: kept when younger than --max-age-hours, and used when the scan fails
 *   --max-age-hours <n>    0 (default) always reads the notes
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fetchPrevious, refreshUsage, scanSite, withTimeout } from "./lib/usage-scan.ts";

/** Each request gives up after this long (a whole scan takes a few minutes). */
const REQUEST_TIMEOUT_MS = 30_000;
const fetcher = withTimeout(fetch, REQUEST_TIMEOUT_MS);

/** Appends key=value lines to $GITHUB_OUTPUT when it is set (one line each). */
const output = (pairs: Record<string, string>): void => {
  const file = process.env.GITHUB_OUTPUT;
  if (file) appendFileSync(file, Object.entries(pairs).map(([k, v]) => `${k}=${v.replace(/[\r\n]+/g, " ")}\n`).join(""));
};

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function main(): Promise<void> {
  const site = arg("site") ?? process.env.EMBED_USAGE_SITE ?? "https://wiki.garmeley.com";
  const out = arg("out") ?? "dist/usage.json";
  const previousUrl = arg("previous");
  const maxAgeHours = Number(arg("max-age-hours") ?? 0) || 0;
  const t0 = Date.now();
  const r = await refreshUsage({
    scan: () => scanSite({ siteUrl: site, repo: arg("repo"), ref: arg("ref"), fetcher, log: (l) => console.log(l) }),
    previous: async () => (previousUrl ? fetchPrevious(previousUrl, fetcher) : null),
    maxAgeHours,
  });
  if (r.warning) console.log(`::warning title=Embed usage not refreshed::${r.warning}. ${r.file ? "Keeping the previous usage.json." : "No usage.json is published."}`);
  output({ source: r.source, warning: r.warning ?? "" });
  if (!r.file) return void console.log("No usage.json written.");
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(r.file)}\n`);
  const embeds = r.file.notes.reduce((n, x) => n + x.embeds.length, 0);
  console.log(`${r.source === "scanned" ? "Read" : r.source === "kept" ? "Kept the recent" : "Kept the previous"} usage.json: ${r.file.notes.length} notes with ${embeds} embeds (${r.file.scanned} notes read) in ${((Date.now() - t0) / 1000).toFixed(1)} s → ${out}`);
}

main().catch((e) => {
  console.log(`::warning title=Embed usage failed::${(e as Error).message}`);
  output({ source: "none", warning: (e as Error).message });
});
