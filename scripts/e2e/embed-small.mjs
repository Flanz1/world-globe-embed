// e2e-suite: roots=VIEWER weight=4
/**
 * The embed on small screens (npm run e2e -- embed-small), in headless Chromium:
 *
 *  1. Legend as a chip: under 480 px wide or 360 px tall it starts folded as one chip at the top left (title and row
 *     count, 44 px on touch), opens as a panel over the map showing every row, closes by the chip, Escape or a tap
 *     outside, moves the focus in and back, and keeps the map labels clear of it. At 1000 × 600 nothing moved.
 *  2. The part card on a phone: a sheet from the bottom edge, clear of the corner buttons' column, closed by Escape
 *     or a tap outside. A wider embed keeps the floating card.
 *  3. The year slider at 320, 390, 768 and 1000 px: bottom centre, clear of the corner buttons, the legend and the hint.
 *
 * Screenshots (dark and light) and report.json go to .e2e/embed-small/. Exits non-zero if any check fails.
 */
import { mkdir } from "node:fs/promises";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { MAP, SLOT, makeFixture } from "./lib/fixture.mjs";
import { port } from "./lib/ports.mjs";
import { box, launchBrowser, ready, recorder, serveDir } from "./lib/harness.mjs";

const OUT = path.resolve(".e2e/embed-small");
const SITE = `http://localhost:${port(4173)}`;
await mkdir(OUT, { recursive: true });

const { check, step, finish } = recorder({ grouped: true });

/* ── Fixture: a six-colour legend (Alpha, top left of the map, is where the open panel lands), one big part for the card, a dated stack for the slider ── */
const dir = await makeFixture({ quiet: true });
const feature = (id, rings, props) => ({
  $schema: "../../schema/region.schema.json",
  type: "Feature",
  id,
  properties: { slot: SLOT.slug, map: MAP.id, fillOpacity: 0.9, label: true, updated: "2026-11-11T12:00:00Z", ...props },
  geometry: rings.length === 1 ? { type: "Polygon", coordinates: rings } : { type: "MultiPolygon", coordinates: rings.map((r) => [r]) },
});
const put = (f) => writeFileSync(path.join(dir, `content/regions/${f.id}.json`), JSON.stringify(f, null, 2) + "\n");
const NAMES = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"];
const COLOURS = ["#e6194b", "#3cb44b", "#ffe119", "#4363d8", "#f58231", "#911eb4"];
const parts = [[60, -30], [72, -30], [84, -30], [60, -42], [72, -42], [84, -42]].map(([w, n]) => box(w, n - 10, w + 10, n));
put(
  feature("six", parts, {
    color: COLOURS[0],
    legendTitle: "Six Realms",
    legend: NAMES.map((label, i) => ({ label, color: COLOURS[i] })),
    partLegend: [0, 1, 2, 3, 4, 5],
    partLabels: NAMES,
  }),
);
put(feature("wide", [box(40, -40, 100, -10)], { name: "Wide Land", color: "#00b0ff", label: false, legendTitle: "Wide", legend: [{ label: "Wide land", color: "#00b0ff" }], partLegend: [0] }));
put(feature("under-a", [box(62, -38, 70, -32)], { name: "Under A", color: "#ff0090", label: false }));
put(feature("under-b", [box(74, -38, 82, -32)], { name: "Under B", color: "#90ff00", label: false }));
// The six-colour map again, with two switchable layers over it.
put({ ...feature("layered", parts, { color: COLOURS[0], legendTitle: "Layered", legend: NAMES.map((label, i) => ({ label, color: COLOURS[i] })), partLegend: [0, 1, 2, 3, 4, 5], partLabels: NAMES, layerLabel: "Layers", layerGroups: [{ name: "Layer one", regions: [{ id: "under-a" }], on: true }, { name: "Layer two", regions: [{ id: "under-b" }], on: true }] }) });
put(feature("realm-a", [box(100, -60, 120, -30)], { color: "#00e5ff", name: "Realm A", label: false, from: 1000, to: 1200 }));
put(feature("realm-b", [box(90, -60, 112, -30)], { color: "#ff9100", name: "Realm B", label: false, from: 1200 }));
const slotsFile = path.join(dir, "content/slots.json");
const slots = JSON.parse(readFileSync(slotsFile, "utf8"));
slots.slots[SLOT.slug].timeline = { year: 1100, label: "AR", dates: [{ at: 1000, name: "The Founding of the Realm" }, { at: 1500 }] };
slots.slots[SLOT.slug].radius = 6371;
writeFileSync(slotsFile, JSON.stringify(slots, null, 2) + "\n");
execFileSync("npm", ["run", "build"], { shell: process.platform === "win32", cwd: dir, env: { ...process.env }, stdio: "pipe" });
const site = serveDir(path.join(dir, "dist"), port(4173));
const browser = await launchBrowser();

/** Opens an embed of the fixture at a size (touch: a phone with a finger, else a mouse). */
async function open(query, w, h, { touch = false, scheme = "dark" } = {}) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: touch ? 2 : 1, colorScheme: scheme, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${SITE}/v/${SLOT.slug}/?${query}&theme=${scheme}`);
  await ready(page);
  await page.waitForTimeout(900);
  const press = (target) => (touch ? target.tap() : target.click());
  const tapAt = (x, y) => (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
  return { ctx, page, errors, press, tapAt };
}
const rect = (page, sel) =>
  page.evaluate((s) => {
    const e = document.querySelector(s);
    if (!e || e.hidden) return null;
    const r = e.getBoundingClientRect();
    return r.width && r.height ? { x0: r.left, y0: r.top, x1: r.right, y1: r.bottom, w: r.width, h: r.height } : null;
  }, sel);
const hit = (a, b) => !!a && !!b && a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const state = (page) => page.getAttribute(".rkey-head", "aria-expanded");
const shownLabels = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".rlabel")]
      .filter((l) => !l.hidden && l.style.opacity !== "0")
      .map((l) => {
        const r = l.getBoundingClientRect();
        return { t: l.textContent, x0: r.left, y0: r.top, x1: r.right, y1: r.bottom };
      }),
  );
const focused = (page) => page.evaluate(() => (document.activeElement?.classList.contains("rkey-body") ? "panel" : document.activeElement?.classList.contains("rkey-head") ? "chip" : (document.activeElement?.tagName ?? "none")));
const settle = (page) => page.waitForTimeout(700);

/* ═════════════ 1. The legend chip ═════════════ */
const L = "legend chip";
for (const s of [
  { w: 390, h: 480, touch: true, view: "flat" },
  { w: 600, h: 340, touch: false, view: "flat" },
  { w: 390, h: 480, touch: true, view: "globe" },
]) {
  const tag = `${s.w}×${s.h} ${s.view}`;
  await step(L, tag, async () => {
    const e = await open(`region=six&view=${s.view}`, s.w, s.h, s);
    const { page } = e;
    const head = page.locator(".rkey-head");
    check(L, `${tag}: starts folded`, (await state(page)) === "false" && !(await page.locator(".rkey-body").isVisible()));
    const chip = await rect(page, ".rkey-head");
    check(L, `${tag}: one chip at the top left`, chip && chip.x0 === 8 && chip.y0 === 8, JSON.stringify(chip));
    check(L, `${tag}: it says the title and the row count`, (await head.innerText()) === "Six Realms" && (await page.evaluate(() => getComputedStyle(document.querySelector(".rkey-head"), "::after").content)) === '"· 6"');
    check(L, `${tag}: its name for a screen reader has both`, (await page.getByRole("button", { name: /Six Realms.*6/ }).count()) === 1);
    if (s.touch) check(L, `${tag}: 44 px hit area on touch`, chip.h >= 44 && chip.w >= 44, `${chip.w}×${chip.h}`);
    const before = await shownLabels(page);
    check(L, `${tag}: labels have the room (Alpha is up in the corner)`, before.some((l) => l.t === "Alpha"), before.map((l) => l.t).join());
    await page.screenshot({ path: path.join(OUT, `chip-${s.w}x${s.h}-${s.view}-folded.png`) });

    await e.press(head);
    await settle(page);
    const panel = await rect(page, ".rkey-body");
    const ui = await rect(page, "#ui");
    check(L, `${tag}: a tap opens it (aria-expanded)`, (await state(page)) === "true" && !!panel);
    check(L, `${tag}: focus moves into the panel`, (await focused(page)) === "panel", await focused(page));
    check(L, `${tag}: it is over the map, under the chip, at most 70% of the height`, panel.y0 >= chip.y1 && panel.h <= s.h * 0.7 + 1 && panel.x0 >= 0, JSON.stringify(panel));
    check(L, `${tag}: …clear of the corner buttons`, !hit(panel, ui), JSON.stringify({ panel, ui }));
    const rows = await page.evaluate(() => {
      const p = document.querySelector(".rkey-body");
      const pr = p.getBoundingClientRect();
      return { n: p.querySelectorAll("li").length, inside: [...p.querySelectorAll("li")].every((li) => { const r = li.getBoundingClientRect(); return r.top >= pr.top - 0.5 && r.bottom <= pr.bottom + 0.5; }), scrolls: p.scrollHeight > p.clientHeight + 1 };
    });
    check(L, `${tag}: all six rows show without scrolling`, rows.n === 6 && rows.inside && !rows.scrolls, JSON.stringify(rows));
    const shown = await shownLabels(page);
    const under = shown.filter((l) => hit(l, panel)).map((l) => l.t);
    check(L, `${tag}: labels keep clear of the open panel`, under.length === 0, JSON.stringify(under));
    await page.screenshot({ path: path.join(OUT, `chip-${s.w}x${s.h}-${s.view}-open.png`) });

    await e.press(head);
    await settle(page);
    check(L, `${tag}: the chip again closes it, focus on the chip`, (await state(page)) === "false" && !(await page.locator(".rkey-body").isVisible()) && (await focused(page)) === "chip");
    const freed = (await shownLabels(page)).find((l) => l.t === "Alpha");
    check(L, `${tag}: folded, the chip frees the space: Alpha is back under where the panel was`, hit(freed, panel), JSON.stringify({ freed, panel }));

    await e.press(head);
    await page.keyboard.press("Escape");
    await settle(page);
    check(L, `${tag}: Escape closes it and puts the focus back on the chip`, (await state(page)) === "false" && (await focused(page)) === "chip");

    await e.press(head);
    await e.tapAt(s.w - 90, s.h - 30);
    await settle(page);
    check(L, `${tag}: a tap outside closes it`, (await state(page)) === "false");
    check(L, `${tag}: no errors`, e.errors.length === 0, e.errors.join(" | "));
    await e.ctx.close();
  });
}

await step(L, "layers and pin filters keep working in the panel", async () => {
  const e = await open("region=layered&view=flat", 390, 480, { touch: true });
  const { page } = e;
  check(L, "the chip counts the colour rows and the layer switches (6 + 2)", (await page.evaluate(() => document.querySelector(".rkey-head").dataset.n)) === "8", await page.evaluate(() => document.querySelector(".rkey-head").dataset.n));
  await e.press(page.locator(".rkey-head"));
  await settle(page);
  const sw = page.locator(".rlayers input");
  const last = page.locator(".rlayers label").last();
  await last.scrollIntoViewIfNeeded();
  const panelBox = await rect(page, ".rkey-body");
  const lastBox = await last.boundingBox();
  check(L, "both layer switches and every colour row are in the panel, switch rows 44 px on touch", (await sw.count()) === 2 && (await page.locator(".rkey li").count()) === 6 && lastBox.height >= 44 && lastBox.y + lastBox.height <= panelBox.y1 + 1, JSON.stringify({ panelBox, lastBox }));
  await page.screenshot({ path: path.join(OUT, "chip-layered-open.png") });
  const was = await sw.first().isChecked();
  await e.press(sw.first());
  await page.waitForTimeout(300);
  check(L, "a switch still switches", (await sw.first().isChecked()) !== was);
  await e.ctx.close();
});

await step(L, "1000 × 600: nothing moved", async () => {
  const e = await open("region=six&view=flat", 1000, 600);
  const { page } = e;
  const k = await rect(page, ".rstack");
  const head = await rect(page, ".rkey-head");
  const ins = await rect(page, ".wge-inset");
  const ui = await rect(page, "#ui");
  check(L, "the legend is open, at the left edge, vertically centred", (await state(page)) === "true" && k.x0 === 10 && Math.abs((k.y0 + k.y1) / 2 - 300) <= 2, JSON.stringify(k));
  check(L, "…its header is no chip (no count, no pill)", (await page.evaluate(() => getComputedStyle(document.querySelector(".rkey-head"), "::after").content)) === '"▾"' && head.w === k.w);
  check(L, "…all six rows show", (await page.locator(".rkey li").count()) === 6 && (await page.locator(".rkey ul").isVisible()));
  check(L, "the locator is inset top right", ins && ins.x1 === 992 && ins.y0 === 8, JSON.stringify(ins));
  check(L, "the corner buttons are bottom right", ui.x1 === 992 && ui.y1 === 592, JSON.stringify(ui));
  await page.keyboard.press("Escape");
  await page.mouse.click(500, 300);
  await settle(page);
  check(L, "Escape and a click on the map leave it open", (await state(page)) === "true");
  await e.page.screenshot({ path: path.join(OUT, "legend-1000x600.png") });
  // Resized into a small embed (the admin preview does that): it folds like a fresh page would.
  await page.setViewportSize({ width: 390, height: 480 });
  await settle(page);
  check(L, "resized to 390 × 480 it folds into the chip", (await state(page)) === "false" && (await rect(page, ".rkey-head")).y0 === 8);
  await page.setViewportSize({ width: 1000, height: 600 });
  await settle(page);
  check(L, "…and back to 1000 × 600 it opens again", (await state(page)) === "true");
  await e.ctx.close();
});

for (const scheme of ["dark", "light"]) {
  await step(L, `screenshots ${scheme}`, async () => {
    for (const [w, h, touch] of [[390, 480, true], [600, 340, false], [768, 480, false]]) {
      const e = await open("region=six&view=flat", w, h, { touch, scheme });
      await e.page.screenshot({ path: path.join(OUT, `shot-${w}x${h}-${scheme}.png`) });
      if ((await state(e.page)) === "false") {
        await e.press(e.page.locator(".rkey-head"));
        await settle(e.page);
        await e.page.screenshot({ path: path.join(OUT, `shot-${w}x${h}-${scheme}-open.png`) });
      }
      await e.ctx.close();
    }
  });
}

/* ═════════════ 2. The part card ═════════════ */
const C = "part card";
await step(C, "a sheet at 390 px", async () => {
  const e = await open("region=wide&view=flat", 390, 480, { touch: true });
  const { page } = e;
  await e.tapAt(195, 240);
  await page.locator(".wfact").waitFor({ state: "visible" });
  await page.waitForSelector(".wfact dl");
  await page.waitForTimeout(400);
  const card = await rect(page, ".wfact");
  const ui = await rect(page, "#ui");
  const radius = await page.evaluate(() => { const s = getComputedStyle(document.querySelector(".wfact")); return [s.borderTopLeftRadius, s.borderBottomLeftRadius]; });
  check(C, "it comes up from the bottom edge", card.x0 === 0 && card.y1 === 480 && radius[0] !== "0px" && radius[1] === "0px", JSON.stringify({ card, radius }));
  check(C, "…clear of the corner buttons' column", card.x1 < ui.x0 && !hit(card, ui), JSON.stringify({ card, ui }));
  check(C, "…at most 55% of the height", card.h <= 480 * 0.55 + 1, String(card.h));
  check(C, "× is 44 px on touch", (await page.locator(".wfact .x").boundingBox()).width >= 44);
  await page.screenshot({ path: path.join(OUT, "card-390-sheet.png") });
  await page.keyboard.press("Escape");
  check(C, "Escape closes it", !(await page.locator(".wfact").isVisible()));
  await e.tapAt(195, 240);
  await page.locator(".wfact").waitFor({ state: "visible" });
  await e.press(page.locator("#btn-grid"));
  await page.waitForTimeout(200);
  check(C, "a tap on a corner button (outside it) closes it", !(await page.locator(".wfact").isVisible()));
  await e.tapAt(195, 240);
  await page.locator(".wfact").waitFor({ state: "visible" });
  await e.tapAt(20, 300);
  await page.waitForTimeout(200);
  check(C, "a tap on the map off the part closes it", !(await page.locator(".wfact").isVisible()));
  await e.tapAt(195, 240);
  await page.locator(".wfact").waitFor({ state: "visible" });
  await e.press(page.locator(".rkey-head"));
  await page.waitForTimeout(200);
  check(C, "opening the legend closes it, so the two never stack", !(await page.locator(".wfact").isVisible()) && (await state(page)) === "true");
  check(C, "no errors", e.errors.length === 0, e.errors.join(" | "));
  await e.ctx.close();
});

for (const scheme of ["dark", "light"]) {
  await step(C, `sheet screenshot ${scheme}`, async () => {
    const e = await open("region=wide&view=flat", 390, 480, { touch: true, scheme });
    await e.tapAt(195, 240);
    await e.page.waitForSelector(".wfact dl");
    await e.page.waitForTimeout(400);
    await e.page.screenshot({ path: path.join(OUT, `shot-card-390-${scheme}.png`) });
    await e.ctx.close();
  });
}

await step(C, "wider embeds keep the floating card", async () => {
  const e = await open("region=wide&view=flat", 600, 500);
  const { page } = e;
  await e.tapAt(300, 250);
  await page.locator(".wfact").waitFor({ state: "visible" });
  const card = await rect(page, ".wfact");
  check(C, "600 px: the card floats at the bottom left, 300 px wide", card.x0 === 8 && card.y1 === 492 && Math.round(card.w) === 300, JSON.stringify(card));
  await page.screenshot({ path: path.join(OUT, "card-600-floating.png") });
  await page.keyboard.press("Escape");
  await e.ctx.close();
  const f = await open("region=wide&view=flat", 481, 500);
  await f.tapAt(240, 250);
  await f.page.locator(".wfact").waitFor({ state: "visible" });
  const c2 = await rect(f.page, ".wfact");
  check(C, "481 px: still the floating card", c2.x0 === 8 && c2.y1 === 492, JSON.stringify(c2));
  await f.ctx.close();
});

/* ═════════════ 3. The year slider ═════════════ */
const T = "year slider";
for (const [w, h, touch] of [[320, 480, true], [390, 480, true], [768, 480, false], [1000, 600, false]]) {
  const tag = `${w}×${h}`;
  await step(T, tag, async () => {
    const e = await open("regions=realm-a,realm-b&view=flat&lock=0", w, h, { touch });
    const { page } = e;
    const tl = await rect(page, ".wtl");
    const others = { buttons: await rect(page, "#ui"), legend: await rect(page, ".rkey-head"), locator: await rect(page, ".wge-inset") };
    check(T, `${tag}: bottom centre`, tl && Math.abs((tl.x0 + tl.x1) / 2 - w / 2) <= 1 && tl.y1 === h - 8, JSON.stringify(tl));
    check(T, `${tag}: clear of the corner buttons, the legend and the locator`, Object.values(others).every((o) => !hit(tl, o)), JSON.stringify({ tl, others }));
    check(T, `${tag}: and of their sides (at least 4 px from the buttons' column)`, tl.x1 <= others.buttons.x0 - 4, `${tl.x1} vs ${others.buttons.x0}`);
    if (touch) {
      await page.waitForSelector("#hint.on", { timeout: 5000 });
      const hint = await rect(page, "#hint");
      check(T, `${tag}: the hint sits above it`, hint.y1 <= tl.y0 - 4 && !hit(hint, tl), JSON.stringify({ hint, tl }));
    }
    // Stops: The Founding (1000), 1100, 1200 (the maps change), 1500.
    check(T, `${tag}: the slider still works`, await (async () => { await page.locator(".wtl input").fill("2"); return (await page.locator(".wtl-year").textContent()) === "1200 AR"; })());
    await page.screenshot({ path: path.join(OUT, `slider-${w}x${h}.png`) });
    check(T, `${tag}: no errors`, e.errors.length === 0, e.errors.join(" | "));
    await e.ctx.close();
  });
}

await step(T, "the card lifts above the slider on a wide embed", async () => {
  const e = await open("regions=realm-a,realm-b&view=flat", 600, 500);
  await e.tapAt(300, 250);
  await e.page.locator(".wfact").waitFor({ state: "visible" });
  await e.page.waitForTimeout(300);
  const card = await rect(e.page, ".wfact");
  const tl = await rect(e.page, ".wtl");
  check(T, "600 px: the floating card clears the slider", !!tl && !hit(card, tl), JSON.stringify({ card, tl }));
  await e.ctx.close();
});

await browser.close();
site.close();
await finish(OUT);
