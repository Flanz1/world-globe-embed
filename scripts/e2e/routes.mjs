// e2e-suite: roots=VIEWER,src/viewer/routes.ts,src/viewer/route-load.ts,src/admin/routes.ts,src/admin/pins.ts cut=src/admin/session.ts,src/admin/github.ts,src/shared/access.ts,src/shared/categories.ts,src/admin/pinmaps.ts,src/shared/pinmaps.ts weight=6
/**
 * Browser checks for routes (lines on a slot's map), in headless Chromium.
 *
 *   npm run e2e -- routes
 *
 * 1. Embeds, flat and globe: no ?routes (or routes=0) fetches nothing and draws nothing; routes=1 draws every
 *    route, routes=<kind> only that kind, pins=<pin map> that pin map's routes; a route's handle is reachable
 *    by keyboard and its card shows the kind, length and travel time; clicking the line opens it too; the
 *    legend's kind switches hide and show a kind.
 * 2. Admin Pins tab: draw a route (click, double-click to finish; Backspace, Esc), save it as one commit,
 *    drag a point, insert one from a midpoint, delete one with Alt+click, snap to a pin, delete the route;
 *    a contributor can't change someone else's route.
 *
 * Screenshots and report.json go to .e2e/routes/. Exits non-zero if any check fails.
 */
import { mkdir } from "node:fs/promises";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { makeFixture, SLOT, DISC } from "./fixture.mjs";
import { MockGitHub } from "./mock-github.mjs";
import { port } from "./ports.mjs";
import { useAdminApi } from "./admin-api.mjs";
import { adminPages, branchReader, commitWaiter, launchBrowser, ready, recorder, serveDir } from "./harness.mjs";

const OUT = path.resolve(".e2e/routes");
const BRANCH = "test/routes";
const SITE = `http://localhost:${port(4173)}`;
await mkdir(OUT, { recursive: true });

const { check, step, finish } = recorder({ grouped: true });

/* ── Fixture: five routes on the alignment slot (one across ±180°), a pin map with one of them, a pin to snap to ── */
const OWNER = { id: 45669787, login: "Flanz1" };
const NOTE = "https://garmeley.example/Roads/Kings-Road";
const route = (id, name, kind, coordinates, extra = {}) => ({
  $schema: "../../schema/route.schema.json",
  type: "Feature",
  id,
  properties: { slot: SLOT.slug, map: "landmarks", name, kind, createdBy: OWNER, created: "2026-12-01T10:00:00Z", updatedBy: OWNER, updated: "2026-12-01T10:00:00Z", ...extra },
  geometry: { type: Array.isArray(coordinates[0][0]) ? "MultiLineString" : "LineString", coordinates },
});
const SEED = [
  route("kings-road", "The King's Road", "road", [[-60, 10], [-20, 10], [10, 20]], { description: "Paved in the old empire.", link: NOTE }),
  route("silk-way", "Silk Way", "trade", [[100, 30], [140, 30]], { pinMap: "trade" }),
  route("dateline-sea", "Dateline Sea Lane", "sea", [[165, -5], [-165, -5]]),
  route("great-river", "Great River", "river", [[[-100, -40], [-80, -20]], [[-78, -18], [-70, -10]]]),
  route("red-march", "Red March", "march", [[40, -30], [70, -35]], { color: "#ff3300" }),
];
const dir = await makeFixture({ quiet: true });
{
  const sf = path.join(dir, "content/slots.json");
  const slots = JSON.parse(readFileSync(sf, "utf8"));
  slots.slots[SLOT.slug].radius = 6371;
  slots.slots[SLOT.slug].travel = [{ label: "On foot", kmPerDay: 30 }];
  writeFileSync(sf, JSON.stringify(slots, null, 2) + "\n");
}
writeFileSync(path.join(dir, "content/pinmaps.json"), JSON.stringify({ $schema: "../schema/pinmaps.schema.json", folders: [], maps: [{ id: "trade", name: "Trade", slot: SLOT.slug }] }, null, 2) + "\n");
mkdirSync(path.join(dir, "content/routes"), { recursive: true });
for (const r of SEED) writeFileSync(path.join(dir, "content/routes", `${r.id}.json`), JSON.stringify(r, null, 2) + "\n");
mkdirSync(path.join(dir, "content/pins"), { recursive: true });
const HARBOUR = { $schema: "../../schema/pin.schema.json", type: "Feature", id: "harbour", properties: { slot: SLOT.slug, map: "landmarks", name: "Harbour", kind: "port", createdBy: OWNER, updatedBy: OWNER }, geometry: { type: "Point", coordinates: [DISC.lon, DISC.lat] } };
writeFileSync(path.join(dir, "content/pins/harbour.json"), JSON.stringify(HARBOUR, null, 2) + "\n");
const accessFile = path.join(dir, "content/access.json");
const access = JSON.parse(readFileSync(accessFile, "utf8"));
access.users.push({ id: 5002, login: "carto-ann", permissions: ["regions"] });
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
  check(E, "the build writes routes/<slot>.json with every route", f.routes.length === SEED.length && f.routes.some((r) => r.id === "great-river" && r.lines.length === 2), JSON.stringify(f).slice(0, 200));
  check(E, "…without who drew them", !JSON.stringify(f).includes("createdBy") && !JSON.stringify(f).includes("Flanz1"));
  const page = readFileSync(path.join(DIST, "v", SLOT.slug, "index.html"), "utf8");
  check(E, "the slot page inlines which kinds and pin maps have routes", page.includes('"routes":{"k":["road","trade","river","sea","march"],"m":["trade"]}'));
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
      check(E, `${view}: …and not the region card under it`, (await page.locator(".wfact:not([hidden])").count()) === 0);
    }
    if (clicked?.properties.link) check(E, `${view}: the note link is https and opens in a new tab`, (await card.locator("a").getAttribute("href")) === NOTE && (await card.locator("a").getAttribute("target")) === "_blank");
    await page.screenshot({ path: path.join(OUT, `embed-${view}-card.png`) });
    if (await card.isVisible()) await card.locator(".x").click();

    // The legend's kind switches.
    const chip = page.locator('.wrl-chip[data-kind="sea"]');
    check(E, `${view}: the legend lists the kinds`, (await page.locator(".wrl-chip").count()) === 5);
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

    await page.goto(`${SITE}/v/${SLOT.slug}/?view=${view}&pins=trade`);
    await ready(page);
    await page.waitForSelector(".wrt-cv", { timeout: 15000 });
    await page.waitForTimeout(300);
    check(E, `${view}: pins=<pin map> also draws that pin map's routes`, JSON.stringify(await shownIds(page)) === '["silk-way"]');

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

/* ═════════════ 2. Admin ═════════════ */
const A = "admin";
const mock = new MockGitHub({ root: dir, branches: ["main", BRANCH] });
const openAdmin = adminPages({ browser, mock, useAdminApi, site: SITE, branch: BRANCH });
async function adminPage(as) {
  const o = await openAdmin(as, { tab: "pins", wait: "#tab-pins .pn-pane" });
  await o.page.selectOption("#tab-pins select[aria-label=Slot]", SLOT.slug);
  await o.page.waitForSelector(".rt-row", { timeout: 15000 });
  await o.page.waitForTimeout(500);
  return o;
}
const waitCommit = commitWaiter(mock);
const onBranch = branchReader(mock, BRANCH);
const points = (f) => (f?.geometry.type === "LineString" ? f.geometry.coordinates : f?.geometry.coordinates.flat() ?? []);

await step(A, "owner draws, edits and deletes a route", async () => {
  const { ctx, page, errors } = await adminPage("Flanz1");
  check(A, "the list shows the slot's routes", (await page.locator(".rt-row").count()) === SEED.length, String(await page.locator(".rt-row").count()));
  check(A, "…the trade route under its pin map", (await page.locator('[data-pinmap="trade"] .rt-row[data-route-row="silk-way"]').count()) === 1);
  const draw = page.locator('#tab-pins button[data-action="draw-route"]');
  check(A, "Draw a route sits next to Place pins", (await page.locator("#tab-pins .pn-actions button").allTextContents()).join("|").includes("Place pins|Draw a route"));
  const pane = await page.locator(".pn-pane").boundingBox();
  const at = (fx, fy) => [pane.x + pane.width * fx, pane.y + pane.height * fy];

  // Esc cancels a new line.
  await draw.click();
  check(A, "Draw a route shows as pressed while drawing", (await draw.getAttribute("aria-pressed")) === "true");
  await page.mouse.click(...at(0.3, 0.55));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  check(A, "Esc cancels the new route", (await page.locator(".rt-form").count()) === 0 && (await draw.getAttribute("aria-pressed")) === "false");

  // Click, click, Backspace, click, double-click: three points.
  await draw.click();
  await page.mouse.click(...at(0.3, 0.55));
  await page.mouse.click(...at(0.4, 0.5));
  await page.mouse.click(...at(0.45, 0.7));
  await page.keyboard.press("Backspace");
  await page.mouse.click(...at(0.5, 0.55));
  await page.mouse.dblclick(...at(0.6, 0.5));
  await page.waitForSelector(".rt-form input[name=route-name]");
  check(A, "double-click finishes the line and the form counts its points", /^4 points/.test((await page.textContent(".rt-form .rt-len")) ?? ""), await page.textContent(".rt-form .rt-len"));
  check(A, "…and shows its length (the slot has a radius)", /km \([\d,.]+\s*mi\)/.test((await page.textContent(".rt-form .rt-len")) ?? ""));
  check(A, "Name has focus after finishing", (await page.evaluate(() => document.activeElement?.getAttribute("name"))) === "route-name");
  check(A, "kinds are a radiogroup of the seven kinds", (await page.locator(".rt-form [role=radiogroup] [role=radio]").count()) === 7);
  await page.fill(".rt-form input[name=route-name]", "Test Road");
  await page.click('.rt-form [data-kind="trade"]');
  await page.selectOption('.rt-form select[name="route-pinmap"]', "trade");
  await page.fill('.rt-form input[type=url]', "http://not-https.example/x");
  const n0 = mock.log.length;
  await page.click('.rt-form button[data-action="save-route"]');
  check(A, "a link that isn't https is refused", /https/.test((await page.textContent(".rt-form .error")) ?? "") && mock.log.length === n0);
  await page.fill('.rt-form input[type=url]', NOTE);
  await page.click('.rt-form button[data-action="save-route"]');
  await waitCommit(page, n0);
  let c = mock.log.slice(n0);
  check(A, "Save route is one commit changing only content/routes/test-road.json", c.length === 1 && c[0].branch === BRANCH && c[0].changes.length === 1 && c[0].changes[0].path === "content/routes/test-road.json", JSON.stringify(c).slice(0, 300));
  let f = onBranch("content/routes/test-road.json");
  check(A, "the file has the form's values", f?.properties.name === "Test Road" && f.properties.kind === "trade" && f.properties.pinMap === "trade" && f.properties.link === NOTE && f.geometry.type === "LineString" && f.geometry.coordinates.length === 4, JSON.stringify(f?.properties));
  check(A, "…drawn by and saved by the signed-in person", f?.properties.createdBy?.login === "Flanz1" && f?.properties.updatedBy?.login === "Flanz1");
  const before = points(f);

  // Edit: drag the second point, drag a midpoint to insert one, Alt+click to delete the last. The form opening can
  // resize the pane, so ask the page where the handles are now.
  const box = await page.locator(".pn-pane").boundingBox();
  const handles = () => page.evaluate(() => {
    const r = document.querySelector(".pn-pane").wgeRoutes;
    return { points: r.points(), mids: r.mids() };
  });
  let hs = await handles();
  const p2 = [box.x + hs.points[1][0], box.y + hs.points[1][1]];
  await page.mouse.move(...p2);
  await page.mouse.down();
  await page.mouse.move(p2[0] + 10, p2[1] - 30, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  hs = await handles();
  const lastMid = hs.mids[hs.mids.length - 1];
  const mid = [box.x + lastMid[0], box.y + lastMid[1]];
  await page.mouse.move(...mid);
  await page.mouse.down();
  await page.mouse.move(mid[0], mid[1] + 40, { steps: 4 });
  await page.mouse.up();
  check(A, "dragging a midpoint adds a point", /^5 points/.test((await page.textContent(".rt-form .rt-len")) ?? ""), await page.textContent(".rt-form .rt-len"));
  await page.waitForTimeout(100);
  hs = await handles();
  const last = hs.points[hs.points.length - 1];
  await page.keyboard.down("Alt");
  await page.mouse.click(box.x + last[0], box.y + last[1]);
  await page.keyboard.up("Alt");
  check(A, "Alt+click deletes a point", /^4 points/.test((await page.textContent(".rt-form .rt-len")) ?? ""), await page.textContent(".rt-form .rt-len"));
  const n1 = mock.log.length;
  await page.click('.rt-form button[data-action="save-route"]');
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
      await page.screenshot({ path: path.join(OUT, `admin-route-${w}-${scheme}.png`), fullPage: w < 1000 });
    }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForTimeout(300);
  // Delete it.
  const n2 = mock.log.length;
  await page.click('.rt-form button[data-action="delete-route"]');
  await page.waitForSelector("dialog.small-dlg.danger[open]");
  await page.click("dialog.small-dlg.danger[open] button:has-text('Delete route')");
  await waitCommit(page, n2);
  check(A, "Delete route removes the file in one commit", mock.log.length === n2 + 1 && onBranch("content/routes/test-road.json") === null && (await page.locator(".rt-form").count()) === 0);
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(A, "points snap to pins; leaving an unsaved route asks first", async () => {
  const { ctx, page, errors } = await adminPage("Flanz1");
  const marker = await page.locator('.pn-marker[data-id="harbour"]').boundingBox();
  const pane = await page.locator(".pn-pane").boundingBox();
  await page.click('#tab-pins button[data-action="draw-route"]');
  await page.mouse.click(marker.x + marker.width / 2 + 4, marker.y + marker.height / 2 - 3);
  await page.mouse.dblclick(pane.x + pane.width * 0.7, pane.y + pane.height * 0.4);
  await page.waitForSelector(".rt-form input[name=route-name]");
  await page.fill(".rt-form input[name=route-name]", "To the harbour");
  check(A, "Snap to pins is on", await page.isChecked('.rt-form input[data-action="route-snap"]'));
  await page.locator(".pn-row", { hasText: "Harbour" }).click();
  await page.waitForSelector("dialog.small-dlg.danger[open]");
  check(A, "picking a pin with an unsaved route asks first", /Unsaved route/.test((await page.textContent("dialog.small-dlg.danger[open]")) ?? ""));
  await page.click("dialog.small-dlg.danger[open] button:has-text('Keep editing')");
  const n0 = mock.log.length;
  await page.click('.rt-form button[data-action="save-route"]');
  await waitCommit(page, n0);
  const f = onBranch("content/routes/to-the-harbour.json");
  check(A, "a point clicked next to a pin lands exactly on it", JSON.stringify(f?.geometry.coordinates[0]) === JSON.stringify([DISC.lon, DISC.lat]), JSON.stringify(f?.geometry.coordinates));
  // Opening a saved route from the list.
  await page.locator(".rt-row", { hasText: "The King's Road" }).click();
  await page.waitForFunction(() => document.querySelector(".rt-form input[name=route-name]")?.value === "The King's Road");
  check(A, "a route in the list opens in the form", (await page.inputValue(".rt-form textarea")) === "Paved in the old empire.");
  await page.click('.rt-form button[data-action="route-embed"]');
  await page.waitForSelector("dialog.embed-dlg[open]");
  check(A, "Embed code offers ?routes=<kind>", /routes=road/.test(await page.inputValue("dialog.embed-dlg[open] textarea")));
  await page.keyboard.press("Escape");
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(A, "a contributor can't change someone else's route", async () => {
  const { ctx, page, errors } = await adminPage("carto-ann");
  await page.locator(".rt-row", { hasText: "Silk Way" }).click();
  await page.waitForSelector(".rt-form");
  check(A, "someone else's route opens read-only (no Save or Delete)", (await page.locator('.rt-form button[data-action="save-route"]').count()) === 0 && (await page.locator('.rt-form button[data-action="delete-route"]').count()) === 0 && (await page.isDisabled(".rt-form input[name=route-name]")));
  await page.click('.rt-form button[data-action="close-route"]');
  check(A, "…but they can draw their own", await page.isEnabled('#tab-pins button[data-action="draw-route"]'));
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await browser.close();
site.close();
await finish(OUT);
