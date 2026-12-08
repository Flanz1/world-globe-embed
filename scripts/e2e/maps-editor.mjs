// e2e-suite: roots=EDITOR,src/admin/pins.ts,src/admin/editor/pin-tool.ts,src/admin/editor/pins-layer.ts,src/admin/preview-pins.ts,src/admin/trash.ts,src/shared/trash.ts,src/shared/rename.ts,src/admin/bulk.ts weight=4
/**
 * Browser checks for maps that hold pins in the admin page (a region with borders, pins or both), in headless Chromium.
 *
 *   npm run e2e -- maps-editor
 *
 * 1. A new map can't take pins before it is saved ("save the map first"), and saves with a name and no parts.
 * 2. The Pin tool puts a pin on the open map (there is nothing to choose: a pin belongs to the map it is placed on);
 *    the custom colour is saved and the next pin starts with the last kind. The pin shows in the side panel's Pins
 *    list, on the card's count and in the editor's globe preview.
 * 3. A pins-only map opens framed on its pins; its Pins list opens a pin, moves ticked pins to another map and deletes
 *    ticked pins. Its card says "2 pins", its Preview shows them, its Embed code has no outline options.
 * 4. Changing a map's id rewrites its pins in the same save; deleting it takes its pins (the confirmation counts them)
 *    and Recently deleted brings them back together; someone who can't delete a pin on their map can't delete the map.
 * 5. Health: a pin whose map doesn't exist is listed. An old #pins link opens the Regions tab.
 *
 * Runs against the mock GitHub and admin API. Screenshots and report.json go to .e2e/maps-editor/.
 */
import { mkdir } from "node:fs/promises";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { makeFixture, SLOT, edTab } from "./lib/fixture.mjs";
import { MockGitHub } from "./lib/mock-github.mjs";
import { port } from "./lib/ports.mjs";
import { newMap, openRecentlyDeleted, pickRegion } from "./lib/regions-ui.mjs";
import { useAdminApi } from "./admin-api.mjs";
import { adminPages, branchReader, box, commitWaiter, editorCall, launchBrowser, recorder, serveDir } from "./lib/harness.mjs";

const OUT = path.resolve(".e2e/maps-editor");
const BRANCH = "test/maps-editor";
const SITE = `http://localhost:${port(4173)}`;
await mkdir(OUT, { recursive: true });

const { check, step, finish } = recorder({ grouped: true });

const OWNER = { id: 45669787, login: "Flanz1" };
const ANN = { id: 5002, login: "carto-ann" };
const stamp = "2026-11-14T10:00:00Z";
const pin = (id, name, kind, at, extra = {}, by = OWNER) => ({
  $schema: "../../schema/pin.schema.json",
  type: "Feature",
  id,
  properties: { slot: SLOT.slug, map: "landmarks", name, kind, createdBy: by, created: stamp, updatedBy: by, updated: stamp, ...extra },
  geometry: { type: "Point", coordinates: at },
});
const region = (id, name, geometry, by = OWNER, extra = {}) => ({
  $schema: "../../schema/region.schema.json",
  type: "Feature",
  id,
  properties: { name, slot: SLOT.slug, map: "landmarks", color: "#00e5ff", fillOpacity: 0.25, label: true, createdBy: by, created: stamp, updatedBy: by, updated: stamp, ...extra },
  geometry,
});
const EMPTY = { type: "MultiPolygon", coordinates: [] };

const dir = await makeFixture({ quiet: true });
const put = (rel, data) => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), JSON.stringify(data, null, 2) + "\n");
};
// A map with borders and two pins, a pins-only map, and a map of the contributor's holding the owner's pin.
put("content/regions/atlas-map.json", region("atlas-map", "Atlas", { type: "Polygon", coordinates: [box(-20, -10, 20, 20)] }));
put("content/regions/empty-map.json", region("empty-map", "Pins Only", EMPTY));
put("content/regions/ann-map.json", region("ann-map", "Ann's map", { type: "Polygon", coordinates: [box(100, -50, 120, -30)] }, ANN));
const SEED = [
  pin("atlas-a", "Atlas Alpha", "city", [0, 0], { region: "atlas-map" }),
  pin("atlas-b", "Atlas Beta", "ruin", [10, 10], { region: "atlas-map" }),
  pin("po-one", "Pins One", "city", [-70, 30], { region: "empty-map" }),
  pin("po-two", "Pins Two", "temple", [-60, 20], { region: "empty-map" }),
  pin("on-ann", "Owner's pin on Ann's map", "landmark", [110, -40], { region: "ann-map" }),
];
for (const p of SEED) put(`content/pins/${p.id}.json`, p);
const accessFile = path.join(dir, "content/access.json");
const access = JSON.parse(readFileSync(accessFile, "utf8"));
access.users.push({ id: ANN.id, login: ANN.login, permissions: ["regions"] });
writeFileSync(accessFile, JSON.stringify(access, null, 2) + "\n");
execFileSync("npm", ["run", "build"], { shell: process.platform === "win32", cwd: dir, env: { ...process.env, VITE_CONTENT_BRANCH: BRANCH }, stdio: "pipe" });
// After the build (which checks content): a pin whose map doesn't exist, for the Health tab.
put("content/pins/orphan.json", pin("orphan", "Orphan", "city", [-150, -60], { region: "gone-map" }));
const DIST = path.join(dir, "dist");
const site = serveDir(DIST, port(4173));

const browser = await launchBrowser();
const mock = new MockGitHub({ root: dir, branches: ["main", BRANCH] });
const openAdmin = adminPages({ browser, mock, useAdminApi, site: SITE, branch: BRANCH });
const waitCommit = commitWaiter(mock);
const onBranch = branchReader(mock, BRANCH);

const A = "maps";
const canvasBox = (page) => page.locator("dialog.editor canvas.ed-canvas").boundingBox();
async function openEditorOn(page, id, errors = []) {
  await pickRegion(page, id);
  await page.click(`#r-inspector .rcard[data-region="${id}"] [data-action="edit"]`);
  await page.waitForSelector("dialog.editor[open]", { timeout: 10000 }).catch(() => {
    throw new Error(`the editor didn't open: ${errors.join(" | ")}`);
  });
  await page.waitForTimeout(400);
}
const closeEditor = async (page) => {
  await page.click("dialog.editor .ed-close", { timeout: 5000 });
  await page.waitForSelector("dialog.editor", { state: "detached", timeout: 5000 }).catch(() => {});
};
const pop = (page) => page.locator("dialog.editor .ed-pin-pop");

await step(A, "a new map: save first, then pins go on it", async () => {
  const { ctx, page, errors } = await openAdmin("Flanz1");
  await newMap(page, SLOT.slug);
  await page.waitForSelector("dialog.editor[open]", { timeout: 10000 }).catch(() => {
    throw new Error(`the editor didn't open: ${errors.join(" | ")}`);
  });
  await page.waitForTimeout(400);
  // Pins can't go on a map that has no id yet: the Pin tool is dimmed, and choosing it says why in the hint bar (palette.ts).
  const pinTool = page.locator('dialog.editor [data-act="pin-tool"]');
  check(A, "the Pin tool is dimmed on a never-saved map", (await pinTool.getAttribute("aria-disabled")) === "true");
  await pinTool.click({ force: true });
  await page.waitForTimeout(200);
  const hintText = (await page.textContent("dialog.editor .ed-hint-words")) ?? "";
  check(A, "choosing Pin on a never-saved map says to save the map first", /Save the map first/.test(hintText) && (await pinTool.getAttribute("aria-pressed")) === "false" && !(await pop(page).isVisible()), hintText);
  const cv = await canvasBox(page);
  // Below the centre: the map fills the canvas now, so its centre is 0°, 0°, where Atlas Alpha stands.
  const spot = { x: cv.x + cv.width / 2, y: cv.y + cv.height / 2 + 100 };
  // A map with no parts and no name isn't saved; with a name it is.
  await page.click("dialog.editor .ed-save");
  await page.waitForTimeout(200);
  check(A, "a new map with no parts and no name asks for a name", /Give the map a name/.test((await page.textContent("dialog.editor .ed-msg")) ?? ""));
  await edTab(page, "region");
  await page.fill('dialog.editor input[name="name"]', "Pin Atlas");
  const n0 = mock.log.length;
  await page.click("dialog.editor .ed-save");
  await waitCommit(page, n0);
  const f = onBranch("content/regions/pin-atlas.json");
  check(A, "a map with a name and no parts saves in one commit", mock.log.length === n0 + 1 && f?.geometry?.type === "MultiPolygon" && f.geometry.coordinates.length === 0 && f.properties.name === "Pin Atlas", JSON.stringify(f?.geometry));

  // Now the Pin tool puts pins on it.
  await page.click('dialog.editor [data-act="pin-tool"]');
  await page.mouse.click(spot.x, spot.y);
  await pop(page).waitFor({ state: "visible", timeout: 5000 });
  check(A, "there is no Belongs to choice: the pin goes on the open map", (await pop(page).locator("select").count()) === 0 && !/Belongs to/.test(await pop(page).textContent()), await pop(page).textContent());
  check(A, "a custom colour field is there, off at first", (await pop(page).locator('input[name="pin-use-color"]').count()) === 1 && (await pop(page).locator('input[name="pin-color"]').isDisabled()));
  await pop(page).locator('input[name="pin-name"]').fill("Atlas Port");
  await pop(page).locator('input[name="pin-use-color"]').check();
  await pop(page).locator('input[name="pin-color"]').fill("#ff8800");
  await page.screenshot({ path: path.join(OUT, "pin-on-map.png") });
  const n1 = mock.log.length;
  await pop(page).locator('[data-act="pin-save"]').click();
  await waitCommit(page, n1);
  const p = onBranch("content/pins/atlas-port.json")?.properties;
  check(A, "the pin belongs to the open map and keeps its colour (one commit, the map isn't saved)", p?.region === "pin-atlas" && p.color === "#ff8800" && mock.log.length === n1 + 1 && mock.log.at(-1).changes.length === 1, JSON.stringify(p));
  await edTab(page, "pins");
  await page.waitForSelector('dialog.editor [data-own-pin="atlas-port"]', { timeout: 5000 });
  check(A, "the pin is in the side panel's Pins list", (await page.locator("dialog.editor [data-own-pin]").count()) === 1);
  const frame = page.frameLocator("dialog.editor iframe.ed-globe");
  await frame.locator('.wpin[data-name="Atlas Port"]').waitFor({ state: "attached", timeout: 20000 });
  check(A, "the editor's globe preview shows the map's own pin", (await frame.locator('.wpin[data-name="Atlas Port"]').count()) === 1);

  // The next pin starts with the last kind.
  await page.mouse.click(cv.x + cv.width / 2 + 80, cv.y + cv.height / 2 + 40);
  await pop(page).waitFor({ state: "visible", timeout: 5000 });
  await pop(page).locator('[data-kind="battle"]').click();
  await pop(page).locator('input[name="pin-name"]').fill("Atlas Battle");
  const n2 = mock.log.length;
  await pop(page).locator('[data-act="pin-save"]').click();
  await waitCommit(page, n2);
  const q = onBranch("content/pins/atlas-battle.json")?.properties;
  check(A, "a second pin goes on the same map", q?.region === "pin-atlas" && q.kind === "battle", JSON.stringify(q));
  await page.mouse.click(cv.x + cv.width / 2 - 80, cv.y + cv.height / 2 + 40);
  await pop(page).waitFor({ state: "visible", timeout: 5000 });
  check(A, "the next pin starts with the last kind", (await pop(page).locator('[data-kind="battle"]').getAttribute("aria-checked")) === "true");
  await pop(page).locator('input[name="pin-name"]').fill("Not kept");
  await pop(page).locator('[data-act="pin-close"]').click();
  await page.click("dialog.small-dlg.danger[open] button:has-text('Discard pin')");
  await page.waitForSelector("dialog.small-dlg.danger[open]", { state: "detached", timeout: 5000 }).catch(() => {});
  await closeEditor(page);
  await pickRegion(page, "pin-atlas");
  check(A, "the card counts the map's pins and no parts", /· 2 pins/.test(await page.textContent('#r-inspector .rcard[data-region="pin-atlas"]')) && !/\bpart/.test(await page.textContent('#r-tree .rrow[data-region="pin-atlas"] .rrow-meta')), await page.textContent('#r-tree .rrow[data-region="pin-atlas"] .rrow-meta'));
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(A, "a pins-only map: list, move, delete, card, preview, embed code", async () => {
  const { ctx, page, errors } = await openAdmin("Flanz1");
  const ed = editorCall(page);
  await pickRegion(page, "empty-map");
  const card = page.locator('#r-inspector .rcard[data-region="empty-map"]');
  check(A, "the pins-only card says 2 pins and no vertices", /2 pins/.test(await card.textContent()) && !/vertices/.test(await card.textContent()), await card.locator(".muted.small").first().textContent());
  check(A, "the list row says 2 pins", (await page.textContent('#r-tree .rrow[data-region="empty-map"] .rrow-meta')) === "2 pins");
  await card.locator('[data-action="embed"]').click();
  await page.waitForSelector("dialog.embed-dlg[open]");
  const code = await page.inputValue("dialog.embed-dlg textarea");
  check(A, "its embed code points at the map, with no outline options", /region=empty-map/.test(code) && (await page.locator('dialog.embed-dlg input[data-opt="label"]').count()) === 0 && (await page.locator('dialog.embed-dlg input[data-opt="dim"]').count()) === 0, code);
  await page.click("dialog.embed-dlg .pv-head button");
  await card.locator('[data-action="preview"]').click();
  const pv = page.frameLocator("dialog[open] iframe.rp-frame");
  await pv.locator('.wpin[data-name="Pins One"]').waitFor({ state: "attached", timeout: 30000 });
  check(A, "its Preview shows its own pins and no others", (await pv.locator(".wpin:not(.wcl)").count()) === 2, String(await pv.locator(".wpin:not(.wcl)").count()));
  await page.screenshot({ path: path.join(OUT, "pins-only-preview.png") });
  await page.click("dialog.rpreview .pv-head button");

  await openEditorOn(page, "empty-map", errors);
  const v = await ed("view");
  check(A, "opening a map with no parts frames its pins", v.cx > -80 && v.cx < -50 && v.cy > 10 && v.cy < 40, JSON.stringify(v));
  check(A, "it opens on the Select tool", (await page.getAttribute("dialog.editor button.tool[aria-pressed=true]", "data-tool").catch(() => null)) === "select");
  await edTab(page, "pins");
  const rows = page.locator("dialog.editor [data-own-pin]");
  check(A, "the Pins tab lists the map's own pins (not the slot's others)", (await rows.count()) === 2 && /Pins One/.test(await rows.first().textContent()));
  await page.fill('dialog.editor input[name="ed-pins-search"]', "two");
  check(A, "search narrows the list", (await rows.count()) === 1);
  await page.fill('dialog.editor input[name="ed-pins-search"]', "");
  await page.click('dialog.editor [data-own-pin="po-one"]');
  await pop(page).waitFor({ state: "visible", timeout: 5000 });
  check(A, "clicking a pin in the list opens its form", (await pop(page).locator('input[name="pin-name"]').inputValue()) === "Pins One" && (await page.getAttribute('dialog.editor [data-act="pin-tool"]', "aria-pressed")) === "true");
  await pop(page).locator('[data-act="pin-close"]').click();
  await page.screenshot({ path: path.join(OUT, "pins-list.png") });
  for (const [w, hgt] of [[768, 900], [375, 800]]) {
    await page.setViewportSize({ width: w, height: hgt });
    await page.waitForTimeout(300);
    await edTab(page, "pins");
    await page.screenshot({ path: path.join(OUT, `pins-list-${w}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(300);
  await edTab(page, "pins");

  // Move one to another map.
  await page.click('dialog.editor [data-act="pins-select"]');
  await page.check('dialog.editor .pn-item[data-pin="po-one"] input.bulk-box');
  await page.click('dialog.editor [data-act="pins-move"]');
  await page.waitForSelector('dialog[open] select[data-field="bulk-region"]');
  const targets = await page.locator('dialog[open] select[data-field="bulk-region"] option').allTextContents();
  check(A, "Move to another map… lists the slot's other maps (not this one, no None)", targets.some((t) => /Atlas \(atlas-map\)/.test(t)) && !targets.some((t) => /empty-map/.test(t)) && !targets.some((t) => /^None/.test(t)), JSON.stringify(targets));
  await page.selectOption('dialog[open] select[data-field="bulk-region"]', "atlas-map");
  const n0 = mock.log.length;
  await page.click('dialog[open] [data-action="confirm-bulk-move"]');
  await waitCommit(page, n0);
  check(A, "the pin moves to the other map in one commit", onBranch("content/pins/po-one.json")?.properties.region === "atlas-map" && mock.log.length === n0 + 1);
  await page.waitForFunction(() => document.querySelectorAll("dialog.editor [data-own-pin]").length === 1, null, { timeout: 5000 }).catch(() => {});
  check(A, "…and leaves this map's list", (await rows.count()) === 1);
  // Delete the other.
  await page.click('dialog.editor [data-act="pins-select"]');
  await page.check('dialog.editor .pn-item[data-pin="po-two"] input.bulk-box');
  await page.click('dialog.editor [data-act="pins-delete"]');
  const n1 = mock.log.length;
  await page.click('dialog[open] [data-action="confirm-bulk-delete"]');
  await waitCommit(page, n1);
  check(A, "Delete… removes the ticked pin in one commit", !onBranch("content/pins/po-two.json") && mock.log.length === n1 + 1);
  await page.waitForTimeout(300);
  check(A, "with no pins left the Pins tab stays and says how to add the first one", (await page.locator('dialog.editor .ed-tab[data-sec="pins"]').isVisible()) && (await page.locator('dialog.editor [data-empty="pins"]').isVisible()) && (await page.locator('dialog.editor [data-act="pins-first"]').isVisible()));
  await closeEditor(page);
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(A, "the editor has an address: reload reopens it, Back returns to the map in the list", async () => {
  const { ctx, page, errors } = await openAdmin("Flanz1");
  await openEditorOn(page, "atlas-map", errors);
  const hash = () => page.evaluate(() => location.hash);
  check(A, "opening the editor puts the map's address in the URL", (await hash()) === "#regions/atlas-map/edit", await hash());
  check(A, "the keyboard starts inside the editor", await page.evaluate(() => !!document.activeElement?.closest("dialog.editor")));
  await page.reload();
  await page.waitForSelector("dialog.editor[open]", { timeout: 20000 });
  check(A, "a reload opens the same map in the editor", /Atlas/.test((await page.textContent("dialog.editor .ed-name")) ?? ""), await page.textContent("dialog.editor .ed-name"));
  // Unsaved changes: Back asks, and keeping them keeps the editor and its address.
  await page.waitForTimeout(400);
  await edTab(page, "region");
  await page.fill('dialog.editor textarea[name="description"]', "Not kept");
  await page.waitForSelector('dialog.editor .ed-chip[data-state="dirty"]', { timeout: 5000 });
  check(A, "the chip says Unsaved changes in words", /Unsaved changes/.test((await page.textContent("dialog.editor .ed-chip")) ?? ""));
  await page.goBack();
  const ask = page.locator("dialog.small-dlg[open]", { hasText: "Unsaved changes" });
  await ask.waitFor({ timeout: 5000 });
  check(A, "the browser's Back asks first when there are unsaved changes", await ask.isVisible());
  await ask.locator("button:has-text('Keep editing')").click();
  await page.waitForTimeout(300);
  check(A, "keeping them keeps the editor at its address", (await page.locator("dialog.editor[open]").count()) === 1 && (await hash()) === "#regions/atlas-map/edit", await hash());
  await page.click("dialog.editor .ed-close");
  await page.locator("dialog.small-dlg[open] button:has-text('Discard changes')").click();
  await page.waitForSelector("dialog.editor", { state: "detached", timeout: 5000 });
  await page.waitForTimeout(300);
  check(A, "Back returns to the list with the map picked", (await hash()) === "#regions/atlas-map" && (await page.locator('#r-inspector .rcard[data-region="atlas-map"]').count()) === 1, await hash());
  check(A, "the keyboard goes back to the map's row", await page.evaluate(() => !!document.activeElement?.closest('[data-region="atlas-map"]')), await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120)));
  // A placeholder address (a new map that was never saved) lands on the list.
  await page.goto(`${SITE}/admin/#regions/_new/edit`);
  await page.waitForFunction(() => location.hash === "#regions", null, { timeout: 20000 }).catch(() => {});
  check(A, "a new map's address after a reload lands on the list", (await hash()) === "#regions" && (await page.locator("dialog.editor").count()) === 0, await hash());
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(A, "on a phone the view switches fold into one button and nothing scrolls sideways", async () => {
  const { ctx, page, errors } = await openAdmin("Flanz1", { viewport: { width: 375, height: 812 } });
  await page.goto(`${SITE}/admin/#regions/atlas-map/edit`);
  await page.waitForSelector("dialog.editor[open]", { timeout: 20000 });
  await page.waitForTimeout(400);
  const fold = page.locator('dialog.editor [data-act="view-fold"]');
  check(A, "one View button, the switches hidden until it is pressed", (await fold.isVisible()) && !(await page.locator("dialog.editor .ed-view-list").isVisible()));
  await fold.click();
  check(A, "pressing it shows Snap, Coast, Grid and Other maps", await page.locator("dialog.editor .ed-view-list").isVisible());
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  check(A, "Esc folds them again and leaves the editor open", !(await page.locator("dialog.editor .ed-view-list").isVisible()) && (await page.locator("dialog.editor[open]").count()) === 1);
  check(A, "the top bar keeps Back, the name, the chip and Save", await page.evaluate(() => [".ed-close", ".ed-name", ".ed-chip", ".ed-save"].every((q) => document.querySelector("dialog.editor " + q)?.checkVisibility())));
  check(A, "nothing scrolls sideways at 375 px", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector("dialog.editor").scrollWidth <= innerWidth));
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(A, "changing a map's id takes its pins along", async () => {
  const { ctx, page, errors } = await openAdmin("Flanz1");
  await pickRegion(page, "atlas-map");
  await page.click('#r-inspector .rcard[data-region="atlas-map"] [data-action="more"]');
  await page.locator('.rmenu[data-region="atlas-map"] button:has-text("Change id")').click();
  const dlg = page.locator("dialog.rename-dlg[open]");
  await dlg.waitFor();
  check(A, "the dialog says the pins move to the new id", /pins on it move/.test(await dlg.locator('[data-role="rename-pins"]').textContent()));
  await dlg.locator('[data-role="new-id"]').fill("atlas-two");
  await dlg.locator("#rename-ack").check();
  const n0 = mock.log.length;
  await dlg.locator('[data-action="rename-go"]').click();
  await waitCommit(page, n0);
  const first = mock.log[n0];
  const ids = ["atlas-a", "atlas-b", "po-one"];
  check(
    A,
    "one commit moves the map and rewrites each of its pins",
    !!onBranch("content/regions/atlas-two.json") && !onBranch("content/regions/atlas-map.json") && ids.every((id) => onBranch(`content/pins/${id}.json`)?.properties.region === "atlas-two") && ids.every((id) => first.changes.some((c) => c.path === `content/pins/${id}.json`)),
    JSON.stringify(first?.changes.map((c) => c.path)),
  );
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(A, "deleting a map takes its pins, and Restore brings them back", async () => {
  const { ctx, page, errors } = await openAdmin("Flanz1");
  await page.waitForSelector('#r-tree .rrow[data-region="atlas-two"]', { timeout: 15000 });
  await pickRegion(page, "atlas-two");
  await page.click('#r-inspector .rcard[data-region="atlas-two"] [data-action="more"]');
  await page.locator('.rmenu[data-region="atlas-two"] button:has-text("Delete")').click();
  const dlg = page.locator("dialog.danger[open]");
  await dlg.waitFor();
  check(A, "the confirmation says how many pins go with it", /and the 3 pins on it/.test(await dlg.textContent()), await dlg.locator('[data-role="delete-pins"]').textContent());
  await page.fill('dialog input[aria-label="Type the map id to confirm"]', "atlas-two");
  const n0 = mock.log.length;
  await page.click('dialog.danger[open] button:has-text("Delete map")');
  await waitCommit(page, n0);
  const c = mock.log[n0];
  check(A, "one commit deletes the map and its pins", !onBranch("content/regions/atlas-two.json") && ["atlas-a", "atlas-b", "po-one"].every((id) => !onBranch(`content/pins/${id}.json`)) && c?.changes.length === 4, JSON.stringify(c?.changes.map((x) => x.path)));
  await openRecentlyDeleted(page);
  await page.waitForSelector("dialog .hist-list li", { timeout: 15000 });
  const row = page.locator("dialog .hist-list li", { hasText: "atlas-two" });
  check(A, "Recently deleted lists the map with its pins, not the pins on their own", (await row.count()) === 1 && /with its 3 pins/.test(await row.textContent()) && (await page.locator("dialog .hist-list li", { hasText: "Pin atlas-a" }).count()) === 0, await row.textContent());
  const n1 = mock.log.length;
  await row.locator("button:has-text('Restore')").click();
  await waitCommit(page, n1);
  const r = mock.log[n1];
  check(A, "Restore puts the map and its pins back in one commit", !!onBranch("content/regions/atlas-two.json") && ["atlas-a", "atlas-b", "po-one"].every((id) => onBranch(`content/pins/${id}.json`)?.properties.region === "atlas-two") && r?.changes.length === 4, JSON.stringify(r?.changes.map((x) => x.path)));
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(A, "someone who can't delete a pin on their map can't delete the map", async () => {
  const { ctx, page, errors } = await openAdmin("carto-ann");
  await pickRegion(page, "ann-map");
  await page.click('#r-inspector .rcard[data-region="ann-map"] [data-action="more"]');
  const n0 = mock.log.length;
  await page.locator('.rmenu[data-region="ann-map"] button:has-text("Delete")').click();
  const dlg = page.locator("dialog[open]", { hasText: "Can't delete map" });
  await dlg.waitFor({ timeout: 5000 });
  check(A, "the delete is blocked, naming the pin someone else placed", /on-ann/.test(await dlg.textContent()) && /someone else placed it/.test(await dlg.textContent()) && mock.log.length === n0, await dlg.textContent());
  check(A, "no errors in the contributor's page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(A, "Health lists a pin of a missing map; #pins opens Maps", async () => {
  const { ctx, page, errors } = await openAdmin("Flanz1");
  await page.goto(`${SITE}/admin/#health`);
  await page.waitForSelector('details[data-check="missing-region"]', { timeout: 20000 });
  const g = page.locator('details[data-check="missing-region"]');
  check(A, "the missing map is listed as a problem", /orphan/.test(await g.textContent()) && /gone-map/.test(await g.textContent()));
  await page.goto(`${SITE}/admin/#pins`);
  await page.waitForSelector("#tab-regions:not([hidden])", { timeout: 15000 });
  check(A, "#pins (an old link to the Pins tab) opens the Maps tab", (await page.locator("#tab-pins").count()) === 0 && (await page.locator('[role=tab][aria-controls="tab-pins"]').count()) === 0);
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await browser.close();
site.close();
await finish(OUT);
