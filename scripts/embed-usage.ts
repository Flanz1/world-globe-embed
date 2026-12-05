/**
 * CLI: finds every embed of this site in the published Obsidian notes and writes usage.json (the admin page reads it to show
 * which notes use a region, pin map or slot). Fetch-only and never fatal: if Obsidian Publish can't be read it logs a warning and
 * publishes the previous live usage.json instead (or none), and always exits 0.
 *
 *   npx tsx scripts/embed-usage.ts --out dist/usage.json --previous https://editor.garmeley.com/usage.json --max-age-hours 12
 *
 *   --site <url>           the Publish site (default https://publish.obsidian.md/garmeley, or $EMBED_USAGE_SITE)
 *   --out <file>           where to write it (default dist/usage.json)
 *   --previous <url>       the live usage.json: kept when younger than --max-age-hours, and used when the scan fails
 *   --max-age-hours <n>    0 (default) always reads the notes
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fetchPrevious, refreshUsage, scanSite } from "./lib/usage-scan.ts";

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function main(): Promise<void> {
  const site = arg("site") ?? process.env.EMBED_USAGE_SITE ?? "https://publish.obsidian.md/garmeley";
  const out = arg("out") ?? "dist/usage.json";
  const previousUrl = arg("previous");
  const maxAgeHours = Number(arg("max-age-hours") ?? 0) || 0;
  const t0 = Date.now();
  const r = await refreshUsage({
    scan: () => scanSite({ siteUrl: site, fetcher: fetch, log: (l) => console.log(l) }),
    previous: async () => (previousUrl ? fetchPrevious(previousUrl, fetch) : null),
    maxAgeHours,
  });
  if (r.warning) console.log(`::warning title=Embed usage not refreshed::${r.warning}. ${r.file ? "Keeping the previous usage.json." : "No usage.json is published."}`);
  if (!r.file) return void console.log("No usage.json written.");
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(r.file)}\n`);
  const embeds = r.file.notes.reduce((n, x) => n + x.embeds.length, 0);
  console.log(`${r.source === "scanned" ? "Read" : r.source === "kept" ? "Kept the recent" : "Kept the previous"} usage.json: ${r.file.notes.length} notes with ${embeds} embeds (${r.file.scanned} notes read) in ${((Date.now() - t0) / 1000).toFixed(1)} s → ${out}`);
}

main().catch((e) => console.log(`::warning title=Embed usage failed::${(e as Error).message}`));
