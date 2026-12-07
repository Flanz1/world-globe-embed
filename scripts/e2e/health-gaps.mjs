// e2e-suite: roots=ADMIN,EDITOR,WORKER,src/shared/health.ts,src/shared/gaps.ts weight=3
/**
 * Browser checks for the Health tab's gaps and slivers (src/shared/gaps.ts) and the jump into the region editor:
 * a thin strip between two regions and a thin overlap of two others are listed (open, with a count; each row names
 * both maps), and Fix in editor opens the editor centred and zoomed on the spot with a marker and a bar, Snap to neighbour closes
 * the gap as one undo step, a save makes the spot disappear from the tab, a region with lots of vertices is checked
 * after the tab is drawn, and nothing scrolls sideways at 375 px. E2E_SHOTS=1 saves screenshots (375/768/1440,
 * light and dark) to .e2e/health-gaps.
 *
 *   npm run e2e -- health-gaps
 */
import { mkdir } from "node:fs/promises";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { makeFixture, SLOT } from "./fixture.mjs";
import { MockGitHub } from "./mock-github.mjs";
import { port } from "./ports.mjs";
import { useAdminApi } from "./admin-api.mjs";
import { apiPages, box, editorCall, launchBrowser, recorder, serveDir } from "./harness.mjs";

const OUT = path.resolve(".e2e/health-gaps");
const PORT = port(4173);
const ADMIN = `http://localhost:${PORT}/admin/`;
await mkdir(OUT, { recursive: true });

const { results, check, step, finish } = recorder({ grouped: true });

const dir = await makeFixture({ quiet: true });
writeFileSync(
  path.join(dir, "content/access.json"),
  JSON.stringify({ $schema: "../schema/access.schema.json", users: [{ id: 45669787, login: "Flanz1", permissions: ["maps", "regions", "editOthers", "deleteOthers", "users"] }] }, null, 2) + "\n",
);
// A world radius, so sizes are in km².
const slotsFile = path.join(dir, "content/slots.json");
const slots = JSON.parse(readFileSync(slotsFile, "utf8"));
slots.slots[SLOT.slug].radius = 8100;
writeFileSync(slotsFile, JSON.stringify(slots, null, 2) + "\n");
const feature = (id, name, ring, props = {}) => ({
  $schema: "../../schema/region.schema.json",
  type: "Feature",
  id,
  properties: { name, slot: SLOT.slug, map: "landmarks", color: "#00e5ff", fillOpacity: 0.25, label: true, updated: "2026-11-12T12:00:00Z", partLocked: [false], ...props },
  geometry: { type: "Polygon", coordinates: [ring] },
});
const write = (r) => writeFileSync(path.join(dir, "content/regions", `${r.id}.json`), JSON.stringify(r, null, 2) + "\n");
// Gap: A and B are 0.05° apart over 10°, walled in above and below. Sliver: C and D overlap by 0.05°.
write(feature("gap-a", "Gap West", box(100, 20, 110, 30)));
write(feature("gap-b", "Gap East", box(110.05, 20, 120, 30)));
write(feature("gap-north", "Gap North", box(95, 30, 125, 40)));
write(feature("gap-south", "Gap South", box(95, 10, 125, 20)));
write(feature("sliver-c", "Sliver West", box(100, -10, 110, -1)));
write(feature("sliver-d", "Sliver East", box(109.95, -11, 120, 0)));
// A region with thousands of vertices: the search then runs after the tab is drawn.
const dense = Array.from({ length: 8200 }, (_, i) => [Math.round((-150 + 4 * Math.cos((i / 8200) * 2 * Math.PI)) * 1e4) / 1e4, Math.round((-60 + 4 * Math.sin((i / 8200) * 2 * Math.PI)) * 1e4) / 1e4]);
dense.push(dense[0]);
write(feature("dense-ring", "Dense Ring", dense));

execFileSync("npm", ["run", "build"], { shell: process.platform === "win32", cwd: dir, stdio: "pipe" });
const site = serveDir(path.join(dir, "dist"), PORT);
const browser = await launchBrowser({ gl: false });
const mock = new MockGitHub({ root: dir, branches: ["main"] });
const openApi = apiPages({ browser, mock, useAdminApi, adminUrl: ADMIN, csp: true });
const open = (as, { colorScheme = "light", width = 1440 } = {}) => openApi(as, { viewport: { width, height: 900 }, colorScheme });
const waitFor = async (page, fn, ms = 15000) => {
  const t0 = Date.now();
  while (!(await fn()) && Date.now() - t0 < ms) await page.waitForTimeout(100);
};
const T = "health-gaps";
const SHOTS = process.env.E2E_SHOTS === "1";
const shot = (page, name) => (SHOTS ? page.screenshot({ path: path.join(OUT, `${name}.png`) }) : null);
/** The summary has stopped saying the search is running. */
const searched = (page) => waitFor(page, () => page.evaluate(() => { const t = document.querySelector("#hl-summary")?.textContent ?? ""; return t !== "" && t !== "Loading…" && !t.includes("Looking for gaps"); }), 30000);

await step(T, "a gap and a sliver are listed, after the tab is drawn", async () => {
  const { ctx, page, errors } = await open("Flanz1");
  await page.goto(ADMIN + "#health");
  const t0 = Date.now();
  await searched(page);
  const ms = Date.now() - t0;
  const gap = page.locator('details[data-check="gap"]');
  const sliver = page.locator('details[data-check="sliver"]');
  check(T, "a Gaps group lists the strip between Gap West and Gap East", (await gap.count()) === 1 && (await gap.textContent()).includes("gap-a") && (await gap.textContent()).includes("gap-b"));
  check(T, "a Slivers group lists the overlap of Sliver West and Sliver East", (await sliver.count()) === 1 && (await sliver.textContent()).includes("sliver-c") && (await sliver.textContent()).includes("sliver-d"));
  check(T, "they are notices and fewer than ten, so the groups start open", (await gap.getAttribute("open")) !== null && (await sliver.getAttribute("open")) !== null);
  check(T, "each row names the maps and has one button, Fix in editor", (await gap.locator(".hl-maps").textContent()) === "Gap West, Gap East, Gap North and Gap South" && (await gap.locator(".hl-row button").count()) === 1 && (await gap.locator(".hl-row button").textContent()) === "Fix in editor", await gap.textContent());
  check(T, "the size is in km²", /about [\d.,]+ km²/.test(await gap.textContent()), await gap.textContent());
  check(T, "nothing else is reported (the dense ring and the walls are fine)", (await page.locator(".hl-spot").count()) === 2, String(await page.locator(".hl-spot").count()));
  check(T, "the tab button counts them", /notice/.test((await page.getAttribute("#tab-btn-health", "aria-label")) ?? ""), await page.getAttribute("#tab-btn-health", "aria-label"));
  console.log(`  gap and sliver search finished ${ms} ms after the tab opened (8,200-vertex ring present)`);
  check(T, "no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(T, "Fix in editor centres the editor on the spot; Snap to neighbour closes the gap in one undo step; saving clears it", async () => {
  const { ctx, page, errors } = await open("Flanz1");
  await page.goto(ADMIN + "#health");
  await searched(page);
  await shot(page, "1440-light-health");
  await page.locator('details[data-check="gap"] [data-act="open-spot"]').click();
  await page.waitForSelector("dialog.editor .ed-spot-bar", { timeout: 15000 });
  const ed = editorCall(page);
  const view = await ed("view");
  check(T, "the view is centred on the strip", Math.abs(view.cx - 110.025) < 0.05 && Math.abs(view.cy - 25) < 0.6, JSON.stringify(view));
  check(T, "and zoomed in on the 10° strip", view.k > 15, String(view.k));
  const bar = page.locator("dialog.editor .ed-spot-bar");
  check(T, "the bar says what it is, with Snap to neighbour and Hide marker", (await bar.textContent()).includes("Unclaimed strip") && (await bar.locator('[data-act="spot-snap"]').isEnabled()) && (await bar.locator('[data-act="spot-hide"]').count()) === 1);
  await shot(page, "1440-light-editor");
  const before = JSON.stringify((await ed("state")).parts);
  await bar.locator('[data-act="spot-snap"]').click();
  const after = (await ed("state")).parts;
  const xs = after[0][0].map((p) => p[0]);
  check(T, "Snap moved the east side onto the neighbour's border", xs.filter((x) => Math.abs(x - 110.05) < 1e-6).length === 2 && !xs.includes(110), JSON.stringify(after[0][0]));
  check(T, "and said what it did", (await page.textContent("dialog.editor .ed-msg")).includes("Snapped 2 vertices"));
  await page.keyboard.press("Control+z");
  check(T, "one undo puts it back", JSON.stringify((await ed("state")).parts) === before);
  await page.keyboard.press("Control+Shift+z");
  await bar.locator('[data-act="spot-hide"]').click();
  check(T, "Hide marker turns into Show marker", (await bar.locator('[data-act="spot-hide"]').textContent()) === "Show marker");
  const n0 = mock.log.length;
  await page.click("dialog.editor .ed-save");
  await waitFor(page, async () => mock.log.length > n0, 15000);
  await page.waitForTimeout(800);
  const saved = JSON.parse(mock.read("main", "content/regions/gap-a.json").toString());
  check(T, "Save is the normal save", saved.geometry.coordinates[0].some((p) => p[0] === 110.05));
  if (await page.locator("dialog.editor").count()) await page.locator("dialog.editor button", { hasText: /^Close$/ }).click();
  await waitFor(page, async () => !(await page.locator("dialog.editor").count()), 10000);
  await page.goto(ADMIN + "#health");
  await page.click("#tab-health button:has-text('Check again')");
  await searched(page);
  check(T, "the gap is gone from the tab", (await page.locator('details[data-check="gap"]').count()) === 0, await page.textContent("#tab-health"));
  check(T, "the sliver is still there", (await page.locator('details[data-check="sliver"]').count()) === 1);
  check(T, "no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(T, "Fix in editor on a sliver opens its first map at the overlap", async () => {
  const { ctx, page } = await open("Flanz1");
  await page.goto(ADMIN + "#health");
  await searched(page);
  await page.locator('details[data-check="sliver"] [data-act="open-spot"]').click();
  await page.waitForSelector("dialog.editor .ed-spot-bar", { timeout: 15000 });
  check(T, "the editor is on the first of the two maps", (await editorCall(page)("id")) === "sliver-c");
  const view = await editorCall(page)("view");
  check(T, "centred on the overlap", Math.abs(view.cx - 110) < 0.1 && Math.abs(view.cy - -5.5) < 6, JSON.stringify(view));
  await ctx.close();
});

await step(T, "phone and tablet widths, light and dark", async () => {
  for (const [width, scheme] of [[375, "light"], [375, "dark"], [768, "dark"], [1440, "dark"]]) {
    const c = await open("Flanz1", { width, colorScheme: scheme });
    await c.page.goto(ADMIN + "#health");
    await searched(c.page);
    if (width === 375) check(T, `no sideways scrolling at 375 (${scheme})`, !(await c.page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)));
    await shot(c.page, `${width}-${scheme}-health`);
    if (width === 375) {
      await c.page.locator('details[data-check="sliver"] [data-act="open-spot"]').click();
      await c.page.waitForSelector("dialog.editor .ed-spot-bar", { timeout: 15000 });
      check(T, `the bar fits the screen at 375 (${scheme})`, await c.page.evaluate(() => { const r = document.querySelector(".ed-spot-bar").getBoundingClientRect(); return r.right <= innerWidth && r.left >= 0; }));
      await shot(c.page, `375-${scheme}-editor`);
    }
    await c.ctx.close();
  }
});

await browser.close();
site.close();
await finish(OUT, { results });
