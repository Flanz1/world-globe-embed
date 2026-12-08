// e2e-suite: roots=VIEWER weight=6
/**
 * Browser checks for maps that hold pins (a pin's `region`, a region with no parts), in headless Chromium.
 *
 *   npm run e2e -- map-pins
 *
 * 1. A region embed shows its own pins with no ?pins= (and not the slot's other pins); ?pins=0 shows none and asks
 *    for no pins file; ?pins=<region id> picks that region's pins; the region's pinLegend words are in its legend.
 * 2. A region with no parts (pins only): the embed loads without errors on the flat map and the globe, frames its pins
 *    (several, and a single one without zooming in to the limit) and a region with no parts and no pins shows the
 *    whole slot; the view lock and a click on the map don't throw.
 * 3. Layers bring pins: the pins of a layer's region show with it, switching the layer off in the legend hides them
 *    (the region's own pins stay), under=0 leaves them out.
 * 4. Stacked regions (?regions=) show each region's own pins; a pin's card names the map it is on.
 * 5. The build: the pins file carries `region` and the maps' names, the empty region's file and index are what the
 *    embed expects (a map of layers only is framed on its layers), and an empty region has no facts file.
 *
 * Exits non-zero if any check fails. Screenshots and report.json go to .e2e/map-pins/.
 */
import { mkdir } from "node:fs/promises";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { makeFixture, SLOT, DISC } from "./lib/fixture.mjs";

import { port } from "./lib/ports.mjs";
import { box, launchBrowser, ready, recorder, serveDir } from "./lib/harness.mjs";

const OUT = path.resolve(".e2e/map-pins");
const SITE = `http://localhost:${port(4173)}`;
await mkdir(OUT, { recursive: true });

const { check, step, finish } = recorder({ grouped: true });

const OWNER = { id: 45669787, login: "Flanz1" };
const pin = (id, name, kind, at, region) => ({
  $schema: "../../schema/pin.schema.json",
  type: "Feature",
  id,
  properties: { slot: SLOT.slug, map: "landmarks", name, kind, ...(region ? { region } : {}), createdBy: OWNER, created: "2026-11-14T10:00:00Z", updatedBy: OWNER, updated: "2026-11-14T10:00:00Z" },
  geometry: { type: "Point", coordinates: at },
});
const region = (id, name, geometry, extra = {}) => ({
  $schema: "../../schema/region.schema.json",
  type: "Feature",
  id,
  properties: { name, slot: SLOT.slug, map: "landmarks", color: "#00e5ff", fillOpacity: 0.25, label: true, updated: "2026-11-09T12:00:00Z", ...extra },
  geometry,
});
const EMPTY = { type: "MultiPolygon", coordinates: [] };
const poly = (w, s, e, n) => ({ type: "Polygon", coordinates: [box(w, s, e, n)] });

const dir = await makeFixture({ quiet: true });
const put = (rel, data) => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), JSON.stringify(data, null, 2) + "\n");
};

// The magenta disc has two own pins of different kinds (so its pin legend shows) and its own words for them.
const disc = JSON.parse(readFileSync(path.join(dir, "content/regions/landmark-disc.json"), "utf8"));
disc.properties.pinLegend = { title: "Isle places", kinds: { city: "Harbour", ruin: "Old stones" } };
put("content/regions/landmark-disc.json", disc);
// Pins-only maps: three pins spread over an area, one single pin, and nothing at all.
put("content/regions/pins-only.json", region("pins-only", "Only pins", EMPTY, { pinLegend: { title: "Our places" } }));
put("content/regions/solo.json", region("solo", "Solo", EMPTY));
put("content/regions/nothing.json", region("nothing", "Nothing", EMPTY));
put("content/regions/far.json", region("far", "Far away", EMPTY));
// A host with parts, and two layer regions with their own pins, each in a group of its own.
put("content/regions/host.json", region("host", "Host", poly(130, 20, 175, 60), { underClip: false, layerGroups: [{ name: "Layer A", regions: [{ id: "layer-a" }], on: true }, { name: "Layer B", regions: [{ id: "layer-b" }], on: true }] }));
put("content/regions/layer-a.json", region("layer-a", "Layer A", poly(134, 24, 146, 34), { color: "#ff3b30" }));
put("content/regions/layer-b.json", region("layer-b", "Layer B", poly(158, 46, 170, 56), { color: "#2979ff" }));
// A map made only of layers: nothing of its own to cut them to.
put("content/regions/layers-only.json", region("layers-only", "Layers only", EMPTY, { layerGroups: [{ name: "Layer A", regions: [{ id: "layer-a" }], on: true }] }));

const PINS = [
  pin("disc-harbour", "Isle Harbour", "city", [DISC.lon, DISC.lat], "landmark-disc"),
  pin("disc-stones", "Standing Stones", "ruin", [DISC.lon + 3, DISC.lat - 3], "landmark-disc"),
  pin("elsewhere", "Elsewhere", "landmark", [-120, 30], "far"),
  pin("po-a", "Pins Only A", "city", [-70, 30], "pins-only"),
  pin("po-b", "Pins Only B", "ruin", [-40, 10], "pins-only"),
  pin("po-c", "Pins Only C", "temple", [-60, -10], "pins-only"),
  pin("solo-pin", "Solo Pin", "landmark", [100, -45], "solo"),
  pin("host-pin", "Host Pin", "city", [152, 40], "host"),
  pin("a-pin", "A Pin", "temple", [140, 29], "layer-a"),
  pin("b-pin", "B Pin", "battle", [164, 51], "layer-b"),
];
for (const p of PINS) put(`content/pins/${p.id}.json`, p);
execFileSync("npm", ["run", "build"], { shell: process.platform === "win32", cwd: dir, stdio: "pipe" });
const DIST = path.join(dir, "dist");
console.log(`Fixture: ${dir}`);

const site = serveDir(DIST, port(4173));
const browser = await launchBrowser();

/** Opens an embed; resolves with the page and what it logged. `pins`: how many markers to wait for; `settle`: ms to wait afterwards (the locator inset starts when the browser is idle, up to 1.5 s). */
async function open(query, view, { pins = null, width = 900, height = 520, settle = 300 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const log = { errors: [], requests: [] };
  page.on("pageerror", (e) => log.errors.push(String(e)));
  ctx.on("request", (r) => log.requests.push(r.url()));
  await page.goto(`${SITE}/v/${SLOT.slug}/?${query}&view=${view}`);
  await ready(page);
  if (pins !== null) await page.waitForFunction((n) => document.querySelectorAll(".wpin:not(.wcl)").length >= n, pins, { timeout: 15000 });
  await page.waitForTimeout(settle);
  return { ctx, page, log };
}
/** Every marker's name (hidden ones too: clusters and layers hide a marker, they don't remove it). */
const allPins = (page) => page.evaluate(() => [...document.querySelectorAll(".wpin:not(.wcl)")].map((b) => b.dataset.name).sort());
/** The markers a reader can see right now. */
const shownPins = (page) => page.evaluate(() => [...document.querySelectorAll(".wpin:not(.wcl)")].filter((b) => !b.hidden).map((b) => b.dataset.name).sort());
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** The shown pins once they match `want`, polled for up to 5 s (on the globe a pin's hidden flag also follows the view, so a fixed sleep can read them mid-settle); else the last reading. */
const settledPins = async (page, want) => {
  let shown = await shownPins(page);
  for (let t = 0; t < 50 && !same(shown, want); t++) {
    await page.waitForTimeout(100);
    shown = await shownPins(page);
  }
  return shown;
};
/** Centre of a marker on the page. */
const centreOf = async (page, name) => {
  const b = await page.locator(`.wpin:not(.wcl)[data-name="${name}"]`).boundingBox();
  return b && [b.x + b.width / 2, b.y + b.height / 2];
};

try {
  for (const view of ["flat", "globe"]) {
    /* ═════════════ 1. A region shows its own pins ═════════════ */
    const G = `own pins [${view}]`;
    await step(G, "map embed", async () => {
      const { ctx, page, log } = await open("region=landmark-disc", view, { pins: 2 });
      check(G, "a map embed shows its own pins with no ?pins=, and not the slot's other pins", same(await allPins(page), ["Isle Harbour", "Standing Stones"]), (await allPins(page)).join(", "));
      check(G, "…both visible", same(await shownPins(page), ["Isle Harbour", "Standing Stones"]));
      const c = await centreOf(page, "Isle Harbour");
      check(G, "…the pin sits on the disc it marks (the middle of the stage)", !!c && Math.hypot(c[0] - 450, c[1] - 260) < 70, JSON.stringify(c));
      check(G, "the map's pinLegend words title the legend", (await page.locator(".wpl-head").textContent()) === "Isle places", await page.locator(".wpl-head").textContent());
      const chips = await page.locator(".wpl-chip").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
      check(G, "…and name the kinds", chips.some((t) => t.startsWith("Harbour,")) && chips.some((t) => t.startsWith("Old stones,")), chips.join(" | "));
      await page.screenshot({ path: path.join(OUT, `own-${view}.png`) });
      check(G, "no page errors", log.errors.length === 0, log.errors.join(" | "));
      await ctx.close();
    });
    await step(G, "?pins=", async () => {
      const off = await open("region=landmark-disc&pins=0", view);
      check(G, "?pins=0 shows none and asks for no pins file", (await allPins(off.page)).length === 0 && !off.log.requests.some((u) => u.includes("/pins/")));
      await off.ctx.close();
      const all = await open("region=landmark-disc&pins=1", view, { pins: PINS.length });
      check(G, "?pins=1 shows every pin of the slot", (await allPins(all.page)).length === PINS.length);
      await all.ctx.close();
      const other = await open("region=landmark-disc&pins=pins-only", view, { pins: 3 });
      check(G, "?pins=<region id> shows the pins of that map (and not the map's own)", same(await allPins(other.page), ["Pins Only A", "Pins Only B", "Pins Only C"]), (await allPins(other.page)).join(", "));
      await other.ctx.close();
      const mixed = await open("region=landmark-disc&pins=pins-only,region:solo,battle", view, { pins: 5 });
      check(G, "…a list mixes map ids, map:<id> and kinds", same(await allPins(mixed.page), ["B Pin", "Pins Only A", "Pins Only B", "Pins Only C", "Solo Pin"]), (await allPins(mixed.page)).join(", "));
      await mixed.ctx.close();
    });

    /* ═════════════ 2. A region with no parts ═════════════ */
    const P = `pins only [${view}]`;
    await step(P, "several pins", async () => {
      const { ctx, page, log } = await open("region=pins-only", view, { pins: 3, settle: 2000 });
      check(P, "the embed loads and shows no 'Map not found'", (await page.locator(".rnote").count()) === 0);
      check(P, "its own pins are shown by default", same(await allPins(page), ["Pins Only A", "Pins Only B", "Pins Only C"]));
      const cs = await Promise.all(["Pins Only A", "Pins Only B", "Pins Only C"].map((n) => centreOf(page, n)));
      const on = cs.every((c) => c && c[0] > 0 && c[0] < 900 && c[1] > 0 && c[1] < 520);
      check(P, "the view is framed on them: every pin is on screen", on, JSON.stringify(cs));
      const mean = [cs.reduce((a, c) => a + c[0], 0) / 3, cs.reduce((a, c) => a + c[1], 0) / 3];
      check(P, "…around the middle of the stage", Math.hypot(mean[0] - 450, mean[1] - 260) < 150, JSON.stringify(mean));
      check(P, "the legend carries the map's pinLegend title", (await page.locator(".wpl-head").textContent()) === "Our places", await page.locator(".wpl-head").textContent());
      await page.screenshot({ path: path.join(OUT, `pins-only-${view}.png`) });
      // The view lock and a click on the map must not throw on a region without parts.
      await page.locator("#btn-lock").click();
      await page.mouse.click(450, 260);
      await page.mouse.move(300, 200);
      await page.waitForTimeout(300);
      check(P, "the view lock and a click on the map throw nothing", log.errors.length === 0, log.errors.join(" | "));
      await ctx.close();
    });
    await step(P, "single pin", async () => {
      const { ctx, page, log } = await open("region=solo", view, { pins: 1, settle: 2000 });
      const c = await centreOf(page, "Solo Pin");
      check(P, "a single pin is centred", !!c && Math.hypot(c[0] - 450, c[1] - 260) < 60, JSON.stringify(c));
      const idx = await page.evaluate(() => JSON.parse(document.getElementById("wge-data").textContent).regions.solo);
      check(P, "…and doesn't zoom in to the limit (the index leaves room around it)", idx.z < 2 && idx.b[2] - idx.b[0] >= 20 && idx.b[3] - idx.b[1] >= 20, JSON.stringify(idx));
      check(P, "no page errors", log.errors.length === 0, log.errors.join(" | "));
      await ctx.close();
    });
    await step(P, "nothing at all", async () => {
      const { ctx, page, log } = await open("region=nothing", view, { settle: 2000 });
      check(P, "no parts and no pins: the embed loads, frames the whole slot and shows no pins", (await page.locator(".rnote").count()) === 0 && (await allPins(page)).length === 0);
      const idx = await page.evaluate(() => JSON.parse(document.getElementById("wge-data").textContent).regions.nothing);
      check(P, "…the index frames the whole map", idx.b.join() === "-180,-90,180,90", JSON.stringify(idx));
      await page.screenshot({ path: path.join(OUT, `nothing-${view}.png`) });
      await page.locator("#btn-lock").click();
      await page.mouse.click(450, 260);
      await page.waitForTimeout(300);
      check(P, "no page errors", log.errors.length === 0, log.errors.join(" | "));
      await ctx.close();
    });

    /* ═════════════ 3. Layers bring pins ═════════════ */
    const L = `layers [${view}]`;
    await step(L, "switches", async () => {
      const { ctx, page, log } = await open("region=host", view, { pins: 3 });
      check(L, "the map's own pins and its layers' pins show by default", same(await shownPins(page), ["A Pin", "B Pin", "Host Pin"]), (await shownPins(page)).join(", "));
      await page.waitForSelector(".rlayers label", { timeout: 15000 });
      const sw = (name) => page.locator(".rlayers label", { hasText: name }).locator("input");
      await sw("Layer B").uncheck();
      const offB = await settledPins(page, ["A Pin", "Host Pin"]);
      check(L, "switching a layer group off hides its map's pins with its borders", same(offB, ["A Pin", "Host Pin"]), offB.join(", "));
      await page.screenshot({ path: path.join(OUT, `layer-off-${view}.png`) });
      await sw("Layer A").uncheck();
      const offAB = await settledPins(page, ["Host Pin"]);
      check(L, "…the map's own pins stay (they need no switch of their own)", same(offAB, ["Host Pin"]), offAB.join(", "));
      await sw("Layer B").check();
      await sw("Layer A").check();
      const back = await settledPins(page, ["A Pin", "B Pin", "Host Pin"]);
      check(L, "…and come back with the switch", same(back, ["A Pin", "B Pin", "Host Pin"]), back.join(", "));
      check(L, "no page errors", log.errors.length === 0, log.errors.join(" | "));
      await ctx.close();
    });
    await step(L, "options", async () => {
      const noLayers = await open("region=host&under=0", view, { pins: 1 });
      check(L, "under=0 leaves the layers' pins out", same(await allPins(noLayers.page), ["Host Pin"]), (await allPins(noLayers.page)).join(", "));
      await noLayers.ctx.close();
      const off = await open("region=host&pins=0", view);
      check(L, "?pins=0 hides them all", (await allPins(off.page)).length === 0);
      await off.ctx.close();
      const all = await open("region=host&pins=1", view, { pins: PINS.length });
      await all.page.waitForSelector(".rlayers label", { timeout: 15000 });
      await all.page.locator(".rlayers label", { hasText: "Layer A" }).locator("input").uncheck();
      // Wait for the pins to settle (on the globe a pin's hidden flag also follows the view), then judge one reading.
      const layerOff = (s) => !s.includes("A Pin") && s.includes("B Pin");
      let shown = await shownPins(all.page);
      for (let t = 0; t < 50 && !layerOff(shown); t++) {
        await all.page.waitForTimeout(100);
        shown = await shownPins(all.page);
      }
      check(L, "with ?pins=1 a layer's switch still hides its pins", layerOff(shown), shown.join(", "));
      await all.ctx.close();
      // A map with no parts of its own: its layers are shown whole (not cut to a missing outline), with their pins.
      const lo = await open("region=layers-only", view, { pins: 1, settle: 2000 });
      check(L, "a map with no parts brings its layers' pins too", same(await allPins(lo.page), ["A Pin"]) && lo.log.errors.length === 0, `${(await allPins(lo.page)).join(", ")} ${lo.log.errors.join(" | ")}`);
      await lo.page.screenshot({ path: path.join(OUT, `layers-only-${view}.png`) });
      await lo.ctx.close();
    });
  }

  /* ═════════════ 4. Stacked regions and the card ═════════════ */
  for (const view of ["flat", "globe"]) {
    const S = `stacked [${view}]`;
    await step(S, "own pins of each", async () => {
      const { ctx, page, log } = await open("regions=landmark-disc,pins-only", view, { pins: 5 });
      check(S, "?regions= shows each stacked map's own pins (and not the slot's others)", same(await allPins(page), ["Isle Harbour", "Pins Only A", "Pins Only B", "Pins Only C", "Standing Stones"]), (await allPins(page)).join(", "));
      const none = await open("regions=nothing,far&pins=0", view);
      check(S, "…?pins=0 still turns them off", (await allPins(none.page)).length === 0);
      await none.ctx.close();
      await page.locator('.wpin:not(.wcl)[data-name="Isle Harbour"]').click();
      const card = page.locator(".wpin-card");
      check(S, "a pin's card names the map it is on", /Magenta Isle/.test((await card.locator(".kind").textContent()) ?? ""), await card.locator(".kind").textContent());
      check(S, "…and so does its marker's accessible name", /^Isle Harbour, Magenta Isle, /.test((await page.locator('.wpin:not(.wcl)[data-name="Isle Harbour"]').getAttribute("aria-label")) ?? ""));
      check(S, "no page errors", log.errors.length === 0, log.errors.join(" | "));
      await ctx.close();
    });
  }

  /* ═════════════ 5. The build ═════════════ */
  await step("build", "files", async () => {
    const pins = JSON.parse(readFileSync(path.join(DIST, "pins", `${SLOT.slug}.json`), "utf8"));
    check("build", "the pins file carries each pin's map", pins.pins.find((p) => p.id === "a-pin")?.region === "layer-a" && pins.pins.find((p) => p.id === "elsewhere")?.region === "far");
    check("build", "…and the names of the maps, for the cards", pins.regions?.some((r) => r.id === "landmark-disc" && r.name === "Magenta Isle"), JSON.stringify(pins.regions));
    const empty = JSON.parse(readFileSync(path.join(DIST, "regions", "pins-only.json"), "utf8"));
    check("build", "an empty map's file has no parts", empty.geometry.type === "MultiPolygon" && empty.geometry.coordinates.length === 0 && !empty.parts);
    check("build", "…and no facts file (nothing to measure)", !existsSync(path.join(DIST, "facts", "pins-only.json")) && existsSync(path.join(DIST, "facts", "host.json")));
    const html = readFileSync(path.join(DIST, "v", SLOT.slug, "index.html"), "utf8");
    const idx = JSON.parse(/<script type="application\/json" id="wge-data">(.*?)<\/script>/s.exec(html)[1]).regions;
    check("build", "the index lists the maps whose own pins show with a map", same(idx.host.rp, ["host", "layer-a", "layer-b"]) && same(idx["landmark-disc"].rp, ["landmark-disc"]) && idx["pins-only"].rp?.[0] === "pins-only", JSON.stringify([idx.host.rp, idx["pins-only"].rp]));
    const lo = idx["layers-only"].b;
    check("build", "a map of layers only is framed on its layers, not the whole slot", lo[0] >= 120 && lo[2] <= 160 && lo[1] >= 10 && lo[3] <= 50, JSON.stringify(lo));
    check("build", "a map's pinLegend goes into the index under its own id", idx["landmark-disc"].pl?.["landmark-disc"]?.title === "Isle places", JSON.stringify(idx["landmark-disc"].pl));
  });
} finally {
  await browser.close();
  site.close();
}
await finish(OUT);
