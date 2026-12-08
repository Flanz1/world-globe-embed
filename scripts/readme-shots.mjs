/**
 * Screenshots for the user manual (docs/manual.md), written to docs/img/: the Maps list (with two maps ticked), the map editor (desktop and
 * phone), a slot's settings page, the Health tab, a map embed (desktop and phone) and the atlas.
 *
 *   node --import tsx scripts/readme-shots.mjs
 *
 * It takes the repository's real content: copies this repo to a temporary folder, builds the site there and drives it in
 * headless Chromium, against the same in-memory GitHub and admin API the browser suites use (scripts/e2e). Nothing is
 * pushed and no token is needed; the signed-in account is the owner the suites use. Needs playwright (not a dependency
 * of this repo): `npm install --no-save playwright@1.63.0` and `npx playwright install chromium` if it is not there.
 *
 * Not a suite: it has no e2e-suite header, so `npm run e2e` and CI never run it. Run it by hand when the UI changes and
 * the manual's pictures should follow. Look at every PNG afterwards: a picture of a loading state or an error is no use.
 */
import "./e2e/admin-api.mjs"; // first: it sets VITE_ADMIN_API, which the build below reads
import { execFileSync } from "node:child_process";
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { copyRepo } from "./e2e/lib/fixture.mjs";
import { tempDir } from "./e2e/temp.mjs";
import { MockGitHub } from "./e2e/lib/mock-github.mjs";
import { port } from "./e2e/lib/ports.mjs";
import { pickRegion, selectPartRow, tickRegion } from "./e2e/lib/regions-ui.mjs";
import { adminPages, launchBrowser, ready, serveDir } from "./e2e/lib/harness.mjs";
import { useAdminApi } from "./e2e/admin-api.mjs";

const OUT = path.resolve("docs/img");
const BRANCH = "main";
const SITE = `http://localhost:${port(4173)}`;
const SLOT = "inara";
/** The map the Maps list and the editor open: a map of its own with many parts and labels (not a linked one). */
const PICKED = "hericium-clan";
/** Two maps ticked for the selection bar: plain maps, visible near the top of the list. */
const TICKED = ["zuhurist-holy-sites", "faiginism"];
/** The map the embeds show: a colour legend with several colours. */
const EMBED_MAP = "vas-ira";
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
/** Set in the browser context: the manual's pictures are light theme. */
const LIGHT = "light";
/** A file over this size is re-encoded with a smaller palette (the manual wants each picture under about 400 KB). */
const LIMIT = 380 * 1024;

const sharp = createRequire(import.meta.url)("sharp");

await mkdir(OUT, { recursive: true });

/** Re-encodes `file` with a palette when it is over LIMIT; returns the size it ends at. */
async function shrink(file) {
  const size = (await stat(file)).size;
  if (size <= LIMIT) return size;
  try {
    const small = await sharp(file).png({ palette: true, colours: 192, effort: 10 }).toBuffer();
    if (small.length < size) await writeFile(file, small);
  } catch (e) {
    console.warn(`  could not shrink ${path.basename(file)}: ${e.message}`);
  }
  return (await stat(file)).size;
}

const notes = [];
/** Saves the page (or the embed's page) as docs/img/<name>, after the thing it shows is there and a short settle. */
async function shot(page, name, { settle = 350 } = {}) {
  await page.waitForTimeout(settle);
  const file = path.join(OUT, name);
  // Headless Chromium sometimes waits on web fonts past the screenshot's own timeout: one more try.
  const take = () => page.screenshot({ path: file, animations: "disabled", caret: "hide", timeout: 60000 });
  await take().catch(async (e) => {
    console.warn(`  ${name}: ${String(e.message).split("\n")[0]}; trying once more`);
    await page.waitForTimeout(1000);
    await take();
  });
  const kb = Math.round((await shrink(file)) / 1024);
  console.log(`✓ ${name} (${kb} KB)`);
  if (kb > 400) notes.push(`${name} is ${kb} KB`);
}

/** Moves the pointer off the list and the page to the top, so no row shows its hover state or sits under the header. */
async function settleList(page) {
  await page.mouse.move(1, 1);
  await page.evaluate(() => {
    for (const el of document.querySelectorAll("*")) if (el.scrollTop) el.scrollTop = 0;
    window.scrollTo(0, 0);
  });
}

/** Opens the editor on a map by its address, the way a reload or a link would. */
async function openEditor(page, id) {
  await page.evaluate((h) => (location.hash = h), `#regions/${id}/edit`);
  await page.waitForSelector("dialog.editor[open] .ed-tab[data-sec='parts']", { state: "visible", timeout: 30000 });
}

const dir = tempDir("wge-readme-");
console.log(`copying the repository (real content) to ${dir}`);
copyRepo(dir);
console.log("building the site (npm run build) …");
execFileSync("npm", ["run", "build"], {
  shell: process.platform === "win32",
  cwd: dir,
  env: { ...process.env, VITE_CONTENT_BRANCH: BRANCH },
  stdio: "inherit",
});

const site = serveDir(path.join(dir, "dist"), port(4173));
const browser = await launchBrowser();
const mock = new MockGitHub({ root: dir, branches: ["main", BRANCH] });
const adminPage = adminPages({ browser, mock, site: SITE, branch: BRANCH, useAdminApi });
const errors = [];

try {
  // Maps: a map picked (tiles and inspector), then two maps ticked (the selection bar).
  {
    const { ctx, page, errors: e } = await adminPage("Flanz1", {
      viewport: DESKTOP,
      colorScheme: LIGHT,
      storage: { "globe-admin-collapsed-folders": "[]" },
      tab: "regions",
      wait: "#r-tree .rrow",
    });
    errors.push(...e);
    await pickRegion(page, PICKED);
    await page.waitForSelector(`#r-inspector .rcard[data-region="${PICKED}"]`, { state: "visible" });
    await settleList(page);
    await shot(page, "admin-maps.png");
    for (const id of TICKED) await tickRegion(page, id);
    await page.waitForFunction((n) => document.querySelector(".bulk-count")?.textContent?.includes(String(n)), TICKED.length, { timeout: 10000 });
    await settleList(page);
    await page.waitForSelector(".bulk-bar, .bulk-count", { state: "visible" });
    await shot(page, "admin-maps-selection.png");
    await ctx.close();
  }

  // Editor: a map with several parts, the Parts tab open and one part selected.
  {
    const { ctx, page, errors: e } = await adminPage("Flanz1", { viewport: DESKTOP, colorScheme: LIGHT, tab: "regions", wait: "#r-tree .rrow" });
    errors.push(...e);
    await openEditor(page, PICKED);
    // Fit first (it fits the selected part, if there is one), then select a part so the dock shows.
    await page.locator("dialog.editor .ed-fit").click();
    await selectPartRow(page, 0);
    await page.waitForSelector("dialog.editor .ed-dock:not([hidden])", { state: "visible" });
    await page.mouse.move(1, 1);
    await shot(page, "editor.png");
    await ctx.close();
  }

  // Editor on a phone: the tool groups as buttons above one row of tools.
  {
    const { ctx, page, errors: e } = await adminPage("Flanz1", { viewport: PHONE, colorScheme: LIGHT, tab: "regions", wait: "#r-tree .rrow" });
    errors.push(...e);
    await openEditor(page, PICKED);
    await page.waitForSelector("dialog.editor .ed-gtabs", { state: "visible" });
    await page.locator("dialog.editor .ed-fit").click();
    await shot(page, "editor-phone.png");
    await ctx.close();
  }

  // A slot's settings page, with its live preview loaded.
  {
    const { ctx, page, errors: e } = await adminPage("Flanz1", {
      viewport: DESKTOP,
      colorScheme: LIGHT,
      tab: "maps",
      wait: "#slots",
    });
    errors.push(...e);
    await page.evaluate((s) => (location.hash = `#maps/slot/${s}`), SLOT);
    await page.waitForSelector("#slot-page:not([hidden])", { state: "visible" });
    await page.waitForSelector("#slot-loading", { state: "hidden" });
    const frame = await (await page.waitForSelector("#pv-frame")).contentFrame();
    await ready(frame);
    await shot(page, "admin-slot.png", { settle: 600 });
    await ctx.close();
  }

  // Health: the content checks and the gaps and slivers between maps.
  {
    const { ctx, page, errors: e } = await adminPage("Flanz1", { viewport: DESKTOP, colorScheme: LIGHT, tab: "health", wait: "#tab-health h2" });
    errors.push(...e);
    // The gap and sliver check runs after the content checks: wait until it has reported.
    await page.waitForFunction(() => !document.querySelector("#tab-health")?.textContent?.match(/Loading|Looking for gaps/), null, { timeout: 120000 });
    await shot(page, "admin-health.png", { settle: 600 });
    await ctx.close();
  }

  // Embeds. The map's embed on the desktop, with its legend; then on a phone, the legend open from its chip.
  {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 600 }, deviceScaleFactor: 1, colorScheme: LIGHT });
    const page = await ctx.newPage();
    page.on("pageerror", (x) => errors.push(String(x)));
    await page.goto(`${SITE}/v/${SLOT}/?region=${EMBED_MAP}`);
    await ready(page);
    await page.waitForSelector(".rkey", { state: "visible" });
    await shot(page, "embed.png", { settle: 800 });
    await ctx.close();
  }
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 700 }, deviceScaleFactor: 1, colorScheme: LIGHT });
    const page = await ctx.newPage();
    page.on("pageerror", (x) => errors.push(String(x)));
    await page.goto(`${SITE}/v/${SLOT}/?region=${EMBED_MAP}`);
    await ready(page);
    const chip = page.locator(".rkey-head");
    await chip.waitFor({ state: "visible" });
    await chip.click();
    await page.waitForSelector(".rkey-body:not([hidden])", { state: "visible" });
    await shot(page, "embed-phone.png", { settle: 500 });
    await ctx.close();
  }

  // The atlas: the folder list and the previews of the maps.
  {
    const ctx = await browser.newContext({ viewport: DESKTOP, deviceScaleFactor: 1, colorScheme: LIGHT });
    const page = await ctx.newPage();
    page.on("pageerror", (x) => errors.push(String(x)));
    await page.goto(`${SITE}/v/${SLOT}/atlas/`);
    await page.waitForSelector("nav.folders", { state: "visible" });
    await page.waitForSelector("main ul.grid li.tile", { state: "attached" });
    await page.waitForFunction(() => [...document.images].every((i) => i.complete));
    await shot(page, "atlas.png", { settle: 400 });
    await ctx.close();
  }
} finally {
  await browser.close();
  site.close();
}

const real = errors.filter((x) => !/Failed to load resource/.test(x));
if (real.length) console.warn(`page errors seen while shooting (check the pictures):\n  ${real.join("\n  ")}`);
if (notes.length) console.warn(`pictures over 400 KB: ${notes.join("; ")}`);
console.log(`done: pictures are in ${OUT}`);
