// e2e-suite: roots=ADMIN,WORKER,src/shared/health.ts weight=1
/**
 * Browser checks for the Health tab: a region drawn on a map its slot no longer shows is listed under
 * "Drawn on a different base map" (open, with a count on the tab), the row names the map and its one button,
 * Fix in editor, opens it; a group of ten or more starts folded; the checks that passed are one folded line with
 * ticks; nothing scrolls sideways at 375 px, and once the problem is gone the tab says all clear. E2E_SHOTS=1 also saves screenshots
 * (375/768/1440, light and dark, problems and all clear) to .e2e/health.
 *
 *   npm run e2e -- health
 */
import { mkdir } from "node:fs/promises";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { makeFixture } from "./lib/fixture.mjs";
import { MockGitHub } from "./lib/mock-github.mjs";
import { port } from "./lib/ports.mjs";
import { useAdminApi } from "./admin-api.mjs";
import { apiPages, launchBrowser, recorder, serveDir } from "./lib/harness.mjs";

const OUT = path.resolve(".e2e/health");
const PORT = port(4173);
const ADMIN = `http://localhost:${PORT}/admin/`;
await mkdir(OUT, { recursive: true });

const { results, check, step, finish } = recorder({ grouped: true });

const dir = await makeFixture({ quiet: true });
writeFileSync(
  path.join(dir, "content/access.json"),
  JSON.stringify(
    {
      $schema: "../schema/access.schema.json",
      users: [
        { id: 45669787, login: "Flanz1", permissions: ["maps", "regions", "editOthers", "deleteOthers", "users"] },
        { id: 5002, login: "carto-ann", permissions: ["regions"] },
      ],
    },
    null,
    2,
  ) + "\n",
);
execFileSync("npm", ["run", "build"], { shell: process.platform === "win32", cwd: dir, stdio: "pipe" });
const DIST = path.join(dir, "dist");
const site = serveDir(DIST, PORT);

const browser = await launchBrowser({ gl: false });
const mock = new MockGitHub({ root: dir, branches: ["main"] });

const openApi = apiPages({ browser, mock, useAdminApi, adminUrl: ADMIN, csp: true });
const open = (as, { colorScheme = "light", width = 1440, mockOf = mock } = {}) => openApi(as, { viewport: { width, height: 900 }, colorScheme, mock: mockOf });
const waitFor = async (page, fn, ms = 10000) => {
  const t0 = Date.now();
  while (!(await fn()) && Date.now() - t0 < ms) await page.waitForTimeout(100);
};


const T = "health";
const SHOTS = process.env.E2E_SHOTS === "1";
const loaded = (page) => waitFor(page, () => page.evaluate(() => !!document.querySelector("#hl-summary") && document.querySelector("#hl-summary").textContent !== "Loading…"), 20000);
const shot = (page, name) => (SHOTS ? page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: false }) : null);

await step(T, "a problem is listed, grouped and openable", async () => {
  const { ctx, page, errors } = await open("Flanz1");
  await page.goto(ADMIN + "#health");
  await loaded(page);
  const summary = await page.textContent("#hl-summary");
  check(T, "the summary counts the problem with a glyph and text", /✕ 1 problem/.test(summary), summary);
  check(T, "the tab button shows the count, named \"Health, …\"", (await page.getAttribute("#tab-btn-health", "aria-label"))?.startsWith("Health, 1 problem"), await page.getAttribute("#tab-btn-health", "aria-label"));
  const group = page.locator('details[data-check="older-map"]');
  check(T, "the \"Drawn on a different base map\" group is open and names the map", (await group.getAttribute("open")) !== null && (await group.textContent()).includes("Old Province") && (await group.textContent()).includes("retired-map"));
  const passed = page.locator("details.hl-checked");
  check(T, "checks with nothing found are one folded line, each with a tick", (await passed.count()) === 1 && (await passed.getAttribute("open")) === null && (await passed.locator("li .hl-tick").count()) >= 5 && /Also checked/.test(await passed.locator("summary").textContent()), await passed.textContent());
  const row = group.locator(".hl-row");
  check(T, "the row names the map by its name and has one button, Fix in editor", (await row.locator("button").count()) === 1 && (await row.locator("button").textContent()) === "Fix in editor" && (await row.locator(".hl-maps").textContent()) === "Old Province", await row.textContent());
  check(T, "the card head has the count pill and Check again", (await page.locator("#tab-health .card-head .rcount-pill").textContent()) === "1" && (await page.locator("#tab-health .card-head button").textContent()) === "Check again");
  await shot(page, "1440-light-problems");
  await row.locator("button").click();
  await waitFor(page, () => page.locator("#editor, .editor, dialog[open]").count().then((n) => n > 0), 10000);
  check(T, "Fix in editor opens the map", (await page.locator("dialog[open], .editor").count()) > 0);
  check(T, "no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
  for (const [width, scheme] of [[375, "light"], [768, "light"], [768, "dark"], [1440, "dark"], [375, "dark"]]) {
    const c = await open("Flanz1", { width, colorScheme: scheme });
    await c.page.goto(ADMIN + "#health");
    await loaded(c.page);
    if (width === 375) {
      const wide = await c.page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      check(T, `no sideways scrolling at 375 (${scheme})`, !wide);
    }
    await shot(c.page, `${width}-${scheme}-problems`);
    await c.ctx.close();
  }
});

await step(T, "a group of ten or more starts folded, a smaller one open", async () => {
  const base = JSON.parse(readFileSync(path.join(dir, "content/regions/old-map-region.json"), "utf8"));
  const extra = Array.from({ length: 9 }, (_, i) => `old-map-${i + 2}`);
  for (const id of extra) writeFileSync(path.join(dir, "content/regions", `${id}.json`), JSON.stringify({ ...base, id, properties: { ...base.properties, name: `Old Province ${id.slice(8)}` } }, null, 2) + "\n");
  try {
    const many = new MockGitHub({ root: dir, branches: ["main"] });
    const { ctx, page } = await open("Flanz1", { mockOf: many });
    await page.goto(ADMIN + "#health");
    await loaded(page);
    const group = page.locator('details[data-check="older-map"]');
    check(T, "ten problems in one group: folded", (await group.locator(".hl-row").count()) === 10 && (await group.getAttribute("open")) === null, String(await group.locator(".hl-row").count()));
    await group.locator("summary").click();
    check(T, "and it opens on a click", (await group.getAttribute("open")) !== null && (await group.locator(".hl-row button").first().isVisible()));
    await ctx.close();
  } finally {
    for (const id of extra) rmSync(path.join(dir, "content/regions", `${id}.json`));
  }
});

await step(T, "all clear once the problem is gone", async () => {
  rmSync(path.join(dir, "content/regions/old-map-region.json"));
  const clean = new MockGitHub({ root: dir, branches: ["main"] });
  const { ctx, page } = await open("Flanz1", { mockOf: clean });
  await page.goto(ADMIN + "#health");
  await loaded(page);
  check(T, "says all clear, once", (await page.textContent("#hl-summary")).includes("All clear") && (await page.textContent("#hl-summary")).includes("nothing to fix"));
  check(T, "no count on the tab", (await page.getAttribute("#tab-btn-health", "aria-label")) === "Health");
  await page.click("#tab-health button:has-text('Check again')");
  check(T, "Check again says so", (await page.textContent("#tab-health")).includes("Checked just now"));
  await shot(page, "1440-light-clear");
  await ctx.close();
  for (const [width, scheme] of [[375, "light"], [768, "dark"], [1440, "dark"]]) {
    const c = await open("Flanz1", { width, colorScheme: scheme, mockOf: clean });
    await c.page.goto(ADMIN + "#health");
    await loaded(c.page);
    await shot(c.page, `${width}-${scheme}-clear`);
    await c.ctx.close();
  }
});

await browser.close();
site.close();
await finish(OUT, { results });
