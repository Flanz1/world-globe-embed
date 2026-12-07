// e2e-suite: roots=ADMIN weight=3
/**
 * Browser checks for the Maps tab's list and detail pane, in headless Chromium.
 *
 *   npm run e2e -- maps-list
 *
 * The toolbar is one row and the list starts near the top; rows show the map's outline; Sort starts on Name; the pane
 * shows the overview with nothing picked, a map's card with Edit map first, or a folder's actions (Delete last) and
 * its maps as tiles. The address: picking a map puts `#regions/<id>` in place (no new history entry), opening the page
 * or going Back to it picks the map, and `#regions/<id>/edit` counts as picked and is never rewritten. Enter and a
 * double-click open the editor. Grid view draws the tiles grouped by folder and is remembered. Several slots: New map
 * is a menu of slots and the Slot filter joins the row. On a phone: no sideways scroll, New map on screen, the picked
 * map in a sheet that Close and Esc close. With 120 maps, a keystroke in the search redraws the list quickly.
 *
 * Runs against the mock GitHub and admin API. Screenshots and report.json go to .e2e/maps-list/.
 */
import { mkdir } from "node:fs/promises";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { makeFixture } from "./fixture.mjs";
import { MockGitHub } from "./mock-github.mjs";
import { port } from "./ports.mjs";
import { pickFolder, pickRegion } from "./regions-ui.mjs";
import { useAdminApi } from "./admin-api.mjs";
import { adminPages, launchBrowser, recorder, serveDir } from "./harness.mjs";

const OUT = path.resolve(".e2e/maps-list");
const BRANCH = "test/maps-list";
const SITE = `http://localhost:${port(4173)}`;
await mkdir(OUT, { recursive: true });

const { check, step, finish } = recorder({ grouped: true });

const dir = await makeFixture({ quiet: true });
// One folder with two maps; the rest are in no folder. And 114 small copies of one map in a second folder, so the list
// is about as long as the real one (the speed check).
const regionsDir = path.join(dir, "content/regions");
const disc = JSON.parse(readFileSync(path.join(regionsDir, "landmark-disc.json"), "utf8"));
const many = [];
for (let i = 0; i < 114; i++) {
  const id = `many-${String(i).padStart(3, "0")}`;
  many.push(id);
  writeFileSync(path.join(regionsDir, `${id}.json`), JSON.stringify({ ...disc, id, properties: { ...disc.properties, name: `Many ${i}` } }, null, 2) + "\n");
}
writeFileSync(
  path.join(dir, "content/categories.json"),
  JSON.stringify({ categories: [{ id: "lands", name: "Lands", regions: ["big-ring", "landmark-disc"] }, { id: "many", name: "Many", regions: many }] }, null, 2) + "\n",
);
execFileSync("npm", ["run", "build"], { shell: process.platform === "win32", cwd: dir, env: { ...process.env, VITE_CONTENT_BRANCH: BRANCH }, stdio: "pipe" });
const site = serveDir(path.join(dir, "dist"), port(4173));
const browser = await launchBrowser({ gl: false });
const mock = new MockGitHub({ root: dir, branches: ["main", BRANCH] });
const adminPage = adminPages({ browser, mock, useAdminApi, site: SITE, branch: BRANCH });
// Folders start open on a desktop; a phone's first visit closes all but the first, so say they are all open.
const storage = { "globe-admin-collapsed-folders": "[]" };

const L = "list";
const P = "pane";
const A = "address";
const E = "edit";
const G = "grid";
const S = "slots";
const M = "phone";

try {
  const { ctx, page, errors } = await adminPage("Flanz1", { storage });
  await step(L, "toolbar and rows", async () => {
    const top = await page.locator("#r-tree .rfolder").first().evaluate((el) => el.getBoundingClientRect().top);
    check(L, "the list starts near the top (under 200 px at 1440 × 900)", top < 200, `${Math.round(top)} px`);
    const bar = await page.locator(".r-bar").evaluate((el) => [...el.children].filter((c) => c.offsetParent).map((c) => Math.round(c.getBoundingClientRect().top)));
    check(L, "the toolbar is one row", new Set(bar).size === 1, JSON.stringify(bar));
    check(L, "New map is the filled button and + Folder, search, Filter, Sort, List / Grid and ⋮ follow", (await page.locator("#r-new").count()) === 1 && (await page.isVisible("#r-new-category")) && (await page.isVisible("#r-search")) && (await page.isVisible("#r-filter")) && (await page.isVisible("#r-sort")) && (await page.isVisible("#r-view-grid")) && (await page.isVisible('#r-more button[data-action="more"]')));
    check(L, "Sort starts on Name, and Address (id) is last", (await page.inputValue("#r-sort")) === "name" && (await page.locator("#r-sort option").last().textContent()) === "Address (id)");
    check(L, "the summary counts maps and folders", /120 maps in 2 folders/.test(await page.textContent("#r-summary")), await page.textContent("#r-summary"));
    check(L, "a row shows its map's outline as an inline SVG path", (await page.locator('#r-tree .rrow[data-region="big-ring"] svg.mthumb path').count()) === 1);
    check(L, "rows show the part count", /1 part/.test(await page.textContent('#r-tree .rrow[data-region="big-ring"] .rrow-meta')));
    await page.hover('#r-tree .rrow[data-region="big-ring"] .rrow-pick');
    check(L, "hovering a row shows Edit and More…", (await page.isVisible('#r-tree .rrow[data-region="big-ring"] [data-action="row-edit"]')) && (await page.isVisible('#r-tree .rrow[data-region="big-ring"] [data-action="row-more"]')));
    const items = await page.locator('#r-more button[data-action="more"]').click().then(() => page.locator(".rmenu:popover-open [role=menuitem], .rmenu:popover-open button").allTextContents());
    check(L, "⋮ holds Recently deleted… and Collapse all", items.some((t) => /Recently deleted/.test(t)) && items.some((t) => /Collapse all/.test(t)), JSON.stringify(items));
    await page.keyboard.press("Escape");
  });

  await step(P, "the three states", async () => {
    check(P, "nothing picked: the overview, with counts", (await page.locator("#r-inspector [data-insp-overview]").count()) === 1 && /Maps\s*120/.test(await page.textContent("#r-inspector")));
    await page.screenshot({ path: path.join(OUT, "overview.png") });
    await pickRegion(page, "big-ring");
    const first = await page.locator('#r-inspector .rcard[data-region="big-ring"] .actions button').first();
    check(P, "a map: Edit map comes first", (await first.textContent()) === "Edit map");
    const facts = await page.locator("#r-inspector .rcard .r-facts dt").allTextContents();
    check(P, "…its facts are Folder, Shows, Slot, Id, Created, Updated", JSON.stringify(facts) === JSON.stringify(["Folder", "Shows", "Slot", "Id", "Created", "Updated"]), JSON.stringify(facts));
    check(P, "…with recent saves and Full history…", (await page.locator('#r-inspector [data-action="full-history"]').count()) === 1);
    await page.screenshot({ path: path.join(OUT, "map.png") });
    await pickFolder(page, "lands");
    const acts = await page.locator('#r-inspector [data-insp-folder="lands"] .r-insp-actions button').allTextContents();
    check(P, "a folder: its actions, Delete last", acts.length >= 4 && /Delete/.test(acts.at(-1)), JSON.stringify(acts));
    check(P, "…and its maps as tiles", (await page.locator('#r-inspector [data-insp-folder="lands"] .r-mini').count()) === 2);
    await page.screenshot({ path: path.join(OUT, "folder.png") });
    await page.keyboard.press("Escape");
    check(P, "Esc goes back to the overview", (await page.locator("#r-inspector [data-insp-overview]").count()) === 1);
  });

  await step(A, "the address", async () => {
    const before = await page.evaluate(() => history.length);
    await pickRegion(page, "landmark-disc");
    check(A, "picking a map puts it in the address", (await page.evaluate(() => location.hash)) === "#regions/landmark-disc");
    await pickRegion(page, "big-ring");
    check(A, "…replacing the entry (no history entry per click)", (await page.evaluate(() => history.length)) === before && (await page.evaluate(() => location.hash)) === "#regions/big-ring");
    await page.goto(`${SITE}/admin/#regions/many-100`);
    await page.waitForSelector('#r-inspector .rcard[data-region="many-100"]', { timeout: 15000 });
    const seen = await page.locator('#r-tree .rrow[data-region="many-100"]').evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });
    check(A, "opening #regions/<id> picks the map and scrolls its row into view", seen);
    await page.evaluate(() => (location.hash = "#regions/dateline-box"));
    await page.waitForSelector('#r-inspector .rcard[data-region="dateline-box"]', { timeout: 5000 });
    await page.goBack();
    await page.waitForSelector('#r-inspector .rcard[data-region="many-100"]', { timeout: 5000 });
    check(A, "Back to #regions/<id> picks that map again", true);
    await page.goBack();
    await page.goForward();
    await page.evaluate(() => (location.hash = "#regions"));
    await page.waitForSelector("#r-inspector [data-insp-overview]", { timeout: 5000 });
    check(A, "#regions alone lets the map go", true);
  });

  await step(E, "Enter and double-click open the editor", async () => {
    await pickRegion(page, "big-ring");
    await page.focus('#r-tree [data-pick="big-ring"]');
    check(E, "keyboard focus shows the row's checkbox", (await page.locator('#r-tree .rrow[data-region="big-ring"] .rrow-sel').evaluate((el) => getComputedStyle(el).opacity)) === "1");
    await page.keyboard.press("Enter");
    await page.waitForSelector("dialog.editor[open]", { timeout: 20000 });
    check(E, "Enter on a row opens the editor", true);
    await page.click("dialog.editor .ed-head-row > button:has-text('Close')", { timeout: 5000 });
    await page.waitForSelector("dialog.editor", { state: "detached", timeout: 10000 }).catch(() => {});
    await page.dblclick('#r-tree [data-pick="landmark-disc"]');
    await page.waitForSelector("dialog.editor[open]", { timeout: 20000 });
    check(E, "a double-click opens it too", true);
    await page.click("dialog.editor .ed-head-row > button:has-text('Close')", { timeout: 5000 });
    await page.waitForSelector("dialog.editor", { state: "detached", timeout: 10000 }).catch(() => {});
    await page.goto(`${SITE}/admin/#regions/dateline-box/edit`);
    await page.waitForSelector('#r-inspector .rcard[data-region="dateline-box"]', { state: "attached", timeout: 15000 });
    check(E, "#regions/<id>/edit counts as that map picked", true);
    check(E, "…and the Maps tab doesn't rewrite that address", (await page.evaluate(() => location.hash)) === "#regions/dateline-box/edit");
  });

  await step(G, "Grid view", async () => {
    await page.goto(`${SITE}/admin/#regions`);
    await page.waitForSelector("#regions .rrow", { timeout: 15000 });
    await page.click("#r-view-grid");
    check(G, "Grid shows tiles grouped by folder, with the outline", (await page.locator("#r-grid .r-grid-group").count()) >= 2 && (await page.locator('#r-grid .r-tile[data-region="big-ring"] svg.mthumb path').count()) === 1 && (await page.isHidden("#r-tree")));
    await page.screenshot({ path: path.join(OUT, "grid.png") });
    await page.reload();
    await page.waitForSelector("#r-grid .r-tile", { timeout: 15000 });
    check(G, "the view is remembered in this browser", (await page.getAttribute("#r-view-grid", "aria-pressed")) === "true" && (await page.isVisible("#r-grid")));
    await page.click('#r-grid .r-tile[data-region="big-ring"] .r-tile-pick');
    check(G, "picking a tile shows the map", (await page.locator('#r-inspector .rcard[data-region="big-ring"]').count()) === 1);
    await page.click("#r-view-list");
  });

  await step(S, "several slots", async () => {
    check(S, "the Slot filter joins the row", await page.isVisible("#r-slot"));
    await page.click("#r-new");
    const slots = await page.locator(".rmenu:popover-open [data-new-slot]").count();
    check(S, "New map opens a menu of the slots", slots >= 2, String(slots));
    await page.keyboard.press("Escape");
  });

  await step(L, "speed with 120 maps", async () => {
    const ms = await page.evaluate(async () => {
      const box = document.querySelector("#r-search");
      const times = [];
      for (const q of ["m", "ma", "man", "many", "many 1", ""]) {
        box.value = q;
        const t = performance.now();
        box.dispatchEvent(new Event("input"));
        times.push(performance.now() - t);
      }
      return Math.max(...times);
    });
    check(L, "a keystroke in the search redraws the list in under 250 ms", ms < 250, `${Math.round(ms)} ms`);
  });
  check(L, "no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();

  // A phone: the list, the sheet.
  const phone = await adminPage("Flanz1", { viewport: { width: 375, height: 812 }, storage });
  await step(M, "phone", async () => {
    const p = phone.page;
    check(M, "nothing scrolls sideways at 375 px", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 375);
    const nm = await p.locator("#r-new").boundingBox();
    check(M, "New map is on screen", !!nm && nm.y + nm.height <= 812 && nm.y >= 0);
    await pickRegion(p, "big-ring");
    const sheet = await p.locator("#r-inspector").boundingBox();
    check(M, "the picked map is in a sheet at the bottom", !!sheet && sheet.y > 100 && Math.abs(sheet.y + sheet.height - 812) < 120, JSON.stringify(sheet));
    const edit = await p.locator('#r-inspector .rcard [data-action="edit"]').boundingBox();
    check(M, "…with Edit map full width", !!edit && edit.width > 300, JSON.stringify(edit));
    await p.screenshot({ path: path.join(OUT, "phone-sheet.png") });
    await p.keyboard.press("Escape");
    check(M, "Esc closes the sheet", !(await p.locator("#r-inspector").evaluate((el) => el.classList.contains("open"))));
    await pickRegion(p, "landmark-disc");
    await p.click("#r-inspector .r-insp-close");
    check(M, "Close closes it", !(await p.locator("#r-inspector").evaluate((el) => el.classList.contains("open"))));
  });
  await phone.ctx.close();
} finally {
  await browser.close();
  site.close();
}
await finish(OUT);
