// e2e-suite: roots=ADMIN,src/shared/usage.ts,src/shared/live.ts weight=4
/**
 * Browser checks for the admin page's embed usage ("Used in N notes", the delete and change-id warnings, Health → Broken embeds)
 * and for "Not live yet" (the badges on regions, pins and slots, the strip's "N changes waiting to go live · about 4 min", and
 * the version.txt re-check). The live site's usage.json and version.txt are fakes served from the fixture's dist; the saves are
 * commits in the mock GitHub made after the "live" commit. E2E_SHOTS=1 also saves screenshots to .e2e/usage-live.
 *
 *   npm run e2e -- usage-live
 */
import { mkdir } from "node:fs/promises";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { makeFixture, SLOT } from "./fixture.mjs";
import { MockGitHub } from "./mock-github.mjs";
import { port } from "./ports.mjs";
import { pickPinMap, pickRegion } from "./regions-ui.mjs";
import { useAdminApi } from "./admin-api.mjs";
import { adminPages, launchBrowser, recorder, serveDir } from "./harness.mjs";

const OUT = path.resolve(".e2e/usage-live");
const SITE = `http://localhost:${port(4173)}`;
const SHOTS = process.env.E2E_SHOTS === "1";
await mkdir(OUT, { recursive: true });
const { check, step, finish } = recorder({ grouped: true });

/* ── Fixture: two pins in a pin map, and "live" files that are fakes ── */
const OWNER = { id: 45669787, login: "Flanz1" };
const pin = (id, name, kind, at, extra = {}) => ({
  $schema: "../../schema/pin.schema.json",
  type: "Feature",
  id,
  properties: { slot: SLOT.slug, map: "landmarks", name, kind, createdBy: OWNER, created: "2026-11-14T10:00:00Z", updatedBy: OWNER, updated: "2026-11-14T10:00:00Z", ...extra },
  geometry: { type: "Point", coordinates: at },
});
const dir = await makeFixture({ quiet: true });
writeFileSync(
  path.join(dir, "content/pinmaps.json"),
  JSON.stringify({ $schema: "../schema/pinmaps.schema.json", folders: [], maps: [{ id: "holy-sites", name: "Holy sites", slot: SLOT.slug }] }, null, 2) + "\n",
);
mkdirSync(path.join(dir, "content/pins"), { recursive: true });
const pins = [pin("old-ruin", "Old Ruin", "ruin", [-175, -20], { pinMap: "holy-sites" }), pin("quiet-town", "Quiet Town", "town", [65, -35])];
for (const p of pins) writeFileSync(path.join(dir, "content/pins", `${p.id}.json`), JSON.stringify(p, null, 2) + "\n");
execFileSync("npm", ["run", "build"], { shell: process.platform === "win32", cwd: dir, stdio: "pipe" });
const DIST = path.join(dir, "dist");
const site = serveDir(DIST, port(4173));
const browser = await launchBrowser({ gl: false });

const note = (title, ...embeds) => ({ path: `${title}.md`, title, url: `https://wiki.example.test/${title}`, embeds });
const USAGE = {
  version: 1,
  generated: new Date(Date.now() - 3 * 3600_000).toISOString(),
  site: "https://wiki.example.test",
  scanned: 12,
  notes: [
    note("Alpha", { url: "https://editor.garmeley.com/v/align/?region=big-ring&view=globe", slot: "align", region: "big-ring", view: "globe" }, { url: "https://editor.garmeley.com/v/align/?regions=big-ring,landmark-disc", slot: "align", regions: ["big-ring", "landmark-disc"] }),
    note("Beta", { url: "https://editor.garmeley.com/v/align/?region=landmark-disc", slot: "align", region: "landmark-disc" }, { url: "https://editor.garmeley.com/v/align/?pins=holy-sites", slot: "align", pins: ["holy-sites"] }),
    note("Delta", { url: "https://editor.garmeley.com/v/align/?region=big-ring", slot: "align", region: "big-ring" }),
    note("Gamma", { url: "https://editor.garmeley.com/v/align/?region=ghost-region&pins=lost-battles", slot: "align", region: "ghost-region", pins: ["lost-battles"] }, { url: "https://editor.garmeley.com/v/ghost/", slot: "ghost" }),
  ],
};
const writeUsage = () => writeFileSync(path.join(DIST, "usage.json"), JSON.stringify(USAGE));
writeUsage();

/* ── The mock GitHub: the "live" commit, then three saves that aren't live yet ── */
const mock = new MockGitHub({ root: dir, branches: ["main"] });
const liveSha = mock.refs.get("main");
const rewrite = (p, edit) => mock.externalWrite("main", p, JSON.stringify(edit(JSON.parse(mock.read("main", p))), null, 2) + "\n");
const saves = [];
rewrite("content/regions/landmark-disc.json", (f) => ({ ...f, properties: { ...f.properties, name: "Magenta Isle (renamed)" } }));
saves.push(mock.refs.get("main"));
rewrite("content/pins/old-ruin.json", (f) => ({ ...f, properties: { ...f.properties, name: "Old Ruin (moved)" } }));
saves.push(mock.refs.get("main"));
rewrite("content/slots.json", (f) => ({ ...f, slots: { ...f.slots, [SLOT.slug]: { ...f.slots[SLOT.slug], title: "Alignment test 2" } } }));
saves.push(mock.refs.get("main"));
const setLive = (sha) => writeFileSync(path.join(DIST, "version.txt"), `${sha}\n`);
setLive(liveSha);

/** Recent Deploy runs: three successful (3, 4 and 5 minutes) and one queued, as the Deploys pane gets them. */
const MIN = 60_000;
const run = (id, status, conclusion, startedMin, lengthMin) => {
  const t0 = Date.now() - startedMin * MIN;
  return {
    id,
    name: "Deploy",
    event: "push",
    status,
    conclusion,
    html_url: `https://github.com/Flanz1/world-globe-embed/actions/runs/${id}`,
    created_at: new Date(t0 - 5000).toISOString(),
    run_started_at: new Date(t0).toISOString(),
    updated_at: new Date(t0 + lengthMin * MIN).toISOString(),
    head_commit: { message: "Save region x\n\nMade-with: admin-page" },
  };
};
const RUNS = [{ ...run(4, "queued", null, 0, 0), run_started_at: undefined }, run(3, "completed", "success", 30, 3), run(2, "completed", "success", 60, 4), run(1, "completed", "success", 90, 5)];
// The mock has no workflow runs and no commit dates: answer those two requests here, the rest is the mock's.
const mockHandle = mock.handle.bind(mock);
mock.handle = async (route) => {
  const u = new URL(route.request().url());
  const reply = (body) => route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(body) });
  const commit = /\/git\/commits\/([0-9a-f]{40})$/.exec(u.pathname);
  if (commit && mock.commits.has(commit[1])) {
    const c = mock.commits.get(commit[1]);
    return reply({ sha: commit[1], tree: { sha: c.tree }, parents: c.parent ? [{ sha: c.parent }] : [], author: { name: c.author, date: c.date }, committer: { date: c.date }, message: c.message });
  }
  if (u.pathname.endsWith("/actions/runs")) return reply({ workflow_runs: RUNS });
  return mockHandle(route);
};

const openAdmin = adminPages({ browser, mock, site: SITE, branch: "main", useAdminApi });
const strip = (page) => page.textContent("#strip-long");
const waitFor = async (page, fn, ms = 15000) => {
  const t0 = Date.now();
  while (!(await fn()) && Date.now() - t0 < ms) await page.waitForTimeout(100);
};
const shot = (page, name) => (SHOTS ? page.screenshot({ path: path.join(OUT, `${name}.png`) }) : null);
const noSideways = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const badge = (page, sel) => page.locator(`${sel} .badge.notlive`).count();

/* ═════════════ 1. Not live yet ═════════════ */
const L = "not live";
await step(L, "badges and the strip while three saves wait", async () => {
  const { ctx, page, errors } = await openAdmin("Flanz1", { tab: "maps", wait: "#slots .slot" });
  await waitFor(page, async () => /waiting to go live/.test(await strip(page)));
  check(L, "the strip counts the waiting saves and gives the time from recent deploys (median 4 min)", (await strip(page)) === "3 changes waiting to go live · about 4 min", await strip(page));
  check(L, "…and is short on phones", /^3 waiting · ~4 min$/.test(await page.textContent("#strip-short")), await page.textContent("#strip-short"));
  check(L, "the slot that was saved shows Not live yet, the other doesn't", (await badge(page, `#slots .slot:has(code:text-is("${SLOT.slug}"))`)) === 1 && (await page.locator("#slots .badge.notlive").count()) === 1);
  await shot(page, "1440-light-maps");

  await page.click("#tab-btn-regions");
  await page.waitForSelector("#regions .rrow");
  check(L, "the saved region's row shows Not live yet", (await badge(page, '#r-tree .rrow[data-region="landmark-disc"]')) === 1);
  check(L, "a region nobody saved doesn't", (await badge(page, '#r-tree .rrow[data-region="big-ring"]')) === 0);
  await pickRegion(page, "landmark-disc");
  check(L, "its card shows it too, with an explanation on hover", (await badge(page, '#r-inspector .rcard[data-region="landmark-disc"]')) === 1 && /doesn't have it yet/.test((await page.locator("#r-inspector .badge.notlive").getAttribute("title")) ?? ""));
  await shot(page, "1440-light-region");

  await page.click("#tab-btn-pins");
  await page.selectOption("#tab-pins select[aria-label=Slot]", SLOT.slug);
  await page.waitForSelector('#tab-pins .pn-marker[data-id="old-ruin"]');
  check(L, "the saved pin's marker is flagged, the other isn't", (await page.getAttribute('#tab-pins .pn-marker[data-id="old-ruin"]', "data-not-live")) === "true" && (await page.getAttribute('#tab-pins .pn-marker[data-id="quiet-town"]', "data-not-live")) === "false");
  check(L, "…and the marker's name says so", /not live yet/.test((await page.getAttribute('#tab-pins .pn-marker[data-id="old-ruin"]', "aria-label")) ?? ""));
  check(L, "the pin's row shows Not live yet", (await badge(page, '#tab-pins .pn-row[data-pin-row="old-ruin"]')) === 1 && (await badge(page, '#tab-pins .pn-row[data-pin-row="quiet-town"]')) === 0);
  await shot(page, "1440-light-pins");
  check(L, "no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(L, "it catches up as the live site moves, and stops asking when it has", async () => {
  // A fake clock, so the 20-second re-check can be driven without waiting for it.
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await ctx.route("https://api.github.com/**", (r) => mock.handle(r));
  await useAdminApi(ctx, mock, { branch: "main", as: "Flanz1" });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  let versionReads = 0;
  await page.route("**/version.txt*", (r) => (versionReads++, r.continue()));
  await page.clock.install();
  await page.goto(`${SITE}/admin/#regions`);
  await page.waitForSelector("#regions .rrow");
  await waitFor(page, async () => /waiting to go live/.test(await strip(page)));
  const reads0 = versionReads;
  check(L, "the live commit was read once to start", reads0 >= 1, String(reads0));

  await page.clock.runFor(25_000);
  await waitFor(page, async () => versionReads > reads0, 5000);
  check(L, "while something waits, version.txt is read again after about 20 seconds", versionReads === reads0 + 1, `${versionReads - reads0} more read(s)`);

  // A hidden tab doesn't ask.
  await page.evaluate(() => Object.defineProperty(document, "hidden", { configurable: true, get: () => true }));
  const hiddenAt = versionReads;
  await page.clock.runFor(5 * MIN);
  await page.waitForTimeout(300);
  check(L, "a hidden tab doesn't re-check", versionReads === hiddenAt, `${versionReads - hiddenAt} read(s)`);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await waitFor(page, async () => versionReads > hiddenAt, 5000);
  check(L, "coming back to the tab checks at once", versionReads === hiddenAt + 1);

  // The deploy of the first two saves goes live.
  setLive(saves[1]);
  await page.clock.runFor(70_000);
  await waitFor(page, async () => /^1 change waiting/.test(await strip(page)));
  check(L, "when the live site has two of the three saves, one change is left", /^1 change waiting to go live/.test(await strip(page)), await strip(page));
  check(L, "the region and pin that went live lose their badge, the slot keeps it", (await page.locator("#r-tree .badge.notlive").count()) === 0);
  await page.click("#tab-btn-maps");
  await page.waitForSelector("#slots .slot");
  check(L, "the slot (saved last) is still not live", (await page.locator("#slots .badge.notlive").count()) === 1);

  // The last save goes live: everything reads as saved, and the checking stops.
  setLive(saves[2]);
  await page.clock.runFor(70_000);
  await waitFor(page, async () => !/waiting to go live/.test(await strip(page)));
  check(L, "once caught up the strip reads as before", !/waiting to go live/.test(await strip(page)) && /Deploying|saved|Saved/i.test(await strip(page)), await strip(page));
  check(L, "no badge is left on the Maps tab", (await page.locator("#slots .badge.notlive").count()) === 0);
  const done = versionReads;
  await page.clock.runFor(30 * MIN);
  await page.waitForTimeout(300);
  check(L, "and version.txt is no longer read", versionReads === done, `${versionReads - done} more read(s) in 30 minutes`);
  check(L, "no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
  setLive(liveSha);
});

await step(L, "an unreadable version.txt flags nothing", async () => {
  renameSync(path.join(DIST, "version.txt"), path.join(DIST, "version.off"));
  const { ctx, page, errors } = await openAdmin("Flanz1", { tab: "maps", wait: "#slots .slot" });
  await page.waitForTimeout(1500);
  check(L, "no badges and the usual strip", (await page.locator(".badge.notlive").count()) === 0 && !/waiting to go live/.test(await strip(page)), await strip(page));
  check(L, "no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
  renameSync(path.join(DIST, "version.off"), path.join(DIST, "version.txt"));
});

/* ═════════════ 2. Embed usage ═════════════ */
const U = "usage";
await step(U, "cards show which notes embed them", async () => {
  const { ctx, page, errors } = await openAdmin("Flanz1");
  await pickRegion(page, "big-ring");
  await page.waitForSelector('#r-inspector [data-usage-for="region:big-ring"]');
  const line = page.locator('#r-inspector [data-usage-for="region:big-ring"]');
  check(U, "a region card says how many notes embed it", (await line.locator("summary").textContent()).includes("Used in 2 notes"), await line.textContent());
  check(U, "the notes are hidden until it is opened", !(await line.locator(".usage-list a").first().isVisible()));
  await line.locator("summary").click();
  const links = await line.locator(".usage-list a").evaluateAll((as) => as.map((a) => [a.textContent, a.href, a.target, a.rel]));
  check(U, "opening it lists the notes as links to the published notes", JSON.stringify(links.map((l) => l[0])) === '["Alpha","Delta"]' && links.every((l) => l[1].startsWith("https://wiki.example.test/") && l[2] === "_blank" && l[3].includes("noopener")), JSON.stringify(links));
  check(U, "…and says when the notes were read", /Notes read 3 h ago/.test(await line.textContent()), await line.textContent());
  await shot(page, "1440-light-usage");
  await pickRegion(page, "dateline-box");
  await page.waitForSelector('#r-inspector [data-usage-for="region:dateline-box"]');
  check(U, "a region no note embeds says so", (await page.locator('#r-inspector [data-usage-for="region:dateline-box"]').textContent()).includes("Not used in any note"));

  // Delete: warns, doesn't block.
  await pickRegion(page, "big-ring");
  const n = mock.log.length;
  await page.click('#regions .rcard[data-region="big-ring"] [data-action="more"]');
  await page.locator('.rmenu[data-region="big-ring"] button:has-text("Delete")').click();
  const dlg = page.locator("dialog.danger[open]");
  await dlg.waitFor();
  const warn = dlg.locator(".usage-warning");
  check(U, "Delete warns that the notes will show a broken embed, and names them", (await warn.textContent()).includes("These 2 notes will show a broken embed") && (await warn.locator("a").allTextContents()).join() === "Alpha,Delta", await warn.textContent());
  await shot(page, "1440-light-delete");
  await dlg.locator("input").fill("big-ring");
  check(U, "…but it doesn't block: the delete button is on once the id is typed", await dlg.locator('button.danger:has-text("Delete region")').isEnabled());
  await dlg.locator('button:has-text("Cancel")').click();
  check(U, "cancelling saves nothing", mock.log.length === n);

  // Change id: warns, doesn't block.
  await page.click('#regions .rcard[data-region="big-ring"] [data-action="more"]');
  await page.locator('.rmenu[data-region="big-ring"] button:has-text("Change id")').click();
  const rd = page.locator("dialog.rename-dlg[open]");
  await rd.waitFor();
  check(U, "Change id warns the same way", (await rd.locator(".usage-warning").textContent()).includes("These 2 notes will show a broken embed"));
  await rd.locator("#rename-id").fill("big-ring-2");
  await rd.locator("#rename-ack").check();
  check(U, "…and still lets it through", await rd.locator('[data-action="rename-go"]').isEnabled());
  await rd.locator('button:has-text("Cancel")').click();

  // Pins tab: the pin map.
  await page.click("#tab-btn-pins");
  await page.selectOption("#tab-pins select[aria-label=Slot]", SLOT.slug);
  await pickPinMap(page, "holy-sites");
  const pm = page.locator('#pn-inspector [data-usage-for="pinmap:holy-sites"]');
  check(U, "a pin map says which notes embed it", (await pm.textContent()).includes("Used in 1 note"), await pm.textContent());
  await page.locator('#pn-inspector [data-action="delete-map"]').click();
  const cd = page.locator("dialog.danger[open]");
  await cd.waitFor();
  check(U, "deleting it warns with the note", (await cd.locator(".usage-warning").textContent()).includes("This note will show a broken embed") && (await cd.locator(".usage-warning a").allTextContents()).join() === "Beta");
  check(U, "…without blocking", await cd.locator('button.danger:has-text("Delete pin map")').isEnabled());
  await cd.locator('button:has-text("Cancel")').click();

  // Maps & slots: the slot row.
  await page.click("#tab-btn-maps");
  await page.waitForSelector("#slots .slot");
  const sl = page.locator(`#slots [data-usage-for="slot:${SLOT.slug}"]`);
  check(U, "a slot row says which notes embed it", (await sl.textContent()).includes("Used in 4 notes"), await sl.textContent());
  check(U, "no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(U, "the Health tab lists broken embeds", async () => {
  const { ctx, page, errors } = await openAdmin("Flanz1", { tab: "health", wait: "#hl-summary" });
  await waitFor(page, async () => (await page.locator("[data-broken-embeds]").count()) > 0);
  const sec = page.locator('details[data-check="broken-embeds"]');
  check(U, "a Broken embeds section counts the embeds that point at something gone", (await sec.getAttribute("data-broken-embeds")) === "3" && (await sec.locator("summary").textContent()).includes("Broken embeds"), await sec.textContent());
  const rows = await sec.locator(".hl-row").evaluateAll((r) => r.map((x) => x.textContent));
  check(U, "each row names the note (a link), what is missing and why", rows.length === 3 && rows.every((t) => t.includes("Gamma")) && rows.some((t) => t.includes("ghost-region")) && rows.some((t) => t.includes("lost-battles")) && rows.some((t) => t.includes("ghost") && t.includes("slot")), rows.join(" | "));
  check(U, "the note links to the published note", (await sec.locator(".hl-row a").first().getAttribute("href")) === "https://wiki.example.test/Gamma");
  check(U, "it says when the notes were read", /Notes read 3 h ago/.test(await sec.textContent()));
  check(U, "the existing checks are still there", (await page.locator('details[data-check="older-map"]').count()) === 1);
  await shot(page, "1440-light-health");
  check(U, "no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
  for (const [width, scheme] of [[375, "light"], [375, "dark"], [768, "dark"]]) {
    const c = await openAdmin("Flanz1", { tab: "health", wait: "#hl-summary", viewport: { width, height: 900 }, colorScheme: scheme });
    await waitFor(c.page, async () => (await c.page.locator("[data-broken-embeds]").count()) > 0);
    check(U, `no sideways scrolling on Health at ${width} (${scheme})`, await noSideways(c.page));
    await shot(c.page, `${width}-${scheme}-health`);
    await c.ctx.close();
  }
  const c = await openAdmin("Flanz1", { viewport: { width: 375, height: 800 }, colorScheme: "dark" });
  await pickRegion(c.page, "landmark-disc");
  await c.page.waitForSelector('#r-inspector [data-usage-for="region:landmark-disc"]');
  check(U, "no sideways scrolling on a region card at 375 (dark)", await noSideways(c.page));
  await c.page.locator('#r-inspector [data-usage-for="region:landmark-disc"] summary').focus();
  await c.page.keyboard.press("Enter");
  check(U, "the usage line opens from the keyboard", await c.page.locator('#r-inspector [data-usage-for="region:landmark-disc"] .usage-list a').first().isVisible());
  check(U, "no sideways scrolling with it open", await noSideways(c.page));
  await shot(c.page, "375-dark-region");
  await c.ctx.close();
});

await step(U, "without a usage.json nothing shows and nothing breaks", async () => {
  renameSync(path.join(DIST, "usage.json"), path.join(DIST, "usage.off"));
  const { ctx, page, errors } = await openAdmin("Flanz1");
  await pickRegion(page, "big-ring");
  await page.waitForTimeout(800);
  check(U, "no usage line on a region card", (await page.locator("[data-usage-for]").count()) === 0);
  await page.click('#regions .rcard[data-region="big-ring"] [data-action="more"]');
  await page.locator('.rmenu[data-region="big-ring"] button:has-text("Delete")').click();
  await page.locator("dialog.danger[open]").waitFor();
  check(U, "the delete dialog has no usage warning", (await page.locator(".usage-warning").count()) === 0);
  await page.locator('dialog.danger[open] button:has-text("Cancel")').click();
  await page.click("#tab-btn-health");
  await waitFor(page, async () => (await page.locator("[data-broken-embeds]").count()) > 0);
  check(U, "Health says quietly that broken embeds aren't checked yet", (await page.getAttribute("[data-broken-embeds]", "data-broken-embeds")) === "unavailable");
  check(U, "no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
  renameSync(path.join(DIST, "usage.off"), path.join(DIST, "usage.json"));
});

await browser.close();
site.close();
await finish(OUT);
