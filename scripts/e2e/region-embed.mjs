// e2e-suite: roots=VIEWER weight=18
/**
 * Browser checks for region embeds, in headless Chromium (Playwright, like `npm run measure`). The admin page's side of
 * regions is regions.mjs.
 *
 *   npm run e2e -- region-embed
 *
 * 1. Builds a throwaway copy of the repo with test content (scripts/e2e/lib/fixture.mjs).
 * 2. Embeds: loads region embeds in a cross-origin iframe and checks rendering, the label, the lock,
 *    the motion model, the fallback for unknown ids, and that view=flat never loads Three.js.
 * 3. Alignment: screenshots of a landmark region on a padded, shifted globe and the flat view.
 *
 * Screenshots and report.json go to .e2e/region-embed/. Exits non-zero if any check fails.
 */
import { createServer } from "node:http";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { makeFixture, PROVINCES, SLOT } from "./lib/fixture.mjs";
import { port } from "./lib/ports.mjs";
import { SITE, dismissDialogs, openSuite, pageErrors } from "./lib/harness.mjs";
const require = createRequire(import.meta.url);
const sharp = require("sharp");

const { OUT, results, check, step, boot, close, finish } = await openSuite("region-embed", { grouped: true });
const HOST = `http://127.0.0.1:${port(4180)}`;
// E2E_ONLY=embed,alignment runs some groups only (for debugging).
const ONLY = (process.env.E2E_ONLY ?? "").split(",").filter(Boolean);
const want = (g) => !ONLY.length || ONLY.includes(g);

/* ── Build the fixture ── */
const dir = await makeFixture({ quiet: true });
const { browser } = await boot(dir, { args: ["--disable-features=IsolateOrigins,site-per-process"] });
console.log(`Fixture: ${dir}`);

// Host page on another origin, tall enough to scroll, with the embed in the middle (like an Obsidian note).
const host = createServer((req, res) => {
  const src = new URL(req.url, "http://x").searchParams.get("src") ?? "";
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end(`<!doctype html><html><body style="margin:0;background:#202020;font:14px system-ui;color:#ddd">
<p style="padding:8px;height:300px">Host page on another origin (stand-in for the wiki)</p>
<iframe id="embed" src="${SITE}/${src.replace(/"/g, "")}" width="800" height="480" style="border:0;border-radius:8px;background:transparent;display:block;margin-left:40px" allow="fullscreen" title="map"></iframe>
<div style="height:2400px"></div></body></html>`);
}).listen(port(4180), "127.0.0.1");

/* ═════════════ 1. Embeds ═════════════ */

// The first embed load in a run is cold (tiles, shaders, software GL) and can take well over 30 s on a slow
// runner; later loads are warm. A page that never gets there still fails, just after the longer wait.
let embedWarm = false;
async function openEmbed(query, { touch = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 900, height: 900 }, deviceScaleFactor: 1, hasTouch: touch });
  const page = await ctx.newPage();
  const errors = [];
  const requests = [];
  const dialogs = [];
  pageErrors(page, errors);
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  dismissDialogs(page, dialogs);
  ctx.on("request", (r) => requests.push(r.url()));
  await page.goto(`${HOST}/?src=${encodeURIComponent(query)}`);
  const frame = page.frames().find((f) => f.url().startsWith(SITE));
  await frame.waitForFunction(() => ["hires", "fallback"].includes(document.documentElement.dataset.state), null, { timeout: embedWarm ? 30000 : 90000 });
  embedWarm = true;
  await page.waitForTimeout(300);
  const box = await page.locator("#embed").boundingBox();
  return { ctx, page, frame, errors, requests, dialogs, box };
}
// Mouse off the embed first, so a hovered button doesn't count as a change in the view.
// Parent page back at the top too: an element screenshot inside a scrolled-away iframe is clipped wrongly.
const canvasShot = async (e) => {
  await e.page.evaluate(() => scrollTo(0, 0));
  await e.page.mouse.move(2, 2);
  // …and no focused button: the controls brighten while focused, which isn't a change in the view.
  await e.frame.evaluate(() => document.activeElement?.blur());
  await e.page.waitForTimeout(300);
  return e.frame.locator("#globe").screenshot();
};
const same = (a, b) => Buffer.compare(a, b) === 0;
/** A screenshot once the view looks like `base` again, or what it looks like after 5 s: the region's outline is repainted a moment after the view is back. */
async function backTo(e, base) {
  const end = Date.now() + 5000;
  let shot = await canvasShot(e);
  while (!same(base, shot) && Date.now() < end) shot = await canvasShot(e);
  return shot;
}
async function drag(e, dx, dy) {
  const x = e.box.x + e.box.width / 2;
  const y = e.box.y + e.box.height / 2;
  await e.page.mouse.move(x, y);
  await e.page.mouse.down();
  for (let i = 1; i <= 8; i++) await e.page.mouse.move(x + (dx * i) / 8, y + (dy * i) / 8);
  await e.page.mouse.up();
  await e.page.waitForTimeout(150);
}
async function wheel(e, dy) {
  await e.page.mouse.move(e.box.x + e.box.width / 2, e.box.y + e.box.height / 2);
  await e.page.mouse.wheel(0, dy);
  await e.page.waitForTimeout(250);
}
async function pinch(e) {
  const cdp = await e.ctx.newCDPSession(e.page);
  const cx = e.box.x + e.box.width / 2;
  const cy = e.box.y + e.box.height / 2;
  const pts = (d) => [{ x: cx - d, y: cy, id: 1 }, { x: cx + d, y: cy, id: 2 }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: pts(30) });
  for (let d = 40; d <= 120; d += 10) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: pts(d) });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await e.page.waitForTimeout(250);
  // A pinch the embed lets through zooms the host page; note it, then reset so screenshots line up.
  const pageScale = await e.page.evaluate(() => visualViewport.scale);
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
  await e.page.waitForTimeout(150);
  return pageScale;
}
const pressed = (e) => e.frame.getAttribute("#btn-lock", "aria-pressed");
const scrollY = (e) => e.page.evaluate(() => scrollY);

for (const view of want("embed") ? ["globe", "flat"] : []) {
  const G = `embed ${view}`;
  const q = `v/${SLOT.slug}/?region=landmark-disc${view === "flat" ? "&view=flat" : ""}`;

  await step(G, "renders, auto-centres, label", async () => {
    const e = await openEmbed(q);
    check(G, "loads without errors", e.errors.length === 0, e.errors.join(" | ") || "no errors");
    const lbl = await e.frame.evaluate(() => {
      const l = document.querySelector(".rlabel");
      const r = l?.getBoundingClientRect();
      return l && { hidden: l.hidden, text: l.textContent, cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: innerWidth, h: innerHeight };
    });
    check(G, "label shows the map name", lbl && !lbl.hidden && lbl.text === "Magenta Isle", JSON.stringify(lbl?.text));
    check(G, "auto-centred (label at the view centre ±4 px)", lbl && Math.abs(lbl.cx - lbl.w / 2) <= 4 && Math.abs(lbl.cy - lbl.h / 2) <= 4, lbl && `${(lbl.cx - lbl.w / 2).toFixed(1)}, ${(lbl.cy - lbl.h / 2).toFixed(1)} px`);
    await e.page.screenshot({ path: path.join(OUT, `embed-${view}.png`), clip: { x: e.box.x, y: e.box.y, width: e.box.width, height: e.box.height } });
    if (view === "flat") {
      const three = e.requests.filter((u) => /assets\/globe-/.test(u));
      check(G, "view=flat loads no Three.js chunk", three.length === 0, `${e.requests.filter((u) => u.includes("/assets/")).map((u) => u.split("/").pop()).join(", ")}`);
    } else check(G, "globe view loads the globe chunk", e.requests.some((u) => /assets\/globe-/.test(u)));
    check(G, "fetched regions/landmark-disc.json", e.requests.some((u) => u.endsWith("/regions/landmark-disc.json")));
    await e.ctx.close();
  });

  await step(G, "label off", async () => {
    const e = await openEmbed(`${q}&label=0`);
    const hidden = await e.frame.evaluate(() => document.querySelector(".rlabel")?.hidden ?? true);
    check(G, "label=0 hides the label", hidden);
    await e.ctx.close();
  });

  await step(G, "view lock", async () => {
    const e = await openEmbed(q, { touch: true });
    check(G, "fresh load is locked", (await pressed(e)) === "true");
    const ta = await e.frame.evaluate(() => getComputedStyle(document.getElementById("globe")).touchAction);
    check(G, "canvas lets touch through while locked (touch-action: auto)", ta === "auto", ta);
    const base = await canvasShot(e);
    await drag(e, 160, 60);
    check(G, "locked: drag leaves the view pixel-identical", same(base, await canvasShot(e)));
    const y0 = await scrollY(e);
    await wheel(e, 400);
    const y1 = await scrollY(e);
    check(G, "locked: wheel over the embed scrolls the parent page", y1 > y0, `scrollY ${y0} → ${y1}`);
    // Scroll back before comparing: a screenshot of a half-scrolled-away iframe would differ anyway.
    await e.page.evaluate(() => scrollTo(0, 0));
    await e.page.waitForTimeout(200);
    check(G, "locked: wheel leaves the view pixel-identical", same(base, await canvasShot(e)));
    e.box = await e.page.locator("#embed").boundingBox();
    const pageScale = await pinch(e);
    check(G, "locked: pinch leaves the view pixel-identical", same(base, await canvasShot(e)));
    check(G, "locked: pinch over the embed zooms the host page instead", pageScale > 1, `host page scale ${pageScale.toFixed(2)}`);
    await e.page.evaluate(() => scrollTo(0, 0));
    await e.page.waitForTimeout(150);
    e.box = await e.page.locator("#embed").boundingBox();

    await e.frame.click("#btn-lock");
    check(G, "padlock unlocks (aria-pressed=false, label 'Lock view')", (await pressed(e)) === "false" && (await e.frame.getAttribute("#btn-lock", "aria-label")) === "Lock view");
    const ta2 = await e.frame.evaluate(() => getComputedStyle(document.getElementById("globe")).touchAction);
    check(G, "unlocked: canvas takes touch (touch-action: none)", ta2 === "none", ta2);
    await drag(e, 160, 60);
    const afterDrag = await canvasShot(e);
    check(G, "unlocked: drag moves the view", !same(base, afterDrag));
    await e.page.waitForTimeout(1500);
    check(G, "no drift after release (1.5 s)", same(afterDrag, await canvasShot(e)));
    const y2 = await scrollY(e);
    // Zoom out: the region is already fitted close in, possibly at the zoom-in limit.
    await wheel(e, 300);
    const y3 = await scrollY(e);
    const afterWheel = await canvasShot(e);
    check(G, "unlocked: wheel zooms", !same(afterDrag, afterWheel));
    check(G, "unlocked: wheel doesn't scroll the page", y3 === y2, `scrollY ${y2} → ${y3}`);
    await e.page.waitForTimeout(1200);
    check(G, "no drift after zoom (1.2 s)", same(afterWheel, await canvasShot(e)));

    await e.frame.click("#btn-lock");
    await e.page.waitForTimeout(500);
    const relocked = await backTo(e, base);
    if (!same(base, relocked)) {
      await writeFile(path.join(OUT, `debug-${view}-relock.png`), relocked);
      await writeFile(path.join(OUT, `debug-${view}-base.png`), base);
    }
    check(G, "re-lock returns to the selected position (pixel-identical)", (await pressed(e)) === "true" && same(base, relocked));

    // Unlock, move, then a bfcache-style restore: locked on the selected position again.
    await e.frame.click("#btn-lock");
    await drag(e, -120, 40);
    await e.frame.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await e.page.waitForTimeout(300);
    check(G, "pageshow persisted → locked on the selected position", (await pressed(e)) === "true" && same(base, await backTo(e, base)));

    // A smaller zoom: the outline painted for it is close to the locked position's, but not the same.
    await e.frame.click("#btn-lock");
    await wheel(e, 240);
    await e.page.waitForTimeout(500);
    await e.frame.click("#btn-lock");
    await e.page.waitForTimeout(500);
    check(G, "re-lock after a small zoom: pixel-identical too", same(base, await backTo(e, base)));

    const stored = await e.frame.evaluate(() => ({ ls: localStorage.length, ss: sessionStorage.length, url: location.href }));
    check(G, "nothing persisted (storage empty, URL unchanged)", stored.ls === 0 && stored.ss === 0 && stored.url.endsWith(q.replace(`v/${SLOT.slug}/`, "")), JSON.stringify(stored));
    await e.frame.click("#btn-lock");
    await e.page.reload();
    e.frame = e.page.frames().find((f) => f.url().startsWith(SITE));
    await e.frame.waitForFunction(() => document.documentElement.dataset.state === "hires", null, { timeout: 30000 });
    check(G, "reload starts locked again", (await pressed(e)) === "true");
    check(G, "no errors during the lock checks", e.errors.length === 0, e.errors.join(" | "));
    await e.ctx.close();
  });

  await step(G, "lock=0", async () => {
    const e = await openEmbed(`${q}&lock=0`);
    check(G, "lock=0 starts unlocked, padlock still shown", (await pressed(e)) === "false" && (await e.frame.isVisible("#btn-lock")));
    const a = await canvasShot(e);
    await drag(e, 100, 0);
    check(G, "lock=0: drag moves the view", !same(a, await canvasShot(e)));
    await e.ctx.close();
  });

  await step(G, "controls=0 keeps the padlock", async () => {
    const e = await openEmbed(`${q}&controls=0`);
    const vis = await e.frame.evaluate(() => ["btn-lock", "btn-grid", "btn-fs", "btn-view"].map((id) => document.getElementById(id).checkVisibility()));
    check(G, "controls=0: only the padlock is visible", JSON.stringify(vis) === "[true,false,false,false]", JSON.stringify(vis));
    await e.ctx.close();
  });

  await step(G, "unknown map", async () => {
    const e = await openEmbed(`v/${SLOT.slug}/?region=no-such-region${view === "flat" ? "&view=flat" : ""}`);
    const note = await e.frame.evaluate(() => document.querySelector(".rnote")?.textContent);
    check(G, "unknown id: normal map + 'Map not found' note, no errors", note === "Map not found" && e.errors.length === 0 && !(await e.frame.isVisible("#btn-lock")), `${note}; ${e.errors.join(" | ")}`);
    await e.page.screenshot({ path: path.join(OUT, `embed-${view}-unknown.png`), clip: { x: e.box.x, y: e.box.y, width: e.box.width, height: e.box.height } });
    await e.ctx.close();
  });

  await step(G, "antimeridian map", async () => {
    const e = await openEmbed(`v/${SLOT.slug}/?region=dateline-box${view === "flat" ? "&view=flat" : ""}`);
    await e.page.screenshot({ path: path.join(OUT, `embed-${view}-dateline.png`), clip: { x: e.box.x, y: e.box.y, width: e.box.width, height: e.box.height } });
    check(G, "map across ±180° renders without errors", e.errors.length === 0, e.errors.join(" | "));
    await e.ctx.close();
  });

  await step(G, "colours and legend", async () => {
    const pq = `v/${SLOT.slug}/?region=provinces${view === "flat" ? "&view=flat" : ""}`;
    const e = await openEmbed(pq);
    const key = await e.frame.evaluate(() => {
      const k = document.querySelector(".rkey");
      return k && {
        visible: k.checkVisibility(),
        head: k.querySelector(".rkey-head").textContent,
        rows: [...k.querySelectorAll("li")].map((li) => [getComputedStyle(li.querySelector("i")).backgroundColor, li.textContent]),
        imgs: document.images.length,
      };
    });
    const rgb = (h) => `rgb(${parseInt(h.slice(1, 3), 16)}, ${parseInt(h.slice(3, 5), 16)}, ${parseInt(h.slice(5, 7), 16)})`;
    check(G, "legend shows its title and one row per legend colour", key?.visible && key.head === "Provinces" && key.rows.length === 2, JSON.stringify(key));
    check(G, "legend swatches use the legend colours", key && key.rows[0][0] === rgb(PROVINCES.colours[1]) && key.rows[1][0] === rgb(PROVINCES.colours[2]), JSON.stringify(key?.rows));
    check(G, "hostile legend label is plain text, nothing runs", key && key.rows[1][1] === "<img src=x onerror=alert(3)>" && key.imgs === 0 && e.dialogs.length === 0);
    // Each part is drawn in its own colour: count pixels close to each colour in the embed.
    const shot = await canvasShot(e);
    const { data, info } = await sharp(shot).raw().toBuffer({ resolveWithObject: true });
    const counts = PROVINCES.colours.map((c) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
      let n = 0;
      for (let i = 0; i < data.length; i += info.channels) if (Math.abs(data[i] - r) + Math.abs(data[i + 1] - g) + Math.abs(data[i + 2] - b) < 90) n++;
      return n;
    });
    await e.page.screenshot({ path: path.join(OUT, `embed-${view}-legend.png`), clip: { x: e.box.x, y: e.box.y, width: e.box.width, height: e.box.height } });
    const lbls = await e.frame.evaluate(() => [...document.querySelectorAll(".rlabel")].filter((l) => !l.hidden).map((l) => l.textContent));
    check(G, "each labelled part shows its own label (and the unlabelled one none)", JSON.stringify(lbls) === '["Red Reach","Blue Coast"]', JSON.stringify(lbls));
    check(G, "every part is drawn in its own colour", counts.every((n) => n > 200), counts.join(" / ") + " px");
    await e.frame.click(".rkey-head");
    const folded = await e.frame.evaluate(() => ({ exp: document.querySelector(".rkey-head").getAttribute("aria-expanded"), list: document.querySelector(".rkey ul").checkVisibility() }));
    check(G, "legend folds away from its header", folded.exp === "false" && !folded.list, JSON.stringify(folded));
    await e.frame.click(".rkey-head");
    check(G, "and unfolds again", (await e.frame.getAttribute(".rkey-head", "aria-expanded")) === "true" && (await e.frame.isVisible(".rkey li")));
    check(G, "no errors with the legend", e.errors.length === 0, e.errors.join(" | "));
    await e.ctx.close();
    const e2 = await openEmbed(`${pq}&key=0`);
    check(G, "key=0 hides the legend", !(await e2.frame.evaluate(() => document.querySelector(".rkey")?.checkVisibility() ?? false)));
    await e2.ctx.close();
    const e3 = await openEmbed(q);
    check(G, "a map without a legend shows none", !(await e3.frame.evaluate(() => document.querySelector(".rkey")?.checkVisibility() ?? false)));
    await e3.ctx.close();
  });

  await step(G, "hostile name stays text", async () => {
    const e = await openEmbed(`v/${SLOT.slug}/?region=evil-name${view === "flat" ? "&view=flat" : ""}`);
    const t = await e.frame.evaluate(() => ({ label: document.querySelector(".rlabel")?.textContent, scripts: document.scripts.length, imgs: document.images.length }));
    check(G, "malicious name is shown as text, nothing runs", t.label === '"><script>alert(1)</script>' && e.dialogs.length === 0 && t.imgs === 0, JSON.stringify({ ...t, dialogs: e.dialogs }));
    await e.ctx.close();
  });
}

if (want("embed")) await step("embed globe", "plain slot embed unchanged (spins, no lock)", async () => {
  const e = await openEmbed("v/inara/");
  const a = await canvasShot(e);
  await e.page.waitForTimeout(600);
  const b = await canvasShot(e);
  check("embed globe", "plain slot still auto-spins and has no padlock", !same(a, b) && !(await e.frame.isVisible("#btn-lock")));
  await drag(e, 80, 0);
  const c = await canvasShot(e);
  await e.page.waitForTimeout(1200);
  check("embed globe", "plain slot: first drag stops the spin for good", same(c, await canvasShot(e)));
  await e.ctx.close();
});

/* ═════════════ 2. Alignment screenshots ═════════════ */
if (want("alignment")) await step("alignment", "landmark on a padded, shifted globe", async () => {
  for (const [name, q] of [
    ["alignment-globe", `v/${SLOT.slug}/?region=landmark-disc&grid=1&label=0`],
    ["alignment-globe-dateline", `v/${SLOT.slug}/?region=dateline-box&grid=1&label=0`],
    ["alignment-flat", `v/${SLOT.slug}/?region=landmark-disc&view=flat&label=0`],
    ["alignment-flat-dateline", `v/${SLOT.slug}/?region=dateline-box&view=flat&label=0`],
  ]) {
    const e = await openEmbed(q);
    await e.page.screenshot({ path: path.join(OUT, `${name}.png`), clip: { x: e.box.x, y: e.box.y, width: e.box.width, height: e.box.height } });
    await e.ctx.close();
  }
  check("alignment", "screenshots written (inspect: outline on the landmark edges)", true, OUT);
});

await close();
host.close();
await finish(OUT, { fixture: dir, results });
