// e2e-suite: roots=VIEWER weight=14
/**
 * Browser checks for the locator inset in region embeds (npm run e2e -- inset), in headless Chromium.
 *
 * 1. Flat: shown on ?region= and ?regions=, hidden with ?inset=0 and on plain slot embeds (until ?inset=1 and the
 *    view is zoomed in); a drawn disc with the region in its colour; no Three.js and no extra downloads.
 * 2. Globe: shown while the globe is cut off by the stage, hidden once it is all in view; the region dot on the
 *    antimeridian region; updates when the view moves and does no work while it is still.
 * 3. Interaction: informative (no pointer events, aria label) while locked; unlocked it is a button that re-locks.
 * 4. Layout: never over the corner buttons, the legend or the ruler panel, from 360×240 to 1440×900 and on a
 *    phone; hidden under 320×240.
 * 5. Theme and reduced motion: the panel follows ?theme=, the focus ring ?accent=; the glide back is instant
 *    under reduced motion.
 *
 * Screenshots and report.json go to .e2e/inset/. Exits non-zero if any check fails.
 */
import path from "node:path";
import { makeFixture, SLOT } from "./lib/fixture.mjs";
import { SITE, editJson, openSuite, pageErrors, ready } from "./lib/harness.mjs";

const { OUT, check, step, boot, end } = await openSuite("inset", { grouped: true });

const dir = await makeFixture({ quiet: true });
// A radius gives the embed its ruler button: the most corner buttons an embed has.
editJson(dir, "content/slots.json", (slots) => (slots.slots[SLOT.slug].radius = 6371));
const { browser } = await boot(dir);

const url = (q) => `${SITE}/v/${SLOT.slug}/?${q}`;
/** The inset's state as a reader sees it, or null when there is none. */
const info = (page) =>
  page.evaluate(() => {
    const el = document.querySelector(".wge-inset");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return { hidden: el.hidden || cs.display === "none", x: r.left, y: r.top, w: r.width, h: r.height, role: el.getAttribute("role"), label: el.getAttribute("aria-label"), tab: el.getAttribute("tabindex"), pe: cs.pointerEvents, bg: cs.backgroundColor, outline: cs.outlineColor, paints: Number(el.dataset.paints || 0), side: el.querySelector("canvas").clientWidth, act: el.classList.contains("act") };
  });
const shown = async (page) => {
  const i = await info(page);
  return !!i && !i.hidden;
};
/** Waits for the inset to have drawn (or fails after `timeout` ms). */
const drawn = (page, timeout = 15000) => page.waitForFunction(() => { const e = document.querySelector(".wge-inset"); return !!e && !e.hidden && Number(e.dataset.paints) > 0; }, null, { timeout });
/** How long an inset gets to show up where there may be none. */
const NONE_MS = 2500;
/** Waits a moment and says whether an inset showed up (for the "never" checks). */
const never = async (page) => {
  await page.waitForTimeout(NONE_MS);
  return !(await shown(page));
};
/** RGBA of the pixel at a fraction of the inset canvas. */
const px = (page, fx, fy) =>
  page.evaluate(([x, y]) => {
    const c = document.querySelector(".wge-inset canvas");
    return [...c.getContext("2d").getImageData(Math.round(c.width * x), Math.round(c.height * y), 1, 1).data];
  }, [fx, fy]);
const open = async (ctxOpts, q) => {
  const ctx = await browser.newContext({ viewport: { width: 900, height: 520 }, ...ctxOpts });
  const page = await ctx.newPage();
  const errors = pageErrors(page);
  await page.goto(url(q));
  await ready(page.mainFrame());
  return { ctx, page, errors };
};
const wheel = async (page, dy) => {
  await page.mouse.move(450, 260);
  await page.mouse.wheel(0, dy);
  await page.waitForTimeout(300);
};
const rgbOf = (css) => {
  const n = css.match(/[\d.]+/g).map(Number);
  return css.startsWith("color(") ? n.slice(0, 3).map((v) => v * 255) : n.slice(0, 3);
};
const lum = (css) => {
  const [r, g, b] = rgbOf(css);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/* ═════════════ 1. Flat ═════════════ */
const F = "flat";
await step(F, "map embeds show it, with the map on the disc", async () => {
  const { ctx, page, errors } = await open({}, "region=landmark-disc&view=flat");
  await drawn(page);
  const i = await info(page);
  check(F, "shown, 96 px in a roomy embed", i.side === 96 && !i.hidden, `${i.side}`);
  check(F, "top right, inside the stage", i.x + i.w <= 900 - 7 && i.y >= 7 && i.y <= 9, `${i.x},${i.y}`);
  check(F, "a picture with a label, not read as buttons", i.role === "img" && /Locator/i.test(i.label) && i.tab === null && i.pe === "none", `${i.role} ${i.label}`);
  const mid = await px(page, 0.5, 0.5);
  check(F, "the disc is drawn (opaque in the middle, clear in the corner)", mid[3] === 255 && (await px(page, 0.02, 0.02))[3] === 0, mid.join());
  check(F, "the map's colour is on it (cyan)", mid[1] - mid[0] > 30 && mid[2] - mid[0] > 30, mid.join());
  const outside = await px(page, 0.5, 0.15);
  check(F, "the map shows around it (not the map colour)", outside[3] === 255 && !(outside[1] - outside[0] > 30 && outside[2] - outside[0] > 30), outside.join());
  await page.screenshot({ path: path.join(OUT, "flat-region.png") });
  check(F, "no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(F, "?regions= stacks, ?inset=0 hides, a plain slot embed has none", async () => {
  let o = await open({}, "regions=landmark-disc,dateline-box&view=flat");
  await drawn(o.page);
  check(F, "?regions=a,b shows it", await shown(o.page));
  await o.page.screenshot({ path: path.join(OUT, "flat-regions.png") });
  await o.ctx.close();
  o = await open({}, "region=landmark-disc&view=flat&inset=0");
  check(F, "?inset=0 hides it", await never(o.page));
  check(F, "…and leaves nothing in the page", (await o.page.locator(".wge-inset").count()) === 0);
  await o.ctx.close();
  o = await open({}, "view=flat");
  check(F, "a plain slot embed has none", await never(o.page));
  await o.ctx.close();
  o = await open({}, "region=nope&view=flat");
  check(F, "an unknown map has none", await never(o.page));
  await o.ctx.close();
});

await step(F, "?inset=1 on a plain embed shows once the map is zoomed in", async () => {
  const { ctx, page } = await open({}, "view=flat&inset=1");
  await page.waitForTimeout(1500);
  check(F, "all of the world in view: nothing to locate", !(await shown(page)));
  await wheel(page, -1200);
  await drawn(page);
  check(F, "zoomed in: shown", await shown(page));
  await page.screenshot({ path: path.join(OUT, "flat-plain-zoomed.png") });
  await wheel(page, 6000);
  await page.waitForTimeout(300);
  check(F, "zoomed back out: hidden again", !(await shown(page)));
  await ctx.close();
});

await step(F, "no Three.js and no extra download", async () => {
  const urls = [];
  const grab = async (q) => {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 520 } });
    const page = await ctx.newPage();
    const seen = [];
    page.on("request", (r) => seen.push(r.url()));
    await page.goto(url(q));
    await ready(page.mainFrame());
    if (!q.includes("inset=0")) await drawn(page);
    await page.waitForTimeout(1500);
    await ctx.close();
    return seen;
  };
  const withIt = await grab("region=landmark-disc&view=flat");
  const without = await grab("region=landmark-disc&view=flat&inset=0");
  urls.push(...withIt);
  check(F, "the flat view loads no Three.js chunk", !withIt.some((u) => /globe-[^/]*\.js|three/i.test(u)), withIt.filter((u) => u.endsWith(".js")).map((u) => u.split("/").pop()).join(", "));
  const set = (l) => [...new Set(l.map((u) => u.replace(SITE, "").replace(/\?.*$/, "")))].sort();
  const nonInset = (l) => set(l).filter((u) => !/^\/assets\/inset-[^/]*\.js$/.test(u));
  check(F, "it requests no extra textures or data beyond its own chunk", JSON.stringify(nonInset(withIt)) === JSON.stringify(nonInset(without)), `${nonInset(withIt).length} vs ${nonInset(without).length}`);
});

await step(F, "comes back after the browser dropped its picture", async () => {
  const { ctx, page } = await open({}, "region=landmark-disc&view=flat");
  await drawn(page);
  const before = await px(page, 0.5, 0.5);
  // As a GPU reset leaves it: blank, then told that it was restored.
  const after = await page.evaluate(() => {
    const c = document.querySelector(".wge-inset canvas");
    c.getContext("2d").reset();
    c.dispatchEvent(new Event("contextrestored"));
    return [...c.getContext("2d").getImageData(Math.round(c.width / 2), Math.round(c.height / 2), 1, 1).data];
  });
  check(F, "a restored inset is painted again though the view hasn't moved", before[3] === 255 && after.join() === before.join(), `${before} → ${after}`);
  await ctx.close();
});

/* ═════════════ 2. Globe ═════════════ */
const G = "globe";
await step(G, "shown while the globe is cut off, with the map on it", async () => {
  const { ctx, page, errors } = await open({}, "region=landmark-disc");
  await drawn(page);
  const i = await info(page);
  check(G, "shown", !i.hidden && i.side === 96, `${i.side}`);
  const mid = await px(page, 0.5, 0.5);
  check(G, "the map's colour is on it (cyan)", mid[1] - mid[0] > 30 && mid[2] - mid[0] > 30, mid.join());
  await page.screenshot({ path: path.join(OUT, "globe-region.png") });
  check(G, "no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(G, "a map across the date line is centred on its middle", async () => {
  const { ctx, page } = await open({}, "region=dateline-box");
  await drawn(page);
  const mid = await px(page, 0.5, 0.5);
  check(G, "the box's red is in the middle of the disc", mid[0] - mid[2] > 40, mid.join());
  await page.screenshot({ path: path.join(OUT, "globe-dateline.png") });
  await ctx.close();
});

await step(G, "follows the view, rests when it is still, hides when the whole globe is in view", async () => {
  const { ctx, page } = await open({}, "region=landmark-disc");
  await drawn(page);
  await page.waitForTimeout(600);
  const p0 = (await info(page)).paints;
  await page.waitForTimeout(900);
  check(G, "a still view repaints nothing", (await info(page)).paints === p0, `${p0}`);
  await page.locator("#btn-lock").click();
  await wheel(page, -300);
  const p1 = (await info(page)).paints;
  check(G, "zooming repaints the outline", p1 > p0, `${p0} → ${p1}`);
  await page.mouse.move(450, 260);
  await page.mouse.down();
  await page.mouse.move(520, 300, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(200);
  const p2 = (await info(page)).paints;
  check(G, "dragging repaints it", p2 > p1, `${p1} → ${p2}`);
  await page.screenshot({ path: path.join(OUT, "globe-dragged.png") });
  await page.waitForTimeout(700);
  const p3 = (await info(page)).paints;
  await page.waitForTimeout(700);
  check(G, "and rests again", (await info(page)).paints === p3);
  await wheel(page, 2500);
  check(G, "zoomed out until the whole globe fits: hidden", !(await shown(page)));
  check(G, "the legend column gets its width back", (await page.evaluate(() => document.documentElement.style.getPropertyValue("--wge-ins"))) === "");
  await wheel(page, -2500);
  check(G, "zoomed in again: shown", await shown(page));
  await ctx.close();
});

/* ═════════════ 3. Interaction ═════════════ */
const I = "interaction";
for (const view of ["flat", "globe"]) {
  await step(I, `${view}: informative while locked, a way back while unlocked`, async () => {
    const { ctx, page } = await open({}, `region=landmark-disc&view=${view}`);
    await drawn(page);
    const locked = await info(page);
    check(I, `${view}: locked: ignores the pointer, not focusable`, locked.pe === "none" && locked.tab === null && !locked.act);
    // A wheel over it scrolls the page around the embed: nothing listens.
    check(I, `${view}: the canvas still lets gestures through`, (await page.locator("#globe").evaluate((c) => c.style.touchAction)) === "auto");
    await page.locator("#btn-lock").click();
    const free = await info(page);
    check(I, `${view}: unlocked: a labelled button`, free.act && free.role === "button" && free.tab === "0" && /^Back to/.test(free.label) && free.pe === "auto", `${free.role} ${free.label}`);
    // Move the view away, then press it: the padlock locks again and the view glides back.
    await page.mouse.move(450, 300);
    await page.mouse.down();
    await page.mouse.move(250, 200, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    await page.locator(".wge-inset").click();
    await page.waitForFunction(() => document.getElementById("btn-lock").getAttribute("aria-pressed") === "true", null, { timeout: 4000 });
    const back = await info(page);
    check(I, `${view}: pressing it locks the view again`, back.role === "img" && !back.act && back.pe === "none");
    await page.locator("#btn-lock").click();
    await page.locator(".wge-inset").focus();
    await page.keyboard.press("Enter");
    check(I, `${view}: Enter does the same`, (await page.locator("#btn-lock").getAttribute("aria-pressed")) === "true");
    await ctx.close();
  });
}

/* ═════════════ 4. Layout ═════════════ */
const L = "layout";
/** What the inset overlaps among the corner buttons, the legend and the ruler panel. */
const overlaps = (page) =>
  page.evaluate(() => {
    const el = document.querySelector(".wge-inset");
    if (!el || el.hidden) return [];
    const a = el.getBoundingClientRect();
    const hit = (b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    const out = [];
    for (const [name, sel] of [["buttons", "#ui"], ["legend", ".rstack > *"], ["ruler", ".rl"]])
      for (const e of document.querySelectorAll(sel)) {
        const r = e.getBoundingClientRect();
        if (!e.hidden && r.width > 0 && r.height > 0 && getComputedStyle(e).display !== "none" && hit(r)) out.push(name);
      }
    return out;
  });
const SIZES = [
  { w: 300, h: 200, hidden: true },
  { w: 319, h: 500, hidden: true },
  { w: 360, h: 240 },
  { w: 480, h: 320 },
  { w: 900, h: 520 },
  { w: 1440, h: 900 },
  { w: 375, h: 667, touch: true },
  { w: 667, h: 375, touch: true },
];
for (const s of SIZES) {
  await step(L, `${s.w}×${s.h}${s.touch ? " touch" : ""}`, async () => {
    const touch = s.touch ? { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {};
    for (const view of ["flat", "globe"]) {
      const { ctx, page } = await open({ viewport: { width: s.w, height: s.h }, ...touch }, `region=provinces&view=${view}`);
      const tag = `${s.w}×${s.h}${s.touch ? " touch" : ""} ${view}`;
      if (s.hidden) {
        check(L, `${tag}: too small for it`, await never(page));
      } else {
        // Some of these sizes have no room for it: then this waits as long as never() does.
        await drawn(page, NONE_MS).catch(() => {});
        await page.waitForTimeout(300); // the labels and the legend settle around it
        const i = await info(page);
        if (i && !i.hidden) {
          const o = await overlaps(page);
          check(L, `${tag}: ${i.side} px, clear of the buttons and the legend`, o.length === 0 && i.side >= 48 && i.side <= 96 && (s.w >= 900 || i.side <= 80), `${i.side}px ${o.join()}`);
          check(L, `${tag}: inside the stage`, i.x >= 0 && i.y >= 0 && i.x + i.w <= s.w && i.y + i.h <= s.h);
          check(L, `${tag}: no sideways scroll`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        } else {
          // No room beside the corner buttons (a touch phone in landscape): allowed, never an overlap.
          check(L, `${tag}: only hidden where the buttons leave no room`, !!s.touch || s.h <= 240, `${s.w}×${s.h}`);
        }
        await page.screenshot({ path: path.join(OUT, `layout-${s.w}x${s.h}${s.touch ? "t" : ""}-${view}.png`) });
      }
      await ctx.close();
    }
  });
}

await step(L, "the ruler panel moves below it", async () => {
  const { ctx, page } = await open({}, "region=landmark-disc&view=flat");
  await drawn(page);
  await page.locator("#btn-ruler").click();
  await page.waitForSelector(".rl:not([hidden])");
  const i = await info(page);
  const rl = await page.locator(".rl").boundingBox();
  check(L, "the open ruler panel starts below the inset", rl.y >= i.y + i.h, `${rl.y} vs ${i.y + i.h}`);
  check(L, "…and nothing overlaps", (await overlaps(page)).length === 0, (await overlaps(page)).join());
  await page.screenshot({ path: path.join(OUT, "ruler-open.png") });
  await page.locator("#btn-ruler").click();
  await page.waitForTimeout(200);
  check(L, "closed again: the panel is gone, the inset stays", (await page.locator(".rl").isHidden()) && (await shown(page)) && (await overlaps(page)).length === 0, (await overlaps(page)).join());
  await ctx.close();
});

await step(L, "map labels keep clear of it", async () => {
  // A label placed under the inset slides away (the legend's rule), or fades when there is no room. Unlock and drag the
  // map so the region's label would sit right under the inset, then look.
  const { ctx, page } = await open({}, "region=landmark-disc&view=flat&label=1");
  await drawn(page);
  await page.waitForTimeout(500);
  const labels = () =>
    page.evaluate(() => {
      const a = document.querySelector(".wge-inset").getBoundingClientRect();
      return {
        inset: { x: a.left + a.width / 2, y: a.top + a.height / 2 },
        list: [...document.querySelectorAll(".rlabel:not([hidden])")].map((l) => {
          const b = l.getBoundingClientRect();
          return { x: b.left + b.width / 2, y: b.top + b.height / 2, faded: getComputedStyle(l).opacity === "0", under: a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom };
        }),
      };
    });
  const before = await labels();
  const lab = before.list.find((l) => !l.faded);
  check(L, "the region has a label to move", !!lab, `${before.list.length} labels`);
  if (!lab) return void (await ctx.close());
  await page.locator("#btn-lock").click();
  // The drag is the same length wherever it starts: centre it on the stage, off the inset and the buttons.
  const dx = before.inset.x - lab.x;
  const dy = before.inset.y - lab.y;
  await page.mouse.move(450 - dx / 2, 260 - dy / 2);
  await page.mouse.down();
  await page.mouse.move(450 + dx / 2, 260 + dy / 2, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const after = await labels();
  await page.screenshot({ path: path.join(OUT, "label-under-inset.png") });
  const near = after.list.filter((l) => l.faded || Math.hypot(l.x - after.inset.x, l.y - after.inset.y) < 220);
  check(L, "the drag took the label up to the inset", near.length > 0, after.list.map((l) => `${Math.round(l.x)},${Math.round(l.y)}${l.faded ? " faded" : ""}`).join(" "));
  const hit = after.list.filter((l) => !l.faded && l.under);
  check(L, "no label under the inset", hit.length === 0, `${hit.length}`);
  await ctx.close();
});

/* ═════════════ 5. Theme and reduced motion ═════════════ */
const T = "theme";
await step(T, "the panel follows the theme, the focus ring the accent", async () => {
  const get = async (q) => {
    const { ctx, page } = await open({}, q);
    await drawn(page);
    const i = await info(page);
    await page.locator("#btn-lock").click();
    await page.locator("#btn-lock").focus();
    await page.keyboard.press("Shift+Tab");
    const f = await info(page);
    await page.screenshot({ path: path.join(OUT, `theme-${q.match(/theme=(\w+)/)?.[1] ?? "auto"}.png`) });
    await ctx.close();
    return { bg: i.bg, outline: f.outline };
  };
  const dark = await get("region=landmark-disc&view=flat&theme=dark");
  const light = await get("region=landmark-disc&view=flat&theme=light");
  check(T, "dark theme: a dark panel", lum(dark.bg) < 60, dark.bg);
  check(T, "light theme: a light panel", lum(light.bg) > 150, light.bg);
  const red = await get("region=landmark-disc&view=flat&theme=dark&accent=%23ff0000");
  const [r, g, b] = rgbOf(red.outline).map(Math.round);
  check(T, "?accent= colours the focus ring", r === 255 && g === 0 && b === 0, red.outline);
});

await step(T, "reduced motion: the way back is instant", async () => {
  for (const view of ["flat", "globe"]) {
    const { ctx, page } = await open({ reducedMotion: "reduce" }, `region=landmark-disc&view=${view}`);
    await drawn(page);
    await page.locator("#btn-lock").click();
    await page.mouse.move(450, 300);
    await page.mouse.down();
    await page.mouse.move(250, 200, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(250);
    const moved = (await info(page)).paints;
    await page.locator(".wge-inset").click();
    await page.waitForTimeout(120);
    const back = await info(page);
    check(T, `${view}: locked again and redrawn within a moment`, back.role === "img" && back.paints > moved, `${moved} → ${back.paints}`);
    check(T, `${view}: nothing in the inset animates`, await page.evaluate(() => getComputedStyle(document.querySelector(".wge-inset")).transitionDuration === "0s"));
    await ctx.close();
  }
});

await end();
