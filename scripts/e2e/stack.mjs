// e2e-suite: roots=VIEWER weight=9
/**
 * Browser checks for stacked regions in the embed, in headless Chromium.
 *
 *   npm run e2e -- stack
 *
 * 1. A region with underlays (properties.under): they're drawn over it, each with a legend toggle named and
 *    started on/off as set, under the set heading; toggling one redraws; under=0 leaves them out.
 * 2. ?regions=a,b: stacks the regions, a toggle each, no contest marks across regions.
 *
 * Exits non-zero if any check fails. Screenshots go to .e2e/stack/.
 */
import { mkdir } from "node:fs/promises";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { makeFixture, SLOT } from "./lib/fixture.mjs";

import { port } from "./lib/ports.mjs";
import { launchBrowser, ready, recorder, serveDir } from "./lib/harness.mjs";

const OUT = path.resolve(".e2e/stack");
const SITE = `http://localhost:${port(4173)}`;
await mkdir(OUT, { recursive: true });

const { check, finish } = recorder();

const dir = await makeFixture({ quiet: true });
const file = path.join(dir, "content/regions/provinces.json");
const f = JSON.parse(readFileSync(file, "utf8"));
// Underlays that overlap the provinces (an underlay is clipped to the map's outline) and carry a colour label, so
// toggling one paints pixels and a group lists colour keys. landmark-disc and dateline-box are elsewhere on the globe.
const disc = JSON.parse(readFileSync(path.join(dir, "content/regions/landmark-disc.json"), "utf8"));
const underlay = (id, name, color, colorLabel, [w, s, e, n]) => {
  const u = structuredClone(disc);
  u.id = id;
  Object.assign(u.properties, { name, color, colorLabel, fillOpacity: 0.6, label: false });
  delete u.properties.legend;
  u.geometry = { type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] };
  writeFileSync(path.join(dir, `content/regions/${id}.json`), JSON.stringify(u, null, 2) + "\n");
};
underlay("under-magenta", "Magenta underlay", "#ff00ff", "Magenta zone", [60, -40, 75, -30]);
underlay("under-yellow", "Yellow underlay", "#ffd400", "Yellow zone", [79, -40, 94, -30]);
f.properties.layerGroups = [
  { name: "Magenta layer", regions: [{ id: "under-magenta" }], on: true },
  { name: "Yellow layer", regions: [{ id: "under-yellow" }], on: false },
];
f.properties.layerLabel = "Provinces";
writeFileSync(file, JSON.stringify(f, null, 2) + "\n");
// A group of two regions: one switch, one section.
const grouped = structuredClone(f);
grouped.id = "grouped";
grouped.properties.layerGroups = [{ name: "Overlays", regions: [{ id: "under-magenta" }, { id: "under-yellow" }], on: true, fill: 0.6 }];
writeFileSync(path.join(dir, "content/regions/grouped.json"), JSON.stringify(grouped, null, 2) + "\n");
execFileSync("npm", ["run", "build"], { shell: process.platform === "win32", cwd: dir, stdio: "pipe" });
const DIST = path.join(dir, "dist");

const site = serveDir(DIST, port(4173));

const browser = await launchBrowser();
const names = (page) => page.locator(".rlayers label span").allTextContents();
const checked = (page) => page.locator(".rlayers input").evaluateAll((els) => els.map((e) => e.checked));

try {
  for (const view of ["flat", "globe"]) {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 520 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`${SITE}/v/${SLOT.slug}/?region=provinces&view=${view}`);
    await ready(page);
    await page.waitForSelector(".rlayers label", { timeout: 15000 });
    check(`[${view}] toggles use the names set in the editor`, JSON.stringify(await names(page)) === JSON.stringify(["Magenta layer", "Yellow layer"]), (await names(page)).join(" | "));
    check(`[${view}] starts as set (on, off)`, JSON.stringify(await checked(page)) === JSON.stringify([true, false]));
    // The map alone: the legend, the toggles and the other HTML on top of the canvas are masked out, so a ticked
    // checkbox can't pass for a redraw.
    const mapShot = () => page.locator("#globe, canvas").first().screenshot({ mask: [page.locator(".rstack, .rlayers, #ui, .rlabel, .wge-inset, .wpin")], maskColor: "#000000" });
    const before = await mapShot();
    await page.locator(".rlayers label", { hasText: "Yellow layer" }).locator("input").check();
    await page.waitForTimeout(500);
    check(`[${view}] toggling a layer on redraws`, !before.equals(await mapShot()));
    await page.screenshot({ path: path.join(OUT, `underlay-${view}.png`) });
    check(`[${view}] the map itself has no toggle`, !(await names(page)).includes("Provinces"));
    await page.locator(".rlayers label", { hasText: "Magenta layer" }).locator("input").uncheck();
    await page.locator(".rlayers label", { hasText: "Yellow layer" }).locator("input").uncheck();
    await page.waitForTimeout(200);
    check(`[${view}] both underlays can be switched off (the map stays)`, (await checked(page)).every((c) => !c));
    check(`[${view}] no page errors`, errors.length === 0, errors.join(" | "));
    await ctx.close();
  }

  const ctx = await browser.newContext({ viewport: { width: 900, height: 520 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${SITE}/v/${SLOT.slug}/?region=grouped&view=flat`);
  await ready(page);
  await page.waitForSelector(".rgroup", { timeout: 15000 });
  check("a group of two maps is one section with one switch", (await page.locator(".rgroup").count()) === 1 && (await names(page)).join("|") === "Overlays" && (await checked(page)).join() === "true");
  const keysOn = await page.locator(".rgroup-keys li").allTextContents();
  await page.setViewportSize({ width: 375, height: 700 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, "embed-groups-375.png") });
  await page.setViewportSize({ width: 900, height: 520 });
  const keys = page.locator(".rgroup-keys");
  // The compact legend reopens on the media-query change after the resize, a frame or so later.
  await keys.waitFor({ state: "visible", timeout: 2000 }).catch(() => {});
  check("the group lists its colour keys while on", keysOn.length > 0 && (await keys.count()) === 1 && (await keys.isVisible()), keysOn.join("|"));
  await page.locator(".rgroup input").uncheck();
  check("switching the group off folds its colour keys", (await keys.count()) === 1 && (await keys.evaluate((e) => e.hidden, null, { timeout: 2000 })), keysOn.join("|"));
  await page.locator(".rgroup input").check();
  check("…and switching it on shows them again", await keys.isVisible());
  await page.goto(`${SITE}/v/${SLOT.slug}/?region=provinces&view=flat&under=0`);
  await ready(page);
  await page.waitForTimeout(500);
  check("under=0 leaves the underlays out", (await page.locator(".rlayers").count()) === 0 || !(await page.locator(".rlayers").first().isVisible()));

  await page.goto(`${SITE}/v/${SLOT.slug}/?regions=landmark-disc,dateline-box&view=flat`);
  await ready(page);
  await page.waitForSelector(".rlayers label", { timeout: 15000 });
  check("?regions=a,b: a toggle each, both on", JSON.stringify(await checked(page)) === JSON.stringify([true, true]) && (await names(page)).length === 2);
  check("…no contested row in the legend", (await page.locator(".rkey-contested").count()) === 0);
  await page.locator(".rlayers input").nth(0).uncheck();
  await page.locator(".rlayers input").nth(1).click(); // refused: snaps back
  await page.waitForTimeout(200);
  check("?regions=a,b: the last shown layer can't be switched off", (await checked(page)).filter(Boolean).length === 1);
  // A stacked region brings its own underlays (each its own toggle, off/on as set); under=0 leaves them out.
  await page.goto(`${SITE}/v/${SLOT.slug}/?regions=provinces,landmark-disc&view=flat`);
  await ready(page);
  await page.waitForSelector(".rlayers label", { timeout: 15000 });
  const stackNames = await names(page);
  check("?regions= with a map that has underlays: its underlays get toggles", stackNames.includes("Magenta layer") && stackNames.includes("Yellow layer"), stackNames.join("|"));
  await page.goto(`${SITE}/v/${SLOT.slug}/?regions=provinces,landmark-disc&view=flat&under=0`);
  await ready(page);
  await page.waitForSelector(".rlayers label", { timeout: 15000 });
  check("…under=0 leaves them out", !(await names(page)).includes("Magenta layer"));
  await page.goto(`${SITE}/v/${SLOT.slug}/?regions=landmark-disc,dateline-box&view=flat&toggle=0`);
  await ready(page);
  await page.waitForTimeout(500);
  check("toggle=0 hides the toggles", (await page.locator(".rlayers label").count()) === 0);
  await page.goto(`${SITE}/v/${SLOT.slug}/?regions=nope,also-nope&view=flat`);
  await ready(page).catch(() => {});
  check("unknown maps: a note, no crash", (await page.locator(".rnote").count()) > 0);
  check("no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
} finally {
  await browser.close();
  site.close();
}
await finish(OUT);
