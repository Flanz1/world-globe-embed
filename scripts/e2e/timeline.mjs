// e2e-suite: roots=VIEWER,EDITOR,src/viewer/timeline.ts,src/admin/editor/era.ts,src/admin/region-eras.ts,src/admin/dates.ts weight=10
/**
 * Browser checks for dates, maps made at several dates and the embed's timeline, in headless Chromium.
 *
 *   npm run e2e -- timeline
 *
 * 1. A dated ?regions= stack with pins on a slot with a timeline and a calendar of its own: the scrubber (one stop per
 *    timeline date and per change, the readout in the world's months or the date's own name, earlier/later, keyboard,
 *    mouse wheel) changes which regions are painted, which layer switches show and which pins are on the map; ?year=
 *    picks the date it opens at; ?timeline=0 hides the scrubber but still filters; ?timeline=1 shows it on an embed
 *    with nothing dated. Flat (pixels) and globe.
 * 2. A map made at two dates (?region=<base> or the other one): the map of the date is shown, the scrubber swaps the
 *    outline, no region file is fetched twice, and no content file stores when the earlier map ends.
 * 3. The region editor's "Add this map at another date…" writes the copy (and the open map's unsaved edits) in one
 *    commit, through the fake GitHub and admin API, leaving the open map's dates alone; the Maps tab lists the copy
 *    under its base. The slot settings edit the calendar and the timeline's dates and save them with the slot.
 *
 * Screenshots (375 / 900 px, light and dark) and report.json go to .e2e/timeline/. Exits non-zero if any check fails.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { SLOT, MAP, makeFixture, edTab } from "./lib/fixture.mjs";
import { MockGitHub } from "./lib/mock-github.mjs";
import { useAdminApi } from "./admin-api.mjs";
import { pickRegion } from "./lib/regions-ui.mjs";
import { SITE, allErrors, box, editJson, openSuite, pageErrors, ready } from "./lib/harness.mjs";

const { OUT, check, step, boot, end } = await openSuite("timeline", { grouped: true });
const BRANCH = "test/timeline";

const mk = (id, b, props) => ({ $schema: "../../schema/region.schema.json", type: "Feature", id, properties: { slot: SLOT.slug, map: MAP.id, fillOpacity: 1, label: false, updated: "2026-11-11T12:00:00Z", ...props }, geometry: { type: "Polygon", coordinates: [box(...b)] } });
const dir = await makeFixture({ quiet: true });
const w = (f) => writeFileSync(path.join(dir, `content/regions/${f.id}.json`), JSON.stringify(f, null, 2) + "\n");
// A stack: realm-a until 1200, realm-b from 1200. Only realm-a covers lon 117, only realm-b lon 93.
w(mk("realm-a", [100, -60, 120, -30], { color: "#00e5ff", name: "Realm A", from: 1000, to: 1200 }));
w(mk("realm-b", [90, -60, 112, -30], { color: "#ff9100", name: "Realm B", from: 1200 }));
// A map at two dates: the kingdom grows west in 1300. Nothing says when the first one ends.
w(mk("kingdom", [-30, -20, -10, 0], { color: "#00c853", name: "Kingdom", from: 1000 }));
w(mk("kingdom-1300", [-40, -25, 0, 5], { color: "#d500f9", name: "Kingdom", from: 1300, eraOf: "kingdom" }));
// For the editor: a dated region with no end yet.
w(mk("duchy", [40, 10, 60, 30], { color: "#2979ff", name: "Duchy", from: 1000 }));
// Pins (on the map "duchy", which is not in the stack): one until the 14th of the third month of 1150, one from then, one undated.
mkdirSync(path.join(dir, "content/pins"), { recursive: true });
const pin = (id, name, at, extra) =>
  writeFileSync(path.join(dir, `content/pins/${id}.json`), JSON.stringify({ type: "Feature", id, properties: { slot: SLOT.slug, map: MAP.id, name, kind: "fortress", region: "duchy", ...extra }, geometry: { type: "Point", coordinates: at } }, null, 2) + "\n");
pin("old-fort", "Old Fort", [110, -46], { to: 1150.0314 });
pin("new-fort", "New Fort", [105, -40], { from: 1150.0314 });
pin("ever-well", "Ever Well", [95, -55], {});
editJson(dir, "content/slots.json", (slots) => {
  // The world's own calendar (three months) and a timeline of four dates, two of them named.
  slots.slots[SLOT.slug].timeline = {
    year: 1100,
    label: "AR",
    months: [{ name: "Thaw", days: 30 }, { name: "Highsun", days: 30 }, { name: "Frostmoon", days: 30 }],
    dates: [{ at: 1000, name: "The Founding" }, { at: 1100 }, { at: 1200, name: "The Sundering" }, { at: 1500 }],
  };
});
const { browser } = await boot(dir, { branch: BRANCH });
console.log(`Fixture: ${dir}`);

const V = "viewer";
const E = "eras";
const A = "editor";
const S = "slot settings";
const W = 900;
const H = 520;

/** Opens an embed; resolves to { ctx, page, errors, requests }. */
async function embed(query, { width = W, height = H, colorScheme = "dark" } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, colorScheme });
  const page = await ctx.newPage();
  const errors = [];
  const requests = [];
  pageErrors(page, errors);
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
/** Moves the scrubber's thumb to stop `i` (counted from 0). */
const setStop = async (page, i) => {
  await page.locator(".wtl input").fill(String(i));
  await page.waitForTimeout(500);
};
const later = async (page) => {
  await page.locator('.wtl-step[data-step="next"]').click();
  await page.waitForTimeout(500);
};

const STACK = [90, -60, 120, -30];
// The stack's stops: The Founding (1000), 1100, 14 Frostmoon 1150 (the pins), The Sundering (1200, the maps), 1500.
await step(V, "flat stack: the date it opens at, the scrubber, maps, pins", async () => {
  const { ctx, page, errors } = await embed("regions=realm-a,realm-b&pins=1&view=flat");
  check(V, "the scrubber shows with the date the slot opens at and what follows a year", (await page.locator(".wtl").isVisible()) && (await readout(page)) === "1100 AR", await readout(page));
  const input = page.locator(".wtl input");
  check(V, "one step per stop, the thumb on the second", (await input.getAttribute("min")) === "0" && (await input.getAttribute("max")) === "4" && (await input.getAttribute("step")) === "1" && (await input.inputValue()) === "1", `${await input.getAttribute("max")} / ${await input.inputValue()}`);
  check(V, "a tick at each stop: the timeline's four dates and the pins' change", (await page.locator(".wtl-ticks i").count()) === 5, String(await page.locator(".wtl-ticks i").count()));
  check(V, "the ends name the first and last stop", JSON.stringify(await page.locator(".wtl-ends span").allTextContents()) === JSON.stringify(["The Founding", "1500 AR"]), (await page.locator(".wtl-ends span").allTextContents()).join(" / "));
  check(V, "at 1100 only realm-a is painted", near(await flatPixel(page, STACK, 117, -45), "#00e5ff") && !near(await flatPixel(page, STACK, 93, -45), "#ff9100"), `${await flatPixel(page, STACK, 117, -45)} / ${await flatPixel(page, STACK, 93, -45)}`);
  check(V, "…only its layer switch is listed", JSON.stringify(await layerNames(page)) === JSON.stringify(["Realm A"]), (await layerNames(page)).join(","));
  check(V, "…and only the pins of 1100 (and the undated one)", (await pinShown(page, "Old Fort")) && !(await pinShown(page, "New Fort")) && (await pinShown(page, "Ever Well")));
  await page.screenshot({ path: path.join(OUT, "stack-flat-1100-900-dark.png") });
  await later(page);
  check(V, "Later steps to the pins' change, written in the world's months: the pins swap", (await readout(page)) === "14 Frostmoon 1150 AR" && !(await pinShown(page, "Old Fort")) && (await pinShown(page, "New Fort")), await readout(page));
  await later(page);
  check(V, "…then to a named date: realm-b replaces realm-a", (await readout(page)) === "The Sundering" && !near(await flatPixel(page, STACK, 117, -45), "#00e5ff") && near(await flatPixel(page, STACK, 93, -45), "#ff9100"), `${await readout(page)} ${await flatPixel(page, STACK, 117, -45)} / ${await flatPixel(page, STACK, 93, -45)}`);
  check(V, "…whose date is still there on hover", ((await page.locator(".wtl-year").getAttribute("title")) ?? "").includes("1200 AR"), (await page.locator(".wtl-year").getAttribute("title")) ?? "");
  check(V, "…and the layer switches follow", JSON.stringify(await layerNames(page)) === JSON.stringify(["Realm B"]), (await layerNames(page)).join(","));
  check(V, "the scrubber says the date to screen readers", (await input.getAttribute("aria-valuetext")) === "The Sundering");
  await page.screenshot({ path: path.join(OUT, "stack-flat-named-900-dark.png") });
  await input.focus();
  await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(500);
  check(V, "the keyboard moves one stop: realm-a again", (await readout(page)) === "14 Frostmoon 1150 AR" && near(await flatPixel(page, STACK, 117, -45), "#00e5ff"), await readout(page));
  await page.keyboard.press("End");
  await page.waitForTimeout(400);
  check(V, "End goes to the last date, where Later is off", (await readout(page)) === "1500 AR" && (await page.locator('.wtl-step[data-step="next"]').isDisabled()), await readout(page));
  await page.keyboard.press("Home");
  await page.waitForTimeout(400);
  check(V, "Home goes to the first, where Earlier is off", (await readout(page)) === "The Founding" && (await page.locator('.wtl-step[data-step="prev"]').isDisabled()), await readout(page));
  await page.locator(".wtl").hover();
  await page.mouse.wheel(0, 100);
  await page.waitForTimeout(500);
  check(V, "the mouse wheel over it scrolls one date on", (await readout(page)) === "1100 AR", await readout(page));
  await page.mouse.wheel(0, -100);
  await page.waitForTimeout(500);
  check(V, "…and back", (await readout(page)) === "The Founding", await readout(page));
  check(V, "no errors", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
});

await step(V, "?year=, ?timeline=0 and ?timeline=1", async () => {
  {
    const { ctx, page } = await embed("regions=realm-a,realm-b&pins=1&view=flat&year=1250");
    check(V, "?year=1250 opens there, on the stop before it: realm-b, the new fort", (await readout(page)) === "1250 AR" && (await page.locator(".wtl input").inputValue()) === "3" && near(await flatPixel(page, STACK, 93, -45), "#ff9100") && (await pinShown(page, "New Fort")) && !(await pinShown(page, "Old Fort")), await readout(page));
    await ctx.close();
  }
  {
    const { ctx, page } = await embed("regions=realm-a,realm-b&pins=1&view=flat&year=1150-3-13");
    check(V, "?year= takes a month and day: the day before the pins change", (await readout(page)) === "13 Frostmoon 1150 AR" && (await pinShown(page, "Old Fort")) && !(await pinShown(page, "New Fort")), await readout(page));
    await ctx.close();
  }
  {
    const { ctx, page } = await embed("regions=realm-a,realm-b&pins=1&view=flat&year=1250&timeline=0");
    check(V, "?timeline=0 hides the scrubber…", (await page.locator(".wtl").count()) === 0);
    check(V, "…but still filters at the date", near(await flatPixel(page, STACK, 93, -45), "#ff9100") && !near(await flatPixel(page, STACK, 117, -45), "#00e5ff") && !(await pinShown(page, "Old Fort")));
    await ctx.close();
  }
  {
    const { ctx, page } = await embed("region=landmark-disc&view=flat");
    check(V, "nothing dated shown: no scrubber", (await page.locator(".wtl").count()) === 0);
    await ctx.close();
  }
  {
    const { ctx, page } = await embed("region=landmark-disc&view=flat&timeline=1");
    check(V, "?timeline=1 shows it anyway, with the timeline's own dates", (await page.locator(".wtl").isVisible()) && (await page.locator(".wtl-ticks i").count()) === 4, String(await page.locator(".wtl-ticks i").count()));
    await ctx.close();
  }
});

await step(V, "globe stack", async () => {
  const { ctx, page, errors } = await embed("regions=realm-a,realm-b&pins=1&view=globe&year=1100");
  check(V, "[globe] scrubber and the 1100 switches and pins", (await readout(page)) === "1100 AR" && JSON.stringify(await layerNames(page)) === JSON.stringify(["Realm A"]) && (await pinShown(page, "Old Fort")));
  await setStop(page, 3);
  check(V, "[globe] at The Sundering: realm-b's switch, the new fort", (await readout(page)) === "The Sundering" && JSON.stringify(await layerNames(page)) === JSON.stringify(["Realm B"]) && (await pinShown(page, "New Fort")) && !(await pinShown(page, "Old Fort")), (await layerNames(page)).join(","));
  await page.screenshot({ path: path.join(OUT, "stack-globe-named-900-dark.png") });
  check(V, "[globe] no errors", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
  for (const scheme of ["light", "dark"]) {
    const s = await embed(`regions=realm-a,realm-b&pins=1&view=globe&theme=${scheme}&year=1150-3-14`, { width: 375, height: 640, colorScheme: scheme });
    const bb = await s.page.locator(".wtl").boundingBox();
    check(V, `[375 ${scheme}] the scrubber fits the phone width`, !!bb && bb.x >= 0 && bb.x + bb.width <= 375, JSON.stringify(bb));
    const fits = await s.page.locator(".wtl-year").evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    check(V, `[375 ${scheme}] a full date fits its readout`, fits);
    await s.page.screenshot({ path: path.join(OUT, `stack-globe-375-${scheme}.png`) });
    await s.ctx.close();
  }
});

const KINGDOM = [-30, -20, -10, 0];
// The kingdom's stops: The Founding (1000), 1100, The Sundering (1200), 1300 (the later map), 1500.
await step(E, "a map made at two dates swaps its outline", async () => {
  const built = (id) => JSON.parse(readFileSync(path.join(dir, `dist/regions/${id}.json`), "utf8"));
  const written = (id) => JSON.parse(readFileSync(path.join(dir, `content/regions/${id}.json`), "utf8")).properties;
  check(E, "the embed's file says when the earlier map stops; the content file doesn't have to", built("kingdom").to === 1300 && written("kingdom").to === undefined && built("kingdom-1300").to === undefined, JSON.stringify({ built: built("kingdom").to, written: written("kingdom").to }));
  const { ctx, page, errors, requests } = await embed("region=kingdom&view=flat");
  const fetched = (id) => requests.filter((u) => u.endsWith(`/regions/${id}.json`)).length;
  check(E, "at 1100 the first map is shown", near(await flatPixel(page, KINGDOM, -20, -10), "#00c853") && !near(await flatPixel(page, KINGDOM, -35, -10), "#d500f9"));
  check(E, "the later map isn't fetched until the scrubber is used", fetched("kingdom-1300") === 0);
  check(E, "the later map's date is a stop next to the timeline's own", (await page.locator(".wtl-ticks i").count()) === 5, String(await page.locator(".wtl-ticks i").count()));
  await setStop(page, 3);
  check(E, "at 1300 the later map's outline replaces it", (await readout(page)) === "1300 AR" && near(await flatPixel(page, KINGDOM, -20, -10), "#d500f9") && near(await flatPixel(page, KINGDOM, -35, -10), "#d500f9"), `${await readout(page)} ${await flatPixel(page, KINGDOM, -35, -10)}`);
  await setStop(page, 1);
  await setStop(page, 3);
  await setStop(page, 2);
  check(E, "back and forth: at The Sundering it is the first map again", (await readout(page)) === "The Sundering" && near(await flatPixel(page, KINGDOM, -20, -10), "#00c853"), await readout(page));
  check(E, "…and each map's file was fetched once", fetched("kingdom") === 1 && fetched("kingdom-1300") === 1, `${fetched("kingdom")}/${fetched("kingdom-1300")}`);
  check(E, "no errors", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
  const s = await embed("region=kingdom-1300&view=flat&year=1100");
  check(E, "?region=<the later map> at 1100 shows the map of 1100", near(await flatPixel(s.page, KINGDOM, -20, -10), "#00c853") && s.requests.filter((u) => u.endsWith("/regions/kingdom-1300.json")).length === 0);
  await s.ctx.close();
  const g = await embed("region=kingdom&view=globe");
  await setStop(g.page, 4);
  const globeFetched = g.requests.filter((u) => u.endsWith("/regions/kingdom-1300.json")).length;
  check(E, "[globe] the scrubber swaps the maps (fetching the later one once) without errors", (await readout(g.page)) === "1500 AR" && globeFetched === 1 && g.errors.length === 0, `kingdom-1300 fetched ${globeFetched}× ${g.errors.join(" | ")}`);
  await g.page.screenshot({ path: path.join(OUT, "eras-globe-1500-900-dark.png") });
  await g.ctx.close();
});

await step(A, "Add this map at another date… in the editor", async () => {
  const mock = new MockGitHub({ root: dir, branches: ["main", BRANCH] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await ctx.route("https://api.github.com/**", (r) => mock.handle(r));
  await useAdminApi(ctx, mock, { branch: BRANCH });
  const page = await ctx.newPage();
  const errors = allErrors(page);
  const D = "dialog.editor";
  await page.goto(`${SITE}/admin/#regions`);
  await page.waitForSelector('#regions .rrow[data-region="duchy"]', { timeout: 15000 });
  const badge = (await page.locator('#r-tree .rrow[data-region="realm-a"] .rdates').textContent()) ?? "";
  check(A, "the list shows a map's dates, by the names the timeline gives them", badge === "The Founding–The Sundering", badge);
  check(A, "…and lists a map's other date right under it, indented", (await page.locator('#r-tree .rrow[data-region="kingdom"] + .rrow[data-region="kingdom-1300"][data-era-of="kingdom"]').count()) === 1);
  await pickRegion(page, "duchy");
  await page.locator('[data-region="duchy"] [data-action="edit"]').click();
  await page.waitForSelector(`${D}[open]`);
  await page.waitForTimeout(500);
  await edTab(page, "region");
  const from = page.locator(`${D} [data-dates] input[name="from"]`);
  const to = page.locator(`${D} [data-dates] input[name="to"]`);
  const reads = page.locator(`${D} [data-dates] [data-role="dates-read"]`);
  check(A, "the Dates fields show the map's dates, and how they read", (await from.inputValue()) === "1000" && (await reads.textContent()) === "Shows from The Founding.", (await reads.textContent()) ?? "");
  await to.fill("900");
  check(A, "an end before the start is refused next to the fields", ((await page.locator(`${D} [data-dates] .dates-error`).first().textContent()) ?? "").length > 0);
  await to.fill("1150-3-31");
  check(A, "a day the month doesn't have is refused too", /Frostmoon has 30 days/.test((await page.locator(`${D} [data-dates] .dates-error`).first().textContent()) ?? ""), (await page.locator(`${D} [data-dates] .dates-error`).first().textContent()) ?? "");
  await to.fill("1150-3-14");
  check(A, "a year-month-day is read in the world's calendar", (await reads.textContent()) === "Shows The Founding–14 Frostmoon 1150 AR.", (await reads.textContent()) ?? "");
  await to.fill("");
  await page.screenshot({ path: path.join(OUT, "editor-dates-1440.png") });
  const n0 = mock.log.length;
  await page.click(`${D} [data-act="new-era"]`);
  const dlg = page.locator("dialog.era-dlg[open]");
  await dlg.waitFor();
  const save = dlg.locator('[data-action="era-save"]');
  await dlg.locator('input[name="era-year"]').fill("1000");
  check(A, "a date the map already has is refused", (await save.isDisabled()) && /already the map of that date/.test((await dlg.locator(".error").textContent()) ?? ""), (await dlg.locator(".error").textContent()) ?? "");
  check(A, "the timeline's dates are offered", (await dlg.locator("datalist option").count()) === 4 && (await dlg.locator('datalist option[value="1200"]').getAttribute("label")) === "The Sundering");
  await dlg.locator('input[name="era-year"]').fill("1250-2-9");
  check(A, "the new map's id defaults to <base>-<date>", (await dlg.locator('input[name="era-id"]').inputValue()) === "duchy-1250-2-9");
  const summary = (await dlg.locator('[data-role="era-summary"]').textContent()) ?? "";
  check(A, "…and the dialog says what saving does, in the world's calendar", summary === 'Saving: "duchy-1250-2-9" shows from 9 Highsun 1250 AR on.', summary);
  await page.screenshot({ path: path.join(OUT, "editor-new-era-1440.png") });
  await save.click();
  const t0 = Date.now();
  while (mock.log.length < n0 + 1 && Date.now() - t0 < 15000) await page.waitForTimeout(100);
  await page.waitForTimeout(500);
  const c = mock.log.slice(n0);
  const paths = (c[0]?.changes ?? []).map((x) => x.path).sort();
  check(A, "one commit writes the copy (and the open map, with any unsaved edits)", c.length === 1 && JSON.stringify(paths) === JSON.stringify(["content/regions/duchy-1250-2-9.json", "content/regions/duchy.json"]), JSON.stringify(paths));
  const cur = JSON.parse(mock.read(BRANCH, "content/regions/duchy.json"));
  const next = JSON.parse(mock.read(BRANCH, "content/regions/duchy-1250-2-9.json"));
  check(A, "the open map's dates are left alone", cur.properties.from === 1000 && cur.properties.to === undefined && !cur.properties.eraOf, JSON.stringify({ from: cur.properties.from, to: cur.properties.to }));
  check(A, "the copy is tied to its date, belongs to the base, with the same outline", next.id === "duchy-1250-2-9" && next.properties.from === 1250.0209 && next.properties.to === undefined && next.properties.eraOf === "duchy" && JSON.stringify(next.geometry) === JSON.stringify(cur.geometry), JSON.stringify({ from: next.properties.from, eraOf: next.properties.eraOf }));
  check(A, "the copy is a new map of whoever made it", !!next.properties.createdBy?.login && next.properties.created === next.properties.updated);
  check(A, "the Dates fields are as they were", (await to.inputValue()) === "" && (await from.inputValue()) === "1000");
  // An edit made while the commit is on its way isn't in it, so it must still count as unsaved.
  let release;
  const held = new Promise((r) => (release = r));
  await ctx.route(/\/git\/refs\/heads\//, async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    await held;
    await route.fallback();
  });
  await page.click(`${D} [data-act="new-era"]`);
  await dlg.waitFor();
  await dlg.locator('input[name="era-year"]').fill("1400");
  await save.click();
  await page.waitForFunction(() => /Saving/.test(document.querySelector("dialog.editor .ed-msg").textContent));
  await to.fill("1350");
  await page.waitForSelector(`${D} .ed-chip[data-state="dirty"]`);
  release();
  await page.waitForFunction(() => /Saved in commit/.test(document.querySelector("dialog.editor .ed-msg").textContent));
  const saved = JSON.parse(mock.read(BRANCH, "content/regions/duchy.json"));
  const typed = await to.inputValue();
  // Close looks at the work itself (the Unsaved changes chip follows a moment later): it asks, or the editor is gone.
  await page.click(`${D} .ed-close`);
  await page.waitForFunction(() => document.querySelector("dialog.small-dlg[open]") || !document.querySelector("dialog.editor"));
  const discard = page.locator('dialog.small-dlg[open] button:has-text("Discard changes")');
  const asked = await discard.isVisible();
  check(A, "a date typed while the copy was being saved isn't in the commit, and Close still asks about it", saved.properties.to === undefined && typed === "1350" && asked, JSON.stringify({ to: saved.properties.to, typed, asked }));
  if (asked) await discard.click();
  check(A, "no errors in the admin page", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
});

await step(S, "the slot's calendar and timeline are edited and saved with the slot", async () => {
  const mock = new MockGitHub({ root: dir, branches: ["main", BRANCH] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await ctx.route("https://api.github.com/**", (r) => mock.handle(r));
  await useAdminApi(ctx, mock, { branch: BRANCH });
  const page = await ctx.newPage();
  const errors = allErrors(page);
  await page.goto(`${SITE}/admin/#maps`);
  await page.waitForSelector("#slots .slot", { timeout: 15000 });
  await page.locator(`.slot[data-slug="${SLOT.slug}"]`).getByRole("button", { name: "Settings…" }).click();
  await page.waitForSelector("#slot-page:not([hidden]) #pv-save", { state: "attached" });
  await page.waitForTimeout(800);
  const T = "#pv-timeline";
  const hint = () => page.locator(`${T} [data-role="timeline-hint"]`).textContent();
  check(S, "the folded row says what the timeline has", (await page.locator(`${T} .sp-state`).textContent()) === "4 dates · 3 months", (await page.locator(`${T} .sp-state`).textContent()) ?? "");
  await page.click(`${T} > summary`);
  const dateRows = page.locator(`${T} [data-role="timeline-dates"] .tl-row`);
  const monthRows = page.locator(`${T} [data-role="timeline-months"] .tl-row`);
  check(S, "its dates are listed with their names", (await dateRows.count()) === 4 && (await dateRows.nth(2).locator('input[name="timeline-date"]').inputValue()) === "1200" && (await dateRows.nth(2).locator('input[name="timeline-date-name"]').inputValue()) === "The Sundering");
  check(S, "an unnamed date says how it will read", ((await dateRows.nth(1).locator('input[name="timeline-date-name"]').getAttribute("placeholder")) ?? "").startsWith("1100 AR"), (await dateRows.nth(1).locator('input[name="timeline-date-name"]').getAttribute("placeholder")) ?? "");
  check(S, "its months are listed with their days", (await monthRows.count()) === 3 && (await monthRows.nth(2).locator('input[name="timeline-month"]').inputValue()) === "Frostmoon" && (await monthRows.nth(2).locator('input[name="timeline-month-days"]').inputValue()) === "30");
  check(S, "opening it changes nothing: no unsaved-changes bar", !(await page.locator("#pv-bar").isVisible()));
  await page.click(`${T} [data-act="timeline-add-date"]`);
  const added = dateRows.nth(4);
  await added.locator('input[name="timeline-date"]').fill("1350-2-31");
  check(S, "a day the month doesn't have is refused", (await page.isDisabled("#pv-save")) && /Highsun has 30 days/.test((await hint()) ?? ""), (await hint()) ?? "");
  await added.locator('input[name="timeline-date"]').fill("1200");
  check(S, "so is a date the timeline already has", (await page.isDisabled("#pv-save")) && /on the timeline twice/.test((await hint()) ?? ""), (await hint()) ?? "");
  await added.locator('input[name="timeline-date"]').fill("1350-2-9");
  await added.locator('input[name="timeline-date-name"]').fill("The Long Night");
  await page.click(`${T} [data-act="timeline-add-month"]`);
  await monthRows.nth(3).locator('input[name="timeline-month"]').fill("Deepwinter");
  await page.locator(`${T} input[name="timeline-format-day"]`).fill("{d} of {month}, {y}");
  const sample = (await page.locator(`${T} [data-role="timeline-sample"]`).textContent()) ?? "";
  check(S, "the formats show how dates will read", sample === "Reads as: 14 of Frostmoon, 1100 · Frostmoon 1100 AR · 1100 AR", sample);
  check(S, "…and the usual order is the placeholder of the others", (await page.locator(`${T} input[name="timeline-format-month"]`).getAttribute("placeholder")) === "{month} {y} AR");
  await page.locator(`${T}`).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(OUT, "slot-timeline-1440.png"), fullPage: true });
  check(S, "the changes can be saved", !(await page.isDisabled("#pv-save")), (await hint()) ?? "");
  const n0 = mock.log.length;
  await page.click("#pv-save");
  const t0 = Date.now();
  while (mock.log.length < n0 + 1 && Date.now() - t0 < 15000) await page.waitForTimeout(100);
  await page.waitForTimeout(300);
  const tl = JSON.parse(mock.read(BRANCH, "content/slots.json")).slots[SLOT.slug].timeline ?? {};
  check(
    S,
    "saving writes the timeline's dates in order, with the new one",
    JSON.stringify(tl.dates) === JSON.stringify([{ at: 1000, name: "The Founding" }, { at: 1100 }, { at: 1200, name: "The Sundering" }, { at: 1350.0209, name: "The Long Night" }, { at: 1500 }]),
    JSON.stringify(tl.dates),
  );
  check(S, "…the calendar's months and formats, and the date embeds open at", tl.months?.length === 4 && tl.months[3].name === "Deepwinter" && tl.months[3].days === undefined && tl.formats?.day === "{d} of {month}, {y}" && tl.year === 1100 && tl.label === "AR", JSON.stringify(tl));
  check(S, "no errors in the admin page", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
});

await end();
