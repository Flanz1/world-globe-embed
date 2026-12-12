// e2e-suite: roots=VIEWER,src/viewer/routes.ts,src/viewer/route-load.ts,src/admin/routes.ts,src/admin/editor/route-tool.ts,src/admin/pins.ts,src/admin/trash.ts cut=src/admin/session.ts,src/admin/github.ts,src/shared/access.ts,src/shared/categories.ts weight=7
/**
 * Browser checks for routes (lines that belong to a map, like its pins), in headless Chromium.
 *
 *   npm run e2e -- routes
 *
 * 1. Embeds, flat and globe: no ?routes (or routes=0) fetches nothing and draws nothing; routes=1 draws every
 *    route, routes=<kind> only that kind, pins=<map> and pins=region:<map> that map's routes; a map's own embed
 *    shows its routes by default (and pins=0 hides them), a region shows its layers' routes and hides them with the
 *    layer's switch; a route's handle is reachable by keyboard and its card shows the kind, its map, the length and
 *    travel time; clicking the line opens it too; the legend's kind switches hide and show a kind.
 * 2. Admin, in the region editor: the Route tool next to Pin draws a route on the open map (click, double-click to
 *    finish; Backspace, Esc), saves it as one commit with its years, drags a point, inserts one from a midpoint,
 *    deletes one with Alt+click, snaps to a pin, deletes the route; the Routes section lists, opens and moves the
 *    map's routes; a never-saved map asks to be saved first; a contributor can't change someone else's route.
 * 3. Regions tab: a map's card counts its routes; changing its id, deleting it and restoring it take its routes along.
 *
 * Screenshots and report.json go to .e2e/routes/. Exits non-zero if any check fails.
 */
import { mkdir } from "node:fs/promises";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { makeFixture, SLOT, DISC, edTab } from "./lib/fixture.mjs";
import { MockGitHub } from "./lib/mock-github.mjs";
import { port } from "./lib/ports.mjs";
import { newMap, openRecentlyDeleted, pickRegion } from "./lib/regions-ui.mjs";
import { useAdminApi } from "./admin-api.mjs";
import { adminPages, branchReader, commitWaiter, launchBrowser, ready, recorder, serveDir } from "./lib/harness.mjs";

const OUT = path.resolve(".e2e/routes");
const BRANCH = "test/routes";
const SITE = `http://localhost:${port(4173)}`;
await mkdir(OUT, { recursive: true });

const { check, step, finish } = recorder({ grouped: true });

/* ── Fixture: routes on the alignment slot (one across ±180°) on three maps, a region with one as a layer, a pin to snap to ── */
const OWNER = { id: 45669787, login: "Flanz1" };
const ANN = { id: 5002, login: "carto-ann" };
const NOTE = "https://garmeley.example/Roads/Kings-Road";
const route = (id, name, kind, coordinates, region, extra = {}) => ({
  $schema: "../../schema/route.schema.json",
  type: "Feature",
  id,
  properties: { slot: SLOT.slug, map: "landmarks", name, kind, region, createdBy: OWNER, created: "2026-12-01T10:00:00Z", updatedBy: OWNER, updated: "2026-12-01T10:00:00Z", ...extra },
  geometry: { type: Array.isArray(coordinates[0][0]) ? "MultiLineString" : "LineString", coordinates },
});
const SEED = [
  route("kings-road", "The King's Road", "road", [[-60, 10], [-20, 10], [10, 20]], "landmark-disc", { description: "Paved in the old empire.", link: NOTE }),
  route("silk-way", "Silk Way", "trade", [[100, 30], [140, 30]], "trade"),
  route("dateline-sea", "Dateline Sea Lane", "sea", [[165, -5], [-165, -5]], "landmark-disc"),
  route("great-river", "Great River", "river", [[[-100, -40], [-80, -20]], [[-78, -18], [-70, -10]]], "landmark-disc"),
  route("red-march", "Red March", "march", [[40, -30], [70, -35]], "trade", { color: "#ff3300" }),
  route("owner-on-ann", "Owner's Path", "pilgrimage", [[100, -40], [110, -45]], "ann-map"),
];
/** A map with no parts (it holds pins and routes only). */
const map = (id, name, by = OWNER) => ({
  $schema: "../../schema/region.schema.json",
  type: "Feature",
  id,
  properties: { name, slot: SLOT.slug, map: "landmarks", color: "#c0392b", createdBy: by, created: "2026-11-14T10:00:00Z", updatedBy: by, updated: "2026-11-14T10:00:00Z" },
  geometry: { type: "MultiPolygon", coordinates: [] },
});
const dir = await makeFixture({ quiet: true });
const put = (rel, data) => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), JSON.stringify(data, null, 2) + "\n");
};
{
  const sf = path.join(dir, "content/slots.json");
  const slots = JSON.parse(readFileSync(sf, "utf8"));
  slots.slots[SLOT.slug].radius = 6371;
  slots.slots[SLOT.slug].travel = [{ label: "On foot", kmPerDay: 30 }];
  writeFileSync(sf, JSON.stringify(slots, null, 2) + "\n");
}
put("content/regions/trade.json", map("trade", "Trade"));
put("content/regions/ann-map.json", map("ann-map", "Ann's map", ANN));
{
  // A region with the Trade map as a layer that starts on.
  const gf = JSON.parse(readFileSync(path.join(dir, "content/regions/dateline-box.json"), "utf8"));
  gf.id = "layered";
  delete gf.properties.under;
  gf.properties.name = "Layered";
  gf.properties.layerGroups = [{ name: "Trade", regions: [{ id: "trade" }], on: true }];
  put("content/regions/layered.json", gf);
}
for (const r of SEED) put(`content/routes/${r.id}.json`, r);
put("content/pins/harbour.json", { $schema: "../../schema/pin.schema.json", type: "Feature", id: "harbour", properties: { slot: SLOT.slug, map: "landmarks", name: "Harbour", kind: "port", region: "landmark-disc", createdBy: OWNER, updatedBy: OWNER }, geometry: { type: "Point", coordinates: [DISC.lon, DISC.lat] } });
// A pin on another map: "Show other pins" (which brings other maps' routes along) is only on offer when the slot has one.
put("content/pins/camp.json", { $schema: "../../schema/pin.schema.json", type: "Feature", id: "camp", properties: { slot: SLOT.slug, map: "landmarks", name: "Camp", kind: "town", region: "ann-map", createdBy: ANN, updatedBy: ANN }, geometry: { type: "Point", coordinates: [-120, 40] } });
const accessFile = path.join(dir, "content/access.json");
const access = JSON.parse(readFileSync(accessFile, "utf8"));
access.users.push({ id: ANN.id, login: ANN.login, permissions: ["regions"] });
writeFileSync(accessFile, JSON.stringify(access, null, 2) + "\n");
execFileSync("npm", ["run", "build"], { shell: process.platform === "win32", cwd: dir, env: { ...process.env, VITE_CONTENT_BRANCH: BRANCH }, stdio: "pipe" });
const DIST = path.join(dir, "dist");
console.log(`Fixture: ${dir}`);

const site = serveDir(DIST, port(4173));
const browser = await launchBrowser();

/* ═════════════ 1. Embeds ═════════════ */
const E = "embed";
await step(E, "route file", async () => {
  const f = JSON.parse(readFileSync(path.join(DIST, "routes", `${SLOT.slug}.json`), "utf8"));
  check(E, "the build writes routes/<slot>.json with every route and its map", f.routes.length === SEED.length && f.routes.some((r) => r.id === "great-river" && r.lines.length === 2 && r.region === "landmark-disc"), JSON.stringify(f).slice(0, 200));
  check(E, "…the names of the maps they belong to", JSON.stringify(f.regions.map((m) => m.id)) === '["ann-map","landmark-disc","trade"]', JSON.stringify(f.regions));
  check(E, "…without who drew them", !JSON.stringify(f).includes("createdBy") && !JSON.stringify(f).includes("Flanz1"));
  const page = readFileSync(path.join(DIST, "v", SLOT.slug, "index.html"), "utf8");
  check(E, "the slot page inlines which kinds and maps have routes", page.includes('"routes":{"k":["road","trade","river","sea","march","pilgrimage"],"m":["ann-map","landmark-disc","trade"]}'));
  // The region index entry: from `"<id>":{"c":` to the next one.
  const entry = (id) => {
    const at = page.indexOf(`"${id}":{"c":`);
    return at < 0 ? "" : page.slice(at, at + 2000).split(/,"[\w-]+":\{"c":/)[0];
  };
  check(E, "a map with routes but no pins shows them with itself (rp)", entry("trade").includes('"rp":["trade"]') && entry("layered").includes('"rp":["trade"]'), entry("layered").slice(0, 300));
});

/** Routes with a visible keyboard handle, and the ids of all routes drawn (handles exist for every route shown). */
const shownIds = (page) => page.$$eval(".wrt-btn", (bs) => bs.map((b) => b.dataset.route).sort());
/** How many pixels of the route canvas are painted. */
const inked = (page) =>
  page.evaluate(() => {
    const cv = document.querySelector(".wrt-cv");
    if (!cv) return 0;
    const d = cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
    return n;
  });

for (const view of ["flat", "globe"]) {
  await step(E, `${view} embed`, async () => {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 520 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errors = [];
    const requests = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    ctx.on("request", (r) => requests.push(r.url()));

    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}`);
    await ready(page);
    await page.waitForTimeout(400);
    check(E, `${view}: no routes without ?routes, and nothing fetched for them`, (await page.locator(".wrt-cv").count()) === 0 && !requests.some((u) => /\/routes\/|\/routes-[\w-]+\.js/.test(u)), requests.filter((u) => /routes/.test(u)).join(" "));
    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}&routes=0`);
    await ready(page);
    await page.waitForTimeout(300);
    check(E, `${view}: routes=0 shows none`, (await page.locator(".wrt-cv").count()) === 0);

    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}&routes=1`);
    await ready(page);
    await page.waitForSelector(".wrt-cv", { timeout: 15000 });
    await page.waitForTimeout(500);
    check(E, `${view}: routes=1 draws every route`, JSON.stringify(await shownIds(page)) === JSON.stringify(SEED.map((r) => r.id).sort()) && (await inked(page)) > 500, `${await shownIds(page)} · ${await inked(page)} px`);
    check(E, `${view}: the route canvas sits below the pins' layer and above the map`, await page.evaluate(() => {
      const cv = document.querySelector(".wrt-cv");
      const map = document.querySelector("canvas:not(.wrt-cv)");
      return !!cv && !!map && !!(map.compareDocumentPosition(cv) & Node.DOCUMENT_POSITION_FOLLOWING);
    }));
    await page.screenshot({ path: path.join(OUT, `embed-${view}-all.png`) });

    // Keyboard: Tab reaches a route's handle; Enter opens its card with the length and travel time.
    const btn = page.locator(".wrt-btn:not([hidden])").first();
    const id = await btn.getAttribute("data-route");
    await btn.focus();
    await page.keyboard.press("Enter");
    const card = page.locator(".wrt-card");
    await card.waitFor({ state: "visible", timeout: 5000 });
    const text = (await card.textContent()) ?? "";
    const want = SEED.find((r) => r.id === id);
    check(E, `${view}: a route's handle opens its card by keyboard`, text.includes(want.properties.name), text);
    check(E, `${view}: the card shows the length in km and mi, and the travel time`, /Length\s*[\d,.]+\s*km \([\d,.]+\s*mi\)/.test(text) && /Travel time\s*On foot: /.test(text), text);
    await page.keyboard.press("Escape");
    check(E, `${view}: Esc closes the card and gives focus back`, (await card.isHidden()) && (await page.evaluate(() => document.activeElement?.dataset.route ?? "")) === id);

    // A click on the line (at a handle, which sits on it, where nothing else covers the map) opens the card too.
    const spot = await page.evaluate(() => {
      for (const b of document.querySelectorAll(".wrt-btn:not([hidden])")) {
        const r = b.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        if (x > 2 && y > 2 && x < innerWidth - 2 && y < innerHeight - 2 && document.elementFromPoint(x, y)?.tagName === "CANVAS") return { id: b.dataset.route, x, y };
      }
      return null;
    });
    check(E, `${view}: a route handle is clear of the legend and buttons`, !!spot);
    const clicked = SEED.find((r) => r.id === spot?.id);
    if (spot) {
      await page.mouse.click(spot.x, spot.y);
      await card.waitFor({ state: "visible", timeout: 5000 });
      check(E, `${view}: clicking a route opens its card`, ((await card.textContent()) ?? "").includes(clicked.properties.name));
      check(E, `${view}: …and not the map card under it`, (await page.locator(".wfact:not([hidden])").count()) === 0);
    }
    await page.screenshot({ path: path.join(OUT, `embed-${view}-card.png`) });
    if (await card.isVisible()) await card.locator(".x").click();
    // The note link, on the one seeded route that has it (the King's Road), whichever handle the click above found.
    // Its handle's own click (what Enter does) opens the card, even when the globe has turned the handle out of view.
    await card.waitFor({ state: "hidden", timeout: 5000 });
    await page.locator('.wrt-btn[data-route="kings-road"]').evaluate((b) => b.click());
    await card.waitFor({ state: "visible", timeout: 5000 });
    const link = card.locator("a");
    check(E, `${view}: the note link is https and opens in a new tab`, ((await card.textContent()) ?? "").includes("The King's Road") && (await link.count()) === 1 && (await link.getAttribute("href")) === NOTE && (await link.getAttribute("target")) === "_blank", `${await link.count()} link(s): ${await link.first().getAttribute("href", { timeout: 1000 }).catch(() => "none")}`);
    await card.locator(".x").click();

    // The legend's kind switches.
    const chip = page.locator('.wrl-chip[data-kind="sea"]');
    check(E, `${view}: the legend lists the kinds`, (await page.locator(".wrl-chip").count()) === 6);
    await chip.click();
    await page.waitForTimeout(200);
    check(E, `${view}: switching a kind off hides its routes`, (await chip.getAttribute("aria-pressed")) === "false" && (await page.locator('.wrt-btn[data-route="dateline-sea"]').isHidden()));
    await chip.click();

    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}&routes=sea`);
    await ready(page);
    await page.waitForSelector(".wrt-cv", { timeout: 15000 });
    await page.waitForTimeout(300);
    // On the globe the lane may be on the far side, so only the flat map is checked for ink.
    check(E, `${view}: routes=sea draws only sea lanes (across ±180°)`, JSON.stringify(await shownIds(page)) === '["dateline-sea"]' && (view === "globe" || (await inked(page)) > 50));

    for (const q of ["pins=trade", "pins=region:trade"]) {
      await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}&${q}`);
      await ready(page);
      await page.waitForSelector(".wrt-cv", { timeout: 15000 });
      await page.waitForTimeout(300);
      check(E, `${view}: ${q} draws that map's routes`, JSON.stringify(await shownIds(page)) === '["red-march","silk-way"]', String(await shownIds(page)));
    }
    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}&pins=1`);
    await ready(page);
    await page.waitForTimeout(600);
    check(E, `${view}: pins=1 doesn't turn routes on`, (await page.locator(".wrt-cv").count()) === 0);

    // A map's own embed: its routes by default; pins=0 hides them.
    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}&region=trade`);
    await ready(page);
    await page.waitForSelector(".wrt-cv", { timeout: 15000 });
    await page.waitForTimeout(300);
    check(E, `${view}: a map's embed shows its own routes`, JSON.stringify(await shownIds(page)) === '["red-march","silk-way"]', String(await shownIds(page)));
    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}&region=trade&pins=0`);
    await ready(page);
    await page.waitForTimeout(600);
    check(E, `${view}: …and pins=0 hides them`, (await page.locator(".wrt-cv").count()) === 0);

    // A region with the map as a layer: its routes show, and hide with the layer's switch.
    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}&region=layered&lon=120&lat=30&zoom=1`);
    await ready(page);
    await page.waitForSelector(".wrt-cv", { timeout: 15000 });
    await page.waitForSelector(".rlayers label", { timeout: 15000 });
    const silk = page.locator('.wrt-btn[data-route="silk-way"]');
    /** Waits (up to 5 s) for the Silk Way handle to be shown or hidden: the layer switch applies on the next rendered frame. */
    const silkHidden = (want) =>
      page.waitForFunction((w) => document.querySelector('.wrt-btn[data-route="silk-way"]')?.hidden === w, want, { timeout: 5000 }).catch(() => {});
    await silkHidden(false);
    check(E, `${view}: a map shows its layer map's routes`, JSON.stringify(await shownIds(page)) === '["red-march","silk-way"]' && !(await silk.evaluate((b) => b.hidden)), String(await shownIds(page)));
    await page.locator(".rlayers label", { hasText: "Trade" }).locator("input").uncheck();
    await silkHidden(true);
    check(E, `${view}: switching the layer off hides its routes`, await silk.evaluate((b) => b.hidden));
    await page.locator(".rlayers label", { hasText: "Trade" }).locator("input").check();
    await silkHidden(false);
    check(E, `${view}: …and on again shows them`, !(await silk.evaluate((b) => b.hidden)));
    await silk.focus();
    await page.keyboard.press("Enter");
    await card.waitFor({ state: "visible", timeout: 5000 });
    check(E, `${view}: the card names the route's map`, /Trade/.test((await card.locator(".kind").textContent()) ?? ""), await card.locator(".kind").textContent());

    for (const scheme of ["light", "dark"]) {
      await page.setViewportSize({ width: 375, height: 640 });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}&routes=1`);
      await ready(page);
      await page.waitForSelector(".wrt-cv", { timeout: 15000 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(OUT, `embed-${view}-375-${scheme}.png`) });
    }
    check(E, `${view}: no page errors`, errors.length === 0, errors.join(" | "));
    await ctx.close();
  });
}

/* ═════════════ 2. Admin: the region editor's Route tool ═════════════ */
const A = "admin";
const mock = new MockGitHub({ root: dir, branches: ["main", BRANCH] });
const adminPage = adminPages({ browser, mock, useAdminApi, site: SITE, branch: BRANCH });
const waitCommit = commitWaiter(mock);
const onBranch = branchReader(mock, BRANCH);
const points = (f) => (f?.geometry.type === "LineString" ? f.geometry.coordinates : f?.geometry.coordinates.flat() ?? []);
async function openEditor(page, id) {
  await pickRegion(page, id);
  await page.click(`#r-inspector .rcard[data-region="${id}"] [data-action="edit"]`);
  await page.waitForSelector("dialog.editor[open]");
  await page.waitForTimeout(400);
}
const canvasBox = (page) => page.locator("dialog.editor canvas.ed-canvas").boundingBox();
const pop = (page) => page.locator("dialog.editor .ed-route-pop");
const tool = (page) => page.locator('dialog.editor [data-act="route-tool"]');
/** Where the open route's points and midpoints are, in page pixels. */
const handles = (page) =>
  page.evaluate(() => {
    const c = document.querySelector("dialog.editor canvas.ed-canvas");
    const r = c.getBoundingClientRect();
    const w = c.wgeRoutes;
    return { points: w.points().map(([x, y]) => [r.left + x, r.top + y]), mids: w.mids().map(([x, y]) => [r.left + x, r.top + y]) };
  });

await step(A, "the Route tool draws, edits and deletes a route on the open map", async () => {
  const { ctx, page, errors } = await adminPage("Flanz1");
  await openEditor(page, "landmark-disc");
  const acts = await page.$$eval("dialog.editor .ed-rail button[data-act]", (bs) => bs.map((b) => b.dataset.act));
  check(A, "the rail has a Route tool right after Pin, off at first", acts.indexOf("route-tool") === acts.indexOf("pin-tool") + 1 && (await tool(page).getAttribute("aria-pressed")) === "false", acts.join(","));
  await tool(page).click();
  check(A, "turning it on presses it", (await tool(page).getAttribute("aria-pressed")) === "true");
  await page.waitForFunction(() => /^Route · /.test(document.querySelector("dialog.editor .ed-status")?.textContent ?? ""), null, { timeout: 3000 }).catch(() => {});
  check(A, "the status line names the Route mode", /^Route · click the map/.test((await page.textContent("dialog.editor .ed-status")) ?? ""), await page.textContent("dialog.editor .ed-status"));
  const cv = await canvasBox(page);
  const at = (fx, fy) => [cv.x + cv.width * fx, cv.y + cv.height * fy];

  // Esc cancels a new line.
  await page.mouse.click(...at(0.2, 0.3));
  await pop(page).waitFor({ state: "visible", timeout: 5000 });
  check(A, "clicking the map starts a route and shows how to draw it", /Double-click or Enter finishes/.test((await pop(page).textContent()) ?? ""));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  check(A, "Esc cancels the new route and keeps the tool on", !(await pop(page).isVisible()) && (await tool(page).getAttribute("aria-pressed")) === "true");

  // Click, click, Backspace, click, double-click: four points.
  await page.mouse.click(...at(0.2, 0.3));
  await page.mouse.click(...at(0.28, 0.25));
  await page.mouse.click(...at(0.3, 0.45));
  await page.keyboard.press("Backspace");
  await page.mouse.click(...at(0.35, 0.3));
  await page.mouse.dblclick(...at(0.42, 0.25));
  await page.waitForSelector("dialog.editor .rt-form input[name=route-name]");
  const len = () => page.textContent("dialog.editor .rt-form .rt-len");
  check(A, "double-click finishes the line and the form counts its points", /^4 points/.test((await len()) ?? ""), await len());
  check(A, "…and shows its length (the slot has a radius)", /km \([\d,.]+\s*mi\)/.test((await len()) ?? ""));
  check(A, "Name has focus after finishing", (await page.evaluate(() => document.activeElement?.getAttribute("name"))) === "route-name");
  check(A, "kinds are a radiogroup of the seven kinds", (await pop(page).locator("[role=radiogroup] [role=radio]").count()) === 7);
  check(A, "there is no choice of map: the route goes on the open map", (await pop(page).locator("select").count()) === 0);
  await pop(page).locator("input[name=route-name]").fill("Test Road");
  await pop(page).locator('[data-kind="trade"]').click();
  await pop(page).locator('input[name="route-link"]').fill("http://not-https.example/x");
  const n0 = mock.log.length;
  await pop(page).locator('[data-action="save-route"]').click();
  await page.waitForTimeout(200);
  check(A, "a link that isn't https is refused", /https/.test((await pop(page).locator(".error").textContent()) ?? "") && mock.log.length === n0);
  await pop(page).locator('input[name="route-link"]').fill(NOTE);
  // The years: a wrong order is refused, then fixed.
  await pop(page).locator('input[name="from"]').fill("1300");
  await pop(page).locator('input[name="to"]').fill("1200");
  check(A, "years in the wrong order are flagged", /must come after/.test((await pop(page).locator(".dates-error").textContent()) ?? ""));
  await pop(page).locator('input[name="from"]').fill("1200");
  await pop(page).locator('input[name="to"]').fill("1300");
  await pop(page).locator('[data-action="save-route"]').click();
  await waitCommit(page, n0);
  let c = mock.log.slice(n0);
  check(A, "Save route is one commit changing only content/routes/test-road.json", c.length === 1 && c[0].branch === BRANCH && c[0].changes.length === 1 && c[0].changes[0].path === "content/routes/test-road.json", JSON.stringify(c.map((x) => x.changes.map((y) => y.path))));
  let f = onBranch("content/routes/test-road.json");
  check(A, "the file has the form's values and the open map", f?.properties.name === "Test Road" && f.properties.kind === "trade" && f.properties.region === "landmark-disc" && f.properties.link === NOTE && f.properties.from === 1200 && f.properties.to === 1300 && f.geometry.type === "LineString" && f.geometry.coordinates.length === 4, JSON.stringify(f?.properties));
  check(A, "…drawn by and saved by the signed-in person", f?.properties.createdBy?.login === "Flanz1" && f?.properties.updatedBy?.login === "Flanz1");
  check(A, "the route stays open after saving", (await pop(page).isVisible()) && (await pop(page).locator('[data-action="delete-route"]').count()) === 1);
  const before = points(f);

  // Edit: drag the second point, drag a midpoint to insert one, Alt+click to delete the last.
  let hs = await handles(page);
  const p2 = hs.points[1];
  await page.mouse.move(...p2);
  await page.mouse.down();
  await page.mouse.move(p2[0] + 10, p2[1] - 30, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  hs = await handles(page);
  const mid = hs.mids[hs.mids.length - 1];
  await page.mouse.move(...mid);
  await page.mouse.down();
  await page.mouse.move(mid[0], mid[1] + 40, { steps: 4 });
  await page.mouse.up();
  check(A, "dragging a midpoint adds a point", /^5 points/.test((await len()) ?? ""), await len());
  await page.waitForTimeout(100);
  hs = await handles(page);
  const last = hs.points[hs.points.length - 1];
  await page.keyboard.down("Alt");
  await page.mouse.click(...last);
  await page.keyboard.up("Alt");
  check(A, "Alt+click deletes a point", /^4 points/.test((await len()) ?? ""), await len());
  const n1 = mock.log.length;
  await pop(page).locator('[data-action="save-route"]').click();
  await waitCommit(page, n1);
  c = mock.log.slice(n1);
  f = onBranch("content/routes/test-road.json");
  const after = points(f);
  check(A, "the edit is one commit to the same file", c.length === 1 && c[0].changes.length === 1 && c[0].changes[0].path === "content/routes/test-road.json");
  check(A, "the dragged point moved, the first stayed, the last is gone", after.length === 4 && JSON.stringify(after[0]) === JSON.stringify(before[0]) && JSON.stringify(after[1]) !== JSON.stringify(before[1]) && !after.some((p) => JSON.stringify(p) === JSON.stringify(before[3])), `${JSON.stringify(before)} → ${JSON.stringify(after)}`);

  for (const [w, hgt] of [[1440, 900], [768, 900], [375, 800]])
    for (const scheme of ["light", "dark"]) {
      await page.setViewportSize({ width: w, height: hgt });
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(OUT, `editor-route-${w}-${scheme}.png`) });
      if (w === 375 && scheme === "light") {
        const sv = await pop(page).locator('[data-action="save-route"]').boundingBox();
        check(A, "at 375 the sheet's Save route button is in view", !!sv && sv.y + sv.height <= 800 && sv.y >= 0, JSON.stringify(sv));
      }
    }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForTimeout(300);
  // Delete it.
  const n2 = mock.log.length;
  await pop(page).locator('[data-action="delete-route"]').click();
  await page.click("dialog.small-dlg.danger[open] button:has-text('Delete route')");
  await waitCommit(page, n2);
  check(A, "Delete route removes the file in one commit", mock.log.length === n2 + 1 && onBranch("content/routes/test-road.json") === null && !(await pop(page).isVisible()));
  await page.keyboard.press("Escape");
  check(A, "Escape turns the tool off", (await tool(page).getAttribute("aria-pressed")) === "false");
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(A, "points snap to pins; the Routes section lists, opens and moves the map's routes", async () => {
  const { ctx, page, errors } = await adminPage("Flanz1");
  await openEditor(page, "landmark-disc");
  await edTab(page, "routes");
  const rows = page.locator("dialog.editor [data-own-route]");
  check(A, "the Routes section lists the map's own routes", JSON.stringify((await rows.evaluateAll((els) => els.map((e) => e.dataset.ownRoute))).sort()) === '["dateline-sea","great-river","kings-road"]');
  await page.fill('dialog.editor input[name="ed-routes-search"]', "river");
  check(A, "search narrows the list", (await rows.count()) === 1);
  await page.fill('dialog.editor input[name="ed-routes-search"]', "");
  // Snap: a point clicked next to the harbour pin lands on it.
  await tool(page).click();
  const [hx, hy] = await page.evaluate(([lon, lat]) => document.querySelector("dialog.editor").wgeEditor.toScreen(lon, lat), [DISC.lon, DISC.lat]);
  const cv = await canvasBox(page);
  await page.mouse.click(cv.x + hx + 4, cv.y + hy - 3);
  await page.mouse.dblclick(cv.x + cv.width * 0.2, cv.y + cv.height * 0.3);
  await page.waitForSelector("dialog.editor .rt-form input[name=route-name]");
  check(A, "Snap to pins is on", await pop(page).locator('input[data-action="route-snap"]').isChecked());
  await pop(page).locator("input[name=route-name]").fill("To the harbour");
  // Opening another route with this one unsaved asks first.
  await edTab(page, "routes");
  await page.click('dialog.editor [data-own-route="kings-road"]');
  await page.waitForSelector("dialog.small-dlg.danger[open]");
  check(A, "picking another route with an unsaved one asks first", /Unsaved route/.test((await page.textContent("dialog.small-dlg.danger[open]")) ?? ""));
  await page.click("dialog.small-dlg.danger[open] button:has-text('Keep editing')");
  await edTab(page, "routes");
  const n0 = mock.log.length;
  await pop(page).locator('[data-action="save-route"]').click();
  await waitCommit(page, n0);
  const f = onBranch("content/routes/to-the-harbour.json");
  check(A, "a point clicked next to a pin lands exactly on it", JSON.stringify(f?.geometry.coordinates[0]) === JSON.stringify([DISC.lon, DISC.lat]), JSON.stringify(f?.geometry.coordinates));
  await page.waitForFunction(() => document.querySelectorAll("dialog.editor [data-own-route]").length === 4, null, { timeout: 5000 }).catch(() => {});
  check(A, "…and it joins the Routes section", (await rows.count()) === 4);
  // A route in the list opens in the Route tool.
  await edTab(page, "routes");
  await page.click('dialog.editor [data-own-route="kings-road"]');
  await page.waitForFunction(() => document.querySelector("dialog.editor .rt-form input[name=route-name]")?.value === "The King's Road");
  check(A, "a route in the list opens in the form", (await pop(page).locator("textarea").inputValue()) === "Paved in the old empire.");
  await pop(page).locator('[data-action="route-embed"]').click();
  await page.waitForSelector("dialog.embed-dlg[open]");
  const code = await page.inputValue("dialog.embed-dlg[open] textarea");
  check(A, "Embed code offers ?routes=<kind>", /routes=road/.test(code), code);
  await page.locator('dialog.embed-dlg[open] input[value="map"]').check();
  check(A, "…and the map's pins and routes (?pins=<map>)", /pins=landmark-disc/.test(await page.inputValue("dialog.embed-dlg[open] textarea")));
  await page.keyboard.press("Escape");
  await pop(page).locator('[data-action="close-route"]').click();
  // Move one to another map.
  await edTab(page, "routes");
  await page.click('dialog.editor [data-act="routes-select"]');
  await page.check('dialog.editor .pn-item[data-route="to-the-harbour"] input.bulk-box');
  await page.click('dialog.editor [data-act="routes-move"]');
  await page.waitForSelector('dialog[open] select[data-field="bulk-region"]');
  await page.selectOption('dialog[open] select[data-field="bulk-region"]', "trade");
  const n1 = mock.log.length;
  await page.click('dialog[open] [data-action="confirm-bulk-move"]');
  await waitCommit(page, n1);
  check(A, "Move to another map… moves the route in one commit", onBranch("content/routes/to-the-harbour.json")?.properties.region === "trade" && mock.log.length === n1 + 1);
  await page.screenshot({ path: path.join(OUT, "editor-routes-list.png") });
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(A, "routes of other maps are drawn dimmed behind the open map's own, like pins", async () => {
  // Red March is on the Trade map. Its colour is fixed, so the same spot can be compared as the open map's own route and as another map's.
  const [lon1, lat1, lon2, lat2] = [40, -30, 70, -35];
  // The middle of the line (great circle), where the editor is centred before looking.
  const rad = Math.PI / 180;
  const v = [[lon1, lat1], [lon2, lat2]].map(([lo, la]) => [Math.cos(la * rad) * Math.cos(lo * rad), Math.cos(la * rad) * Math.sin(lo * rad), Math.sin(la * rad)]);
  const [mx, my, mz] = [v[0][0] + v[1][0], v[0][1] + v[1][1], v[0][2] + v[1][2]];
  const mid = [Math.atan2(my, mx) / rad, Math.atan2(mz, Math.hypot(mx, my)) / rad];
  /** How red the strongest pixel in a narrow column through the middle of the line is (red minus green; the base map's colours are far lower). */
  const redness = async (page) => {
    // The admin loads the routes alongside the maps list, so the editor can open before it knows of any: wait for them,
    // then let the view's redraw land (two frames) instead of a fixed sleep.
    await page.waitForFunction(() => document.querySelector("dialog.editor canvas.ed-canvas")?.wgeRoutes?.count() > 0, null, { timeout: 10000 });
    await page.evaluate(([lon, lat]) => {
      const w = document.querySelector("dialog.editor").wgeEditor;
      w.setView(lon, lat, w.view().k);
      return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }, mid);
    return page.evaluate(([lon, lat]) => {
      const ed = document.querySelector("dialog.editor");
      const cv = ed.querySelector("canvas.ed-canvas");
      const [sx, sy] = ed.wgeEditor.toScreen(lon, lat);
      const k = cv.width / cv.clientWidth;
      const data = cv.getContext("2d").getImageData(Math.round(sx * k) - 6, Math.max(0, Math.round(sy * k) - 90), 13, 180).data;
      let best = 0;
      for (let i = 0; i < data.length; i += 4) best = Math.max(best, data[i] - data[i + 1]);
      return best;
    }, mid);
  };
  const first = await adminPage("Flanz1");
  await openEditor(first.page, "trade");
  const own = await redness(first.page);
  check(A, "the open map's own route is drawn at full strength", own > 160, String(own));
  const errorsOwn = first.errors;
  await first.ctx.close();
  const { ctx, page, errors } = await adminPage("Flanz1");
  await openEditor(page, "landmark-disc");
  const hidden = await redness(page);
  check(A, "another map's route is not drawn until Show other pins is on", hidden < 80, String(hidden));
  await page.click('dialog.editor [data-act="overlays"]');
  await page.locator('dialog.editor input[name="ed-pins-show"]').check();
  await page.waitForTimeout(300);
  await page.click('dialog.editor [data-act="overlays"]');
  const other = await redness(page);
  check(A, "…then it is drawn, dimmed (visible, but clearly weaker than the open map's own)", other > hidden + 30 && other < own * 0.8, `own ${own}, other ${other}`);
  check(A, "no errors in the admin page", errors.length + errorsOwn.length === 0, [...errorsOwn, ...errors].join(" | "));
  await ctx.close();
});

await step(A, "a never-saved map asks to be saved before a route goes on it", async () => {
  const { ctx, page, errors } = await adminPage("Flanz1");
  await newMap(page, SLOT.slug);
  await page.waitForSelector("dialog.editor[open]", { timeout: 10000 });
  await page.waitForTimeout(400);
  // The Route tool is dimmed on a map that was never saved; choosing it says why in the hint bar (palette.ts).
  check(A, "the Route tool is dimmed on a never-saved map", (await tool(page).getAttribute("aria-disabled")) === "true");
  await tool(page).click({ force: true });
  await page.waitForTimeout(200);
  const why = (await page.textContent("dialog.editor .ed-hint-words")) ?? "";
  check(A, "choosing a route on a never-saved map says to save the map first", /Save the map first/.test(why) && (await tool(page).getAttribute("aria-pressed")) === "false" && !(await pop(page).isVisible()), why);
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(A, "a contributor can't change someone else's route", async () => {
  const { ctx, page, errors } = await adminPage("carto-ann");
  await openEditor(page, "ann-map");
  await edTab(page, "routes");
  await page.click('dialog.editor [data-own-route="owner-on-ann"]');
  await pop(page).waitFor({ state: "visible", timeout: 5000 });
  check(A, "someone else's route opens read-only (no Save or Delete)", (await pop(page).locator('[data-action="save-route"]').count()) === 0 && (await pop(page).locator('[data-action="delete-route"]').count()) === 0 && (await pop(page).locator("input[name=route-name]").isDisabled()));
  await pop(page).locator('[data-action="close-route"]').click();
  check(A, "…but they can turn the Route tool on to draw their own", await tool(page).isEnabled());
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

/* ═════════════ 3. Regions tab: routes follow their map ═════════════ */
await step(A, "a map's card counts its routes; changing its id, deleting and restoring it take them along", async () => {
  const { ctx, page, errors } = await adminPage("Flanz1");
  await pickRegion(page, "trade");
  const cardText = (await page.textContent('#r-inspector .rcard[data-region="trade"]')) ?? "";
  check(A, "the card counts the map's routes", /3 routes/.test(cardText), cardText);
  await page.click('#r-inspector .rcard[data-region="trade"] [data-action="more"]');
  await page.locator('.rmenu[data-region="trade"] button:has-text("Change id")').click();
  const dlg = page.locator("dialog.rename-dlg[open]");
  await dlg.waitFor();
  check(A, "the rename dialog says the routes move to the new id", /3 routes on it move/.test(await dlg.locator('[data-role="rename-pins"]').textContent()));
  await dlg.locator('[data-role="new-id"]').fill("trade-two");
  await dlg.locator("#rename-ack").check();
  const n0 = mock.log.length;
  await dlg.locator('[data-action="rename-go"]').click();
  await waitCommit(page, n0);
  const ids = ["silk-way", "red-march", "to-the-harbour"];
  check(A, "one commit moves the map and rewrites each of its routes", !!onBranch("content/regions/trade-two.json") && ids.every((id) => onBranch(`content/routes/${id}.json`)?.properties.region === "trade-two") && ids.every((id) => mock.log[n0].changes.some((x) => x.path === `content/routes/${id}.json`)), JSON.stringify(mock.log[n0]?.changes.map((x) => x.path)));
  await page.waitForSelector('#r-tree .rrow[data-region="trade-two"]', { timeout: 15000 });
  await pickRegion(page, "trade-two");
  await page.click('#r-inspector .rcard[data-region="trade-two"] [data-action="more"]');
  await page.locator('.rmenu[data-region="trade-two"] button:has-text("Delete")').click();
  const del = page.locator("dialog.danger[open]");
  await del.waitFor();
  check(A, "the delete confirmation counts the routes that go with it", /and the 3 routes on it/.test(await del.textContent()), await del.locator('[data-role="delete-pins"]').textContent());
  await page.fill('dialog input[aria-label="Type the map id to confirm"]', "trade-two");
  const n1 = mock.log.length;
  await page.click('dialog.danger[open] button:has-text("Delete map")');
  await waitCommit(page, n1);
  check(A, "one commit deletes the map and its routes", !onBranch("content/regions/trade-two.json") && ids.every((id) => !onBranch(`content/routes/${id}.json`)) && mock.log[n1]?.changes.length === 4, JSON.stringify(mock.log[n1]?.changes.map((x) => x.path)));
  await openRecentlyDeleted(page);
  await page.waitForSelector("dialog .hist-list li", { timeout: 15000 });
  const row = page.locator("dialog .hist-list li", { hasText: "trade-two" });
  check(A, "Recently deleted lists the map with its routes", (await row.count()) === 1 && /with its 3 routes/.test(await row.textContent()) && (await page.locator("dialog .hist-list li", { hasText: "Route silk-way" }).count()) === 0, await row.textContent());
  const n2 = mock.log.length;
  await row.locator("button:has-text('Restore')").click();
  await waitCommit(page, n2);
  check(A, "Restore puts the map and its routes back in one commit", !!onBranch("content/regions/trade-two.json") && ids.every((id) => onBranch(`content/routes/${id}.json`)?.properties.region === "trade-two") && mock.log[n2]?.changes.length === 4, JSON.stringify(mock.log[n2]?.changes.map((x) => x.path)));
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(A, "someone who can't delete a route on their map can't delete the map", async () => {
  const { ctx, page, errors } = await adminPage("carto-ann");
  await pickRegion(page, "ann-map");
  await page.click('#r-inspector .rcard[data-region="ann-map"] [data-action="more"]');
  const n0 = mock.log.length;
  await page.locator('.rmenu[data-region="ann-map"] button:has-text("Delete")').click();
  const dlg = page.locator("dialog[open]", { hasText: "Can't delete map" });
  await dlg.waitFor({ timeout: 5000 });
  check(A, "the delete is blocked, naming the route", /its routes go with it/.test(await dlg.textContent()) && mock.log.length === n0, await dlg.textContent());
  check(A, "no errors in the contributor's page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await browser.close();
site.close();
await finish(OUT);
