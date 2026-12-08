// e2e-suite: roots=ADMIN,src/admin/bulk.ts weight=1
/**
 * Browser checks for selecting several regions on the Regions tab, in headless Chromium.
 *
 *   npm run e2e -- bulk
 *
 * One way to select: each row has a checkbox (shown on hover or keyboard focus); ticking one opens the selection bar;
 * ticking two and Move to…, Recolour… or Delete… each save in ONE commit; a contributor can't recolour or delete the
 * owner's maps (buttons disabled, with the reason); the deleted maps are in "Recently deleted"; Esc and Done end the
 * selection.
 *
 * Runs against the mock GitHub and admin API (no live data). Screenshots and report.json go to .e2e/bulk/.
 */
import { mkdir } from "node:fs/promises";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { makeFixture } from "./lib/fixture.mjs";
import { MockGitHub } from "./lib/mock-github.mjs";
import { openRecentlyDeleted, tickRegion } from "./lib/regions-ui.mjs";
import { port } from "./lib/ports.mjs";
import { useAdminApi } from "./admin-api.mjs";
import { adminPages, branchReader, commitWaiter, launchBrowser, recorder, serveDir } from "./lib/harness.mjs";

const OUT = path.resolve(".e2e/bulk");
const BRANCH = "test/bulk";
const SITE = `http://localhost:${port(4173)}`;
await mkdir(OUT, { recursive: true });

const { check, finish } = recorder();

const dir = await makeFixture({ quiet: true });
const accessFile = path.join(dir, "content/access.json");
const access = JSON.parse(readFileSync(accessFile, "utf8"));
access.users.push({ id: 5002, login: "carto-ann", permissions: ["regions"] });
writeFileSync(accessFile, JSON.stringify(access, null, 2) + "\n");
writeFileSync(path.join(dir, "content/categories.json"), JSON.stringify({ categories: [{ id: "north", name: "Northern realms", regions: [] }] }, null, 2) + "\n");
execFileSync("npm", ["run", "build"], { shell: process.platform === "win32", cwd: dir, env: { ...process.env, VITE_CONTENT_BRANCH: BRANCH }, stdio: "pipe" });
const DIST = path.join(dir, "dist");

const site = serveDir(DIST, port(4173));

const browser = await launchBrowser();
const mock = new MockGitHub({ root: dir, branches: ["main", BRANCH] });
const onBranch = branchReader(mock, BRANCH);
const waitCommit = commitWaiter(mock);
const adminPage = adminPages({ browser, mock, useAdminApi, site: SITE, branch: BRANCH });

const A = "landmark-disc";
const B = "dateline-box";
const tick = (page, id) => tickRegion(page, id);
const cats = () => onBranch("content/categories.json")?.categories ?? [];

try {
  const owner = await adminPage("Flanz1");
  const { page } = owner;
  const opacity = (sel) => page.locator(sel).evaluate((el) => getComputedStyle(el).opacity);
  check("no Select maps or Combine maps… buttons, no bar", (await page.locator("#r-select, #r-combine").count()) === 0 && (await page.locator(".bulk-bar:not([hidden])").isHidden()));
  check("a row's checkbox hides until the row is hovered", (await opacity(`#r-tree .rrow[data-region="${A}"] .rrow-sel`)) === "0");
  await page.hover(`#r-tree .rrow[data-region="${A}"] .rrow-pick`);
  check("…and shows on hover", (await opacity(`#r-tree .rrow[data-region="${A}"] .rrow-sel`)) === "1");
  await tick(page, A);
  check("ticking one opens the bar", await page.locator(".bulk-bar:not([hidden])").isVisible());
  check("with one map ticked, Combine… and Edit together are disabled", (await page.locator('.bulk-bar:not([hidden]) [data-action="bulk-combine"]').isDisabled()) && (await page.locator('.bulk-bar:not([hidden]) [data-action="bulk-together"]').isDisabled()));
  // While maps are ticked, a click on a row ticks it too.
  await page.click(`#r-tree .rrow[data-region="${B}"] .rrow-pick`);
  check("a click on a row ticks it while selecting", (await page.locator(".bulk-bar:not([hidden]) .bulk-count").textContent()) === "2 selected" && (await page.locator(`#r-tree .rrow[data-region="${B}"]`).getAttribute("class")).includes("selected"));
  check("the bar counts the ticked maps", (await page.locator(".bulk-bar:not([hidden]) .bulk-count").textContent()) === "2 selected");
  check("…and offers Move to…, Recolour…, Combine…, Edit together, Delete…, Done", JSON.stringify(await page.locator(".bulk-bar:not([hidden]) button").allTextContents()).includes('"Done","Move to…","Recolour…","Combine…","Edit together","Delete…"'), JSON.stringify(await page.locator(".bulk-bar:not([hidden]) button").allTextContents()));
  await page.screenshot({ path: path.join(OUT, "selected.png") });

  let n = mock.log.length;
  await page.click('.bulk-bar:not([hidden]) [data-action="bulk-move"]');
  await page.selectOption('dialog select[data-field="bulk-folder"]', "north");
  await page.click('dialog [data-action="confirm-bulk-move"]');
  await waitCommit(page, n);
  check("moving both to a folder is one commit", mock.log.length === n + 1 && JSON.stringify(cats()[0]?.regions?.slice().sort()) === JSON.stringify([B, A].sort()), mock.log.slice(n).map((c) => c.message).join(","));
  check("the ticks survive the save", (await page.locator(".bulk-bar:not([hidden]) .bulk-count").textContent()) === "2 selected");

  n = mock.log.length;
  await page.click('.bulk-bar:not([hidden]) [data-action="bulk-colour"]');
  await page.fill('dialog input[data-field="bulk-colour"]', "#00aa00");
  await page.click('dialog [data-action="confirm-bulk-colour"]');
  await waitCommit(page, n);
  check("changing the colour is one commit that changes both files", mock.log.length === n + 1 && onBranch(`content/regions/${A}.json`)?.properties.color === "#00aa00" && onBranch(`content/regions/${B}.json`)?.properties.color === "#00aa00", mock.log.slice(n).map((c) => c.message).join(","));

  // A contributor can't recolour or delete regions made by someone else.
  const ann = await adminPage("carto-ann");
  await tick(ann.page, A);
  const why = await ann.page.locator('.bulk-bar:not([hidden]) [data-action="bulk-colour"]').getAttribute("title");
  check("a contributor can't recolour the owner's map: disabled, with the reason", (await ann.page.locator('.bulk-bar:not([hidden]) [data-action="bulk-colour"]').isDisabled()) && /can't change the colour/.test(why ?? ""), why);
  check("…or delete it", (await ann.page.locator('.bulk-bar:not([hidden]) [data-action="bulk-delete"]').isDisabled()) && /can't delete/.test((await ann.page.locator('.bulk-bar:not([hidden]) [data-action="bulk-delete"]').getAttribute("title")) ?? ""));
  check("no errors in the contributor's page", ann.errors.length === 0, ann.errors.join(" | "));
  await ann.ctx.close();

  n = mock.log.length;
  await page.click('.bulk-bar:not([hidden]) [data-action="bulk-delete"]');
  check("the delete dialog lists the maps and the trash", /landmark-disc/.test(await page.locator("dialog[open]").textContent()) && /Recently deleted/.test(await page.locator("dialog[open]").textContent()));
  await page.screenshot({ path: path.join(OUT, "delete-dialog.png") });
  await page.click('dialog [data-action="confirm-bulk-delete"]');
  await waitCommit(page, n);
  check("deleting both is one commit", mock.log.length === n + 1 && !onBranch(`content/regions/${A}.json`) && !onBranch(`content/regions/${B}.json`), mock.log.slice(n).map((c) => c.message).join(","));
  check("the rows are gone and the bar closes with nothing ticked", (await page.locator(`#regions .rrow[data-region="${A}"]`).count()) === 0 && (await page.locator(".bulk-bar:not([hidden])").isHidden()));

  await openRecentlyDeleted(page);
  await page.waitForSelector("dialog .hist-list li", { timeout: 15000 });
  check("both are in 'Recently deleted'", (await page.locator("dialog .hist-list li", { hasText: A }).count()) === 1 && (await page.locator("dialog .hist-list li", { hasText: B }).count()) === 1);
  await page.keyboard.press("Escape");
  const C = (await page.locator("#r-tree .rrow[data-region]:not(.broken)").first().getAttribute("data-region")) ?? "";
  await tick(page, C);
  await page.keyboard.press("Escape");
  check("Esc ends the selection", (await page.locator(".bulk-bar:not([hidden])").isHidden()) && (await page.locator("input.bulk-box:checked").count()) === 0);
  await tick(page, C);
  await page.click('.bulk-bar:not([hidden]) [data-action="select-done"]');
  check("Done ends it too", (await page.locator(".bulk-bar:not([hidden])").isHidden()) && (await page.locator("input.bulk-box:checked").count()) === 0);
  check("no errors in the admin page", owner.errors.length === 0, owner.errors.join(" | "));
  await owner.ctx.close();
} catch (e) {
  check("ran to the end", false, `threw: ${(e && e.message) || e}`.slice(0, 400));
}

await browser.close();
site.close();
await finish(OUT);
