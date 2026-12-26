// e2e-suite: roots=VIEWER,src/shared/tiers.ts,src/shared/tiles.ts,src/shared/raster.ts weight=16
/**
 * Browser checks for the tile levels past 8192, in headless Chromium (Playwright).
 *
 *   npm run e2e -- tiles tiles-flat tiles-fetch                                   synthetic 32768 px map
 *   env TILES_MAP=path/to/map.jpg npm run e2e -- tiles tiles-flat tiles-fetch     your own map (at least 16384 px wide)
 *
 * Three suites, so that CI can run the parts at the same time; tiles-flat.mjs and tiles-fetch.mjs run this file for theirs:
 * - tiles: the globe's stages, panning, default zoom and phone;
 * - tiles-flat: the same for the flat view, then the embed without WebGL2 and the admin editor;
 * - tiles-fetch: both views between the 4096 and the tiles, failed requests and the lost WebGL context.
 *
 * Builds a throwaway copy of the repo with a map at least 16384 wide, then checks that:
 * - processing the map (process-maps' processImage) writes the 16384 (and 32768) tile levels;
 * - a region embed at max zoom loads 1024 → 4096, then only the tiles under the view (never the 8192 they would
 *   cover), 16384 before 32768, and shows them (globe and flat);
 * - the globe asks for each stage without waiting for the one before to have shown;
 * - the default zoom loads no tiles, and a phone loads none;
 * - panning at max zoom loads the new tiles under the view and keeps within the tile budget;
 * - a view between the 4096 and the tiles loads the 8192 if it would need many tiles, and a small embed there the few
 *   tiles it needs, until it grows: then the 8192, which it keeps;
 * - a request that fails once, of the 8192 or of a tile, is made again;
 * - the globe's tiles come back after a lost WebGL context;
 * - without WebGL2 a region embed opens in the flat viewer, region and all;
 * - the admin region editor zoomed far in shows the same tiles (against the in-memory GitHub API).
 *
 * Screenshots (the region at 4096 and with tiles) and report.json go to .e2e/<suite>/.
 */
import { cpSync, readFileSync, writeFileSync, existsSync, statSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { MockGitHub } from "./lib/mock-github.mjs";
import { useAdminApi } from "./admin-api.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
import { port } from "./lib/ports.mjs";
import { copyRepo } from "./lib/fixture.mjs";
import { tempDir } from "./temp.mjs";
import { processImage } from "../lib/process.ts";
import { contentPaths } from "../lib/paths.ts";
import { editJson, openSuite, pageErrors } from "./lib/harness.mjs";
import { newMap } from "./lib/regions-ui.mjs";
const require = createRequire(path.join(ROOT, "package.json"));
const sharp = require("sharp");
const { devices } = require("playwright");

/** Which part this run checks: "globe" (the tiles suite), "flat" (tiles-flat) or "fetch" (tiles-fetch). */
const PART = process.env.TILES_PART ?? "globe";
if (!["globe", "flat", "fetch"].includes(PART)) throw new Error(`TILES_PART=${PART}: expected globe, flat or fetch`);
/** The views whose stages this part checks, and those whose in-between sizes and failed requests it checks. */
const STAGES = PART === "fetch" ? [] : [PART];
const FETCHES = PART === "fetch" ? ["globe", "flat"] : [];
const { OUT, results, check, serve, close, finish } = await openSuite(PART === "globe" ? "tiles" : `tiles-${PART}`);
const SITE = `http://localhost:${port(4175)}`;

/* ── Fixture ── */
const dir = tempDir("wge-tiles-");
copyRepo(dir);
const incoming = path.join(dir, "content/incoming/huge-map.jpg");
// Region: a 6° × 4° box at lon 20, lat 10 (image frame).
const BOX = [17, 8, 23, 12];
if (process.env.TILES_MAP) {
  cpSync(path.resolve(process.env.TILES_MAP), incoming);
} else {
  // 32768 × 16384: a blue-green base with lines and tiny labels that only the 32768 tiles can show.
  const W = 32768;
  const H = 16384;
  const px = (lon, lat) => [((lon + 180) / 360) * W, ((90 - lat) / 180) * H];
  const [x0, y0] = px(BOX[0] - 4, BOX[3] + 4);
  const [x1, y1] = px(BOX[2] + 4, BOX[1] - 4);
  const parts = [];
  for (let y = y0; y < y1; y += 6) parts.push(`<line x1="${x0 - x0}" y1="${y - y0}" x2="${x1 - x0}" y2="${y - y0}" stroke="#e8dcc8" stroke-width="1"/>`);
  for (let i = 0; i < 40; i++)
    parts.push(`<text x="20" y="${30 + i * 26}" font-size="14" font-family="sans-serif" fill="#fff">Hamlet ${i + 1} · mill · ford · old road · ruins</text>`);
  const patch = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(x1 - x0)}" height="${Math.round(y1 - y0)}"><rect width="100%" height="100%" fill="#5a8a3c"/>${parts.join("")}</svg>`);
  await sharp({ create: { width: W, height: H, channels: 3, background: { r: 29, g: 79, b: 122 } }, limitInputPixels: false })
    .composite([{ input: await sharp(patch).png().toBuffer(), left: Math.round(x0), top: Math.round(y0) }])
    .jpeg({ quality: 82 })
    .toFile(incoming);
}
const srcMeta = await sharp(incoming, { limitInputPixels: false }).metadata();
console.log(`Source ${srcMeta.width}×${srcMeta.height}, ${(statSync(incoming).size / 1048576).toFixed(1)} MB`);
const run = (cmd, args) => execFileSync(cmd, args, { shell: process.platform === "win32", cwd: dir, env: { ...process.env, GITHUB_ACTOR: "e2e" }, stdio: "pipe" });
let t0 = Date.now();
// process-maps' own step, minus the coast lines (traced from the 16384 level, ~20 s here): nothing below uses them,
// and the coast suite checks them. Run in-process on the fixture's paths instead of through the CLI.
await processImage(incoming, { uploadedBy: "e2e", coast: false, paths: contentPaths(dir) });
const processSeconds = Math.round((Date.now() - t0) / 1000);
const meta = JSON.parse(readFileSync(path.join(dir, "content/maps/huge-map.json"), "utf8"));
const levels = Object.keys(meta.tiles ?? {});
const expectLevels = [16384, 32768].filter((w) => w <= srcMeta.width).map(String);
check("process-maps writes the tile levels the source is wide enough for", levels.join() === expectLevels.join(), `${levels.join(", ")} in ${processSeconds} s`);
const files = readdirSync(path.join(dir, "public/maps/huge-map"));
const bytes = (re) => files.filter((f) => re.test(f)).reduce((n, f) => n + statSync(path.join(dir, "public/maps/huge-map", f)).size, 0);
const sizes = {};
for (const w of Object.keys(meta.sizes)) sizes[w] = bytes(new RegExp(`-${w}\\.webp$`));
for (const w of levels) sizes[`${w} tiles`] = { count: files.filter((f) => new RegExp(`-${w}-\\d+-\\d+\\.webp$`).test(f)).length, bytes: bytes(new RegExp(`-${w}-\\d+-\\d+\\.webp$`)) };
const pad = Math.max(0, (1 - meta.aspect / 2) * 50);
editJson(dir, "content/slots.json", (slots) => (slots.slots.tiles = { map: "huge-map", title: "Tiles test", north: Math.round(pad * 10) / 10, south: Math.round(pad * 10) / 10 }));
const regionsDir = path.join(dir, "content/regions");
if (!existsSync(regionsDir)) mkdirSync(regionsDir, { recursive: true });
const [w0, s0, e0, n0] = process.env.TILES_BOX ? process.env.TILES_BOX.split(",").map(Number) : BOX;
writeFileSync(
  path.join(regionsDir, "close-up.json"),
  JSON.stringify({
    $schema: "../../schema/region.schema.json",
    type: "Feature",
    id: "close-up",
    properties: { name: "Close-up", slot: "tiles", map: "huge-map", color: "#00e5ff", fillOpacity: 0.05, label: false, updated: "2026-11-11T00:00:00Z" },
    geometry: { type: "Polygon", coordinates: [[[w0, s0], [e0, s0], [e0, n0], [w0, n0], [w0, s0]]] },
  }, null, 2) + "\n",
);
run("npm", ["run", "build"]);
const DIST = path.join(dir, "dist");
console.log(`Fixture: ${dir}`);

const browser = await serve(DIST, { port: port(4175) });

const top = levels[levels.length - 1];
const label = (u) => {
  const t = /-(\d+)-(\d+)-(\d+)\.webp$/.exec(u);
  if (t) return `${t[1]}:${t[2]},${t[3]}`;
  const m = /-(\d+)\.webp$/.exec(u);
  return m ? m[1] : null;
};
async function settle(page, requested) {
  let last = "";
  for (let i = 0; i < 60; i++) {
    await page.waitForTimeout(500);
    const now = JSON.stringify([requested.length, await page.evaluate(() => document.documentElement.dataset.tiles ?? "")]);
    if (now === last && i > 3) break;
    last = now;
  }
}
/** Waits until every tile of level `w` under the view is in; the check after it says so if they never came. */
const tilesIn = (page, w = top) => page.waitForFunction((w) => document.documentElement.dataset.tiles === w, w, { timeout: 120000 }).catch(() => {});
let stage = "starting";
// A bare TimeoutError says nothing: name the step and the first lines of Playwright's message (run.mjs prints lines with "Error").
for (const ev of ["uncaughtException", "unhandledRejection"]) {
  process.on(ev, (e) => {
    console.log(`Error: tiles failed during: ${stage}\nError: ${String(e?.message ?? e).split("\n").slice(0, 4).join(" | ")}`);
    process.exit(1);
  });
}
/**
 * `cut`: the first request it matches fails, as a dropped connection would. `holdFirst`: the 1024 arrives only once the
 * 4096 has been asked for (or after 20 s). `noWebgl`: a browser without WebGL2. `finest`: the view is close enough for
 * the finest tiles, so wait for them.
 */
async function open(query, { context = {}, shots = false, finest = shots, cut, holdFirst = false, noWebgl = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, ...context });
  const page = await ctx.newPage();
  const errors = [];
  const requested = [];
  pageErrors(page, errors);
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("console", (m) => m.type() === "warning" && console.log(`[browser warning] ${m.text()}`));
  let sharper = () => {};
  const askedSharper = new Promise((r) => (sharper = () => r(true)));
  page.on("request", (r) => {
    const l = label(r.url());
    if (l) requested.push(l);
    if (l === "4096") sharper();
  });
  let early = false;
  if (holdFirst)
    await page.route(/-1024\.webp$/, async (route) => {
      early = await Promise.race([askedSharper, new Promise((r) => setTimeout(() => r(false), 20000))]);
      await route.continue();
    });
  if (noWebgl)
    await ctx.addInitScript(() => {
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
        return kind === "webgl2" ? null : get.call(this, kind, ...rest);
      };
    });
  // When each whole texture finished showing (data-tex), on the clock resource timings use.
  await ctx.addInitScript(() => {
    window.__shownAt = {};
    new MutationObserver(() => {
      const w = document.documentElement.dataset.tex;
      if (w) window.__shownAt[w] ??= performance.now();
    }).observe(document, { attributes: true, subtree: true, attributeFilter: ["data-tex"] });
  });
  if (cut) {
    let done = false;
    await page.route(cut, (route) => (done ? route.continue() : ((done = true), route.abort())));
  }
  // Hold the tiles back until the 4096 stage is captured.
  let release = () => {};
  if (shots) {
    const held = new Promise((r) => (release = r));
    await page.route(/-\d+-\d+-\d+\.webp$/, async (route) => (await held, route.continue()));
  }
  stage = `${query}: loading the page`;
  await page.goto(`${SITE}/${query}`);
  stage = `${query}: waiting for the first upgrade (state hires)`;
  await page.waitForFunction(() => document.documentElement.dataset.state === "hires", null, { timeout: 120000 });
  const view = query.includes("flat") ? "flat" : "globe";
  if (shots) {
    stage = `${query}: waiting for tex 4096 (tiles held back)`;
    // A texture that failed to load says so in data-tex-error: report that instead of waiting out the timeout.
    await page.waitForFunction(() => document.documentElement.dataset.tex === "4096" || document.documentElement.dataset.texError === "4096", null, { timeout: 120000 });
    const failed = await page.evaluate(() => document.documentElement.dataset.texError ?? "");
    if (failed) console.log(`[${query}] the ${failed} texture failed to load once (a retry follows); tex now ${await page.evaluate(() => document.documentElement.dataset.tex)}`);
    await page.waitForFunction(() => document.documentElement.dataset.tex === "4096", null, { timeout: 120000 });
    await page.waitForTimeout(900);
    stage = `${query}: screenshot at 4096`;
    await page.screenshot({ path: path.join(OUT, `${view}-4096.png`) });
    release();
  }
  stage = `${query}: letting the tiles load (settle)`;
  if (finest) await tilesIn(page);
  await settle(page, requested);
  if (shots) {
    await page.waitForTimeout(600);
    stage = `${query}: screenshot with tiles`;
    await page.screenshot({ path: path.join(OUT, `${view}-tiles.png`) });
  }
  const tilesShown = await page.evaluate(() => document.documentElement.dataset.tiles ?? "");
  return { ctx, page, requested, errors, tilesShown, early };
}
const whole = (r) => r.filter((x) => !x.includes(":"));
const tiles = (r, w) => r.filter((x) => x.startsWith(`${w}:`));

for (const view of STAGES) {
  // zoom=99: the embed's closest zoom.
  const q = `v/tiles/?region=close-up&zoom=99${view === "flat" ? "&view=flat" : ""}`;
  const e = await open(q, { shots: true, holdFirst: view === "globe" });
  check(`${view}: whole textures 1024 → 4096 first, and no 8192 under the tiles`, whole(e.requested).join() === "1024,4096", whole(e.requested).join(" → "));
  if (view === "globe") {
    check("globe: asks for the 4096 without waiting for the first frame", e.early);
    const t = await e.page.evaluate(() => ({ shown: window.__shownAt[4096], asked: Math.min(...performance.getEntriesByType("resource").filter((r) => /-\d+-\d+-\d+\.webp$/.test(r.name)).map((r) => r.startTime)) }));
    check("globe: asks for the tiles while the 4096 still fades in", t.asked < t.shown, `tiles from ${Math.round(t.asked)} ms, 4096 shown at ${Math.round(t.shown)} ms`);
  }
  const t16 = tiles(e.requested, 16384);
  const tTop = tiles(e.requested, top);
  check(`${view}: then only the tiles under the view`, t16.length > 0 && t16.length <= 8 && tTop.length <= 16, `${levels.map((w) => `${tiles(e.requested, w).length} × ${w}`).join(", ")}`);
  if (levels.length > 1) {
    const first32 = e.requested.findIndex((x) => x.startsWith("32768:"));
    const last16 = e.requested.map((x) => x.startsWith("16384:")).lastIndexOf(true);
    check(`${view}: the 16384 tiles before the 32768 ones`, first32 > last16, e.requested.slice(2).join(" "));
  }
  check(`${view}: shows the finest level`, e.tilesShown === top, `data-tiles=${e.tilesShown}`);
  check(`${view}: no errors`, e.errors.length === 0, e.errors.join("; "));

  // Unlock and pan: new tiles load for the new area, within the budget.
  if (await e.page.locator("#btn-lock").isVisible()) await e.page.click("#btn-lock");
  const before = e.requested.length;
  // Far enough to cross a tile edge: a 32768 tile is 22.5° wide, and the flat view shows ~21° here.
  for (let n = 0; n < 3; n++) {
    await e.page.mouse.move(1100, 400);
    await e.page.mouse.down();
    for (let i = 1; i <= 10; i++) await e.page.mouse.move(1100 - i * 90, 400);
    await e.page.mouse.up();
  }
  await settle(e.page, e.requested);
  await tilesIn(e.page);
  const more = e.requested.slice(before).filter((x) => x.includes(":"));
  check(`${view}: panning loads the tiles that come into view`, more.length > 0, more.join(" "));
  check(`${view}: still shows the finest level after the pan`, (await e.page.evaluate(() => document.documentElement.dataset.tiles)) === top);
  check(`${view}: no errors after panning`, e.errors.length === 0, e.errors.join("; "));
  await e.ctx.close();

  const def = await open(`v/tiles/${view === "flat" ? "?view=flat" : ""}`, { context: { deviceScaleFactor: 1 } });
  check(`${view}: default zoom loads no tiles`, def.requested.every((x) => !x.includes(":")), def.requested.join(" "));
  await def.ctx.close();

  const phone = await open(q, { context: devices["Pixel 7"] });
  check(`${view}: a phone loads no tiles and no 8192`, phone.requested.every((x) => !x.includes(":") && x !== "8192"), phone.requested.join(" "));
  await phone.ctx.close();
}

// Between the 4096 and the tiles comes the 8192, if the view would need many tiles (6 here). A cut download of it is retried once, not given up on for good.
for (const view of FETCHES) {
  // Views that want about 7000 px (globe, 2x) and 10000 px (flat, 1x, as far out as the embed goes): under the first tile level.
  const q = view === "flat" ? "v/tiles/?region=close-up&zoom=0.47&view=flat" : "v/tiles/?region=close-up&zoom=1.1";
  const e = await open(q, { cut: /-8192\.webp$/, context: view === "flat" ? { deviceScaleFactor: 1 } : {} });
  // open() returns once the 4096 stage is in (state hires); the retried 8192 arrives 1.5 s after the cut plus its decode,
  // which on busy CI can outlast settle(). Wait for it rather than reading too early.
  stage = `${q}: waiting for the retried 8192`;
  await e.page.waitForFunction(() => document.documentElement.dataset.tex === "8192", null, { timeout: 60000 }).catch(() => {});
  const tex = await e.page.evaluate(() => document.documentElement.dataset.tex);
  check(`${view}: a cut 8192 download is retried and shown`, tex === "8192", `data-tex=${tex}, requested ${whole(e.requested).join(" → ")}`);
  check(`${view}: no tiles at that distance`, e.requested.every((x) => !x.includes(":")), e.requested.join(" "));
  await e.ctx.close();
}

// In a small embed a few tiles fill such a view (8085 px on the globe, 8677 flat): they come instead of the 8192.
for (const view of FETCHES) {
  const q = view === "flat" ? "v/tiles/?region=close-up&zoom=0.47&view=flat" : "v/tiles/?region=close-up&zoom=2.3";
  const e = await open(q, { context: { viewport: { width: 400, height: 300 }, deviceScaleFactor: 1 } });
  stage = `${q}: a small embed's tiles`;
  await tilesIn(e.page, "16384");
  const shown = await e.page.evaluate(() => document.documentElement.dataset.tiles);
  const few = tiles(e.requested, 16384).length;
  check(`${view}: a small embed shows a few tiles there instead of the 8192`, shown === "16384" && few > 0 && few <= 4 && e.requested.length === few + 2 && whole(e.requested).join() === "1024,4096", e.requested.join(" "));
  if (view === "globe") {
    // Wider, it needs more: the 8192 comes after all, and stays when the embed shrinks again.
    stage = `${q}: resizing the embed`;
    await e.page.setViewportSize({ width: 1200, height: 300 });
    await e.page.waitForFunction(() => document.documentElement.dataset.tex === "8192", null, { timeout: 60000 }).catch(() => {});
    await e.page.setViewportSize({ width: 400, height: 300 });
    await settle(e.page, e.requested);
    const now = await e.page.evaluate(() => ({ ...document.documentElement.dataset }));
    check("globe: once the embed grows it loads the 8192, and keeps it when it shrinks again", now.tex === "8192" && now.tiles === "0" && e.requested.length === few + 3, `${e.requested.join(" ")}, data-tiles=${now.tiles}`);
  }
  check(`${view}: no errors in the small embed`, e.errors.length === 0, e.errors.join("; "));
  await e.ctx.close();
}

// A cut tile request is made again too, and costs no other tile.
for (const view of FETCHES) {
  const q = `v/tiles/?region=close-up&zoom=99${view === "flat" ? "&view=flat" : ""}`;
  const e = await open(q, { cut: /-\d+-\d+-\d+\.webp$/, finest: true });
  const twice = e.requested.filter((x, i) => x.includes(":") && e.requested.indexOf(x) !== i);
  check(`${view}: a cut tile request is made again, and every tile shows`, e.tilesShown === top && twice.length === 1, `data-tiles=${e.tilesShown}, asked twice: ${twice.join(" ")}`);
  // A tile's decoded image is released once it is uploaded, so after a lost WebGL context the tiles must be fetched again.
  if (view === "globe") {
    stage = `${q}: losing the WebGL context`;
    const shot = async () => sharp(await e.page.locator("#globe").screenshot()).removeAlpha().raw().toBuffer();
    await e.page.waitForTimeout(600);
    const before = await shot();
    const asked = e.requested.length;
    await e.page.evaluate(() => {
      window.__lose = document.getElementById("globe").getContext("webgl2").getExtension("WEBGL_lose_context");
      window.__lose.loseContext();
    });
    await e.page.waitForFunction(() => document.documentElement.dataset.context === "lost", null, { timeout: 30000 });
    await e.page.evaluate(() => window.__lose.restoreContext());
    await e.page.waitForFunction(() => document.documentElement.dataset.context !== "lost", null, { timeout: 30000 });
    await tilesIn(e.page);
    await e.page.waitForTimeout(1500); // past the poster's fade
    const after = await shot();
    let off = 0;
    for (let i = 0; i < before.length; i++) if (Math.abs(before[i] - after[i]) > 24) off++;
    const share = off / before.length;
    check("globe: the tiles come back after a lost context", e.requested.length > asked && share < 0.01, `${e.requested.length - asked} tiles fetched again, ${(share * 100).toFixed(2)}% of the picture differs`);
    const errors = e.errors.filter((x) => !/^Failed to load resource/.test(x)); // the cut tile
    check("globe: no errors around the lost context", errors.length === 0, errors.join("; "));
  }
  await e.ctx.close();
}

// Without WebGL2 the globe can't run: the flat viewer shows the region instead of a bare picture of the map.
if (PART === "flat") {
  const e = await open("v/tiles/?region=close-up&label=1", { noWebgl: true });
  const s = await e.page.evaluate(() => ({ url: location.href, state: document.documentElement.dataset.state, flat: document.documentElement.classList.contains("flatview"), label: document.querySelector(".rlabel")?.textContent ?? "", image: !!document.querySelector("img.flat"), view: document.getElementById("btn-view").hidden, ui: document.getElementById("ui").hidden }));
  await e.page.screenshot({ path: path.join(OUT, "no-webgl.png") });
  check("no WebGL2: the region embed opens in the flat viewer", s.flat && /[?&]view=flat/.test(s.url) && s.state === "hires" && !s.image, JSON.stringify(s));
  check("no WebGL2: with the region's label and the controls, but no way to a globe that can't show", s.label === "Close-up" && !s.ui && s.view, JSON.stringify(s));
  check("no WebGL2: no errors", e.errors.length === 0, e.errors.join("; "));
  await e.ctx.close();
}

// The admin region editor: zoomed far in, it goes 2048 → 4096 → 8192, then the tiles under the view.
if (PART === "flat") {
  const mock = new MockGitHub({ root: dir });
  // A small laptop: under 1100 px wide, and Chrome reporting 4 GB (as it does for many 8 GB laptops).
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 700 }, deviceScaleFactor: 1 });
  await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, "deviceMemory", { get: () => 4 }));
  await ctx.route("https://api.github.com/**", (r) => mock.handle(r));
  await useAdminApi(ctx, mock);
  const page = await ctx.newPage();
  const errors = [];
  const requested = [];
  pageErrors(page, errors);
  page.on("request", (r) => {
    const l = label(r.url());
    if (l) requested.push(l);
  });
  stage = "admin editor: opening the map list";
  await page.goto(`${SITE}/admin/#regions`);
  // The list can start with cards inside a collapsed folder (not "visible"), and the admin page is slow to answer while a software-GL browser is busy: 15 s timed out on CI even with 45 cards present.
  await page.waitForSelector("#regions .rrow", { state: "attached", timeout: 90000 });
  stage = "admin editor: opening a new map";
  await newMap(page, "tiles");
  await page.waitForSelector("dialog.editor[open]");
  stage = "admin editor: zooming in until the finest tiles show";
  await page.waitForTimeout(1500);
  const shown = () => page.evaluate(() => document.querySelector("dialog.editor")?.dataset.tiles ?? "");
  await page.evaluate(([cx, cy]) => document.querySelector("dialog.editor").wgeEditor.setView(cx, cy, 36), [(w0 + e0) / 2, (s0 + n0) / 2]); // just past the 16384 threshold on a 1x screen
  const box = await page.locator("dialog.editor canvas.ed-canvas").boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -1); // a zoom gesture: the editor upgrades on zoom
  for (let i = 0; i < 60 && (await shown()) !== top; i++) await page.waitForTimeout(500);
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(OUT, "editor-tiles.png") });
  const edTiles = requested.filter((x) => x.includes(":"));
  check("editor (small laptop, 4 GB reported): zoomed far in, it loads the 8192 map, then the tiles under the view", whole(requested).includes("8192") && edTiles.length > 0 && edTiles.length <= 16, requested.join(" "));
  check("editor: goes all the way to the finest level, even on a 1x screen", (await shown()) === top, `data-tiles=${await shown()}`);
  check("editor: no errors", errors.length === 0, errors.join("; "));
  await ctx.close();
}

await close();
console.log(`\nSizes: ${JSON.stringify(sizes)}`);
await finish(OUT, { source: { width: srcMeta.width, height: srcMeta.height }, processSeconds, sizes, results });
