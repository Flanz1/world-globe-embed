/** Post-build step: writes dist/v/<slug>/index.html for every slot, plus the landing page. */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { buildBoot } from "./lib/build-boot.ts";
import { generateFactsFiles } from "./lib/facts.ts";
import { loadContent } from "./lib/content.ts";
import { generateAtlasPages } from "./lib/atlas.ts";
import { renderLanding } from "./lib/landing.ts";
import { generatePinFiles, generatePreviewPage, generateRouteFiles, generateRegionFiles, generateSlotPages, viewerModules, type ManifestChunk } from "./lib/pages.ts";
import { ROOT } from "./lib/paths.ts";

const dist = path.join(ROOT, "dist");
const { content, errors, warnings } = loadContent();
if (!content) {
  for (const e of errors) console.error(`✗ ${e}`);
  process.exit(1);
}
for (const w of warnings) console.warn(`! ${w}`);

const manifestPath = path.join(dist, ".vite", "manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, ManifestChunk>;
const mods = viewerModules(manifest);
const globe = { file: mods.globe, imports: mods.globePreloads ?? [] };
const flat = { file: mods.flat!, imports: mods.flatPreloads ?? [] };
const features = mods.features ?? {};
for (const f of ["region", "pins", "routes", "inset", "vector"] as const) if (!features[f]) throw new Error(`the viewers' ${f} chunk is missing from the Vite manifest`);
// The flat view must never pull in Three.js, nor may the optional parts it loads on demand.
for (const f of new Set([flat.file, ...flat.imports, ...Object.values(features).flat()])) {
  if (/THREE\.|WebGLRenderer/.test(readFileSync(path.join(dist, f), "utf8"))) throw new Error(`flat viewer chunk ${f} contains Three.js`);
}
// Plain embeds load none of the optional parts up front: none of their chunks may be one the viewers import statically.
for (const [f, files] of Object.entries(features)) {
  const own = files[0];
  if ([globe.file, ...globe.imports, flat.file, ...flat.imports].includes(own)) throw new Error(`the ${f} chunk (${own}) is loaded up front by a viewer`);
}

const boot = await buildBoot();
const pages = generateSlotPages(content, boot, mods);
const atlasPages = generateAtlasPages(content, content.categories);
for (const p of [...pages, generatePreviewPage(content, boot, mods), ...atlasPages]) {
  const out = path.join(dist, p.path);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, p.html);
}
const regionFiles = generateRegionFiles(content);
for (const r of regionFiles) {
  const out = path.join(dist, r.path);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, r.json);
}
const factsFiles = generateFactsFiles(content);
for (const f of factsFiles) {
  const out = path.join(dist, f.path);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, f.json);
}
const pinFiles = generatePinFiles(content);
for (const f of pinFiles) {
  const out = path.join(dist, f.path);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, f.json);
}
const routeFiles = generateRouteFiles(content);
for (const f of routeFiles) {
  const out = path.join(dist, f.path);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, f.json);
}
writeFileSync(path.join(dist, "index.html"), renderLanding(content));
writeFileSync(path.join(dist, "robots.txt"), "User-agent: *\nDisallow: /admin/\nDisallow: /preview/\nDisallow: /v/*/atlas/\n");
rmSync(path.join(dist, ".vite"), { recursive: true, force: true });

const gz = (s: string | Buffer) => gzipSync(s, { level: 9 }).length;
const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
const sum = (files: string[]) => files.reduce((n, f) => n + gz(readFileSync(path.join(dist, f))), 0);
const viewerFiles = [globe.file, ...globe.imports];
const flatFiles = [flat.file, ...flat.imports];
const viewerGz = sum(viewerFiles);
const flatGz = sum(flatFiles);
/** What an optional part adds on top of a viewer's own chunks, gzipped. */
const extra = (base: string[], f: keyof typeof features) => sum((features[f] ?? []).filter((x) => !base.includes(x)));
const bootGz = gz(boot);
const sample = pages[0];
console.log(`Generated ${pages.length} slot page(s): ${pages.map((p) => p.path).join(", ")}`);
console.log(`Inline boot JS: ${kb(boot.length)} raw, ${kb(bootGz)} gzipped`);
if (sample) console.log(`Slot page HTML (${sample.path}): ${kb(sample.html.length)} raw, ${kb(gz(sample.html))} gzipped`);
console.log(`Viewer JS (Three.js + globe): ${kb(viewerGz)} gzipped (${viewerFiles.join(", ")})`);
console.log(`Total globe path JS: ${kb(viewerGz + bootGz)} gzipped`);
console.log(`Flat viewer JS (no Three.js): ${kb(flatGz)} gzipped (${flatFiles.join(", ")})`);
console.log(`Total flat path JS: ${kb(flatGz + bootGz)} gzipped`);
for (const [name, base] of [["globe", viewerFiles], ["flat", flatFiles]] as const)
  console.log(`  ${name} on demand: region UI +${kb(extra(base, "region"))}, pins +${kb(extra(base, "pins"))}, routes +${kb(extra(base, "routes"))}, inset +${kb(extra(base, "inset"))} gzipped`);
if (pinFiles.length) console.log(`Pins: ${pinFiles.length} file(s): ${pinFiles.map((f) => `${f.path} (${kb(f.json.length)})`).join(", ")}`);
if (routeFiles.length) console.log(`Routes: ${routeFiles.length} file(s): ${routeFiles.map((f) => `${f.path} (${kb(f.json.length)})`).join(", ")}`);
if (factsFiles.length) console.log(`Facts: ${factsFiles.length} file(s); largest ${kb(Math.max(...factsFiles.map((f) => f.json.length)))}`);
if (regionFiles.length) {
  const sizes = regionFiles.map((r) => r.json.length).sort((a, b) => a - b);
  const mid = regionFiles.find((r) => r.json.length === sizes[Math.floor(sizes.length / 2)])!;
  console.log(`Regions: ${regionFiles.length} file(s); median ${mid.path}: ${kb(mid.json.length)} raw, ${kb(gz(mid.json))} gzipped`);
}
