// e2e-suite: roots=VIEWER,EDITOR,src/viewer/timeline.ts,src/admin/editor/era.ts,src/admin/region-eras.ts,src/admin/dates.ts weight=4
/**
 * Browser checks for dates, eras and the embed's year slider, in headless Chromium.
 *
 *   npm run e2e -- timeline
 *
 * 1. A dated ?regions= stack with pins on a slot with a timeline: the slider (readout with the era label, ticks,
 *    previous/next change, keyboard) changes which regions are painted, which layer switches show and which pins
 *    are on the map; ?year= picks the start year; ?timeline=0 hides the slider but still filters; ?timeline=1
 *    shows it on an embed with nothing dated. Flat (pixels) and globe.
 * 2. A region with eras (?region=<base> or any era): the era of the year is shown, the slider swaps the outline,
 *    and no region file is fetched twice.
 * 3. The region editor's "New era from year…" writes both files in one commit (the open region ends, the copy
 *    starts, eraOf the base) through the fake GitHub and admin API, and the Regions tab lists the era under its base.
 *
 * Screenshots (375 / 900 px, light and dark) and report.json go to .e2e/timeline/. Exits non-zero if any check fails.
 */
import { mkdir } from "node:fs/promises";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { SLOT, MAP, makeFixture, edTab } from "./fixture.mjs";
import { MockGitHub } from "./mock-github.mjs";
import { useAdminApi } from "./admin-api.mjs";
import { port } from "./ports.mjs";
import { pickRegion } from "./regions-ui.mjs";
import { box, launchBrowser, ready, recorder, serveDir } from "./harness.mjs";

const OUT = path.resolve(".e2e/timeline");
const BRANCH = "test/timeline";
const SITE = `http://localhost:${port(4173)}`;
await mkdir(OUT, { recursive: true });

const { check, step, finish } = recorder({ grouped: true });

const mk = (id, b, props) => ({ $schema: "../../schema/region.schema.json", type: "Feature", id, properties: { slot: SLOT.slug, map: MAP.id, fillOpacity: 1, label: false, updated: "2026-11-11T12:00:00Z", ...props }, geometry: { type: "Polygon", coordinates: [box(...b)] } });
const dir = await makeFixture({ quiet: true });
const w = (f) => writeFileSync(path.join(dir, `content/regions/${f.id}.json`), JSON.stringify(f, null, 2) + "\n");
// A stack: realm-a until 1200, realm-b from 1200. Only realm-a covers lon 117, only realm-b lon 93.
w(mk("realm-a", [100, -60, 120, -30], { color: "#00e5ff", name: "Realm A", from: 1000, to: 1200 }));
w(mk("realm-b", [90, -60, 112, -30], { color: "#ff9100", name: "Realm B", from: 1200 }));
// An era group: the kingdom grows west in 1300.
w(mk("kingdom", [-30, -20, -10, 0], { color: "#00c853", name: "Kingdom", from: 1000, to: 1300 }));
w(mk("kingdom-1300", [-40, -25, 0, 5], { color: "#d500f9", name: "Kingdom", from: 1300, eraOf: "kingdom" }));
// For the editor: a dated region with no end yet.
w(mk("duchy", [40, 10, 60, 30], { color: "#2979ff", name: "Duchy", from: 1000 }));
// Pins (on the map "duchy", which is not in the stack): one until 1150, one from 1150, one undated.
mkdirSync(path.join(dir, "content/pins"), { recursive: true });
const pin = (id, name, at, extra) =>
  writeFileSync(path.join(dir, `content/pins/${id}.json`), JSON.stringify({ type: "Feature", id, properties: { slot: SLOT.slug, map: MAP.id, name, kind: "fortress", region: "duchy", ...extra }, geometry: { type: "Point", coordinates: at } }, null, 2) + "\n");
pin("old-fort", "Old Fort", [110, -46], { to: 1150 });
pin("new-fort", "New Fort", [105, -40], { from: 1150 });
pin("ever-well", "Ever Well", [95, -55], {});
const slotsFile = path.join(dir, "content/slots.json");
const slots = JSON.parse(readFileSync(slotsFile, "utf8"));
slots.slots[SLOT.slug].timeline = { start: 1000, end: 1500, year: 1100, label: "AR" };
writeFileSync(slotsFile, JSON.stringify(slots, null, 2) + "\n");
execFileSync("npm", ["run", "build"], { shell: process.platform === "win32", cwd: dir, env: { ...process.env, VITE_CONTENT_BRANCH: BRANCH }, stdio: "pipe" });
console.log(`Fixture: ${dir}`);

const server = serveDir(path.join(dir, "dist"), port(4173));
const browser = await launchBrowser();
const V = "viewer";
const E = "eras";
const A = "editor";
const W = 900;
const H = 520;

/** Opens an embed; resolves to { ctx, page, errors, requests }. */
async function embed(query, { width = W, height = H, colorScheme = "dark" } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, colorScheme });
  const page = await ctx.newPage();
  const errors = [];
  const requests = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("request", (r) => requests.push(r.url()));
  await page.goto(`${SITE}/v/${SLOT.slug}/?${query}`);
  await ready(page);
  await page.waitForTimeout(700);
  return { ctx, page, errors, requests };
}
/** Flat view: the pixel at map position (lon, lat), with the view framed on `bounds` (as flat.ts frames it). */
function flatPixel(page, bounds, lon, lat, width = W, height = H) {
  const aspect = MAP.w / MAP.h;
  const ky = 2 / aspect;
  const bw = (bounds[2] - bounds[0]) * 1.3;
  const bh = (bounds[3] - bounds[1]) * 1.3;
  const k = Math.min(width / bw, height / (bh * ky));
  const cx = (bounds[0] + bounds[2]) / 2;
  const cy = (bounds[1] + bounds[3]) / 2;
  const x = (lon - cx) * k + width / 2;
  const y = (cy - lat) * k * ky + height / 2;
  return page.evaluate(([x, y]) => {
    const c = document.getElementById("globe");
    const d = c.width / c.getBoundingClientRect().width;
    return [...c.getContext("2d").getImageData(Math.round(x * d), Math.round(y * d), 1, 1).data];
  }, [x, y]);
}
const near = (px, hex, tol = 60) => {
  const n = parseInt(hex.slice(1), 16);
  return Math.abs(px[0] - (n >> 16)) + Math.abs(px[1] - ((n >> 8) & 255)) + Math.abs(px[2] - (n & 255)) <= tol;
};
const readout = (page) => page.locator(".wtl-year").textContent();
const pinShown = (page, name) => page.locator(`.wpin[data-name="${name}"]:not([hidden])`).count().then((n) => n > 0);
const layerNames = (page) => page.locator(".rlayers label span").allTextContents();
const setYear = async (page, y) => {
  await page.locator(".wtl input").fill(String(y));
  await page.waitForTimeout(500);
};

const STACK = [90, -60, 120, -30];
await step(V, "flat stack: start year, slider, maps, pins", async () => {
  const { ctx, page, errors } = await embed("regions=realm-a,realm-b&pins=1&view=flat");
  check(V, "the slider shows with the slot's start year and era label", (await page.locator(".wtl").isVisible()) && (await readout(page)) === "1100 AR", await readout(page));
  check(V, "the slider spans the slot timeline, step 1", (await page.locator(".wtl input").getAttribute("min")) === "1000" && (await page.locator(".wtl input").getAttribute("max")) === "1500" && (await page.locator(".wtl input").getAttribute("step")) === "1");
  check(V, "a tick at each change year (1150 pins, 1200 maps)", (await page.locator(".wtl-ticks i").count()) === 2, String(await page.locator(".wtl-ticks i").count()));
  check(V, "at 1100 only realm-a is painted", near(await flatPixel(page, STACK, 117, -45), "#00e5ff") && !near(await flatPixel(page, STACK, 93, -45), "#ff9100"), `${await flatPixel(page, STACK, 117, -45)} / ${await flatPixel(page, STACK, 93, -45)}`);
  check(V, "…only its layer switch is listed", JSON.stringify(await layerNames(page)) === JSON.stringify(["Realm A"]), (await layerNames(page)).join(","));
  check(V, "…and only the pins of 1100 (and the undated one)", (await pinShown(page, "Old Fort")) && !(await pinShown(page, "New Fort")) && (await pinShown(page, "Ever Well")));
  check(V, "Previous change is off at the first change", await page.locator('.wtl-step[data-step="prev"]').isDisabled());
  await page.screenshot({ path: path.join(OUT, "stack-flat-1100-900-dark.png") });
  await page.locator('.wtl-step[data-step="next"]').click();
  await page.waitForTimeout(500);
  check(V, "Next change jumps to 1150: the pins swap", (await readout(page)) === "1150 AR" && !(await pinShown(page, "Old Fort")) && (await pinShown(page, "New Fort")), await readout(page));
  await page.locator('.wtl-step[data-step="next"]').click();
  await page.waitForTimeout(500);
  check(V, "…then to 1200: realm-b replaces realm-a", (await readout(page)) === "1200 AR" && !near(await flatPixel(page, STACK, 117, -45), "#00e5ff") && near(await flatPixel(page, STACK, 93, -45), "#ff9100"), `${await flatPixel(page, STACK, 117, -45)} / ${await flatPixel(page, STACK, 93, -45)}`);
  check(V, "…and the layer switches follow", JSON.stringify(await layerNames(page)) === JSON.stringify(["Realm B"]), (await layerNames(page)).join(","));
  check(V, "Next change is off after the last change", await page.locator('.wtl-step[data-step="next"]').isDisabled());
  await page.locator(".wtl input").focus();
  await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(500);
  check(V, "the keyboard moves one year: 1199 shows realm-a again", (await readout(page)) === "1199 AR" && near(await flatPixel(page, STACK, 117, -45), "#00e5ff"), await readout(page));
  check(V, "the slider says the year to screen readers", (await page.locator(".wtl input").getAttribute("aria-valuetext")) === "1199 AR");
  await page.keyboard.press("End");
  await page.waitForTimeout(400);
  check(V, "End goes to the timeline's end", (await readout(page)) === "1500 AR");
  check(V, "no errors", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
});

await step(V, "?year=, ?timeline=0 and ?timeline=1", async () => {
  {
    const { ctx, page } = await embed("regions=realm-a,realm-b&pins=1&view=flat&year=1250");
    check(V, "?year=1250 starts there: realm-b, the new fort", (await readout(page)) === "1250 AR" && near(await flatPixel(page, STACK, 93, -45), "#ff9100") && (await pinShown(page, "New Fort")) && !(await pinShown(page, "Old Fort")));
    await ctx.close();
  }
  {
    const { ctx, page } = await embed("regions=realm-a,realm-b&pins=1&view=flat&year=1250&timeline=0");
    check(V, "?timeline=0 hides the slider…", (await page.locator(".wtl").count()) === 0);
    check(V, "…but still filters at the start year", near(await flatPixel(page, STACK, 93, -45), "#ff9100") && !near(await flatPixel(page, STACK, 117, -45), "#00e5ff") && !(await pinShown(page, "Old Fort")));
    await ctx.close();
  }
  {
    const { ctx, page } = await embed("region=landmark-disc&view=flat");
    check(V, "nothing dated shown: no slider", (await page.locator(".wtl").count()) === 0);
    await ctx.close();
  }
  {
    const { ctx, page } = await embed("region=landmark-disc&view=flat&timeline=1");
    check(V, "?timeline=1 shows it anyway", await page.locator(".wtl").isVisible());
    await ctx.close();
  }
});

await step(V, "globe stack", async () => {
  const { ctx, page, errors } = await embed("regions=realm-a,realm-b&pins=1&view=globe&year=1100");
  check(V, "[globe] slider and the 1100 switches and pins", (await readout(page)) === "1100 AR" && JSON.stringify(await layerNames(page)) === JSON.stringify(["Realm A"]) && (await pinShown(page, "Old Fort")));
  await setYear(page, 1300);
  check(V, "[globe] at 1300: realm-b's switch, the new fort", JSON.stringify(await layerNames(page)) === JSON.stringify(["Realm B"]) && (await pinShown(page, "New Fort")) && !(await pinShown(page, "Old Fort")), (await layerNames(page)).join(","));
  await page.screenshot({ path: path.join(OUT, "stack-globe-1300-900-dark.png") });
  check(V, "[globe] no errors", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
  for (const scheme of ["light", "dark"]) {
    const s = await embed(`regions=realm-a,realm-b&pins=1&view=globe&theme=${scheme}`, { width: 375, height: 640, colorScheme: scheme });
    const bb = await s.page.locator(".wtl").boundingBox();
    check(V, `[375 ${scheme}] the slider fits the phone width`, !!bb && bb.x >= 0 && bb.x + bb.width <= 375, JSON.stringify(bb));
    await s.page.screenshot({ path: path.join(OUT, `stack-globe-375-${scheme}.png`) });
    await s.ctx.close();
  }
});

const KINGDOM = [-30, -20, -10, 0];
await step(E, "a map with eras swaps its outline", async () => {
  const { ctx, page, errors, requests } = await embed("region=kingdom&view=flat");
  const fetched = (id) => requests.filter((u) => u.endsWith(`/regions/${id}.json`)).length;
  check(E, "at 1100 the first era is shown", near(await flatPixel(page, KINGDOM, -20, -10), "#00c853") && !near(await flatPixel(page, KINGDOM, -35, -10), "#d500f9"));
  check(E, "the later era isn't fetched until the slider is used", fetched("kingdom-1300") === 0);
  check(E, "the slider ticks the era change", (await page.locator(".wtl-ticks i").count()) === 1);
  await setYear(page, 1300);
  check(E, "at 1300 the later era's outline replaces it", near(await flatPixel(page, KINGDOM, -20, -10), "#d500f9") && near(await flatPixel(page, KINGDOM, -35, -10), "#d500f9"), `${await flatPixel(page, KINGDOM, -35, -10)}`);
  await setYear(page, 1100);
  await setYear(page, 1300);
  await setYear(page, 1100);
  check(E, "back and forth: the first era again", near(await flatPixel(page, KINGDOM, -20, -10), "#00c853"));
  check(E, "…and each era file was fetched once", fetched("kingdom") === 1 && fetched("kingdom-1300") === 1, `${fetched("kingdom")}/${fetched("kingdom-1300")}`);
  check(E, "no errors", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
  const s = await embed("region=kingdom-1300&view=flat&year=1100");
  check(E, "?region=<later era> at 1100 shows the era of 1100", near(await flatPixel(s.page, KINGDOM, -20, -10), "#00c853") && s.requests.filter((u) => u.endsWith("/regions/kingdom-1300.json")).length === 0);
  await s.ctx.close();
  const g = await embed("region=kingdom&view=globe");
  await setYear(g.page, 1400);
  const globeFetched = g.requests.filter((u) => u.endsWith("/regions/kingdom-1300.json")).length;
  check(E, "[globe] the slider swaps eras (fetching the later era once) without errors", (await readout(g.page)) === "1400 AR" && globeFetched === 1 && g.errors.length === 0, `kingdom-1300 fetched ${globeFetched}× ${g.errors.join(" | ")}`);
  await g.page.screenshot({ path: path.join(OUT, "eras-globe-1400-900-dark.png") });
  await g.ctx.close();
});

await step(A, "New era from year… in the editor", async () => {
  const mock = new MockGitHub({ root: dir, branches: ["main", BRANCH] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await ctx.route("https://api.github.com/**", (r) => mock.handle(r));
  await useAdminApi(ctx, mock, { branch: BRANCH });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && !/^Failed to load resource/.test(m.text()) && errors.push(m.text()));
  const D = "dialog.editor";
  await page.goto(`${SITE}/admin/#regions`);
  await page.waitForSelector('#regions .rrow[data-region="duchy"]', { timeout: 15000 });
  check(A, "the list shows a map's years", ((await page.locator('#r-tree .rrow[data-region="realm-a"] .rdates').textContent()) ?? "").includes("1000"));
  check(A, "…and lists an era right under its base, indented", (await page.locator('#r-tree .rrow[data-region="kingdom"] + .rrow[data-region="kingdom-1300"][data-era-of="kingdom"]').count()) === 1);
  await pickRegion(page, "duchy");
  await page.locator('[data-region="duchy"] [data-action="edit"]').click();
  await page.waitForSelector(`${D}[open]`);
  await page.waitForTimeout(500);
  await edTab(page, "region");
  const from = page.locator(`${D} [data-dates] input[name="from"]`);
  check(A, "the Dates fields show the map's years", (await from.inputValue()) === "1000");
  await page.locator(`${D} [data-dates] input[name="to"]`).fill("900");
  check(A, "an end before the start is refused next to the fields", ((await page.locator(`${D} [data-dates] .dates-error`).first().textContent()) ?? "").length > 0);
  await page.locator(`${D} [data-dates] input[name="to"]`).fill("");
  await page.screenshot({ path: path.join(OUT, "editor-dates-1440.png") });
  const n0 = mock.log.length;
  await page.click(`${D} [data-act="new-era"]`);
  const dlg = page.locator("dialog.era-dlg[open]");
  await dlg.waitFor();
  await dlg.locator('input[name="era-year"]').fill("1250");
  check(A, "the new era's id defaults to <base>-<year>", (await dlg.locator('input[name="era-id"]').inputValue()) === "duchy-1250");
  await page.screenshot({ path: path.join(OUT, "editor-new-era-1440.png") });
  await dlg.locator('[data-action="era-save"]').click();
  const t0 = Date.now();
  while (mock.log.length < n0 + 1 && Date.now() - t0 < 15000) await page.waitForTimeout(100);
  await page.waitForTimeout(500);
  const c = mock.log.slice(n0);
  const paths = (c[0]?.changes ?? []).map((x) => x.path).sort();
  check(A, "one commit writes both files", c.length === 1 && JSON.stringify(paths) === JSON.stringify(["content/regions/duchy-1250.json", "content/regions/duchy.json"]), JSON.stringify(paths));
  const cur = JSON.parse(mock.read(BRANCH, "content/regions/duchy.json"));
  const next = JSON.parse(mock.read(BRANCH, "content/regions/duchy-1250.json"));
  check(A, "the open map now ends in 1250", cur.properties.from === 1000 && cur.properties.to === 1250 && !cur.properties.eraOf, JSON.stringify({ from: cur.properties.from, to: cur.properties.to }));
  check(A, "the copy starts in 1250, is an era of the base, with the same outline", next.id === "duchy-1250" && next.properties.from === 1250 && next.properties.to === undefined && next.properties.eraOf === "duchy" && JSON.stringify(next.geometry) === JSON.stringify(cur.geometry), JSON.stringify({ from: next.properties.from, eraOf: next.properties.eraOf }));
  check(A, "the copy is a new map of whoever made it", !!next.properties.createdBy?.login && next.properties.created === next.properties.updated);
  check(A, "the Dates field shows the new end", (await page.locator(`${D} [data-dates] input[name="to"]`).inputValue()) === "1250");
  await page.click(`${D} .ed-close`).catch(() => {});
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
});

await browser.close();
server.close();
await finish(OUT);
