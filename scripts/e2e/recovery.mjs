// e2e-suite: roots=EDITOR weight=16
/**
 * Browser checks for crash recovery of unsaved work in the region editor, in headless Chromium.
 *
 *   npm run e2e -- recovery
 *
 * Opens a region in the editor (mocked GitHub API), edits it and closes the page without saving (a
 * crash or closed tab), then opens it again: the editor offers the unsaved work back (Restore /
 * Discard). Also checks that saving or discarding on purpose leaves nothing to recover, that an offer
 * nobody answered survives closing the editor and editing on (and a second crash), that a draft
 * of a region that changed on GitHub since says so, and that a region never leaks into another's draft.
 *
 * Screenshots and report.json go to .e2e/recovery/. Exits non-zero if any check fails.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { SLOT, MAP, makeFixture } from "./lib/fixture.mjs";
import { MockGitHub } from "./lib/mock-github.mjs";
import { useAdminApi } from "./admin-api.mjs";
import { pickRegion } from "./lib/regions-ui.mjs";
import { SITE, allErrors, box, commitWaiter, dismissDialogs, openSuite } from "./lib/harness.mjs";

const { OUT, check, step, boot, end } = await openSuite("recovery", { grouped: true });
const BRANCH = "test/recovery";

const mk = (id, b) => ({
  $schema: "../../schema/region.schema.json",
  type: "Feature",
  id,
  properties: { slot: SLOT.slug, map: MAP.id, color: "#00e5ff", fillOpacity: 0.25, label: true, partLabels: ["A"], partLocked: [false], updated: "2026-11-11T12:00:00Z" },
  geometry: { type: "MultiPolygon", coordinates: [[box(...b)]] },
});
const dir = await makeFixture({ quiet: true });
writeFileSync(path.join(dir, "content/regions/rec-a.json"), JSON.stringify(mk("rec-a", [100, -56, 115, -36]), null, 2) + "\n");
writeFileSync(path.join(dir, "content/regions/rec-b.json"), JSON.stringify(mk("rec-b", [121, -50, 127, -44]), null, 2) + "\n");
const { browser } = await boot(dir, { branch: BRANCH });
console.log(`Fixture: ${dir}`);

const A = "recovery";
const mock = new MockGitHub({ root: dir, branches: ["main", BRANCH] });
const waitCommit = commitWaiter(mock, { settle: 800 });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
await ctx.route("https://api.github.com/**", (r) => mock.handle(r));
await useAdminApi(ctx, mock, { branch: BRANCH });
let page;
const errors = [];
const dialogs = [];
/** A fresh tab on the admin page (the old one is closed without a word, like a crash or a closed tab: no beforeunload prompt). */
async function fresh() {
  if (page) await page.close({ runBeforeUnload: false });
  page = await ctx.newPage();
  allErrors(page, errors);
  dismissDialogs(page, dialogs);
  await page.goto(`${SITE}/admin/#regions`);
}
async function openRegion(id) {
  await fresh();
  await page.waitForSelector(`#regions .rrow[data-region="${id}"]`, { timeout: 15000 });
  await pickRegion(page, `${id}`);
  await page.locator(`[data-region="${id}"] [data-action="edit"]`).click();
  await page.waitForSelector("dialog.editor[open]");
  await page.waitForTimeout(700);
}
const ed = {
  state: () => page.evaluate(() => document.querySelector("dialog.editor").wgeEditor.state()),
  setView: (cx, cy, k) => page.evaluate(([cx, cy, k]) => document.querySelector("dialog.editor").wgeEditor.setView(cx, cy, k), [cx, cy, k]),
  xy: (lon, lat) =>
    page.evaluate(([lon, lat]) => {
      const d = document.querySelector("dialog.editor");
      const r = d.querySelector("canvas.ed-canvas").getBoundingClientRect();
      const [x, y] = d.wgeEditor.toScreen(lon, lat);
      return [r.left + x, r.top + y];
    }, [lon, lat]),
  bar: () => page.locator("dialog.editor [data-draft=bar]"),
  barText: async () => (await page.locator("dialog.editor [data-draft=bar]").isVisible()) ? (await page.textContent("dialog.editor [data-draft=bar]")) ?? "" : null,
  msg: () => page.textContent("dialog.editor .ed-msg"),
};
/** Drags the first part (the one whose middle is at lon/lat) 2 degrees right, then waits for the local copy to be written. */
async function moveA() {
  await ed.setView(108, -46, 20);
  await page.waitForTimeout(200);
  const [x, y] = await ed.xy(107, -46);
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(x + (40 * i) / 8, y);
  await page.mouse.up();
  await page.waitForTimeout(1600);
}
const lon0 = (s) => s.parts[0][0][0][0];
const BASE = 100;

await step(A, "a clean editor has nothing to recover", async () => {
  await openRegion("rec-a");
  check(A, "no restore bar when nothing was kept", (await ed.barText()) === null);
  check(A, "starts at the saved shape", lon0(await ed.state()) === BASE);
});

await step(A, "work is offered back after the tab is lost", async () => {
  await moveA();
  const moved = lon0(await ed.state());
  check(A, "the drag moved the part", moved === BASE + 2, String(moved));
  await openRegion("rec-a");
  const t = await ed.barText();
  check(A, "reopening shows a restore bar", t !== null && /Unsaved work/.test(t), String(t));
  check(A, "and not the 'changed on GitHub' warning", t !== null && !/changed on GitHub/.test(t), String(t));
  check(A, "the editor still shows the saved shape until you choose", lon0(await ed.state()) === BASE);
  await page.screenshot({ path: path.join(OUT, "editor-restore-bar.png") });
  await page.click("dialog.editor [data-draft=restore]");
  await page.waitForTimeout(200);
  check(A, "Restore brings the unsaved shape back", lon0(await ed.state()) === BASE + 2, String(lon0(await ed.state())));
  check(A, "the bar goes away", (await ed.barText()) === null);
  await page.click('dialog.editor [data-act="undo"]');
  check(A, "Undo goes back to the saved shape", lon0(await ed.state()) === BASE);
});

await step(A, "Discard throws the draft away", async () => {
  // Make a fresh draft. Don't rely on the previous step's: its Undo went back to the saved shape, so the
  // editor removes that draft once its 800 ms timer fires, and whether that happens before the reopen is
  // just timing (it fails under CI load).
  await moveA();
  await openRegion("rec-a");
  check(A, "unsaved work is offered again", (await ed.barText()) !== null);
  await page.click("dialog.editor [data-draft=discard]");
  await page.waitForTimeout(300);
  check(A, "Discard keeps the saved shape and hides the bar", lon0(await ed.state()) === BASE && (await ed.barText()) === null);
  await openRegion("rec-a");
  check(A, "nothing is offered the next time", (await ed.barText()) === null);
});

await step(A, "closing without an answer keeps the offer", async () => {
  await openRegion("rec-a");
  await moveA();
  await openRegion("rec-a");
  check(A, "the lost work is offered", (await ed.barText()) !== null);
  await page.click("dialog.editor .ed-close");
  await page.waitForSelector("dialog.editor", { state: "detached" });
  await openRegion("rec-a");
  check(A, "and offered again after closing the editor without an answer", (await ed.barText()) !== null);
});

await step(A, "editing on without an answer keeps both", async () => {
  await moveA();
  await moveA();
  check(A, "the bar stays while you work", (await ed.barText()) !== null);
  check(A, "two moves on from the saved shape", lon0(await ed.state()) === BASE + 4, String(lon0(await ed.state())));
  await openRegion("rec-a");
  check(A, "the second loss is offered too", (await ed.barText()) !== null);
  await page.click("dialog.editor [data-draft=restore]");
  await page.waitForTimeout(200);
  check(A, "the newest work comes first", lon0(await ed.state()) === BASE + 4, String(lon0(await ed.state())));
  check(A, "then the bar offers the work from before it", (await ed.barText()) !== null);
  await page.click("dialog.editor [data-draft=restore]");
  await page.waitForTimeout(300);
  check(A, "which comes back as well", lon0(await ed.state()) === BASE + 2 && (await ed.barText()) === null, String(lon0(await ed.state())));
  await page.click("dialog.editor .ed-close");
  await page.click('dialog.small-dlg[open] button:has-text("Discard changes")');
  await page.waitForSelector("dialog.editor", { state: "detached" });
  await openRegion("rec-a");
  check(A, "both answered, then discarded at Close: nothing is left", (await ed.barText()) === null);
});

await step(A, "drafts are per map", async () => {
  await openRegion("rec-a");
  await moveA();
  await openRegion("rec-b");
  check(A, "another map doesn't get map A's draft", (await ed.barText()) === null);
});

await step(A, "saving clears the draft", async () => {
  await openRegion("rec-a");
  await page.click("dialog.editor [data-draft=restore]");
  await page.waitForTimeout(200);
  check(A, "restored to save it", lon0(await ed.state()) === BASE + 2);
  const n0 = mock.log.length;
  await page.click("dialog.editor .ed-save");
  await waitCommit(page, n0);
  check(A, "saved in one commit", mock.log.length === n0 + 1);
  await openRegion("rec-a");
  check(A, "after a save nothing is offered", (await ed.barText()) === null);
  check(A, "and the editor shows the saved shape", lon0(await ed.state()) === BASE + 2, String(lon0(await ed.state())));
});

await step(A, "closing on purpose clears the draft", async () => {
  await moveA();
  await page.click("dialog.editor .ed-close");
  await page.click('dialog.small-dlg[open] button:has-text("Discard changes")');
  await page.waitForTimeout(500);
  await openRegion("rec-a");
  check(A, "discarding at Close leaves nothing to recover", (await ed.barText()) === null);
});

await step(A, "a draft of a map that changed on GitHub says so", async () => {
  await moveA();
  const cur = JSON.parse(mock.read(BRANCH, "content/regions/rec-a.json"));
  cur.properties.description = "Edited by someone else";
  mock.externalWrite(BRANCH, "content/regions/rec-a.json", JSON.stringify(cur, null, 2) + "\n");
  await openRegion("rec-a");
  const t = await ed.barText();
  check(A, "the restore bar warns that GitHub's copy changed", t !== null && /changed on GitHub/.test(t), String(t));
  await page.screenshot({ path: path.join(OUT, "editor-restore-bar-changed.png") });
  await page.click("dialog.editor [data-draft=restore]");
  await page.waitForTimeout(200);
  check(A, "Restore still brings the draft back", lon0(await ed.state()) === BASE + 4, String(lon0(await ed.state())));
  await page.click('dialog.editor [data-act="undo"]');
  check(A, "and Undo shows GitHub's version", lon0(await ed.state()) === BASE + 2 && (await ed.state()).props.description === "Edited by someone else", String((await ed.state()).props?.description));
});

check(A, "no errors or dialogs in the admin page", errors.length === 0 && dialogs.length === 0, [...errors, ...dialogs].join(" | ") || "none");
await ctx.close();
await end();
