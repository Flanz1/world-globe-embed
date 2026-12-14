// e2e-suite: roots=ADMIN weight=4
/**
 * Browser checks for self-aligning re-uploads, in headless Chromium against the mock GitHub and admin API.
 *
 *   npm run e2e -- align
 *
 * Re-uploading the fixture's base map (3600 × 2000, with regions on it) as a version widened to 2:1: the Upload dialog
 * shows the alignment step (what moves, the detected placement in words, the preview), nudging by button and by
 * key changes the placement and the live score, and the commit holds the image plus `<image>.align.json` with the
 * placement (or `{ keep: true }`). A weak match (an unrelated picture) can't go up before it is confirmed.
 * Then the base map card of a map with a recorded re-upload: its facts and flagged items as links, Review…, and
 * Fix by hand… opening Warp with the previous image, the pairs of the placement filled in, and Auto-match.
 * Screenshots go to .e2e/align/.
 */
import { copyFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { makeFixture, MAP, SLOT } from "./lib/fixture.mjs";
import { MockGitHub } from "./lib/mock-github.mjs";
import { useAdminApi } from "./admin-api.mjs";
import { SITE, adminPages, branchReader, commitWaiter, editJson, openSuite } from "./lib/harness.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const sharp = createRequire(path.join(ROOT, "package.json"))("sharp");
const { OUT, check, step, boot, end } = await openSuite("align");
const BRANCH = "test/align";

const dir = await makeFixture({ quiet: true });
const metaFile = `content/maps/${MAP.id}.json`;
const meta = JSON.parse(readFileSync(path.join(dir, metaFile), "utf8"));
const mapsDir = path.join(dir, "public/maps", MAP.id);
const biggest = readdirSync(mapsDir).filter((f) => /-2048\.webp$/.test(f))[0];

// The new image: the processed old one with 10% more land added at the east edge, so it is 2:1.
const old = await sharp(path.join(mapsDir, biggest)).metadata();
const W2 = old.height * 2;
const extra = W2 - old.width;
const strip = `<svg xmlns="http://www.w3.org/2000/svg" width="${extra}" height="${old.height}"><rect width="100%" height="100%" fill="#6a4f2a"/>${[0.2, 0.5, 0.8].map((f) => `<circle cx="${extra / 2}" cy="${old.height * f}" r="${extra / 5}" fill="#c9a94e"/>`).join("")}</svg>`;
const widened = path.join(dir, "widened.png");
await sharp(path.join(mapsDir, biggest)).extend({ right: extra, background: "#6a4f2a" }).composite([{ input: Buffer.from(strip), left: old.width, top: 0 }]).png().toFile(widened);
const noise = path.join(dir, "noise.png");
await sharp({ create: { width: 2048, height: 1024, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 60 } } }).png().toFile(noise);

// A re-upload on record (as process-maps writes it): flagged items, and the previous image kept for the review.
const ref = `maps/${MAP.id}/${meta.hash}-ref.webp`;
copyFileSync(path.join(mapsDir, biggest.replace("2048", "1024")), path.join(dir, "public", ref));
writeFileSync(
  path.join(dir, "content/pins/align-pin.json"),
  JSON.stringify({ $schema: "../../schema/pin.schema.json", type: "Feature", id: "align-pin", properties: { slot: SLOT.slug, map: MAP.id, name: "Align Pin", kind: "city", region: "landmark-disc" }, geometry: { type: "Point", coordinates: [30, 20] } }, null, 2) + "\n",
);
editJson(dir, metaFile, (m) => {
  m.alignments = [
    {
      from: "0123456789ab",
      to: meta.hash,
      date: "2026-12-10T09:30:00.000Z",
      by: "Flanz1",
      placement: { u0: 0, su: 1, v0: 0, sv: 1 },
      source: "confirmed",
      score: 0.93,
      moved: { regions: 5, pins: 1, routes: 0, slots: 1 },
      flagged: [
        { item: "region:dateline-box", why: "seam" },
        { item: "pin:align-pin", why: "drift" },
        { item: "region:gone-region", why: "drift" },
      ],
      reference: ref,
    },
    { from: "aaaaaaaaaaaa", to: "0123456789ab", date: "2026-11-01T09:30:00.000Z", by: "someone", placement: { u0: 0, su: 0.9, v0: 0, sv: 1 }, source: "auto", score: 0.4, moved: { regions: 2, pins: 0, routes: 0, slots: 0 }, flagged: [] },
  ];
});
const { browser } = await boot(dir, { branch: BRANCH, gl: false });

const mock = new MockGitHub({ root: dir, branches: ["main", BRANCH] });
const onBranch = branchReader(mock, BRANCH);
const waitCommit = commitWaiter(mock, { timeout: 30000 });
const openAdmin = adminPages({ browser, mock, useAdminApi, site: SITE, branch: BRANCH });
const SIDECAR = "content/incoming/landmarks.webp.align.json";

async function openUpload(page, file) {
  await page.click("#tab-btn-maps");
  await page.click("#upload-btn");
  await page.fill("#upload input[name=id]", MAP.id);
  await page.setInputFiles("#upload input[type=file]", file);
}
const matchText = (page) => page.locator('#upload [data-role="align-match"]').textContent();
async function upload(page) {
  const n = mock.log.length;
  await page.click('#upload button[type="submit"]');
  await waitCommit(page, n);
  return mock.log.length > n;
}

await step("re-upload", "widened map", async () => {
  const { page, errors } = await openAdmin("Flanz1");
  page.on("dialog", (d) => d.accept());
  await openUpload(page, widened);
  await page.waitForSelector('#upload [data-role="align-match"]', { timeout: 90000 });
  const step1 = page.locator('#upload [data-role="align-step"]');
  check("the alignment step shows for a map that has content", await step1.isVisible());
  const note = await page.locator('#upload [data-role="align-note"]').textContent();
  check("it says what will be moved in the same save", /5 regions, 1 pin, 0 routes and the starting view of 1 slot/.test(note) && /same save/.test(note), note);
  const m0 = await matchText(page);
  check("the match is called strong in words", /^Strong match/.test(m0), m0);
  const words = await page.locator('#upload [data-role="align-words"]').textContent();
  check("the placement is described in plain terms", /west edge/.test(words) && /to the east/.test(words) && /full height/.test(words), words);
  check("the preview canvas has a size", ((await page.locator("#upload .al-canvas").boundingBox())?.height ?? 0) > 100);
  await page.screenshot({ path: path.join(OUT, "upload-step-1440-onion.png") });
  await page.locator('#upload [data-mode="swipe"]').click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, "upload-step-1440-swipe.png") });
  await page.locator('#upload [data-mode="blend"]').click();

  // Nudge: a button with Shift (10 px) and a key on the picture.
  await page.locator('#upload [data-action="align-right"]').click({ modifiers: ["Shift"] });
  await page.locator('#upload [data-role="align-stage"]').focus();
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(600);
  const m1 = await matchText(page);
  check("moving the old map says so, and the score is updated", /moved from what was detected/.test(m1) && /\(\d+%\)/.test(m1), m1);
  const words1 = await page.locator('#upload [data-role="align-words"]').textContent();
  check("the description follows the nudge", /px from the west edge|from the west edge/.test(words1) && words1 !== words, words1);
  await page.screenshot({ path: path.join(OUT, "upload-step-nudged.png") });
  check("Upload goes through and makes one commit", await upload(page));
  const side = JSON.parse(onBranch(SIDECAR) ? JSON.stringify(onBranch(SIDECAR)) : "null");
  check("the commit has the sidecar next to the image", !!side && Object.keys(side).join() === "placement", JSON.stringify(side));
  const p = side?.placement ?? {};
  check("with the detected placement moved by the nudge (10 px east, 1 down of 1000 wide)", Math.abs(p.su - old.width / W2) < 0.004 && Math.abs(p.u0 - 0.01) < 0.004 && Math.abs(p.v0 - 0.002) < 0.003 && Math.abs(p.sv - 1) < 0.01 && p.u0 >= 0 && p.u0 < 1, JSON.stringify(p));
  const raw = mock.read(BRANCH, SIDECAR).toString();
  check("formatted like the other JSON written there", raw === `${JSON.stringify(side, null, 2)}\n`);
  check("the image is in the same commit", !!mock.read(BRANCH, "content/incoming/landmarks.webp"));
  check("no page errors", errors.length === 0, errors.join("; "));
});

// The real globe-map (a base map of the repo's content) widened to 2:1 the way the team will upload it.
await step("re-upload", "the real map, widened", async () => {
  const realDir = path.join(dir, "public/maps/globe-map");
  const src = readdirSync(realDir).filter((f) => /-4096\.webp$/.test(f))[0];
  const rm = await sharp(path.join(realDir, src)).metadata();
  const real = path.join(dir, "real-widened.png");
  const rw = rm.height * 2;
  await sharp(path.join(realDir, src)).extend({ right: rw - rm.width, background: "#1d4f7a" }).png().toFile(real);
  const { page } = await openAdmin("Flanz1", { viewport: { width: 1440, height: 1000 } });
  await page.click("#tab-btn-maps");
  await page.click("#upload-btn");
  await page.fill("#upload input[name=id]", "globe-map");
  await page.setInputFiles("#upload input[type=file]", real);
  await page.waitForSelector('#upload [data-role="align-match"]', { timeout: 120000 });
  const m = await matchText(page);
  check("the real map is found: strong match", /^Strong match/.test(m), m);
  const w = await page.locator('#upload [data-role="align-words"]').textContent();
  check("at the west edge, new land to the east", /west edge/.test(w) && /to the east/.test(w) && /full height/.test(w), w);
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(OUT, "real-map-onion.png") });
  await page.locator('#upload [data-mode="swipe"]').click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, "real-map-swipe.png") });
});

await step("re-upload", "leave where they are", async () => {
  const { page } = await openAdmin("Flanz1");
  page.on("dialog", (d) => d.accept());
  await openUpload(page, widened);
  await page.waitForSelector('#upload [data-role="align-match"]', { timeout: 90000 });
  await page.locator('#upload input[name="align-choice"][value="keep"]').check();
  check("Upload goes through", await upload(page));
  check("with { keep: true }", mock.read(BRANCH, SIDECAR).toString() === '{\n  "keep": true\n}\n', mock.read(BRANCH, SIDECAR).toString());
});

await step("re-upload", "weak match needs a confirmation", async () => {
  const { page } = await openAdmin("Flanz1");
  page.on("dialog", (d) => d.accept());
  await openUpload(page, noise);
  await page.waitForSelector('#upload [data-role="align-match"]', { timeout: 90000 });
  const m = await matchText(page);
  check("an unrelated picture is a weak match, in words", /^Weak match — check carefully/.test(m), m);
  const box = page.locator('#upload [data-role="align-confirm"]');
  check("a confirmation box is shown", await box.isVisible());
  const n = mock.log.length;
  await page.click('#upload button[type="submit"]');
  await page.waitForTimeout(500);
  check("upload is refused until it is ticked, with the reason beside the button", mock.log.length === n && /weak/i.test(await page.textContent("#upload-info")), await page.textContent("#upload-info"));
  await page.screenshot({ path: path.join(OUT, "upload-weak.png") });
  await box.locator("input").check();
  check("ticked: it goes through", await upload(page));
});

await step("re-upload", "new map id shows no step", async () => {
  const { page } = await openAdmin("Flanz1");
  await page.click("#tab-btn-maps");
  await page.click("#upload-btn");
  await page.fill("#upload input[name=id]", "brand-new-map");
  await page.setInputFiles("#upload input[type=file]", widened);
  await page.waitForTimeout(1200);
  check("a map without content has no alignment step", !(await page.locator('#upload [data-role="align-step"]').isVisible()));
});

await step("card", "last re-upload, review, fix by hand", async () => {
  const { page, errors } = await openAdmin("Flanz1");
  await page.click("#tab-btn-maps");
  const card = page.locator(`#maps .map[data-map="${MAP.id}"]`);
  const sec = card.locator('[data-role="alignment"]');
  check("the base map card shows its last re-upload", await sec.isVisible());
  const text = await sec.textContent();
  check("when, by whom, how, score and moved counts", /Flanz1/.test(text) && /confirmed by the uploader/.test(text) && /Strong match \(93%\)/.test(text) && /5 regions, 1 pin, 0 routes and the starting view of 1 slot/.test(text), text);
  const links = sec.locator("a");
  check("flagged items link into the admin", (await links.evaluateAll((a) => a.map((x) => x.getAttribute("href")))).join() === "#regions/dateline-box,#regions/landmark-disc/edit", (await links.evaluateAll((a) => a.map((x) => x.getAttribute("href")))).join());
  check("with the reason in words", /crossed the old map's edge/.test(text) && /may have drifted/.test(text));
  check("older ones are folded into History", /History \(1\)/.test(text));
  await sec.screenshot({ path: path.join(OUT, "card-1440.png") });
  await sec.locator('[data-action="align-review"]').click();
  await page.waitForSelector("dialog.al-review .al-canvas", { timeout: 30000 });
  await page.waitForTimeout(800);
  check("Review… shows both images, with swipe and onion skin", (await page.locator("dialog.al-review .al-mode button").count()) === 2);
  await page.locator('dialog.al-review [data-mode="swipe"]').click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, "review-swipe.png") });
  await page.locator('dialog.al-review [data-action="align-fix"]').click();
  await page.waitForSelector("dialog.warp[open]", { timeout: 10000 });
  await page.waitForTimeout(1000);
  check("Fix by hand… opens Warp with the placement's 9 pairs filled in", (await page.locator("dialog.warp .wp-point").count()) === 9);
  check("the previous image is the from side", /Previous image of/.test(await page.locator("dialog.warp .wp-bar").textContent()));
  const what = await page.locator("dialog.warp .wp-what summary").textContent();
  check("only the flagged items are ticked", /\(1 of 5 maps, 1 of 1 pins/.test(what), what);
  await page.screenshot({ path: path.join(OUT, "warp-from-review.png") });
  await page.locator('dialog.warp [data-view="new"], dialog.warp .wp-col-new').first().scrollIntoViewIfNeeded().catch(() => undefined);
  await page.locator('dialog.warp [data-action="auto-match"]').click();
  // The 9 points are there already: it asks before replacing them.
  await page.locator("dialog:not(.warp)[open] button", { hasText: "Replace" }).click();
  await page.waitForSelector('dialog.warp [data-role="auto-note"]:has-text("points placed")', { timeout: 60000 });
  check("Auto-match fills the points and says how good the match is", /Strong match/.test(await page.locator('dialog.warp [data-role="auto-note"]').textContent()) && (await page.locator("dialog.warp .wp-point").count()) === 9);
  check("no page errors", errors.length === 0, errors.join("; "));
});

// Phone width, light and dark: the upload step, the card, Review and Warp from it.
for (const scheme of ["light", "dark"]) {
  await step("phone", scheme, async () => {
    const { page, errors } = await openAdmin("Flanz1", { viewport: { width: 390, height: 844 }, colorScheme: scheme });
    const shot = (name) => page.screenshot({ path: path.join(OUT, `390-${scheme}-${name}.png`) });
    await page.click("#tab-btn-maps");
    await page.click("#upload-btn");
    await page.fill("#upload input[name=id]", MAP.id);
    await page.setInputFiles("#upload input[type=file]", widened);
    await page.waitForSelector('#upload [data-role="align-match"]', { timeout: 90000 });
    await page.waitForTimeout(500);
    await shot("upload-top");
    await page.locator("#upload .al-nudge").scrollIntoViewIfNeeded();
    await shot("upload-controls");
    await page.locator("#upload .al-choices").scrollIntoViewIfNeeded();
    await shot("upload-choices");
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(`${scheme} phone: the upload dialog doesn't scroll sideways`, over <= 0, `${over}px`);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    await page.locator(`#maps .map[data-map="${MAP.id}"] [data-role="alignment"]`).scrollIntoViewIfNeeded();
    await shot("card");
    await page.locator('[data-action="align-review"]').click();
    await page.waitForSelector("dialog.al-review .al-canvas");
    await page.waitForTimeout(800);
    await shot("review");
    await page.locator('dialog.al-review [data-action="align-fix"]').click();
    await page.waitForSelector("dialog.warp[open]");
    await page.waitForTimeout(1000);
    await shot("warp-old");
    await page.locator('dialog.warp [data-view="points"]').click();
    await shot("warp-points");
    check(`${scheme} phone: no page errors`, errors.length === 0, errors.join("; "));
  });
}

await end();
