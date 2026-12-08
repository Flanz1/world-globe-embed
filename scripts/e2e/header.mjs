// e2e-suite: roots=ADMIN,src/admin/account-menu.ts weight=1
/**
 * Browser checks for the admin header on phones and desktop, in headless Chromium.
 *
 *   npm run e2e -- header
 *
 * Phone (375 px): the header is one row of logo, save chip (its icon only), colour controls and an Account button, with
 * the tabs in a bottom bar; the repository/user text and Sign out sit in the account menu (keyboard operable: Escape
 * closes it and focus returns to the button). Desktop: the save chip shows its words and the test-branch tag; the
 * sections are a rail in the order Maps, Base maps, Health, Users. Addresses: no hash opens Maps, sub-addresses keep
 * their tab, #pins is Maps, and Back returns to the tab before.
 *
 * Runs against the mock GitHub and admin API (no live data). Screenshots and report.json go to .e2e/header/.
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { makeFixture } from "./lib/fixture.mjs";
import { MockGitHub } from "./lib/mock-github.mjs";
import { port } from "./lib/ports.mjs";
import { useAdminApi } from "./admin-api.mjs";
import { adminPages, launchBrowser, recorder, serveDir } from "./lib/harness.mjs";

const OUT = path.resolve(".e2e/header");
const BRANCH = "test/header";
const SITE = `http://localhost:${port(4173)}`;
await mkdir(OUT, { recursive: true });

const { check, finish } = recorder();

const dir = await makeFixture({ quiet: true });
execFileSync("npm", ["run", "build"], { shell: process.platform === "win32", cwd: dir, env: { ...process.env, VITE_CONTENT_BRANCH: BRANCH }, stdio: "pipe" });
const DIST = path.join(dir, "dist");

const site = serveDir(DIST, port(4173));

const browser = await launchBrowser();
const mock = new MockGitHub({ root: dir, branches: ["main", BRANCH] });
const openAdmin = adminPages({ browser, mock, useAdminApi, site: SITE, branch: BRANCH });
const adminPage = (as, width = 1440) => openAdmin(as, { viewport: { width, height: width < 600 ? 812 : 900 }, tab: "maps", wait: "#slots .slot" });

try {
  const phone = await adminPage("Flanz1", 375);
  const p = phone.page;
  const vis = (sel) => p.locator(sel).isVisible();
  check("phone: the Account button shows the initial; the repo text and Sign out wait in its menu", (await vis("#account")) && (await p.textContent("#account"))?.trim() === "F" && !(await vis("#who")) && !(await vis("#forget-menu")));
  check("phone: the colour controls stay in the header", (await vis("#theme-ctl .theme-mode")) && (await vis("#theme-ctl .theme-swatch")));
  const head = await p.locator("header").boundingBox();
  check("phone: the header is one row, under 72 px", !!head && head.height < 72, `header ${Math.round(head?.height ?? 0)} px`);
  const chip = await p.evaluate(() => {
    const s = document.querySelector("#strip");
    const r = s.getBoundingClientRect();
    const h = document.querySelector("header").getBoundingClientRect();
    const words = document.querySelector("#strip-short");
    return { inHeader: !!s.closest("header") && r.top >= h.top && r.bottom <= h.bottom, w: Math.round(r.width), h: Math.round(r.height), wordsShown: !!words.offsetParent, said: s.textContent.replace(/\s+/g, " ").trim(), title: s.title };
  });
  check("phone: the save chip sits in the header as its icon only (40 px), no strip under it", chip.inHeader && chip.w <= 41 && chip.h <= 41 && !chip.wordsShown && (await p.locator(".strip-bar").evaluate((b) => b.parentElement.tagName)) === "HEADER", JSON.stringify(chip));
  check("phone: the chip still names the state and the test branch for screen readers, and in its tooltip", /saved|Saved|Loading/.test(chip.said) && chip.said.includes(`Branch ${BRANCH}`) && chip.title.length > 0, JSON.stringify(chip));
  const nav = await p.evaluate(() => {
    const n = document.querySelector("#tabs");
    const r = n.getBoundingClientRect();
    return { bottom: Math.round(r.bottom), vh: innerHeight, h: Math.round(r.height), items: [...n.querySelectorAll("button")].filter((b) => b.offsetParent).length, fixed: getComputedStyle(n).position };
  });
  check("phone: the sections are a bottom bar, at least 56 px tall", nav.fixed === "fixed" && Math.abs(nav.bottom - nav.vh) <= 1 && nav.h >= 56 && nav.items >= 4, JSON.stringify(nav));
  await p.click("#strip");
  await p.waitForSelector("#strip-pop:popover-open", { timeout: 3000 });
  const sheet = await p.evaluate(() => {
    const r = document.querySelector("#strip-pop").getBoundingClientRect();
    return { bottom: Math.round(r.bottom), vh: innerHeight, w: Math.round(r.width), vw: document.documentElement.clientWidth };
  });
  check("phone: the strip's popup is a bottom sheet", Math.abs(sheet.bottom - sheet.vh) <= 1 && sheet.w >= sheet.vw - 1, JSON.stringify(sheet));
  check("phone: the popup opens on Activity, and the strip says it is expanded", (await p.getAttribute("#pop-btn-activity", "aria-pressed")) === "true" && (await p.getAttribute("#strip", "aria-expanded")) === "true");
  await p.keyboard.press("Escape");
  await p.waitForFunction(() => !document.querySelector("#strip-pop")?.matches(":popover-open"));
  check("phone: Escape closes the popup and focus returns to the strip", (await p.evaluate(() => document.activeElement?.id)) === "strip");
  await p.click("#account");
  await p.waitForSelector("#account-menu:popover-open", { timeout: 3000 });
  check("phone: the menu shows who is signed in", /signed in as Flanz1/.test((await p.textContent("#who")) ?? ""), await p.textContent("#who"));
  await p.waitForFunction(() => document.activeElement?.id === "forget-menu", null, { timeout: 3000 }).catch(() => {}); // focus moves after the popover opens; busy CI lags a frame
  check("phone: focus goes to Sign out and the button says it is expanded", (await p.evaluate(() => document.activeElement?.id)) === "forget-menu" && (await p.getAttribute("#account", "aria-expanded")) === "true");
  await p.screenshot({ path: path.join(OUT, "phone-menu.png") });
  await p.keyboard.press("Escape");
  await p.waitForFunction(() => !document.querySelector("#account-menu")?.matches(":popover-open"));
  check("phone: Escape closes the menu and focus returns to the button", (await p.evaluate(() => document.activeElement?.id)) === "account");
  await p.click("#account");
  await p.waitForSelector("#account-menu:popover-open");
  await p.evaluate(() => ((window).__before = 1));
  await p.click("#forget-menu");
  const reloaded = await p.waitForFunction(() => !(window).__before, null, { timeout: 10000 }).then(() => true, () => false);
  await p.waitForSelector("#signin", { state: "visible", timeout: 10000 }).catch(() => {});
  const out = { signin: await p.isVisible("#signin"), main: await p.isVisible("#main"), kept: await p.evaluate(() => !!(sessionStorage.getItem("wge-admin-session") || localStorage.getItem("wge-admin-session"))) };
  check("phone: Sign out in the menu signs out (the page reloads to the sign-in screen, no session kept)", reloaded && out.signin && !out.main && !out.kept, JSON.stringify({ reloaded, ...out }));
  check("no errors on the phone page", phone.errors.length === 0, phone.errors.join(" | "));
  await phone.ctx.close();

  const tiny = await adminPage("Flanz1", 320);
  const t = await tiny.page.evaluate(() => ({ page: document.documentElement.scrollWidth, w: document.documentElement.clientWidth, navFits: document.querySelector("#tabs").scrollWidth <= document.querySelector("#tabs").clientWidth, wide: [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 1 && e.offsetParent).slice(0, 6).map((e) => `${e.tagName}.${e.className}#${e.id}[${e.getAttribute("name") ?? e.type ?? ""}] ${Math.round(e.getBoundingClientRect().right)} w=${Math.round(e.getBoundingClientRect().width)}`) }));
  check("320 px: the page doesn't scroll sideways", t.page <= t.w, JSON.stringify(t));
  check("320 px: every section fits in the bottom bar", t.navFits, JSON.stringify(t));
  await tiny.page.screenshot({ path: path.join(OUT, "phone-320.png") });
  await tiny.ctx.close();

  const desk = await adminPage("Flanz1", 1440);
  const d = desk.page;
  check("desktop: the Account button is in the header; the repo text waits in its menu", (await d.locator("#account").isVisible()) && !(await d.locator("#who").isVisible()));
  check("desktop: the test branch is a tag in the save chip", /test\/header/.test((await d.textContent("#branch")) ?? "") && (await d.locator("#strip #branch").isVisible()));
  const dchip = await d.evaluate(() => {
    const r = document.querySelector("#strip").getBoundingClientRect();
    const h = document.querySelector("header").getBoundingClientRect();
    return { inHeader: r.top >= h.top && r.bottom <= h.bottom, words: document.querySelector("#strip-short").offsetParent !== null, text: document.querySelector("#strip-short").textContent, h: Math.round(r.height) };
  });
  check("desktop: the save chip is in the header and shows its words; the page starts right under the header", dchip.inHeader && dchip.words && dchip.text.length > 0 && dchip.h <= 33 && (await d.locator("header + .shell").count()) === 1, JSON.stringify(dchip));
  const order = await d.evaluate(() => [...document.querySelectorAll("#tabs [role=tab] .nav-lbl")].map((b) => b.textContent.trim()));
  check("desktop: the rail lists Maps, Base maps, Health, Users", order.join(",") === "Maps,Base maps,Health,Users", order.join(","));
  const rail = await d.evaluate(() => {
    const n = document.querySelector("#tabs").getBoundingClientRect();
    const m = document.querySelector("#main").getBoundingClientRect();
    return { left: Math.round(n.left), right: Math.round(n.right), h: Math.round(n.height), w: Math.round(n.width), main: Math.round(m.left) };
  });
  check("desktop: the sections are a rail on the left, beside the content", rail.left === 0 && rail.h > rail.w && rail.main >= rail.right, JSON.stringify(rail));
  check("desktop: no sidebars any more", (await d.locator("aside:not(#r-inspector)").count()) === 0 && (await d.locator("#activity-card, #status-card").count()) === 0);
  await d.click("#strip");
  await d.waitForSelector("#strip-pop:popover-open", { timeout: 3000 });
  await d.click("#pop-btn-deploys");
  check("desktop: the popup switches to Deploys", (await d.locator("#pop-deploys").isVisible()) && !(await d.locator("#pop-activity").isVisible()));
  await d.screenshot({ path: path.join(OUT, "desktop-popup.png") });
  await d.click("#strip");
  await d.waitForFunction(() => !document.querySelector("#strip-pop")?.matches(":popover-open"));
  check("desktop: a second click on the strip closes the popup", (await d.getAttribute("#strip", "aria-expanded")) === "false");
  await d.screenshot({ path: path.join(OUT, "desktop.png") });
  // Addresses: no hash opens Maps; sub-addresses keep their tab; #pins is Maps; tab clicks add history, so Back returns.
  const base = d.url().replace(/#.*$/, "");
  const tabShown = () => d.evaluate(() => [...document.querySelectorAll("#main .tabpanel")].filter((t) => !t.hidden).map((t) => t.id).join(","));
  const go = async (hash) => {
    await d.goto(base + hash);
    await d.waitForSelector("#tabs:not([hidden])", { timeout: 15000 });
    await d.waitForFunction(() => [...document.querySelectorAll("#main .tabpanel")].filter((t) => !t.hidden).length === 1);
    return tabShown();
  };
  check("no hash opens the Maps tab", (await go("")) === "tab-regions" && (await d.getAttribute("#tab-btn-regions", "aria-selected")) === "true");
  check("#regions/<id> and #regions/<id>/edit show the Maps tab", (await go("#regions/provinces")) === "tab-regions" && (await go("#regions/provinces/edit")) === "tab-regions");
  check("#maps/slot/<slug> shows the Base maps tab with that slot's settings", (await go("#maps/slot/inara")) === "tab-maps" && (await d.waitForSelector("#slot-page:not([hidden]) .sp-body:not([hidden])", { timeout: 15000 }).then(() => true, () => false)) && /^Slot settings: /.test(await d.innerText("#pv-title")));
  check("#pins (where the Pins tab was) shows the Maps tab", (await go("#pins")) === "tab-regions");
  await go("#regions");
  await d.click("#tab-btn-health");
  await d.waitForFunction(() => !document.querySelector("#tab-health").hidden);
  check("a tab click puts the tab in the address", d.url().endsWith("#health"), d.url());
  await d.goBack();
  await d.waitForFunction(() => !document.querySelector("#tab-regions").hidden, null, { timeout: 5000 }).catch(() => {});
  check("Back returns to the tab before", (await tabShown()) === "tab-regions" && d.url().endsWith("#regions"), `${await tabShown()} ${d.url()}`);
  await d.focus("#tab-btn-regions");
  await d.keyboard.press("ArrowDown");
  await d.waitForFunction(() => !document.querySelector("#tab-maps").hidden, null, { timeout: 5000 }).catch(() => {});
  check("arrow keys move along the rail in its order (Maps → Base maps)", (await tabShown()) === "tab-maps" && (await d.evaluate(() => document.activeElement?.id)) === "tab-btn-maps");

  // Maps tab: + Slot… and Upload base map… are dialogs; focus goes into them and back to the button on Esc.
  await d.goto(d.url().replace(/#.*$/, "") + "#maps");
  await d.waitForSelector("#new-slot-btn", { state: "visible", timeout: 10000 });
  await d.click("#new-slot-btn");
  check("+ Slot… opens the new-slot dialog with focus in Slot name", (await d.isVisible("dialog[open] #new-slot")) && (await d.evaluate(() => document.activeElement?.getAttribute("name"))) === "slug");
  await d.keyboard.press("Escape");
  check("…Esc closes it and focus goes back to + Slot…", !(await d.isVisible("dialog[open] #new-slot")) && (await d.evaluate(() => document.activeElement?.id)) === "new-slot-btn");
  await d.click("#upload-btn");
  check("Upload base map… opens the upload dialog", await d.isVisible("dialog[open] #upload input[type=file]"));
  await d.click("dialog[open] .pv-head button");
  check("…Close closes it and focus goes back to the button", (await d.locator("dialog[open]").count()) === 0 && (await d.evaluate(() => document.activeElement?.id)) === "upload-btn");
  check("no errors on the desktop page", desk.errors.length === 0, desk.errors.join(" | "));
  await desk.ctx.close();
} catch (e) {
  check("ran to the end", false, `threw: ${(e && e.message) || e}`.slice(0, 400));
}

await browser.close();
site.close();
await finish(OUT);
