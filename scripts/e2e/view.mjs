// e2e-suite: roots=VIEWER,src/admin/base-maps.ts weight=5 cut=src/admin/regions.ts,src/admin/pins.ts,src/admin/routes.ts,src/admin/session.ts,src/admin/categories.ts,src/admin/github.ts,src/admin/live.ts,src/admin/usage.ts,src/admin/more-menu.ts,src/admin/warp.ts,src/shared/access.ts,src/shared/categories.ts
/**
 * Browser checks for the slot's default view (globe or flat map), in headless Chromium.
 *
 *   npm run e2e -- view
 *
 * 1. Embeds: a slot with view "flat" opens flat (no Three.js), ?view=globe overrides it, and the
 *    corner switch shows on plain slot embeds and swaps the view. Dragging a flat region embed uncovers map, not
 *    blanks; the globe's canvas is only cleared by the frame that draws it again; both follow the pixel density.
 * 2. Slot settings page (#maps/slot/<slug>): "Opens as" reloads the preview in the chosen view, keeps the
 *    padding and grid live in the flat view, and "Save to slot" commits view to slots.json
 *    (and removes it again when set back to globe). The address, Back, the unsaved-changes bar and the
 *    question before leaving with unsaved changes.
 *
 * Screenshots and report.json go to .e2e/view/. Exits non-zero if any check fails.
 */
import path from "node:path";
import { makeFixture, SLOT } from "./lib/fixture.mjs";
import { MockGitHub } from "./lib/mock-github.mjs";
import { useAdminApi } from "./admin-api.mjs";
import { SITE, commitWaiter, editJson, openSuite, pageErrors, ready } from "./lib/harness.mjs";

const { OUT, check, step, boot, end } = await openSuite("view", { grouped: true });
const BRANCH = "test/region-overlays";

/* ── Fixture: the alignment slot defaults to the flat map ── */
const dir = await makeFixture({ quiet: true });
editJson(dir, "content/slots.json", (slots) => (slots.slots[SLOT.slug].view = "flat"));
const { browser } = await boot(dir, { branch: BRANCH });
console.log(`Fixture: ${dir}`);

const isFlat = (frame) => frame.evaluate(() => document.documentElement.classList.contains("flatview"));

/* ═════════════ 1. Embeds ═════════════ */
const E = "embed";
await step(E, "slot defaults", async () => {
  const ctx = await browser.newContext({ viewport: { width: 800, height: 480 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  const requests = [];
  pageErrors(page, errors);
  ctx.on("request", (r) => requests.push(r.url()));

  await page.goto(`${SITE}/v/${SLOT.slug}/`);
  await ready(page.mainFrame());
  check(E, "flat-default slot opens on the flat map", await isFlat(page.mainFrame()));
  check(E, "…without loading Three.js", !requests.some((u) => /globe-[^/]*\.js|three/i.test(u)), requests.filter((u) => u.endsWith(".js")).map((u) => u.split("/").pop()).join(", "));
  const vb = page.locator("#btn-view");
  check(E, "corner switch shows on a plain slot embed", await vb.isVisible());
  check(E, "…labelled for the other view", (await vb.getAttribute("aria-label")) === "Show globe");
  await page.screenshot({ path: path.join(OUT, "embed-flat-default.png") });
  await vb.click();
  await page.waitForURL(/view=globe/);
  await ready(page.mainFrame());
  check(E, "switch opens the globe", !(await isFlat(page.mainFrame())) && (await page.locator("#btn-view").getAttribute("aria-label")) === "Show flat map");

  await page.goto(`${SITE}/v/${SLOT.slug}/?view=globe`);
  await ready(page.mainFrame());
  check(E, "?view=globe overrides the slot's default", !(await isFlat(page.mainFrame())));

  await page.goto(`${SITE}/v/inara/`);
  await ready(page.mainFrame());
  check(E, "slot without view still opens on the globe", !(await isFlat(page.mainFrame())));
  await page.goto(`${SITE}/v/${SLOT.slug}/?controls=0`);
  await ready(page.mainFrame());
  check(E, "controls=0 hides the switch", !(await page.locator("#btn-view").isVisible()));
  check(E, "no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(E, "dragging a flat region embed", async () => {
  const ctx = await browser.newContext({ viewport: { width: 800, height: 480 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.goto(`${SITE}/v/${SLOT.slug}/?region=landmark-disc&view=flat&lock=0&inset=0`);
  await ready(page.mainFrame());
  await page.waitForTimeout(300);
  await page.mouse.move(300, 240);
  await page.mouse.down();
  // Read in the frame after each move, well before the pointer counts as resting.
  const uncovered = [];
  for (let x = 330; x <= 600; x += 30) {
    await page.mouse.move(x, 240);
    uncovered.push(
      await page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(document.getElementById("globe").getContext("2d").getImageData(5, 240, 1, 1).data[3])))),
      ),
    );
  }
  await page.screenshot({ path: path.join(OUT, "embed-flat-dragging.png") });
  await page.mouse.up();
  check(E, "the map shows where a drag uncovers it, while it moves", uncovered.every((a) => a === 255), uncovered.join());
  await ctx.close();
});

await step(E, "resizing, and a change of pixel density", async () => {
  for (const view of ["globe", "flat"]) {
    const ctx = await browser.newContext({ viewport: { width: 800, height: 480 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}`);
    await ready(page.mainFrame());
    await page.waitForTimeout(300);
    const width = () => page.evaluate(() => document.getElementById("globe").width);
    // Observers run after a frame has been drawn: a canvas resized (so cleared) there would show blank for that frame.
    const atObserver = await page.evaluate(
      () =>
        new Promise((r) => {
          const stage = document.getElementById("stage");
          let calls = 0;
          new ResizeObserver(() => ++calls === 2 && r(document.getElementById("globe").width)).observe(stage);
          requestAnimationFrame(() => requestAnimationFrame(() => (stage.style.width = "600px")));
        }),
    );
    check(E, `${view}: a resize leaves the picture up until the next frame`, atObserver === 800, `${atObserver}`);
    await page.waitForTimeout(300);
    check(E, `${view}: …which draws it at the new size`, (await width()) === 600, `${await width()}`);
    const cdp = await ctx.newCDPSession(page);
    // The page a pixel wider too, or Chromium's emulation leaves the media queries as they were; the stage keeps its size.
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 801, height: 480, deviceScaleFactor: 2, mobile: false });
    await page.waitForTimeout(500);
    check(E, `${view}: a denser screen gets a denser picture without a resize`, (await width()) === 1200, `${await width()}`);
    await ctx.close();
  }
});

/* ═════════════ 2. Slot settings page ═════════════ */
const A = "admin";
const mock = new MockGitHub({ root: dir });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
await ctx.route("https://api.github.com/**", (r) => mock.handle(r));
await useAdminApi(ctx, mock, { branch: BRANCH });
const page = await ctx.newPage();
const errors = pageErrors(page);
const slotsOnBranch = () => JSON.parse(mock.read(BRANCH, "content/slots.json").toString()).slots;
const committed = commitWaiter(mock, { settle: 300 });
const waitCommit = (n) => committed(page, n);
const frame = () => page.frame({ url: /\/preview\// });
/** Settings… on the slot's card opens its page (#maps/slot/<slug>); Back returns to the lists. */
const openSlotSettings = async (slug) => {
  await page.locator(`.slot[data-slug="${slug}"]`).getByRole("button", { name: "Settings…" }).click();
  await page.waitForSelector("#slot-page:not([hidden]) #pv-save", { state: "attached" });
  await page.waitForTimeout(300);
  await ready(frame());
};
const closeSlotSettings = async () => {
  await page.click("#slot-back");
  await page.waitForSelector("#slots .slot", { timeout: 15000 });
};

await step(A, "default view in the preview", async () => {
  await page.goto(`${SITE}/admin/#maps`);
  await page.waitForSelector("#slots .slot", { timeout: 15000 });

  // The card: Settings…, Copy embed code, More…; no base map dropdown and no Switch base map button.
  const card = page.locator(`.slot[data-slug="${SLOT.slug}"]`);
  const cardButtons = await card.locator(".actions > button, .actions [data-action=more]").allInnerTexts();
  check(A, "the slot card has Settings…, Copy embed code and More…", cardButtons.map((t) => t.trim()).join("|") === "Settings…|Copy embed code|More…", cardButtons.join("|"));
  check(A, "…and no base map dropdown or Switch base map button", (await card.locator("select").count()) === 0 && (await page.locator('#slots button:has-text("Switch base map")').count()) === 0);
  check(A, "…it shows the address with a copy button and which base map it shows", (await card.locator(".slot-addr").innerText()).trim() === `/v/${SLOT.slug}/` && (await card.locator('[data-action="copy-address"]').count()) === 1 && /^shows /.test(await card.locator(".slot-shows").innerText()));
  const n0 = mock.log.length;
  await openSlotSettings(SLOT.slug);
  check(A, "Settings… goes to #maps/slot/<slug>", new URL(page.url()).hash === `#maps/slot/${SLOT.slug}` && (await page.isHidden("#maps-home")) && (await page.locator("#pv-title").innerText()).startsWith("Slot settings: "), page.url());
  check(A, "the settings are in three groups", (await page.locator(".sp-group h3").allTextContents()).join("|") === "View|Base map|Scale and travel");
  check(A, "no unsaved-changes bar until something changes", await page.isHidden("#pv-bar"));
  const north0 = await page.inputValue("#pv-north");
  await page.fill("#pv-north", "7");
  await page.dispatchEvent("#pv-north", "input");
  check(A, "changing a value shows Unsaved changes · Undo changes · Save to slot", (await page.innerText("#pv-bar")).replace(/\s+/g, " ").trim() === "Unsaved changes Undo changes Save to slot");
  await page.click("#pv-undo");
  check(A, "Undo changes restores the value and hides the bar", (await page.inputValue("#pv-north")) === north0 && (await page.isHidden("#pv-bar")));
  // Leaving with unsaved changes asks first.
  await page.fill("#pv-north", "7");
  await page.dispatchEvent("#pv-north", "input");
  await page.click("#slot-back");
  await page.waitForSelector("dialog[open]");
  check(A, "Back with unsaved changes asks first", /Leave without saving/.test(await page.innerText("dialog[open] .pv-head")));
  await page.click('dialog[open] button:has-text("Keep editing")');
  await page.waitForTimeout(200);
  check(A, "Keep editing stays on the page with the value", new URL(page.url()).hash === `#maps/slot/${SLOT.slug}` && (await page.inputValue("#pv-north")) === "7" && (await page.isVisible("#pv-bar")), page.url());
  await page.goBack();
  await page.waitForSelector("dialog[open]");
  await page.click('dialog[open] button:has-text("Discard changes")');
  await page.waitForSelector("#slots .slot");
  check(A, "…Discard changes returns to #maps", new URL(page.url()).hash === "#maps" && (await page.isVisible("#maps-home")));
  // A reload or a link opens the page; an unknown slot falls back to #maps.
  await page.goto(`${SITE}/admin/#maps/slot/${SLOT.slug}`);
  await page.waitForSelector("#slot-page:not([hidden]) .sp-body:not([hidden])", { timeout: 15000 });
  check(A, "a link to #maps/slot/<slug> opens its settings", (await page.locator("#pv-title").innerText()).startsWith("Slot settings: "));
  await page.goto(`${SITE}/admin/#maps/slot/no-such-slot`);
  await page.waitForSelector("#slots .slot", { timeout: 15000 });
  check(A, "an unknown slot falls back to #maps", new URL(page.url()).hash === "#maps" && (await page.isVisible("#maps-home")), page.url());
  check(A, "nothing was committed by any of that", mock.log.length === n0);
  await page.screenshot({ path: path.join(OUT, "admin-slots.png") });

  await openSlotSettings(SLOT.slug);
  check(A, "opens in the slot's saved view (flat)", (await page.getAttribute("#pv-view-flat", "aria-pressed")) === "true" && (await isFlat(frame())));
  check(A, "preview iframe has no corner switch of its own", !(await frame().locator("#btn-view").isVisible()));
  // Live settings reach the flat viewer: turning the grid on changes the picture.
  const before = await frame().locator("#globe").screenshot();
  await page.check("#pv-grid");
  await page.waitForTimeout(300);
  const after = await frame().locator("#globe").screenshot();
  check(A, "grid toggles live on the flat map", Buffer.compare(before, after) !== 0);
  await page.screenshot({ path: path.join(OUT, "admin-preview-flat.png") });

  await page.click("#pv-view-globe");
  await page.waitForTimeout(300);
  await ready(frame());
  check(A, "switching to Globe reloads the iframe as the globe", !(await isFlat(frame())) && /view=globe/.test(frame().url()));
  check(A, "…keeping the settings", /grid=1/.test(frame().url()) && new RegExp(`north=${SLOT.north}\\b`).test(frame().url()), frame().url());
  await page.screenshot({ path: path.join(OUT, "admin-preview-globe.png") });

  let n = mock.log.length;
  await page.click("#pv-save");
  await waitCommit(n);
  let s = slotsOnBranch()[SLOT.slug];
  check(A, "saving Globe removes view from slots.json", mock.log.length === n + 1 && !("view" in s), JSON.stringify(s));
  check(A, "commit message names the view", /globe view/.test(mock.log.at(-1)?.message ?? ""), mock.log.at(-1)?.message);

  await closeSlotSettings();
  await page.waitForTimeout(500);
  await openSlotSettings("inara");
  check(A, "slot without view opens as Globe", (await page.getAttribute("#pv-view-globe", "aria-pressed")) === "true");
  await page.click("#pv-view-flat");
  await page.waitForTimeout(300);
  await ready(frame());
  check(A, "switching to Flat map reloads as the flat map", await isFlat(frame()));
  n = mock.log.length;
  await page.click("#pv-save");
  await waitCommit(n);
  s = slotsOnBranch().inara;
  check(A, "saving Flat map writes view: flat", s.view === "flat", JSON.stringify(s));
  check(A, "nothing written to main", mock.log.every((c) => c.branch === BRANCH));
  check(A, "no page errors", errors.length === 0, errors.join(" | "));
});

await end();
