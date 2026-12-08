// e2e-suite: roots=EDITOR,WORKER weight=1
/**
 * Browser checks for reviewer comments: a contributor drops a comment on someone else's region from the editor,
 * the region's owner sees a "1 comment" link on the card, opens the editor on it, and resolves it; the tool and the
 * popover at phone, tablet and desktop widths; and that the Comment and Pin tools exclude each other.
 *
 *   npm run e2e -- comments
 *
 * Runs the real admin API (worker/) in this process in front of the in-memory GitHub. Screenshots and report.json
 * go to .e2e/comments/.
 */
import { mkdir } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { makeFixture } from "./lib/fixture.mjs";
import { MockGitHub } from "./lib/mock-github.mjs";
import { ADMIN_API, useAdminApi } from "./admin-api.mjs";
import { port } from "./lib/ports.mjs";
import { pickRegion } from "./lib/regions-ui.mjs";
import { apiPages, launchBrowser, recorder, serveDir } from "./lib/harness.mjs";

const OUT = path.resolve(".e2e/comments");
const PORT = port(4173);
const ADMIN = `http://localhost:${PORT}/admin/`;
await mkdir(OUT, { recursive: true });

const { results, check, step, finish } = recorder({ grouped: true });

const dir = await makeFixture({ quiet: true });
const ANN = { id: 5002, login: "carto-ann" };
writeFileSync(
  path.join(dir, "content/access.json"),
  JSON.stringify(
    {
      $schema: "../schema/access.schema.json",
      users: [
        { id: 45669787, login: "Flanz1", permissions: ["maps", "regions", "editOthers", "deleteOthers", "users"] },
        { ...ANN, permissions: ["regions"] },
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

const openApi = apiPages({ browser, mock, useAdminApi, adminUrl: ADMIN });
const open = (as, viewport) => openApi(as, { viewport });
const waitFor = async (page, fn, ms = 15000) => {
  const t0 = Date.now();
  while (!(await fn()) && Date.now() - t0 < ms) await page.waitForTimeout(100);
};
/** Polls an attribute until it has the wanted value (state is set a beat late on a busy runner); false if it never does. */
const attrIs = async (page, loc, name, want, ms = 10000) => {
  let got;
  await waitFor(page, async () => ((got = await loc.getAttribute(name, { timeout: 2000 }).catch(() => null)) === want), ms);
  return got === want;
};
const REGION = "provinces";
const card = (id) => `.rcard[data-region="${id}"]`;
const apiCalls = [];
/** "who METHOD /path?query" for a comment API request (the query too: a per-map read is /comments?region=…). */
const call = (who, r) => {
  const u = new URL(r.url());
  return `${who} ${r.method()} ${u.pathname}${u.search}`;
};

/** A comment made by Ann on the owner's region, from the suggestion editor. */
const G = "comments";
await step(G, "a contributor comments on someone else's map", async () => {
  const ann = await open("carto-ann");
  ann.page.on("request", (r) => /\/comments/.test(r.url()) && apiCalls.push(call("ann", r)));
  await ann.page.goto(ADMIN);
  await pickRegion(ann.page, REGION);
  check(G, "no comment link on a card without comments", (await ann.page.locator(`${card(REGION)} [data-action="comments"]`).count()) === 0);
  await ann.page.waitForLoadState("networkidle"); // the cards are drawn again once the comment list has arrived
  await ann.page.click(`${card(REGION)} [data-action="suggest-changes"]`);
  await ann.page.waitForSelector("dialog.editor", { timeout: 15000 });
  const tool = ann.page.locator('dialog.editor [data-act="comment-tool"]');
  check(G, "the toolbar has a Comments button (no count yet)", ((await tool.textContent()) ?? "").trim() === "Comments" && (await attrIs(ann.page, tool, "aria-label", "Comments")));
  await tool.click();
  check(G, "pressing it turns the tool on", await attrIs(ann.page, tool, "aria-pressed", "true"));
  // Pin and Comment exclude each other.
  await ann.page.click('dialog.editor [data-act="pin-tool"]');
  const pinBtn = ann.page.locator('dialog.editor [data-act="pin-tool"]');
  check(G, "the Pin tool switches the Comment tool off, and back", (await attrIs(ann.page, tool, "aria-pressed", "false")) && (await attrIs(ann.page, pinBtn, "aria-pressed", "true")));
  await tool.click();
  check(G, "…and the other way round", (await attrIs(ann.page, pinBtn, "aria-pressed", "false")) && (await attrIs(ann.page, tool, "aria-pressed", "true")));
  const cv = await ann.page.locator("dialog.editor canvas.ed-canvas").boundingBox();
  await ann.page.mouse.click(cv.x + cv.width * 0.4, cv.y + cv.height * 0.5);
  await ann.page.waitForSelector("dialog.editor .ed-cm-pop textarea", { timeout: 5000 });
  const post = ann.page.locator('dialog.editor [data-act="comment-post"]');
  check(G, "clicking the map opens a new comment form; Post is off until there's text", await post.isDisabled());
  await ann.page.fill("dialog.editor .ed-cm-pop textarea", "The border looks off here");
  await ann.page.screenshot({ path: path.join(OUT, "1440-new.png") });
  await post.click();
  await ann.page.waitForSelector('dialog.editor .ed-cm-mark[data-comment]:not([data-comment="new"])', { timeout: 10000 });
  check(G, "posting leaves a numbered marker, and the button counts it", (await ann.page.textContent('dialog.editor .ed-cm-mark[data-comment]:not([data-comment="new"])')) === "1" && (await attrIs(ann.page, tool, "aria-label", "Comments, 1 open")));
  await ann.page.waitForSelector('dialog.editor [data-act="comment-delete"]', { timeout: 10000 }); // the popover shows the posted comment a beat after the marker
  check(G, "the author can delete but not resolve their comment on another's map", (await ann.page.locator('dialog.editor [data-act="comment-delete"]').count()) === 1 && (await ann.page.locator('dialog.editor [data-act="comment-resolve"]').count()) === 0);
  await ann.page.screenshot({ path: path.join(OUT, "1440-posted.png") });
  await waitFor(ann.page, () => ann.page.evaluate(() => document.activeElement?.matches('dialog.editor [data-act="comment-close"]'))); // the popover takes focus once it shows the posted comment; keys only reach the editor while focus is inside it
  await ann.page.keyboard.press("Escape");
  await waitFor(ann.page, async () => (await ann.page.locator("dialog.editor .ed-cm-pop").isHidden()));
  await ann.page.keyboard.press("Escape");
  check(G, "Esc closes the form, then leaves the tool", await attrIs(ann.page, tool, "aria-pressed", "false"), await ann.page.evaluate(() => `pop hidden=${document.querySelector("dialog.editor .ed-cm-pop")?.hidden} focus=${document.activeElement?.tagName}.${document.activeElement?.className} dialogOpen=${!!document.querySelector("dialog.editor[open]")}`));
  check(G, "no page errors", ann.errors.length === 0, ann.errors.join(" | ") || "none");
  await ann.ctx.close();
});

await step(G, "the owner sees it on the card, opens it and resolves it", async () => {
  const owner = await open("Flanz1");
  owner.page.on("request", (r) => /\/comments/.test(r.url()) && apiCalls.push(call("owner", r)));
  await owner.page.goto(`${ADMIN}#regions`);
  await owner.page.click("#tab-btn-regions").catch(() => {});
  await pickRegion(owner.page, REGION);
  const link = owner.page.locator(`${card(REGION)} [data-action="comments"]`);
  await link.waitFor({ timeout: 10000 });
  check(G, "the map card shows '1 comment'", ((await link.textContent()) ?? "") === "1 comment");
  check(G, "other maps' cards show none", (await owner.page.locator('[data-action="comments"]').count()) === 1);
  await link.click();
  await owner.page.waitForSelector("dialog.editor", { timeout: 15000 });
  const tool = owner.page.locator('dialog.editor [data-act="comment-tool"]');
  await owner.page.waitForSelector("dialog.editor .ed-cm-mark.resolved, dialog.editor .ed-cm-mark[data-comment]", { timeout: 10000 });
  check(G, "the editor opens with the Comment tool on and the marker showing", (await attrIs(owner.page, tool, "aria-pressed", "true")) && (await attrIs(owner.page, tool, "aria-label", "Comments, 1 open")));
  await owner.page.click("dialog.editor .ed-cm-mark[data-comment]");
  await owner.page.waitForSelector('dialog.editor [data-act="comment-resolve"]');
  check(G, "the popover shows who wrote it and what", /carto-ann/.test((await owner.page.textContent("dialog.editor .ed-cm-pop")) ?? "") && /border looks off/.test((await owner.page.textContent("dialog.editor .ed-cm-pop")) ?? ""));
  await owner.page.screenshot({ path: path.join(OUT, "1440-light-owner.png") });
  await owner.page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await owner.page.screenshot({ path: path.join(OUT, "1440-dark-owner.png") });
  await owner.page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  await owner.page.click('dialog.editor [data-act="comment-resolve"]');
  check(G, "Resolve takes it off the open count and the markers", (await attrIs(owner.page, tool, "aria-label", "Comments")) && (await owner.page.locator("dialog.editor .ed-cm-mark[data-comment]:not(.resolved)").count()) === 0);
  await owner.page.check('dialog.editor [name="ed-comments-resolved"]', { force: true }).catch(() => {});
  check(G, "no page errors", owner.errors.length === 0, owner.errors.join(" | ") || "none");
  await owner.ctx.close();
});

await step(G, "it works as a phone bottom sheet and on a tablet", async () => {
  for (const [name, viewport] of [["375", { width: 375, height: 800 }], ["768", { width: 768, height: 900 }]]) {
    const o = await open("Flanz1", viewport);
    await o.page.goto(`${ADMIN}#regions`);
    await o.page.click("#tab-btn-regions").catch(() => {});
    await pickRegion(o.page, REGION);
    await o.page.waitForLoadState("networkidle");
    await o.page.click(`${card(REGION)} [data-action="edit"]`);
    await o.page.waitForSelector("dialog.editor", { timeout: 15000 });
    // On phones and tablets the tools are in groups: Comments is in Place.
    await o.page.click('dialog.editor .ed-gtab[data-group="place"]');
    await o.page.click('dialog.editor [data-act="comment-tool"]');
    const cv = await o.page.locator("dialog.editor canvas.ed-canvas").boundingBox();
    await o.page.mouse.click(cv.x + cv.width * 0.5, cv.y + cv.height * 0.4);
    await o.page.waitForSelector("dialog.editor .ed-cm-pop textarea");
    const pop = await o.page.locator("dialog.editor .ed-cm-pop").boundingBox();
    check(G, `${name}px: the form is on screen`, pop && pop.x >= 0 && pop.x + pop.width <= viewport.width + 1 && pop.y >= 0 && pop.y + pop.height <= viewport.height + 1, JSON.stringify(pop));
    await o.page.screenshot({ path: path.join(OUT, `${name}-light-new.png`) });
    await o.page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
    await o.page.screenshot({ path: path.join(OUT, `${name}-dark-new.png`) });
    await o.ctx.close();
  }
});

// The list is read once per page (src/admin/comments.ts): opening the editor or its Comment tool reads nothing more.
const reads = (who) => apiCalls.filter((c) => c.startsWith(`${who} GET `));
check(G, "no comment request on opening the editor beyond the list read and the user's own actions", ["ann", "owner"].every((who) => JSON.stringify(reads(who)) === JSON.stringify([`${who} GET /comments`])), apiCalls.join(" ; "));

await browser.close();
site.close();
await finish(OUT, { results, apiCalls, api: ADMIN_API });
