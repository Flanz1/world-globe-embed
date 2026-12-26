// e2e-suite: roots=ADMIN weight=4
/**
 * Browser checks for opening and leaving the admin page when things go wrong, in headless Chromium.
 *
 *   npm run e2e -- admin-load
 *
 * A second visit downloads only the maps that changed (kept in IndexedDB, forgotten on sign-out), and works the same
 * without that store; a map that didn't download offers Try again, not Delete, and isn't a Health problem; a load that
 * fails keeps the person signed in and offers Try again, while an ended session does lead to the sign-in screen;
 * leaving asks first during a save and with unsaved changes on the Users tab; and an upload survives a dropped part.
 *
 * Runs against the mock GitHub and the real admin API handler. Screenshots and report.json go to .e2e/admin-load/.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { makeFixture } from "./lib/fixture.mjs";
import { MockGitHub } from "./lib/mock-github.mjs";
import { ADMIN_API, useAdminApi } from "./admin-api.mjs";
import { ADMIN, apiPages, editJson, openSuite, poller } from "./lib/harness.mjs";
import { pickRegion } from "./lib/regions-ui.mjs";

const sharp = createRequire(import.meta.url)("sharp");
const { OUT, check, step, boot, end } = await openSuite("admin-load", { grouped: true });
const dir = await makeFixture({ quiet: true });
editJson(dir, "content/access.json", (access) => access.users.push({ id: 5002, login: "carto-ann", permissions: ["regions"] }));
const { browser } = await boot(dir, { gl: false });
const mock = new MockGitHub({ root: dir, branches: ["main"] });
const open = apiPages({ browser, mock, useAdminApi, adminUrl: ADMIN });
const waitFor = poller(15000);

const REGION = "landmark-disc";
const regionPath = `content/regions/${REGION}.json`;
const status = (page) => page.textContent("#status");
const isReady = async (page) => /Ready/.test((await status(page)) ?? "");
const openAdmin = async (page, hash = "#regions") => {
  await page.goto(`${ADMIN}${hash}`);
  await waitFor(page, () => isReady(page));
};
const rows = (page) => page.locator("#r-tree .rrow[data-region]").evaluateAll((els) => els.map((e) => `${e.dataset.region}: ${e.textContent}`).sort());
const banner = async (page) => ((await page.isVisible("#error-banner")) ? await page.textContent("#error-banner-text") : "");
const tryAgain = (page) => page.click('#error-banner [data-action="error-action"]');
const blobReads = (api) => api.requests.filter((r) => r.method === "GET" && /\/git\/blobs\//.test(r.url)).length;
const keptFiles = (page) =>
  page.evaluate(async () => {
    const at = (await indexedDB.databases()).find((d) => d.name?.startsWith("wge-admin-files:"));
    if (!at) return 0;
    const db = await new Promise((ok) => (indexedDB.open(at.name).onsuccess = (e) => ok(e.target.result)));
    const n = await new Promise((ok) => (db.transaction("blobs").objectStore("blobs").count().onsuccess = (e) => ok(e.target.result)));
    db.close();
    return n;
  });
/** Answers what `match` matches with a 502 while `on`, as a gateway that can't reach the admin API does. */
async function breakable(ctx, match) {
  const state = { on: true, hits: 0 };
  await ctx.route(match, (route) => {
    if (!state.on || route.request().method() !== "GET") return route.fallback();
    state.hits++;
    return route.fulfill({ status: 502, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: JSON.stringify({ message: "Bad gateway" }) });
  });
  return state;
}

/* ═════════════ 1. The second visit ═════════════ */
const V = "second visit";
await step(V, "only what changed is downloaded", async () => {
  const { ctx, page, api, errors } = await open("Flanz1");
  await openAdmin(page);
  const first = blobReads(api);
  const before = await rows(page);
  check(V, "the first visit downloads the maps", first > 3 && before.length > 3, `${first} files, ${before.length} rows`);
  await waitFor(page, async () => (await keptFiles(page)) >= first);
  await page.reload();
  await waitFor(page, () => isReady(page));
  check(V, "a second one downloads none and shows the same", blobReads(api) === first && (await rows(page)).join() === before.join(), `${blobReads(api) - first} files`);
  const f = JSON.parse(mock.read("main", regionPath));
  f.properties.name = "Renamed elsewhere";
  mock.externalWrite("main", regionPath, `${JSON.stringify(f, null, 2)}\n`);
  await page.reload();
  await waitFor(page, () => isReady(page));
  check(V, "…and after someone changed a map, only that one", blobReads(api) === first + 1 && (await rows(page)).some((r) => r.includes("Renamed elsewhere")), `${blobReads(api) - first} files`);
  await page.click("#account");
  await page.click("#forget-menu");
  await page.waitForSelector("#signin", { state: "visible", timeout: 15000 });
  await waitFor(page, async () => (await keptFiles(page)) === 0);
  check(V, "signing out forgets them", (await keptFiles(page)) === 0 && !(await banner(page)));
  check(V, "no page errors", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
});

await step(V, "a browser that blocks storage", async () => {
  const { ctx, page, errors } = await open("Flanz1");
  await ctx.addInitScript(() => {
    IDBFactory.prototype.open = () => {
      throw new DOMException("The operation is insecure.", "SecurityError");
    };
  });
  await openAdmin(page);
  check(V, "without IndexedDB the maps load as ever, without a word", (await rows(page)).length > 3 && !(await banner(page)) && !errors.length, (await banner(page)) || errors.join(" | "));
  await ctx.close();
});

/* ═════════════ 2. One map that didn't download ═════════════ */
const D = "failed download";
await step(D, "one map's file fails", async () => {
  const { ctx, page, errors } = await open("Flanz1");
  const sha = mock.filesAt("main").get(regionPath);
  const down = await breakable(ctx, new RegExp(`/git/blobs/${sha}$`));
  await page.goto(`${ADMIN}#regions`);
  await waitFor(page, async () => !!(await banner(page)));
  check(D, "it was asked for three times", down.hits === 3, String(down.hits));
  check(D, "the page says so at the top and the rest is there", /1 map couldn't be downloaded/.test(await banner(page)) && (await rows(page)).length > 3, await banner(page));
  check(D, "and under Checks, not that it is ready", /1 map couldn't be downloaded/.test((await page.textContent("#status")) ?? ""), (await page.textContent("#status")) ?? "");
  await pickRegion(page, REGION);
  const card = page.locator(`#r-inspector .rcard[data-region="${REGION}"]`);
  check(D, "its card offers Try again and no Delete", (await card.locator("button").allTextContents()).join() === "Try again" && /Didn't load/.test(await card.textContent()), (await card.textContent()) ?? "");
  await page.screenshot({ path: path.join(OUT, "didnt-load.png") });
  await page.click("#tab-btn-health");
  check(D, "Health says it wasn't checked, and counts no unreadable file", (await page.locator("#tab-health [data-unread]").count()) === 1 && (await page.locator('#tab-health [data-check="unreadable"]').count()) === 0);
  down.on = false;
  // From the Health tab: the message at the top has to go as well, though nobody pressed its button.
  await page.click('#tab-health [data-unread] [data-action="reload"]');
  await waitFor(page, async () => !(await rows(page)).some((r) => /didn't load/.test(r)));
  check(D, "Try again brings it in and the message goes", !(await rows(page)).some((r) => /didn't load/.test(r)) && !(await banner(page)), await banner(page));
  check(D, "no page errors", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
});

await step(D, "a file that really is broken", async () => {
  mock.externalWrite("main", "content/regions/odd-one.json", "{ not json");
  const { ctx, page } = await open("Flanz1");
  await openAdmin(page);
  await pickRegion(page, "odd-one");
  const card = page.locator('#r-inspector .rcard[data-region="odd-one"]');
  check(D, "still offers Delete", (await card.locator("button").allTextContents()).join() === "Delete" && /Can't be read/.test(await card.textContent()));
  await ctx.close();
});

/* ═════════════ 3. A load that fails ═════════════ */
const L = "failed load";
await step(L, "the base maps can't be listed", async () => {
  const { ctx, page, errors } = await open("Flanz1");
  const down = await breakable(ctx, /\/contents\/content\/maps\?/);
  await page.goto(`${ADMIN}#regions`);
  await waitFor(page, async () => !!(await banner(page)));
  check(L, "the person stays signed in, with the reason and no half-loaded list", !(await page.isVisible("#signin")) && !(await page.isVisible("#main")) && (await page.isVisible("#account")) && (await page.evaluate(() => !!sessionStorage.getItem("wge-admin-session"))) && /Couldn't load the maps: Bad gateway/.test(await banner(page)), await banner(page));
  check(L, "the header says it isn't loaded", /Not loaded/.test((await page.textContent("#strip-short")) ?? ""), (await page.textContent("#strip-short")) ?? "");
  await page.screenshot({ path: path.join(OUT, "load-failed.png") });
  down.on = false;
  await tryAgain(page);
  await waitFor(page, () => isReady(page));
  await page.click("#tab-btn-maps");
  check(L, "Try again loads everything", (await isReady(page)) && !(await banner(page)) && (await page.locator("#slots > *").count()) > 0 && /saved/i.test((await page.textContent("#strip-short")) ?? ""), (await page.textContent("#strip-short")) ?? "");
  check(L, "no page errors", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
});

await step(L, "the admin API can't say who is signed in", async () => {
  const { ctx, page, errors } = await open("Flanz1");
  const down = await breakable(ctx, `${ADMIN_API}/session`);
  await page.goto(`${ADMIN}#regions`);
  await waitFor(page, async () => !!(await banner(page)));
  const kept = () => page.evaluate(() => !!sessionStorage.getItem("wge-admin-session"));
  check(L, "no sign-in screen: the session is kept, and Sign out is at hand", !(await page.isVisible("#signin")) && (await kept()) && (await page.isVisible("#account")) && /You're still signed in/.test(await banner(page)), await banner(page));
  down.on = false;
  await tryAgain(page);
  await waitFor(page, () => isReady(page));
  check(L, "Try again opens the page", (await isReady(page)) && (await rows(page)).length > 3 && !(await banner(page)));
  check(L, "no page errors", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
});

await step(L, "the session ended", async () => {
  const { ctx, page } = await open("Flanz1");
  await openAdmin(page);
  await waitFor(page, async () => (await keptFiles(page)) > 0);
  await page.evaluate(() => sessionStorage.setItem("wge-admin-session", "not.valid"));
  await page.reload();
  await page.waitForSelector("#signin", { state: "visible", timeout: 15000 });
  await waitFor(page, async () => (await keptFiles(page)) === 0);
  check(L, "leads to the sign-in screen with the reason, and forgets the session and the files", /signed out/.test((await page.textContent("#signin-error")) ?? "") && !(await page.evaluate(() => sessionStorage.getItem("wge-admin-session"))) && (await keptFiles(page)) === 0);
  await ctx.close();
});

/* ═════════════ 4. Leaving ═════════════ */
const G = "leaving";
/** Tries to leave (a reload); resolves with the kinds of dialog that asked, and stays. */
async function leave(page) {
  const asked = [];
  const on = (d) => (asked.push(d.type()), d.dismiss());
  page.on("dialog", on);
  await page.evaluate(() => void setTimeout(() => location.reload(), 0));
  await page.waitForTimeout(700);
  page.off("dialog", on);
  return asked.join();
}

await step(G, "with unsaved changes on the Users tab", async () => {
  const { ctx, page, errors } = await open("Flanz1");
  await openAdmin(page, "#users");
  const role = page.locator('#users select[aria-label="Access for carto-ann"]');
  await role.waitFor({ timeout: 15000 });
  const other = await role.locator("option:not([disabled]):not(:checked)").first().getAttribute("value");
  await role.selectOption(other);
  check(G, "a reload asks first", (await leave(page)) === "beforeunload" && (await role.inputValue()) === other);
  await page.click("#account");
  await page.click("#forget-menu");
  await page.waitForSelector("dialog[open]", { timeout: 5000 });
  await page.locator("dialog[open] button", { hasText: "Stay" }).click();
  check(G, "signing out asks too, and Stay keeps the page and the session", (await page.isVisible("#users-save")) && (await page.evaluate(() => !!sessionStorage.getItem("wge-admin-session"))) && (await role.inputValue()) === other);
  await page.click("#users-reset");
  check(G, "with the changes undone nothing asks", (await leave(page)) === "");
  check(G, "no page errors", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
});

await step(G, "while a save is under way", async () => {
  const { ctx, page, errors } = await open("Flanz1");
  await openAdmin(page, "#maps");
  let release;
  const held = new Promise((r) => (release = r));
  await ctx.route(/\/git\/refs\/heads\//, async (route) => {
    if (route.request().method() === "PATCH") await held;
    return route.fallback();
  });
  const n = mock.log.length;
  await page.click("#new-slot-btn");
  await page.fill("#new-slot input[name=slug]", "side-slot");
  await page.locator("#new-slot select[name=map]").selectOption({ index: 0 });
  await page.click("#new-slot button[type=submit]");
  await waitFor(page, async () => /Adding slot/.test((await status(page)) ?? ""));
  check(G, "a reload asks first", (await leave(page)) === "beforeunload");
  release();
  await waitFor(page, async () => mock.log.length > n && (await page.locator('button[aria-busy="true"]').count()) === 0);
  check(G, "the save lands, and then nothing asks", mock.log.length === n + 1 && (await leave(page)) === "");
  check(G, "no page errors", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
});

/* ═════════════ 5. An upload with a hiccup ═════════════ */
const U = "upload";
await step(U, "a part that fails once goes up again", async () => {
  const { ctx, page, errors } = await open("Flanz1");
  let refused = 0;
  await ctx.route(/\/git\/blobs$/, (route) => {
    if (refused || route.request().method() !== "POST") return route.fallback();
    refused++;
    return route.fulfill({ status: 502, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: JSON.stringify({ message: "Bad gateway" }) });
  });
  await openAdmin(page, "#maps");
  const n = mock.log.length;
  await page.click("#upload-btn");
  await page.setInputFiles("#upload input[type=file]", { name: "island.png", mimeType: "image/png", buffer: await sharp({ create: { width: 1024, height: 512, channels: 3, background: "#4477aa" } }).png().toBuffer() });
  await page.click('#upload button[type="submit"]');
  await waitFor(page, async () => /^Uploaded /.test((await page.textContent("#upload-info")) ?? "") || (await banner(page)));
  check(U, "the image is saved without anyone pressing Upload again", refused === 1 && mock.log.length === n + 1 && [...mock.filesAt("main").keys()].some((p) => p.startsWith("content/incoming/island.")) && !(await banner(page)), (await banner(page)) || (await page.textContent("#upload-info")));
  check(U, "no page errors", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
});

await end();
