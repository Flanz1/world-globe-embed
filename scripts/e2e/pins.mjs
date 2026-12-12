// e2e-suite: roots=VIEWER,src/viewer/pins.ts,src/admin/pins.ts,src/admin/editor/pin-tool.ts,src/admin/editor/pins-layer.ts,src/admin/preview-pins.ts,src/admin/legend-names.ts cut=src/admin/session.ts,src/admin/github.ts,src/shared/access.ts,src/shared/categories.ts weight=11
/**
 * Browser checks for map pins, in headless Chromium.
 *
 *   npm run e2e -- pins
 *
 * 1. Embeds: ?pins=1 draws the slot's pins on the flat map and on the globe, lined up with the landmark
 *    they mark (and with a region drawn on it), ?pins=city only that kind, ?pins=<map id> that map's pins, no param
 *    (or pins=0) none and no request for the pins file; a marker's name and link are plain text and an https link,
 *    and clicking one opens a card. A region's layer groups bring their maps' pins (a group that starts off hides
 *    them until switched on) with those maps' legend words. Kind chips and clusters.
 * 2. Admin, in the region editor: the slot's pins over the map; the Pin tool places, moves, edits and deletes pins on
 *    the open map (one commit each, createdBy and updatedBy set); a contributor can place a pin on their map but not
 *    change someone else's; the region preview shows the map's pins and its layers' that start on; Legend names… in
 *    the Pins section sets the map's own pinLegend.
 *
 * Screenshots and report.json go to .e2e/pins/. Exits non-zero if any check fails.
 */
import { mkdir } from "node:fs/promises";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { makeFixture, SLOT, DISC, edTab } from "./lib/fixture.mjs";
import { MockGitHub } from "./lib/mock-github.mjs";

import { port } from "./lib/ports.mjs";
import { pickRegion } from "./lib/regions-ui.mjs";
import { useAdminApi } from "./admin-api.mjs";
import { adminPages, branchReader, commitWaiter, launchBrowser, ready, recorder, serveDir } from "./lib/harness.mjs";

const OUT = path.resolve(".e2e/pins");
const BRANCH = "test/pins";
const SITE = `http://localhost:${port(4173)}`;
await mkdir(OUT, { recursive: true });

const { check, step, finish } = recorder({ grouped: true });

/* ── Fixture: four saved pins on the alignment slot, each on a map, one with markup in its name, plus a contributor ── */
const OWNER = { id: 45669787, login: "Flanz1" };
const ANN = { id: 5002, login: "carto-ann" };
const pin = (id, name, kind, at, region, extra = {}) => ({
  $schema: "../../schema/pin.schema.json",
  type: "Feature",
  id,
  properties: { slot: SLOT.slug, map: "landmarks", name, kind, region, createdBy: OWNER, created: "2026-11-14T10:00:00Z", updatedBy: OWNER, updated: "2026-11-14T10:00:00Z", ...extra },
  geometry: { type: "Point", coordinates: at },
});
const NOTE = "https://garmeley.example/Places/Magenta-Harbour";
const SEED = [
  pin("magenta-harbour", "Magenta Harbour", "city", [DISC.lon, DISC.lat], "landmark-disc", { description: "A busy port on the magenta isle.", link: NOTE }),
  pin("old-ruin", "Old Ruin", "ruin", [-175, -20], "holy-sites"),
  pin("red-field", "Battle of the Red Field", "battle", [65, -35], "battles", { color: "#ff0000" }),
  pin("markup", "<img src=x onerror=alert(1)>", "landmark", [-120, 30], "misc", { description: "<b>bold?</b>" }),
];
/** A map with no parts (it holds pins only). */
const pinsMap = (id, name, extra = {}, by = OWNER) => ({
  $schema: "../../schema/region.schema.json",
  type: "Feature",
  id,
  properties: { name, slot: SLOT.slug, map: "landmarks", color: "#c0392b", createdBy: by, created: "2026-11-14T10:00:00Z", updatedBy: by, updated: "2026-11-14T10:00:00Z", ...extra },
  geometry: { type: "MultiPolygon", coordinates: [] },
});

const dir = await makeFixture({ quiet: true });
const put = (rel, data) => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), JSON.stringify(data, null, 2) + "\n");
};
put("content/regions/holy-sites.json", pinsMap("holy-sites", "Holy sites", { pinLegend: { title: "Holy places", kinds: { ruin: "Relic" } } }));
put("content/regions/battles.json", pinsMap("battles", "Battles"));
put("content/regions/misc.json", pinsMap("misc", "Misc"));
// The contributor's own map, holding a pin the owner placed.
put("content/regions/ann-map.json", pinsMap("ann-map", "Ann's map", {}, ANN));
SEED.push(pin("owner-on-ann", "Owner's pin", "town", [100, -40], "ann-map"));
{
  // A region with layer groups of pins maps: Holy sites shown, Battles starting hidden.
  const gf = JSON.parse(readFileSync(path.join(dir, "content/regions/dateline-box.json"), "utf8"));
  gf.id = "groupy";
  delete gf.properties.under;
  gf.properties.layerGroups = [{ name: "Holy sites", regions: [{ id: "holy-sites" }], on: true }, { name: "Battles", regions: [{ id: "battles" }], on: false }];
  put("content/regions/groupy.json", gf);
}
for (const p of SEED) put(`content/pins/${p.id}.json`, p);
const accessFile = path.join(dir, "content/access.json");
const access = JSON.parse(readFileSync(accessFile, "utf8"));
access.users.push({ id: ANN.id, login: ANN.login, permissions: ["regions"] });
writeFileSync(accessFile, JSON.stringify(access, null, 2) + "\n");
execFileSync("npm", ["run", "build"], { shell: process.platform === "win32", cwd: dir, env: { ...process.env, VITE_CONTENT_BRANCH: BRANCH }, stdio: "pipe" });
const DIST = path.join(dir, "dist");
console.log(`Fixture: ${dir}`);

const site = serveDir(DIST, port(4173));

const browser = await launchBrowser();
const centre = async (loc) => {
  const b = await loc.boundingBox();
  return [b.x + b.width / 2, b.y + b.height / 2];
};
const dist = ([ax, ay], [bx, by]) => Math.hypot(ax - bx, ay - by);

/* ═════════════ 1. Embeds ═════════════ */
const E = "embed";
await step(E, "pin file", async () => {
  const f = JSON.parse(readFileSync(path.join(DIST, "pins", `${SLOT.slug}.json`), "utf8"));
  check(E, "the build writes pins/<slot>.json with every pin", f.pins.length === SEED.length && f.pins.some((p) => p.id === "magenta-harbour" && p.at[0] === DISC.lon && p.link === NOTE && p.region === "landmark-disc"), JSON.stringify(f).slice(0, 200));
  check(E, "…with the names of the maps they are on", f.regions.some((r) => r.id === "holy-sites" && r.name === "Holy sites"), JSON.stringify(f.regions));
  check(E, "…without who placed them", !JSON.stringify(f).includes("createdBy") && !JSON.stringify(f).includes("Flanz1"));
});

for (const view of ["flat", "globe"]) {
  await step(E, `${view} embed`, async () => {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 520 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errors = [];
    const dialogs = [];
    const requests = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("dialog", (d) => (dialogs.push(d.message()), d.dismiss()));
    ctx.on("request", (r) => requests.push(r.url()));

    // Without ?pins nothing is fetched or drawn.
    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}`);
    await ready(page);
    await page.waitForTimeout(300);
    check(E, `${view}: no pins without ?pins`, (await page.locator(".wpin").count()) === 0 && !requests.some((u) => u.includes("/pins/")));
    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}&pins=0`);
    await ready(page);
    check(E, `${view}: pins=0 shows none`, (await page.locator(".wpin").count()) === 0);

    // A region embed: the pin on the magenta isle sits where the region's label is.
    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}&region=landmark-disc&pins=1&lock=0`);
    await ready(page);
    await page.waitForSelector(".wpin:not([hidden])", { timeout: 15000 });
    await page.waitForTimeout(500);
    const harbour = page.locator('.wpin[data-name="Magenta Harbour"]');
    const label = page.locator(".rlabel:not([hidden])").first();
    const d = dist(await centre(harbour), await centre(label));
    // The label is nudged clear of the pin (below, above or beside it), so it sits near the pin, not on it.
    check(E, `${view}: the pin sits on the landmark it marks, with the map drawn there`, d < 70, `${d.toFixed(1)}px from the map's label`);
    const pb = await harbour.boundingBox();
    const lb = await label.boundingBox();
    const overlap = !!pb && !!lb && pb.x < lb.x + lb.width && lb.x < pb.x + pb.width && pb.y < lb.y + lb.height && lb.y < pb.y + pb.height;
    check(E, `${view}: the map's label doesn't cover the pin`, !overlap, JSON.stringify({ pb, lb }));
    await page.screenshot({ path: path.join(OUT, `embed-${view}-region.png`) });

    // A region shows its own pins by itself; ?pins= overrides, ?pins=0 turns them off.
    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}&region=landmark-disc&lock=0`);
    await ready(page);
    await page.waitForSelector(".wpin", { state: "attached", timeout: 15000 });
    check(E, `${view}: a map shows just its own pins`, (await page.locator(".wpin").count()) === 1 && (await page.locator('.wpin[data-name="Magenta Harbour"]').count()) === 1);
    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}&region=landmark-disc&pins=0&lock=0`);
    await ready(page);
    await page.waitForTimeout(300);
    check(E, `${view}: pins=0 turns a map's own pins off`, (await page.locator(".wpin").count()) === 0);
    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}&region=landmark-disc&pins=1&lock=0`);
    await ready(page);
    await page.waitForSelector(".wpin", { state: "attached", timeout: 15000 });
    check(E, `${view}: pins=1 on a map embed shows every pin`, (await page.locator(".wpin").count()) === SEED.length);

    // Opening a marker.
    await harbour.click();
    const card = page.locator(".wpin-card");
    check(E, `${view}: clicking a marker opens its card`, await card.isVisible());
    check(E, `${view}: the card shows name, map, kind and description`, /Magenta Harbour/.test(await card.textContent()) && /Magenta Isle · City/.test(await card.textContent()) && /busy port/.test(await card.textContent()), await card.textContent());
    const a = card.locator("a");
    check(E, `${view}: the link is https and opens a new tab safely`, (await a.getAttribute("href")) === NOTE && (await a.getAttribute("target")) === "_blank" && /noopener/.test((await a.getAttribute("rel")) ?? ""));
    await page.keyboard.press("Escape");
    check(E, `${view}: Escape closes the card`, !(await card.isVisible()));

    // A hovered or focused pin (and so its name label) sits above the pins around it.
    const z = (loc) => loc.evaluate((el) => getComputedStyle(el).zIndex);
    await harbour.focus();
    check(E, `${view}: a focused pin rises above the others, so its name isn't covered`, Number(await z(harbour)) >= 2);
    await page.evaluate(() => document.activeElement?.blur());

    // The whole slot: every pin; markup in a name is text.
    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}&pins=1`);
    await ready(page);
    await page.waitForSelector(".wpin:not([hidden])", { timeout: 15000 });
    await page.waitForTimeout(400);
    const total = await page.locator(".wpin").count();
    check(E, `${view}: pins=1 draws every pin of the slot`, total === SEED.length, String(total));
    check(E, `${view}: markup in a name stays text`, (await page.locator("img[src='x']").count()) === 0 && dialogs.length === 0 && (await page.locator('.wpin[data-name="<img src=x onerror=alert(1)>"]').count()) === 1);
    // (With five kinds the legend panel is taller and can sit over this pin on the flat map: open it directly.)
    await page.locator('.wpin[data-name="<img src=x onerror=alert(1)>"]').evaluate((el) => el.click());
    check(E, `${view}: …in the card too`, (await page.locator(".wpin-card img, .wpin-card b").count()) === 0 && /bold\?/.test(await page.locator(".wpin-card").textContent()));

    // Kinds.
    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}&pins=city,ruin`);
    await ready(page);
    await page.waitForSelector(".wpin", { state: "attached", timeout: 15000 });
    check(E, `${view}: pins=city,ruin draws only those kinds`, (await page.locator(".wpin").count()) === 2);
    // Maps (by id); a map and a kind can be mixed.
    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}&pins=battles`);
    await ready(page);
    await page.waitForSelector(".wpin", { state: "attached", timeout: 15000 });
    check(E, `${view}: pins=battles draws only that map's pins`, (await page.locator(".wpin").count()) === 1 && (await page.locator('.wpin[data-name="Battle of the Red Field"]').count()) === 1);
    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}&pins=holy-sites,landmark-disc`);
    await ready(page);
    await page.waitForSelector(".wpin", { state: "attached", timeout: 15000 });
    check(E, `${view}: pins=holy-sites,landmark-disc draws both maps' pins`, (await page.locator(".wpin").count()) === 2);
    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}&pins=nonsense`);
    await ready(page);
    await page.waitForTimeout(300);
    check(E, `${view}: an unknown kind draws nothing`, (await page.locator(".wpin").count()) === 0);

    if (view === "globe") {
      // The far side of the globe hides its pins: facing the magenta isle, the ruin at -175° is on the other side.
      await page.goto(`${SITE}/v/${SLOT.slug}/?view=globe&pins=1&lon=${DISC.lon}&lat=${DISC.lat}&rotate=0&zoom=1`);
      await ready(page);
      await page.waitForSelector(".wpin:not([hidden])", { timeout: 15000 });
      await page.waitForTimeout(400);
      const visible = await page.locator(".wpin:not([hidden])").count();
      check(E, "globe: pins on the far side are hidden", visible > 0 && visible < SEED.length, `${visible} of ${SEED.length} visible`);
      await page.screenshot({ path: path.join(OUT, "embed-globe.png") });
    }
    check(E, `${view}: no page errors or dialogs`, errors.length === 0 && dialogs.length === 0, [...errors, ...dialogs].join(" | "));
    await ctx.close();
  });
}

/* ── Embed: layer groups bring their maps' pins ── */
for (const view of ["flat", "globe"]) {
  await step(E, `${view} layer groups`, async () => {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 520 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${SITE}/v/${SLOT.slug}/?region=groupy&view=${view}&lon=-175&lat=-20&zoom=1`);
    await ready(page);
    await page.waitForSelector(".wpin", { state: "attached", timeout: 15000 });
    await page.waitForSelector(".rlayers label", { timeout: 15000 });
    const shown = () => page.evaluate(() => [...document.querySelectorAll(".wpin:not(.wcl)")].filter((b) => !b.hidden).map((b) => b.dataset.name).sort());
    check(E, `${view}: a layer group that starts on shows its map's pins; one that starts off hides them`, JSON.stringify(await shown()) === JSON.stringify(["Old Ruin"]), (await shown()).join(", "));
    // Facing the battle: hidden while its group is off, shown once it is switched on.
    await page.goto(`${SITE}/v/${SLOT.slug}/?region=groupy&view=${view}&lon=65&lat=-35&zoom=1`);
    await ready(page);
    await page.waitForSelector(".rlayers label", { timeout: 15000 });
    await page.waitForTimeout(400);
    check(E, `${view}: …the off group's pin is hidden even in view`, (await page.locator('.wpin:not(.wcl)[data-name="Battle of the Red Field"]').evaluate((b) => b.hidden)) === true);
    await page.locator(".rlayers label", { hasText: "Battles" }).locator("input").check();
    await page.waitForTimeout(400);
    check(E, `${view}: switching the group on shows them`, (await page.locator('.wpin:not(.wcl)[data-name="Battle of the Red Field"]').count()) === 1 && !(await page.locator('.wpin:not(.wcl)[data-name="Battle of the Red Field"]').evaluate((b) => b.hidden)));
    await page.goto(`${SITE}/v/${SLOT.slug}/?region=groupy&view=${view}&lon=-175&lat=-20&zoom=1`);
    await ready(page);
    await page.waitForSelector('.wpin:not(.wcl)[data-name="Old Ruin"]:not([hidden])', { timeout: 15000 });
    await page.locator('.wpin:not(.wcl)[data-name="Old Ruin"]').click();
    check(E, `${view}: a layer map's pin is called what that map's legend calls its kind`, /Holy sites · Relic/.test((await page.locator(".wpin-card .kind").textContent()) ?? ""), await page.locator(".wpin-card .kind").textContent());
    check(E, `${view}: no page errors`, errors.length === 0, errors.join(" | "));
    await ctx.close();
  });
}

/* ── Embed: kind filter chips and clusters (a synthetic pins file served by the test) ── */
for (const view of ["flat", "globe"]) {
  await step(E, `${view} filter and clusters`, async () => {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 520 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    const at = (i, base) => [Math.round((base[0] + (i % 3) * 0.01) * 1e4) / 1e4, Math.round((base[1] + Math.floor(i / 3) * 0.01) * 1e4) / 1e4];
    const mk = (id, kind, pos) => ({ id, name: `Pin ${id}`, kind, at: pos });
    const pins = [
      ...Array.from({ length: 6 }, (_, i) => mk(`town-${i}`, "town", at(i, [DISC.lon, DISC.lat]))), // one tight group
      mk("same-a", "city", [DISC.lon + 25, DISC.lat + 4]),
      mk("same-b", "city", [DISC.lon + 25, DISC.lat + 4]), // exactly the same spot: can't be zoomed apart
      mk("lone-ruin", "ruin", [65, -35]),
    ];
    await page.route("**/pins/*.json", (r) => r.fulfill({ contentType: "application/json", body: JSON.stringify({ pins, regions: [] }) }));
    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}&pins=1&lon=${DISC.lon}&lat=${DISC.lat}&zoom=1&rotate=0`);
    await ready(page);
    await page.waitForSelector(".wpin.wcl:not([hidden])", { timeout: 15000 });
    await page.waitForTimeout(400);
    const cl = page.locator(".wpin.wcl:not([hidden])");
    check(E, `${view}: pins on one spot merge into a numbered cluster`, (await cl.filter({ hasText: "6" }).count()) === 1, await cl.allTextContents().then((t) => t.join(",")));
    check(E, `${view}: a cluster is a button with an accessible name`, /6 pins, zoom in/.test((await cl.filter({ hasText: "6" }).getAttribute("aria-label")) ?? ""));
    check(E, `${view}: the merged pins are not drawn singly`, (await page.locator('.wpin:not(.wcl):not([hidden])[data-name^="Pin town"]').count()) === 0);

    // The filter panel: a chip per kind with its count, pressed when on.
    const chips = page.locator(".wpl-chip");
    check(E, `${view}: one chip per kind present`, (await chips.count()) === 3, String(await chips.count()));
    check(E, `${view}: chip name has the kind and count`, (await chips.first().getAttribute("aria-label")) === "City, 2 pins");
    await page.locator('.wpl-chip[aria-label^="Town"]').click();
    await page.waitForTimeout(200);
    check(E, `${view}: switching a kind off hides its pins and cluster`, (await page.locator(".wpin.wcl:not([hidden])").filter({ hasText: "6" }).count()) === 0 && (await page.locator('.wpl-chip[aria-label^="Town"]').getAttribute("aria-pressed")) === "false");
    await page.locator('.wpl-chip[aria-label^="Town"]').click();
    await page.waitForTimeout(200);
    check(E, `${view}: and back on shows them again`, (await page.locator(".wpin.wcl:not([hidden])").filter({ hasText: "6" }).count()) === 1);
    await page.locator(".wpl-head").click();
    check(E, `${view}: the panel folds`, (await page.locator(".wpl-chips").isHidden()) && (await page.locator(".wpl-head").getAttribute("aria-expanded")) === "false");
    await page.locator(".wpl-head").click();
    await page.screenshot({ path: path.join(OUT, `embed-${view}-clusters.png`) });

    // Pins on exactly the same spot open a list instead of zooming.
    const pair = page.locator(".wpin.wcl:not([hidden])").filter({ hasText: "2" });
    if (await pair.count()) {
      await pair.first().click();
      check(E, `${view}: a cluster that can't zoom apart opens a list of its pins`, (await page.locator(".wcl-list button").count()) === 2);
      await page.locator(".wcl-list button").first().click();
      check(E, `${view}: choosing one opens its card`, await page.locator(".wpin-card").isVisible());
    } else check(E, `${view}: the same-spot pair is a cluster`, false, "not in view");

    // Clicking the big cluster zooms in until its pins separate.
    await page.keyboard.press("Escape");
    // (each click zooms a step; the globe zooms about 2x per click, so a few clicks may be needed)
    let after = 0;
    for (let i = 0; i < 6 && after < 2; i++) {
      const big = page.locator(".wpin.wcl:not([hidden])").filter({ hasText: "6" });
      if (!(await big.count())) break;
      await big.click();
      await page.waitForTimeout(900);
      after = await page.locator('.wpin:not(.wcl):not([hidden])[data-name^="Pin town"]').count();
    }
    check(E, `${view}: clicking a cluster zooms in and splits it`, after > 1 || (await page.locator(".wcl-list button").count()) > 0, `${after} single pins`);
    check(E, `${view}: no page errors`, errors.length === 0, errors.join(" | "));
    await ctx.close();
  });
}

/* ═════════════ 2. Admin ═════════════ */
const A = "admin";
const mock = new MockGitHub({ root: dir, branches: ["main", BRANCH] });
const adminPage = adminPages({ browser, mock, useAdminApi, site: SITE, branch: BRANCH });
const waitCommit = commitWaiter(mock);
const onBranch = branchReader(mock, BRANCH);
async function openEditor(page, id) {
  await pickRegion(page, id);
  await page.waitForSelector(`[data-region="${id}"] [data-action="edit"]`, { timeout: 15000 });
  await pickRegion(page, id);
  await page.click(`#r-inspector .rcard[data-region="${id}"] [data-action="edit"]`);
  await page.waitForSelector("dialog.editor[open]");
  await page.waitForTimeout(400);
}

await step(A, "the map editor can show the slot's pins over the map", async () => {
  const { ctx, page, errors } = await adminPage("Flanz1");
  await openEditor(page, "landmark-disc");
  check(A, "pins are hidden in the editor until switched on", !(await page.locator("dialog.editor .ed-pin-tip").isVisible()));
  await page.click('dialog.editor [data-act="overlays"]');
  const sw = page.locator('dialog.editor input[name="ed-pins-show"]');
  check(A, "the Other maps panel has a Show pins switch", await sw.isEnabled());
  await sw.check();
  await page.waitForTimeout(300);
  await page.click('dialog.editor [data-act="overlays"]');
  // Pins are painted on the canvas (under the region's handles), so find the marker by hovering its position.
  const at = await page.evaluate(([lon, lat]) => document.querySelector("dialog.editor").wgeEditor.toScreen(lon, lat), [DISC.lon, DISC.lat]);
  const cv = await page.locator("dialog.editor canvas.ed-canvas").boundingBox();
  await page.mouse.move(cv.x + at[0], cv.y + at[1]);
  const tip = page.locator("dialog.editor .ed-pin-tip");
  check(A, "hovering a pin shows its name and kind", (await tip.isVisible()) && /Magenta Harbour · City/.test((await tip.textContent()) ?? ""), await tip.textContent());
  await page.mouse.move(cv.x + 5, cv.y + 5);
  check(A, "the tooltip goes away off the pin", !(await tip.isVisible()));
  // A pin never takes the click: the part under it is still selected by clicking there.
  await page.mouse.click(cv.x + at[0], cv.y + at[1]);
  check(A, "clicking a pin passes through to the map", (await page.evaluate(() => document.querySelector("dialog.editor").wgeEditor.selectedPart())) >= 0);
  // On phones the view switches (Other maps among them) are folded into the View button.
  const fold = page.locator('dialog.editor [data-act="view-fold"]');
  const setFold = async (open) => {
    if ((await fold.isVisible()) && ((await fold.getAttribute("aria-expanded")) === "true") !== open) await fold.click();
  };
  for (const [w, hgt] of [[1440, 900], [768, 900], [375, 800]])
    for (const scheme of ["light", "dark"]) {
      await page.setViewportSize({ width: w, height: hgt });
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(OUT, `editor-pins-layer-${w}-${scheme}.png`) });
      await setFold(true);
      await page.click('dialog.editor [data-act="overlays"]');
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(OUT, `editor-pins-panel-${w}-${scheme}.png`) });
      await page.click('dialog.editor [data-act="overlays"]');
      await setFold(false);
    }
  await page.setViewportSize({ width: 1440, height: 900 });
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(A, "the map editor's Pin tool places, moves, edits and deletes pins on the open map", async () => {
  const { ctx, page, errors } = await adminPage("Flanz1");
  await openEditor(page, "landmark-disc");
  const tool = page.locator('dialog.editor [data-act="pin-tool"]');
  check(A, "the toolbar has a Pin toggle, off at first", (await tool.getAttribute("aria-pressed")) === "false");
  await tool.click();
  check(A, "turning it on shows the pins and presses the toggle", (await tool.getAttribute("aria-pressed")) === "true");
  const cv = await page.locator("dialog.editor canvas.ed-canvas").boundingBox();
  const toScreen = (lon, lat) => page.evaluate(([a, b]) => document.querySelector("dialog.editor").wgeEditor.toScreen(a, b), [lon, lat]);
  // Click an empty spot (the map's top-left corner area) to place a pin.
  const n0 = mock.log.length;
  await page.mouse.click(cv.x + 40, cv.y + 60);
  const pop = page.locator("dialog.editor .ed-pin-pop");
  await pop.waitFor({ state: "visible", timeout: 5000 });
  check(A, "clicking the map opens the new-pin popover with Name focused", (await pop.locator("strong").textContent()) === "New pin" && (await page.evaluate(() => document.activeElement?.getAttribute("name"))) === "pin-name");
  // The tool buttons' pressed state is redrawn on the editor's next frame, which can lag on a loaded CI runner.
  await page.waitForFunction(() => !document.querySelector('dialog.editor button.tool[aria-pressed="true"]'), null, { timeout: 3000 }).catch(() => {});
  const pressed = await page.$$eval('dialog.editor button.tool[aria-pressed="true"]', (bs) => bs.map((b) => b.dataset.tool));
  check(A, "while Pin is on, no drawing tool shows as pressed", pressed.length === 0, pressed.join(", "));
  const pr = await pop.boundingBox();
  check(A, "the popover is beside the new pin, not over it", pr.x > cv.x + 40 + 10 || pr.x + pr.width < cv.x + 40 - 10, JSON.stringify(pr));
  await page.focus('dialog.editor [data-kind="city"]');
  await page.keyboard.press("ArrowRight");
  check(A, "arrow keys move through the kinds", (await pop.locator('[data-kind="town"]').getAttribute("aria-checked")) === "true" && (await page.evaluate(() => document.activeElement?.getAttribute("data-kind"))) === "town");
  await pop.locator('[data-kind="city"]').click();
  // Two fingers still pinch-zoom while the tool is on.
  const v0 = await page.evaluate(() => document.querySelector("dialog.editor").wgeEditor.view());
  const k0 = v0.k;
  await page.evaluate(([x, y]) => {
    const c = document.querySelector("dialog.editor canvas.ed-canvas");
    const ev = (type, id, dx) => c.dispatchEvent(new PointerEvent(type, { pointerId: id, button: 0, clientX: x + dx, clientY: y, bubbles: true, cancelable: true, pointerType: "touch" }));
    ev("pointerdown", 11, -40);
    ev("pointerdown", 12, 40);
    for (let i = 1; i <= 5; i++) {
      ev("pointermove", 11, -40 - i * 10);
      ev("pointermove", 12, 40 + i * 10);
    }
    ev("pointerup", 11, -90);
    ev("pointerup", 12, 90);
  }, [cv.x + 400, cv.y + 300]);
  const k1 = await page.evaluate(() => document.querySelector("dialog.editor").wgeEditor.view().k);
  await page.evaluate((v) => document.querySelector("dialog.editor").wgeEditor.setView(v.cx, v.cy, v.k), v0);
  await page.waitForTimeout(200);
  check(A, "a two-finger pinch zooms the map while Pin is on", k1 > k0 * 1.3, `${k0} -> ${k1}`);
  check(A, "…and the pinch does not place a pin", (await pop.locator("strong").textContent()) === "New pin");
  check(A, "the status line names the Pin mode", /^Pin · click the map/.test((await page.textContent("dialog.editor .ed-status")) ?? ""), await page.textContent("dialog.editor .ed-status"));
  check(A, "kinds are a radiogroup of chips", (await pop.locator('[role=radiogroup] [role=radio]').count()) === 10);
  await pop.locator('input[name="pin-name"]').fill("Editor Port");
  for (const [w, hgt] of [[1440, 900], [768, 900], [375, 800]])
    for (const scheme of ["light", "dark"]) {
      await page.setViewportSize({ width: w, height: hgt });
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(OUT, `editor-pin-tool-${w}-${scheme}.png`) });
      if (w === 375 && scheme === "light") {
        const sv = await pop.locator('[data-act="pin-save"]').boundingBox();
        check(A, "at 375 the sheet's Save pin button is in view", !!sv && sv.y + sv.height <= 800 && sv.y >= 0, JSON.stringify(sv));
      }
    }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForTimeout(300);
  await pop.locator('[data-kind="port"]').click();
  check(A, "choosing a kind checks its chip", (await pop.locator('[data-kind="port"]').getAttribute("aria-checked")) === "true" && (await pop.locator('[data-kind="city"]').getAttribute("aria-checked")) === "false");
  check(A, "there is no choice of where the pin belongs: it goes on the open map", (await pop.locator("select").count()) === 0);
  await pop.locator('input[name="pin-link"]').fill("http://not-https.example/x");
  const nBad = mock.log.length;
  await pop.locator('[data-act="pin-save"]').click();
  await page.waitForTimeout(200);
  check(A, "a link that isn't https is refused", /https/.test((await pop.locator(".error").textContent()) ?? "") && mock.log.length === nBad, await pop.locator(".error").textContent());
  await pop.locator('input[name="pin-link"]').fill(NOTE);
  await pop.locator('[data-act="pin-save"]').click();
  await waitCommit(page, n0);
  const c = mock.log.slice(n0);
  check(A, "Save pin is one commit of just that pin (the map isn't saved)", c.length === 1 && c[0].changes.length === 1 && c[0].changes[0].path === "content/pins/editor-port.json", JSON.stringify(c.map((x) => x.changes.map((y) => y.path))));
  const f = onBranch("content/pins/editor-port.json");
  const p = f?.properties;
  check(A, "the file has the popover's values", p?.name === "Editor Port" && p.kind === "port" && p.region === "landmark-disc" && p.link === NOTE && p.slot === SLOT.slug && p.createdBy?.login === "Flanz1" && p.updatedBy?.login === "Flanz1", JSON.stringify(p));
  check(A, "the popover closes after saving", !(await pop.isVisible()));
  // Place another: it starts with the last kind.
  await page.mouse.click(cv.x + 90, cv.y + 60);
  await pop.waitFor({ state: "visible" });
  check(A, "the next pin starts with the last kind", (await pop.locator('[data-kind="port"]').getAttribute("aria-checked")) === "true");
  // Unsaved changes ask before they are lost.
  await pop.locator('input[name="pin-name"]').fill("Half done");
  await tool.click();
  await page.waitForSelector("dialog.small-dlg.danger[open]");
  check(A, "turning the tool off asks before dropping an unsaved pin", /Unsaved pin/.test((await page.textContent("dialog.small-dlg.danger[open]")) ?? ""));
  await page.click("dialog.small-dlg.danger[open] button:has-text('Keep editing')");
  check(A, "Keep editing leaves the popover as it was", (await pop.isVisible()) && (await pop.locator('input[name="pin-name"]').inputValue()) === "Half done");
  const nm = mock.log.length;
  await pop.locator('[data-act="pin-save"]').click();
  await waitCommit(page, nm);
  check(A, "…and saving it puts it on the open map too", onBranch("content/pins/half-done.json")?.properties.region === "landmark-disc", JSON.stringify(onBranch("content/pins/half-done.json")?.properties));
  // Click a pin to edit it, drag to move it.
  const [px, py] = await toScreen(...onBranch("content/pins/editor-port.json").geometry.coordinates);
  await page.mouse.click(cv.x + px, cv.y + py);
  await pop.waitFor({ state: "visible" });
  check(A, "clicking a pin opens it for editing", (await pop.locator('input[name="pin-name"]').inputValue()) === "Editor Port" && (await pop.locator("strong").textContent()) === "Pin");
  const n1 = mock.log.length;
  await page.mouse.move(cv.x + px, cv.y + py);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(cv.x + px + (40 * i) / 6, cv.y + py + (20 * i) / 6);
  await page.mouse.up();
  check(A, "dragging a pin moves it without saving yet", mock.log.length === n1);
  await pop.locator('[data-act="pin-save"]').click();
  await waitCommit(page, n1);
  const g = onBranch("content/pins/editor-port.json");
  check(A, "Save pin writes the new position and keeps who placed it", g.geometry.coordinates[0] !== f.geometry.coordinates[0] && g.properties.created === p.created, JSON.stringify(g.geometry));
  // Delete.
  const n2 = mock.log.length;
  await page.mouse.click(cv.x + (await toScreen(...g.geometry.coordinates))[0], cv.y + (await toScreen(...g.geometry.coordinates))[1]);
  await pop.waitFor({ state: "visible" });
  await pop.locator('[data-act="pin-delete"]').click();
  await page.click("dialog.small-dlg.danger[open] button:has-text('Delete pin')");
  await waitCommit(page, n2);
  check(A, "Delete pin removes the file in one commit", !onBranch("content/pins/editor-port.json") && mock.log.length === n2 + 1);
  // Tidy up: the second pin goes too.
  const [hx, hy] = await toScreen(...onBranch("content/pins/half-done.json").geometry.coordinates);
  await page.mouse.click(cv.x + hx, cv.y + hy);
  await pop.waitFor({ state: "visible" });
  const n3 = mock.log.length;
  await pop.locator('[data-act="pin-delete"]').click();
  await page.click("dialog.small-dlg.danger[open] button:has-text('Delete pin')");
  await waitCommit(page, n3);
  // Escape leaves the tool.
  await page.keyboard.press("Escape");
  check(A, "Escape turns the tool off", (await tool.getAttribute("aria-pressed")) === "false");
  await page.screenshot({ path: path.join(OUT, "editor-pin-tool.png") });
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(A, "a contributor", async () => {
  const { ctx, page, errors } = await adminPage("carto-ann");
  await openEditor(page, "ann-map");
  await edTab(page, "pins");
  await page.click('dialog.editor [data-own-pin="owner-on-ann"]');
  const pop = page.locator("dialog.editor .ed-pin-pop");
  await pop.waitFor({ state: "visible", timeout: 5000 });
  check(A, "can open someone else's pin on their map but not change or delete it", (await pop.locator('input[name="pin-name"]').isDisabled()) && (await pop.locator('[data-act="pin-delete"]').count()) === 0);
  await pop.locator('[data-act="pin-close"]').click();
  await page.screenshot({ path: path.join(OUT, "admin-contributor.png") });
  const tool = page.locator('dialog.editor [data-act="pin-tool"]');
  if ((await tool.getAttribute("aria-pressed")) !== "true") await tool.click();
  const cv = await page.locator("dialog.editor canvas.ed-canvas").boundingBox();
  const n0 = mock.log.length;
  await page.mouse.click(cv.x + 60, cv.y + 80);
  await pop.waitFor({ state: "visible", timeout: 5000 });
  await pop.locator('input[name="pin-name"]').fill("Ann's Camp");
  await pop.locator('[data-act="pin-save"]').click();
  await waitCommit(page, n0);
  const f = onBranch("content/pins/ann-s-camp.json");
  check(A, "can place their own pin on their map", f?.properties.createdBy.login === "carto-ann" && f.properties.name === "Ann's Camp" && f.properties.region === "ann-map", JSON.stringify(f?.properties));
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(A, "the map preview shows the map's pins and those of its layers that start on", async () => {
  const { ctx, page, errors } = await adminPage("Flanz1");
  await pickRegion(page, "landmark-disc");
  await page.waitForSelector('[data-region="landmark-disc"] [data-action="preview"]', { timeout: 15000 });
  await pickRegion(page, "landmark-disc");
  await page.click('#r-inspector .rcard[data-region="landmark-disc"] [data-action="preview"]');
  let frame = page.frameLocator("dialog[open] iframe.rp-frame");
  // The region's own pin shows, though the pins aren't part of the preview page.
  await frame.locator('.wpin[data-name="Magenta Harbour"]').waitFor({ state: "attached", timeout: 30000 });
  check(A, "the map preview draws the map's own pins", (await frame.locator(".wpin:not(.wcl)").count()) === 1);
  await page.click("dialog.rpreview .pv-head button");
  await pickRegion(page, "groupy");
  await page.click('#r-inspector .rcard[data-region="groupy"] [data-action="preview"]');
  frame = page.frameLocator("dialog[open] iframe.rp-frame");
  await frame.locator('.wpin[data-name="Old Ruin"]').waitFor({ state: "attached", timeout: 30000 });
  await page.waitForTimeout(500);
  const names = await frame.locator(".wpin:not(.wcl)").evaluateAll((els) => els.filter((b) => !b.hidden).map((b) => b.dataset.name));
  check(A, "…and the pins of its layers that start on, not of those that start off", JSON.stringify(names) === JSON.stringify(["Old Ruin"]), names.join(", "));
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(A, "Legend names… in the Pins section sets the open map's own pinLegend", async () => {
  const { ctx, page, errors } = await adminPage("Flanz1");
  await openEditor(page, "landmark-disc");
  await edTab(page, "pins");
  const btn = page.locator('dialog.editor .ed-pins-tools [data-action="legend-names"]');
  check(A, "the Pins section has one Legend names… button", (await btn.count()) === 1 && (await btn.isVisible()));
  for (const [w, h] of [[375, 800], [1440, 900]])
    for (const scheme of ["light", "dark"]) {
      await page.setViewportSize({ width: w, height: h });
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(300);
      await edTab(page, "pins");
      await page.screenshot({ path: path.join(OUT, `legend-names-${w}-${scheme}-button.png`) });
    }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await edTab(page, "pins");
  await btn.click();
  const dlg = page.locator("dialog.legend-dlg[open]");
  await dlg.waitFor();
  check(A, "one input per kind plus the title, default names as placeholders", (await dlg.locator("input").count()) === 11 && (await dlg.locator('input[data-field="legend-kind-temple"]').getAttribute("placeholder")) === "Temple or shrine");
  for (const scheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(OUT, `legend-names-1440-${scheme}-modal.png`) });
  }
  await page.emulateMedia({ colorScheme: "light" });
  await dlg.locator('input[data-field="legend-title"]').fill("Places of note");
  await dlg.locator('input[data-field="legend-kind-city"]').fill("Settlement");
  await dlg.locator('[data-action="confirm-legend"]').click();
  await page.waitForTimeout(300);
  check(A, "the button shows the words are set", /✓/.test((await btn.textContent()) ?? "") && /custom names set/.test((await btn.getAttribute("aria-label")) ?? ""));
  const n0 = mock.log.length;
  await page.click("dialog.editor .ed-save");
  await waitCommit(page, n0);
  const r = onBranch("content/regions/landmark-disc.json");
  check(A, "saved on the map as its own pinLegend", JSON.stringify(r?.properties.pinLegend) === JSON.stringify({ title: "Places of note", kinds: { city: "Settlement" } }), JSON.stringify(r?.properties.pinLegend));
  await btn.click();
  await dlg.waitFor();
  check(A, "reopening shows the saved words", (await dlg.locator('input[data-field="legend-kind-city"]').inputValue()) === "Settlement");
  await dlg.locator('[data-action="reset-legend"]').click();
  await dlg.locator('[data-action="confirm-legend"]').click();
  await page.waitForTimeout(300);
  check(A, "Reset all takes the mark off the button", !/✓/.test((await btn.textContent()) ?? ""), (await btn.textContent()) ?? "");
  const n1 = mock.log.length;
  await page.click("dialog.editor .ed-save");
  await waitCommit(page, n1);
  const cleared = onBranch("content/regions/landmark-disc.json");
  check(A, "Reset all then Save clears the words", mock.log.length > n1 && !!cleared && cleared.properties.pinLegend === undefined, `${mock.log.length - n1} commit(s); ${JSON.stringify(cleared?.properties.pinLegend)}`);
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await browser.close();
site.close();
await finish(OUT);
