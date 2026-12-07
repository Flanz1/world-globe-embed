// e2e-suite: roots=ADMIN,WORKER weight=2
/**
 * Browser checks for contributor roles: GitHub sign-in, what each kind of person sees on the admin page,
 * the Users tab and its waiting list, region creators (filter, sort, and who saves what), and that the
 * admin API refuses what the page hides even when someone calls it directly.
 *
 *   npm run e2e -- roles
 *
 * Runs the real admin API (worker/) in this process in front of the in-memory GitHub. Exits non-zero
 * if any check fails; screenshots and report.json go to .e2e/roles/.
 */
import { mkdir } from "node:fs/promises";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { makeFixture } from "./fixture.mjs";
import { MockGitHub } from "./mock-github.mjs";
import { ADMIN_API, sessionFor, useAdminApi } from "./admin-api.mjs";
import { port } from "./ports.mjs";
import { pickFolder, pickRegion, setFilter } from "./regions-ui.mjs";
import { apiPages, launchBrowser, recorder, serveDir } from "./harness.mjs";

const OUT = path.resolve(".e2e/roles");
const PORT = port(4173);
const SITE = `http://localhost:${PORT}`;
const ADMIN = `${SITE}/admin/`;
const REPO = "Flanz1/world-globe-embed";
await mkdir(OUT, { recursive: true });

const { results, check, step, finish } = recorder({ grouped: true });

/* ── Fixture: the region test content, plus a user list and one region owned by a contributor ── */
const dir = await makeFixture({ quiet: true });
const ANN = { id: 5002, login: "carto-ann" };
writeFileSync(
  path.join(dir, "content/access.json"),
  JSON.stringify(
    {
      $schema: "../schema/access.schema.json",
      users: [
        { id: 45669787, login: "Flanz1", permissions: ["maps", "regions", "editOthers", "deleteOthers", "users"] },
        { id: 138310181, login: "LoopSimon", permissions: ["maps", "regions"] },
        { ...ANN, permissions: ["regions"] },
        { id: 5003, login: "drafter-bo", permissions: ["regions", "editOthers"] },
        { id: 5001, login: "e2e-user", permissions: ["regions", "editOthers", "users"] },
      ],
    },
    null,
    2,
  ) + "\n",
);
const disc = path.join(dir, "content/regions/landmark-disc.json");
const discRegion = JSON.parse(readFileSync(disc, "utf8"));
discRegion.properties.createdBy = ANN;
discRegion.properties.created = "2026-11-10T10:00:00Z";
writeFileSync(disc, JSON.stringify(discRegion, null, 2) + "\n");
execFileSync("npm", ["run", "build"], { shell: process.platform === "win32", cwd: dir, stdio: "pipe" });
const DIST = path.join(dir, "dist");
console.log(`Fixture: ${dir}`);

const site = serveDir(DIST, PORT);

const browser = await launchBrowser({ gl: false });
const mock = new MockGitHub({ root: dir, branches: ["main"] });
const regionOn = (id) => JSON.parse(mock.read("main", `content/regions/${id}.json`) ?? "null");
const access = () => JSON.parse(mock.read("main", "content/access.json"));

/** A fresh browser context signed in as `as` (or signed out with as: null), with the admin API routed. */
const open = apiPages({ browser, mock, useAdminApi, adminUrl: ADMIN, csp: true });
const waitFor = async (page, fn, ms = 15000) => {
  const t0 = Date.now();
  while (!(await fn()) && Date.now() - t0 < ms) await page.waitForTimeout(100);
};
const visible = (page, sel) => page.isVisible(sel);
const disabled = (page, sel) => page.locator(sel).isDisabled();

/** What a direct call to the admin API answers, from inside the page (as a curious user might try). */
async function forceCommit(page, change) {
  return page.evaluate(
    async ({ api, repo, change }) => {
      const t = sessionStorage.getItem("wge-admin-session");
      const call = async (method, p, body) => {
        const r = await fetch(`${api}/gh/repos/${repo}${p}`, { method, headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
        return { status: r.status, body: await r.json().catch(() => ({})) };
      };
      // Stops at the first refusal and returns it.
      const steps = [];
      const go = async (method, p, body) => {
        const r = await call(method, p, body);
        steps.push(r);
        if (r.status >= 300) throw r;
        return r.body;
      };
      try {
        const head = (await go("GET", "/git/ref/heads/main")).object.sha;
        const tree = (await go("GET", `/git/commits/${head}`)).tree.sha;
        const sha = change.delete ? null : (await go("POST", "/git/blobs", { content: btoa(change.content), encoding: "base64" })).sha;
        const t2 = (await go("POST", "/git/trees", { base_tree: tree, tree: [{ path: change.path, mode: "100644", type: "blob", sha }] })).sha;
        const c = (await go("POST", "/git/commits", { message: "forced", tree: t2, parents: [head] })).sha;
        await go("PATCH", "/git/refs/heads/main", { sha: c, force: false });
        return steps.at(-1);
      } catch (r) {
        return r.status ? r : { status: 0, body: { message: String(r) } };
      }
    },
    { api: ADMIN_API, repo: REPO, change },
  );
}

/* ═════════════ 1. Signing in with GitHub ═════════════ */
const S = "sign-in";
await step(S, "sign in with GitHub", async () => {
  const { ctx, page, api, errors } = await open(null);
  api.signInAs("carto-ann");
  await page.goto(ADMIN);
  await page.waitForSelector("#signin-github", { state: "visible", timeout: 10000 });
  check(S, "signed-out page offers Sign in with GitHub, no token field", (await page.locator("#token").count()) === 0 && !(await disabled(page, "#signin-github")));
  {
    const box = await page.locator("#signin").boundingBox();
    check(S, "sign-in is one centred card, 440 px at most", box.width <= 440.5 && Math.abs(box.x + box.width / 2 - (await page.evaluate(() => document.querySelector("#app").getBoundingClientRect().left + document.querySelector("#app").clientWidth / 2))) < 40, JSON.stringify(box));
    const how = page.locator("#signin details.how");
    check(S, "the Keep me signed in switch is on the card and the token paragraph is folded under How sign-in works", (await page.locator("#signin #signin-remember").count()) === 1 && (await how.locator("summary").textContent()) === "How sign-in works" && (await how.getAttribute("open")) === null && !(await how.locator("p").isVisible()));
  }
  await page.screenshot({ path: path.join(OUT, "signin.png") });
  await page.click("#signin-github");
  await page.waitForSelector("#main", { state: "visible", timeout: 15000 }).catch(async (e) => {
    throw new Error(`${e.message.split("\n")[0]} at ${page.url()}: ${await page.textContent("body").catch(() => "")}`.slice(0, 600));
  });
  check(S, "back on the admin page, signed in as the GitHub account", ((await page.textContent("#who")) ?? "").endsWith("signed in as carto-ann"), await page.textContent("#who"));
  check(S, "the session isn't left in the address", !page.url().includes("session="), page.url());
  {
    // A #session= link from elsewhere (no nonce from this tab) must not sign anyone in.
    const tok = await page.evaluate(() => sessionStorage.getItem("wge-admin-session"));
    const other = await ctx.newPage();
    await other.goto(`${ADMIN}#session=${tok}&nonce=forged`);
    await other.waitForSelector("#signin", { state: "visible", timeout: 10000 });
    check(S, "a session link not started on this tab is ignored", ((await other.textContent("#signin-error")) ?? "").includes("didn't start on this page") && !(await other.evaluate(() => sessionStorage.getItem("wge-admin-session"))));
    await other.close();
  }
  check(S, "session kept in sessionStorage only", await page.evaluate(() => !!sessionStorage.getItem("wge-admin-session") && !localStorage.getItem("wge-admin-session")));
  const csp = await page.evaluate(() => window.__csp);
  check(S, "no CSP violations", csp.length === 0, csp.join(" | ") || "none");
  check(S, "no page errors", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
});

await step(S, "someone not on the list waits", async () => {
  const { ctx, page } = await open("new-face");
  await page.goto(ADMIN);
  await page.waitForSelector("#waiting", { state: "visible", timeout: 10000 });
  check(S, "they see 'Waiting for access' with their name, and nothing else", (await page.textContent("#waiting-who")) === "new-face" && !(await visible(page, "#main")));
  check(S, "the card says who to ask", ((await page.textContent("#waiting-owner")) ?? "").length > 0 && ((await page.getAttribute("#waiting-owner", "href")) ?? "").startsWith("https://github.com/") && (await page.locator("#waiting").boundingBox()).width <= 440.5);
  await page.screenshot({ path: path.join(OUT, "waiting.png") });
  await ctx.close();
});

/* ═════════════ 2. A contributor ═════════════ */
const C = "contributor";
await step(C, "tabs and buttons", async () => {
  const { ctx, page, errors } = await open("carto-ann");
  await page.goto(`${ADMIN}`);
  await page.waitForSelector("#regions .rrow", { timeout: 15000 });
  check(C, "no Base maps tab; opens on Maps", !(await visible(page, "#tab-btn-maps")) && !(await visible(page, "#tab-maps")) && (await visible(page, "#tab-regions")));
  check(C, "no Users tab", !(await visible(page, "#tab-btn-users")));
  await page.goto(`${ADMIN}#users`);
  await page.waitForSelector("#regions .rrow", { timeout: 15000 });
  check(C, "#users in the address still shows Maps", !(await visible(page, "#tab-users")) && (await visible(page, "#tab-regions")));
  await pickRegion(page, "landmark-disc");
  check(C, "own map: Edit and Delete enabled", !(await disabled(page, '[data-region="landmark-disc"] [data-action="edit"]')) && !(await disabled(page, '[data-region="landmark-disc"] [data-action="delete"]')));
  await pickRegion(page, "provinces");
  check(C, "someone else's map: Delete disabled, and Suggest changes instead of Edit", (await disabled(page, '[data-region="provinces"] [data-action="delete"]')) && (await page.locator('[data-region="provinces"] [data-action="edit"]').count()) === 0 && !(await disabled(page, '[data-region="provinces"] [data-action="suggest-changes"]')));
  await pickRegion(page, "provinces");
  check(C, "…with the reason on hover", /created this map/.test((await page.getAttribute('[data-region="provinces"] [data-action="delete"]', "title")) ?? ""));
  await pickRegion(page, "landmark-disc");
  const annCreator = await page.textContent('[data-region="landmark-disc"] .rcreator');
  await pickRegion(page, "provinces");
  check(C, "creator shown on the card", annCreator === "carto-ann" && (await page.textContent('[data-region="provinces"] .rcreator')) === "the owner", annCreator);
  // Filter and sort by creator.
  await setFilter(page, "#r-creator", "me");
  const mine = await page.locator("#regions .rrow").evaluateAll((els) => els.map((e) => e.dataset.region));
  check(C, "Created by: Me shows only their maps", mine.length === 1 && mine[0] === "landmark-disc", mine.join(","));
  await setFilter(page, "#r-creator", "45669787");
  const owners = await page.locator("#regions .rrow").evaluateAll((els) => els.map((e) => e.dataset.region));
  check(C, "Created by: the owner hides theirs", owners.length > 0 && !owners.includes("landmark-disc"), owners.join(","));
  await setFilter(page, "#r-creator", "");
  await page.selectOption("#r-sort", "creator");
  const sorted = await page.locator("#regions .rrow").evaluateAll((els) => els.map((e) => e.dataset.creator));
  check(C, "Sort: Creator groups by creator", JSON.stringify(sorted) === JSON.stringify([...sorted].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))), sorted.join(","));
  await page.screenshot({ path: path.join(OUT, "contributor.png"), fullPage: true });

  // Duplicating someone else's region makes a new region that is theirs.
  const n = mock.log.length;
  await pickRegion(page, "provinces");
  await page.click('[data-region="provinces"] [data-action="more"]');
  await pickRegion(page, "provinces");
  await page.click('[data-region="provinces"] [data-action="duplicate"]');
  await page.waitForSelector("dialog.editor[open]");
  await page.click("dialog.editor .ed-save");
  await waitFor(page, async () => mock.log.length > n);
  const copy = regionOn("provinces-copy");
  check(C, "a duplicate is saved with them as creator and saver", copy?.properties.createdBy?.login === "carto-ann" && copy?.properties.updatedBy?.login === "carto-ann" && !!copy?.properties.created, JSON.stringify(copy?.properties.createdBy));
  check(C, "the commit is credited to them", mock.commits.get(mock.refs.get("main")).author === "carto-ann");
  // Saving it again keeps them as creator (the second save is an edit).
  await page.click("dialog.editor .ed-save");
  await waitFor(page, async () => mock.log.length > n + 1);
  check(C, "saving again keeps the creator", regionOn("provinces-copy")?.properties.createdBy?.login === "carto-ann" && mock.log.length === n + 2);
  await page.click("dialog.editor .pv-head button.ghost");

  // The API refuses what the page hides.
  const tries = {
    "edit someone else's map": { path: "content/regions/provinces.json", content: JSON.stringify({ ...regionOn("provinces"), properties: { ...regionOn("provinces").properties, color: "#000000", updatedBy: ANN } }) },
    "delete someone else's map": { path: "content/regions/provinces.json", delete: true },
    "change a slot": { path: "content/slots.json", content: "{}" },
    "upload a map": { path: "content/incoming/sneaky.png", content: "PNG" },
    "give themselves more permissions": { path: "content/access.json", content: JSON.stringify({ users: [{ ...ANN, permissions: ["maps", "regions", "users"] }] }) },
  };
  const headBefore = mock.refs.get("main");
  for (const [what, change] of Object.entries(tries)) {
    const r = await forceCommit(page, change);
    check(C, `API refuses: ${what}`, r.status === 403, `${r.status} ${r.body.message}`);
  }
  const r = await forceCommit(page, { path: "README.md", content: "x" });
  check(C, "API refuses: files outside content/", r.status === 403, `${r.status} ${r.body.message}`);
  check(C, "nothing changed on main", mock.refs.get("main") === headBefore);
  check(C, "no page errors", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
});

/* ═════════════ 3. An editor ═════════════ */
const E = "editor";
await step(E, "edits other people's maps, can't delete them", async () => {
  const { ctx, page } = await open("drafter-bo");
  await page.goto(`${ADMIN}#regions`);
  await page.waitForSelector("#regions .rrow", { timeout: 15000 });
  await pickRegion(page, "landmark-disc");
  check(E, "Edit enabled, Delete disabled on someone else's map", !(await disabled(page, '[data-region="landmark-disc"] [data-action="edit"]')) && (await disabled(page, '[data-region="landmark-disc"] [data-action="delete"]')));
  await pickRegion(page, "landmark-disc");
  check(E, "an editor can also Suggest changes (in More…), next to Edit; a contributor gets it instead of Edit", (await page.locator('[data-region="landmark-disc"] .actions > [data-action="suggest-changes"]').count()) === 0 && (await page.locator('[data-region="landmark-disc"] .rmenu [data-action="suggest-changes"]').count()) === 1);
  const n = mock.log.length;
  await pickRegion(page, "landmark-disc");
  await page.click('[data-region="landmark-disc"] [data-action="edit"]');
  await page.waitForSelector("dialog.editor[open]");
  await page.click("dialog.editor .ed-save");
  await waitFor(page, async () => mock.log.length > n);
  const r = regionOn("landmark-disc");
  check(E, "saved: creator unchanged, saver is the editor", r.properties.createdBy?.login === "carto-ann" && r.properties.updatedBy?.login === "drafter-bo", `${r.properties.createdBy?.login} / ${r.properties.updatedBy?.login}`);
  await page.click("dialog.editor .pv-head button.ghost");
  // Recent activity is in the strip's popup now: open it (Activity is its first pane).
  await page.click("#strip");
  await page.waitForSelector("#strip-pop:popover-open", { timeout: 5000 });
  await page.click("#pop-btn-activity");
  await page.waitForSelector('#activity-list [data-open="landmark-disc"]', { timeout: 10000 });
  const row = (await page.locator("#activity-list .act-row").first().innerText()).replace(/\s+/g, " ");
  check(E, "Activity tab lists the save, newest first, with a link to the map", /saved landmark-disc/.test(row), row);
  await page.click("#activity-open");
  await page.waitForSelector("dialog.activity-dlg #act-range");
  check(E, "full activity defaults to the last 7 days, 50 per page, up to 500", (await page.inputValue("#act-range")) === "7" && (await page.inputValue("#act-size")) === "50" && (await page.locator("#act-size option").last().innerText()) === "500");
  await page.waitForSelector('dialog.activity-dlg [data-open="landmark-disc"]', { timeout: 10000 });
  await page.selectOption("#act-range", "all");
  await page.selectOption("#act-who", "drafter-bo");
  await page.waitForSelector('dialog.activity-dlg [data-open="landmark-disc"]', { timeout: 10000 });
  const only = await page.locator("dialog.activity-dlg .act-row strong").allInnerTexts();
  check(E, "full activity filters by person", only.length > 0 && only.every((n) => n === "drafter-bo"), only.join(","));
  await page.click('dialog.activity-dlg [data-open="landmark-disc"]');
  check(E, "its map link opens the editor", await page.waitForSelector("dialog.editor[open]", { timeout: 10000 }).then(() => true, () => false));
  await ctx.close();
});

/* ═════════════ 4. A user manager without Base maps & slots ═════════════ */
const U = "users";
await step(U, "Users tab", async () => {
  const { ctx, page, errors } = await open("e2e-user");
  await page.goto(`${ADMIN}#users`);
  await page.waitForSelector('#users [data-user="carto-ann"]', { timeout: 15000 });
  check(U, "Users tab shown, Base maps & slots not", (await visible(page, "#tab-users")) && !(await visible(page, "#tab-btn-maps")));
  // The permission switches live in a popup opened by the row's "Permissions" button.
  const openPerms = async (login) => {
    await page.locator(`#users [data-user="${login}"] button[data-perms]`).click();
    await page.waitForSelector(".sw-menu [data-perm]", { timeout: 5000 });
  };
  const closePerms = async () => {
    await page.keyboard.press("Escape");
    await page.waitForSelector(".sw-menu", { state: "detached", timeout: 5000 });
  };
  check(U, "the owner's row can't be changed", (await page.locator('#users [data-user="Flanz1"] input, #users [data-user="Flanz1"] select').count()) === 0);
  await openPerms("e2e-user");
  check(U, "their own row can't be changed", await disabled(page, '.sw-menu [data-perm="regions"]'));
  await closePerms();
  await openPerms("carto-ann");
  check(U, "they can't hand out Base maps & slots", await disabled(page, '.sw-menu [data-perm="maps"]'));
  await closePerms();
  await openPerms("LoopSimon");
  check(U, "they can't take Base maps & slots away either", (await disabled(page, '.sw-menu [data-perm="maps"]')) && (await disabled(page, '#users [data-user="LoopSimon"] [data-action="remove-user"]')));
  await closePerms();
  const head = page.locator("#tab-users .card-head", { hasText: "People" });
  check(U, "the add form is + Add person… in the People card head, not inline", (await head.locator("#user-add-btn").textContent()) === "+ Add person…" && (await page.locator("#tab-users #users ~ form, #tab-users form#user-add").count()) === 0);
  await page.click("#user-add-btn");
  await page.waitForSelector("dialog.user-dlg[open] #user-login", { timeout: 5000 });
  check(U, "it opens a dialog with Close in the header, the main action in the footer, focus on the username", (await page.locator("dialog.user-dlg .pv-head button", { hasText: "Close" }).count()) === 1 && (await page.locator('dialog.user-dlg .dlg-foot button[type="submit"]').textContent()) === "Add person" && (await page.evaluate(() => document.activeElement?.id)) === "user-login");
  check(U, "the presets offered are only ones they can give", JSON.stringify(await page.locator("#user-preset option").allTextContents()) === JSON.stringify(["Contributor", "Editor"]), (await page.locator("#user-preset option").allTextContents()).join(","));
  await page.keyboard.press("Escape");
  await page.waitForSelector("dialog.user-dlg", { state: "detached", timeout: 5000 });
  check(U, "Escape closes it and focus goes back to the button", (await page.evaluate(() => document.activeElement?.id)) === "user-add-btn");
  await page.screenshot({ path: path.join(OUT, "users.png"), fullPage: true });

  // Each person shows a role and a one-line summary; the permission boxes sit behind "Permissions…" until the role is Custom.
  const annRow = page.locator('#users [data-user="carto-ann"]');
  check(U, "a role has a one-line summary and its switches are folded away", /^Create maps$/.test((await annRow.locator("[data-summary]").textContent()) ?? "") && (await page.locator(".sw-menu").count()) === 0);
  check(U, "the Save / Undo bar is hidden while nothing changed", !(await visible(page, "#users-bar")));
  await openPerms("carto-ann");
  check(U, "Permissions opens a popup of switches over the page", await page.locator('.sw-menu [data-perm="regions"]').isVisible() && (await page.locator('.sw-menu [role="switch"]').count()) === 6);
  const h0 = (await annRow.boundingBox()).height;
  await page.locator('.sw-menu [data-perm="regions"]').uncheck({ force: true });
  await page.waitForSelector('.sw-menu [data-perm="regions"]');
  check(U, "flipping a switch keeps the popup open, makes the role Custom and doesn't grow the card", (await annRow.locator("select").inputValue()) === "" && (await page.locator(".sw-menu").count()) === 1 && Math.abs((await annRow.boundingBox()).height - h0) < 2);
  await page.locator('.sw-menu [data-perm="regions"]').check({ force: true });
  await closePerms();
  // Make carto-ann an Editor and add someone new, in one save.
  await page.selectOption('#users [data-user="carto-ann"] select', "Editor");
  check(U, "a change shows the Save / Undo bar and the new summary", (await visible(page, "#users-bar")) && /^Create maps, edit others'$/.test((await annRow.locator("[data-summary]").textContent()) ?? ""), await annRow.locator("[data-summary]").textContent());
  await page.click("#user-add-btn");
  await page.fill("#user-login", "nobody-at-all");
  await page.click('dialog.user-dlg .dlg-foot button[type="submit"]');
  await waitFor(page, async () => /no GitHub account/.test((await page.textContent("#user-add-error")) ?? ""));
  check(U, "an unknown username is refused, next to the field, and the dialog stays open", /no GitHub account/.test((await page.textContent("#user-add-error")) ?? "") && (await page.locator("dialog.user-dlg[open]").count()) === 1, await page.textContent("#user-add-error"));
  await page.click("dialog.user-dlg .pv-head button");
  await page.waitForSelector("dialog.user-dlg", { state: "detached", timeout: 5000 });
  const n = mock.log.length;
  await page.click("#users-save");
  await waitFor(page, async () => mock.log.length > n);
  const a = access();
  check(U, "saved as one commit to access.json", mock.log.length === n + 1 && mock.log.at(-1).changes.length === 1 && mock.log.at(-1).changes[0].path === "content/access.json", mock.log.at(-1)?.message);
  check(U, "carto-ann is now an Editor", JSON.stringify(a.users.find((u) => u.login === "carto-ann").permissions) === JSON.stringify(["regions", "editOthers"]));

  // Someone signed in before being added: they're waiting; approve them.
  const waiter = await open("new-face");
  await waiter.page.goto(ADMIN);
  await waiter.page.waitForSelector("#waiting", { state: "visible", timeout: 10000 });
  await page.goto(`${ADMIN}#users`);
  await page.waitForSelector('#waiting-list [data-waiting="new-face"]', { timeout: 15000 });
  check(U, "the waiting person is listed under Asked for access, above People", (await page.locator("#waiting-card").boundingBox()).y < (await page.locator("#users").boundingBox()).y);
  check(U, "with one button, Add as Contributor", (await page.locator('#waiting-list [data-waiting="new-face"] > button').count()) === 1 && (await page.locator('#waiting-list [data-waiting="new-face"] [data-action="approve"]').textContent()) === "Add as Contributor");
  const m = mock.log.length;
  await page.click('#waiting-list [data-waiting="new-face"] [data-action="approve"]');
  await waitFor(page, async () => mock.log.length > m);
  const nf = access().users.find((u) => u.login === "new-face");
  check(U, "Add as Contributor adds them as a Contributor in one commit", nf && JSON.stringify(nf.permissions) === JSON.stringify(["regions"]) && nf.id === 5004 && nf.addedBy === "e2e-user", JSON.stringify(nf));
  await waitFor(page, async () => (await page.locator('#waiting-list [data-waiting="new-face"]').count()) === 0);
  check(U, "…and they leave the waiting list, which drops below People", (await page.locator('#waiting-list [data-waiting="new-face"]').count()) === 0 && (await page.locator("#waiting-card").boundingBox()).y > (await page.locator("#users").boundingBox()).y);
  await waiter.page.reload();
  await waiter.page.waitForSelector("#main", { state: "visible", timeout: 15000 });
  check(U, "after a reload they're in, on Maps", await waiter.page.isVisible("#tab-regions"));
  await waiter.ctx.close();
  check(U, "no page errors", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
});

await step(U, "phone width: rows use the More… menu, nothing scrolls sideways", async () => {
  for (const scheme of ["light", "dark"]) {
    const { ctx, page, errors } = await open("e2e-user", { viewport: { width: 375, height: 800 }, colorScheme: scheme });
    await page.goto(`${ADMIN}#users`);
    await page.waitForSelector('#users [data-user="carto-ann"]', { timeout: 15000 });
    const row = page.locator('#users [data-user="carto-ann"]');
    check(U, `no sideways scrolling at 375 (${scheme})`, !(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)));
    check(U, `Permissions and Remove are in the row's More… menu, not in the row (${scheme})`, !(await row.locator("button[data-perms]").isVisible()) && !(await row.locator('[data-action="remove-user"]').isVisible()) && (await row.locator('button[data-action="more"]').isVisible()));
    await page.screenshot({ path: path.join(OUT, `users-375-${scheme}.png`), fullPage: true });
    if (scheme === "light") {
      await row.locator('button[data-action="more"]').click();
      await page.locator('[data-user-menu="carto-ann"] [data-action="permissions"]').click();
      await page.waitForSelector(".sw-menu.sheet [data-perm]", { timeout: 5000 });
      check(U, "Permissions… in the menu opens the bottom sheet of switches", (await page.locator('.sw-menu.sheet [role="switch"]').count()) === 6);
      await page.keyboard.press("Escape");
      await page.waitForSelector(".sw-menu", { state: "detached", timeout: 5000 });
      await row.locator('button[data-action="more"]').click();
      await page.locator('[data-user-menu="carto-ann"] [data-action="remove"]').click();
      check(U, "Remove in the menu is a draft edit: no confirm, the Save / Undo bar appears", (await row.count()) === 0 && (await visible(page, "#users-bar")) && (await page.locator("dialog[open]").count()) === 0);
      await page.click("#users-reset");
      check(U, "Undo changes brings the person back", (await page.locator('#users [data-user="carto-ann"]').count()) === 1);
    }
    check(U, `no page errors (${scheme})`, errors.length === 0, errors.join(" | ") || "none");
    await ctx.close();
  }
});

/* ═════════════ 5. The owner, and removal ═════════════ */
/* ═════════════ Region categories (folders in the Regions tab) ═════════════ */
const K = "categories";
const cats = () => JSON.parse(mock.read("main", "content/categories.json") ?? '{"categories":[]}').categories;
const folders = (page) => page.locator("#regions .rfolder").evaluateAll((els) => els.map((e) => e.dataset.category));
const inFolder = (page, id) => page.locator(`#regions .rfolder[data-category="${id}"] .rrow`).evaluateAll((els) => els.map((e) => e.dataset.region));
/** Runs `fn` (a click) and waits until it has made a commit and the page has reloaded the list. */
async function commits(page, fn) {
  const n = mock.log.length;
  await fn();
  await waitFor(page, async () => mock.log.length > n);
  // The page shows the change at once; wait until the save has landed and the list has been reloaded.
  await waitFor(page, async () => !/saving/.test((await page.textContent("#status")) ?? ""));
  await page.waitForSelector("#regions .rrow", { timeout: 15000 });
}
async function addCategory(page, name) {
  await commits(page, async () => {
    await page.click("#r-new-category");
    await page.fill('dialog [data-field="category-name"]', name);
    await page.click('dialog [data-action="confirm-category"]');
  });
}

await step(K, "the owner adds, renames, reorders, fills and deletes categories", async () => {
  const { ctx, page, errors } = await open("Flanz1");
  await page.goto(`${ADMIN}#regions`);
  await page.waitForSelector("#regions .rrow", { timeout: 15000 });
  check(K, "with no categories the list is flat, as before", (await folders(page)).length === 0 && (await page.locator("#regions .rrow").count()) > 2);
  check(K, "no Category menu on cards yet", (await page.locator(".rcat").count()) === 0);
  await addCategory(page, "Kingdoms");
  await addCategory(page, "Seas");
  check(K, "two folders saved, with no creator", JSON.stringify(cats().map((k) => [k.id, k.name, k.createdBy])) === JSON.stringify([["kingdoms", "Kingdoms", undefined], ["seas", "Seas", undefined]]), JSON.stringify(cats()));
  const f1 = await folders(page);
  check(K, "folders show in order, then Uncategorized with every map", f1.join() === "kingdoms,seas,~uncategorized" && (await inFolder(page, "~uncategorized")).length > 2, f1.join());
  // Duplicate names are refused in the dialog.
  await page.click("#r-new-category");
  await page.fill('dialog [data-field="category-name"]', "seas");
  await page.click('dialog [data-action="confirm-category"]');
  check(K, "a duplicate name is refused", /already a folder/.test((await page.textContent("dialog .error")) ?? ""));
  await page.click("dialog.small-dlg .pv-head button");
  // Move a region into Kingdoms with its Category menu.
  await pickRegion(page, "provinces");
  await commits(page, () => page.selectOption('[data-region="provinces"] [data-action="category"]', "kingdoms"));
  check(K, "the map moved into the folder", (await inFolder(page, "kingdoms")).join() === "provinces" && !(await inFolder(page, "~uncategorized")).includes("provinces"), (await inFolder(page, "kingdoms")).join());
  check(K, "…and is saved in categories.json", JSON.stringify(cats()[0].regions) === '["provinces"]');
  // Collapse and reopen.
  await page.click('.rfolder[data-category="kingdoms"] .rfolder-toggle');
  check(K, "a folder collapses", (await page.locator('.rfolder[data-category="kingdoms"] .rrow').first().isHidden()) && (await page.getAttribute('.rfolder[data-category="kingdoms"] .rfolder-toggle', "aria-expanded")) === "false");
  await page.screenshot({ path: path.join(OUT, "categories-owner.png"), fullPage: true });
  await page.click('.rfolder[data-category="kingdoms"] .rfolder-toggle');
  // Searching opens folders and hides the empty ones.
  await page.fill("#r-search", "provinces");
  check(K, "searching hides folders with nothing to show, and opens the others", !(await folders(page)).includes("seas") && (await folders(page)).includes("kingdoms") && (await page.locator('.rfolder[data-category="kingdoms"] .rrow').first().isVisible()), (await folders(page)).join());
  await page.fill("#r-search", "");
  // Reorder.
  await pickFolder(page, "seas");
  await commits(page, () => page.click('#r-inspector [data-insp-folder="seas"] .r-insp-actions [data-action="up"]'));
  check(K, "↑ moves a folder up", (await folders(page)).join() === "seas,kingdoms,~uncategorized" && cats()[0].id === "seas", (await folders(page)).join());
  await pickFolder(page, "seas");
  const firstUp = await disabled(page, '#r-inspector [data-insp-folder="seas"] .r-insp-actions [data-action="up"]');
  await pickFolder(page, "kingdoms");
  check(K, "first folder can't go further up, last can't go down", firstUp && (await disabled(page, '#r-inspector [data-insp-folder="kingdoms"] .r-insp-actions [data-action="down"]')));
  // Rename.
  await commits(page, async () => {
    await pickFolder(page, "seas");
    await page.click('#r-inspector [data-insp-folder="seas"] .r-insp-actions [data-action="rename"]');
    await page.fill('dialog [data-field="category-name"]', "Oceans");
    await page.click('dialog [data-action="confirm-category"]');
  });
  check(K, "rename keeps the id", cats().some((k) => k.id === "seas" && k.name === "Oceans") && (await page.textContent('.rfolder[data-category="seas"] .rfolder-name')) === "Oceans");
  // Delete a category that has a region: the region isn't deleted.
  await commits(page, async () => {
    await pickFolder(page, "kingdoms");
    await page.click('#r-inspector [data-insp-folder="kingdoms"] .r-insp-actions [data-action="delete"]');
    await page.click('dialog button:has-text("Delete folder")');
  });
  check(K, "deleting a category keeps its maps, now uncategorized", cats().length === 1 && !!regionOn("provinces") && (await inFolder(page, "~uncategorized")).includes("provinces"));
  check(K, "no page errors", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
});

await step(K, "folders nest: subfolders, dragging maps and folders, moving, deleting", async () => {
  mock.externalWrite(
    "main",
    "content/categories.json",
    JSON.stringify({ categories: [{ id: "kingdoms", name: "Kingdoms", regions: [], createdBy: { id: 45669787, login: "Flanz1" } }, { id: "seas", name: "Seas", regions: [], createdBy: { id: 45669787, login: "Flanz1" } }] }, null, 2) + "\n",
  );
  const { ctx, page, errors } = await open("Flanz1");
  await page.goto(`${ADMIN}#regions`);
  await page.waitForSelector("#regions .rfolder", { timeout: 15000 });
  await page.setViewportSize({ width: 1280, height: 2600 }); // everything on screen, so a drag doesn't need to scroll
  const head = (id) => `.rfolder[data-category="${id}"] > .rfolder-head`;
  const drag = async (from, to) => {
    // Let earlier saves finish (the list is redrawn when they do), then measure both ends in one go, so nothing is redrawn in between.
    await waitFor(page, async () => !/saving/.test((await page.textContent("#status")) ?? ""));
    const box = (sel) => page.evaluate((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && { x: r.x, y: r.y, width: r.width, height: r.height }; }, sel);
    const a = await box(from);
    const b = await box(to);
    await page.mouse.move(a.x + 20, a.y + 10);
    await page.mouse.down();
    await page.mouse.move(a.x + 30, a.y + 20, { steps: 3 });
    await page.mouse.move(b.x + 40, b.y + b.height / 2, { steps: 8 });
    await page.mouse.up();
  };
  const parents = () => Object.fromEntries(cats().map((k) => [k.id, k.parent ?? null]));
  const direct = (id) => page.locator(`.rfolder[data-category="${id}"] > .rfolder-body > .rrow`).evaluateAll((els) => els.map((e) => e.dataset.region));
  await commits(page, async () => {
    await pickFolder(page, "kingdoms");
    await page.click(`#r-inspector [data-insp-folder="kingdoms"] .r-insp-actions [data-action="subfolder"]`);
    await page.fill('dialog [data-field="category-name"]', "Cities");
    await page.click('dialog [data-action="confirm-category"]');
  });
  check(K, "a subfolder is saved with its parent and drawn inside it", parents().cities === "kingdoms" && (await page.locator('.rfolder[data-category="kingdoms"] > .rfolder-body > .rfolder[data-category="cities"]').count()) === 1, JSON.stringify(parents()));
  await commits(page, () => drag('.rrow[data-region="provinces"]', head("cities")));
  check(K, "dragging a map onto a folder moves it there", (await direct("cities")).join() === "provinces" && JSON.stringify(cats().find((k) => k.id === "cities").regions) === '["provinces"]', (await direct("cities")).join());
  await commits(page, () => drag(head("seas"), head("kingdoms")));
  check(K, "dragging a folder onto another nests it", parents().seas === "kingdoms", JSON.stringify(parents()));
  check(K, "…and the folder it was dropped on stays at the top", parents().kingdoms === null);
  await page.screenshot({ path: path.join(OUT, "folders-nested.png"), fullPage: true });
  await commits(page, async () => {
    await pickFolder(page, "seas");
    await page.click(`#r-inspector [data-insp-folder="seas"] .r-insp-actions [data-action="move"]`);
    await page.selectOption('dialog [data-field="folder-parent"]', "");
    await page.click('dialog [data-action="confirm-move-folder"]');
  });
  check(K, "Move puts a folder back at the top level", parents().seas === null, JSON.stringify(parents()));
  await commits(page, async () => {
    await pickFolder(page, "kingdoms");
    await page.click(`#r-inspector [data-insp-folder="kingdoms"] .r-insp-actions [data-action="delete"]`);
    await page.click('dialog button:has-text("Delete folder")');
  });
  check(K, "deleting a folder moves the folders inside it up, with their maps", parents().cities === null && !!regionOn("provinces") && (await direct("cities")).join() === "provinces", JSON.stringify(parents()));
  check(K, "no page errors", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
});

await step(K, "a category change shows at once, and is undone with the reason if the save fails", async () => {
  mock.externalWrite("main", "content/categories.json", JSON.stringify({ categories: [{ id: "kingdoms", name: "Kingdoms", regions: [], createdBy: { id: 45669787, login: "Flanz1" } }] }, null, 2) + "\n");
  const { ctx, page, errors } = await open("Flanz1");
  await page.goto(`${ADMIN}#regions`);
  await page.waitForSelector("#regions .rfolder", { timeout: 15000 });
  // The folders show before the page has finished loading (pins load after regions), and the end of
  // loading sets the status to "Ready.", which would overwrite "saving": wait for it first.
  await waitFor(page, async () => /Ready/.test((await page.textContent("#status")) ?? ""));
  // Hold the final step of every commit, then refuse it.
  let release;
  const held = new Promise((r) => (release = r));
  await ctx.route(/\/git\/refs\/heads\//, async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    await held;
    await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "GitHub is having a bad day." }) });
  });
  const before = cats()[0].regions.join();
  await pickRegion(page, "provinces");
  await page.selectOption('[data-region="provinces"] [data-action="category"]', "kingdoms");
  await waitFor(page, async () => (await inFolder(page, "kingdoms")).includes("provinces"), 3000);
  check(K, "the map is in its new folder while the save is still pending", (await inFolder(page, "kingdoms")).includes("provinces") && cats()[0].regions.join() === before, (await inFolder(page, "kingdoms")).join());
  // The status is set as the save starts, which can land a moment after the folder moves under CI load: wait for it.
  await waitFor(page, async () => /saving/.test((await page.textContent("#status")) ?? ""), 5000);
  check(K, "the status says it's saving", /saving/.test((await page.textContent("#status")) ?? ""), (await page.textContent("#status")) ?? "");
  release();
  await waitFor(page, async () => /undone/.test((await page.textContent("#status")) ?? ""));
  const msg = (await page.textContent("#status")) ?? "";
  check(K, "a failed save is undone with the reason", /GitHub is having a bad day/.test(msg) && /undone/.test(msg), msg);
  await waitFor(page, async () => !(await inFolder(page, "kingdoms")).includes("provinces"));
  check(K, "…and the map is back where it was", !(await inFolder(page, "kingdoms")).includes("provinces") && (await inFolder(page, "~uncategorized")).includes("provinces"));
  check(K, "no page errors", errors.length === 0, errors.join(" | ") || "none");
  await ctx.close();
});

await step(K, "contributors and editors manage any folder and sort any map", async () => {
  // Earlier checks made carto-ann an Editor: put the plain contributor back.
  const people = access();
  people.users.find((u) => u.login === "carto-ann").permissions = ["regions"];
  mock.externalWrite("main", "content/access.json", JSON.stringify(people, null, 2) + "\n");
  await (async () => {
    // Start from a known file: the owner's Kingdoms (with provinces, which isn't Ann's) and a category of Bo's.
    mock.externalWrite(
      "main",
      "content/categories.json",
      JSON.stringify({ categories: [{ id: "kingdoms", name: "Kingdoms", regions: ["provinces"], createdBy: { id: 45669787, login: "Flanz1" } }, { id: "oceans", name: "Oceans", regions: [], createdBy: { id: 5003, login: "drafter-bo" } }] }, null, 2) + "\n",
    );
  })();
  const ann = await open("carto-ann");
  await ann.page.goto(`${ADMIN}#regions`);
  await ann.page.waitForSelector("#regions .rfolder", { timeout: 15000 });
  check(K, "a contributor can add a category", !(await disabled(ann.page, "#r-new-category")));
  await pickFolder(ann.page, "kingdoms");
  check(K, "…and rename or delete anyone's", !(await disabled(ann.page, '#r-inspector [data-insp-folder="kingdoms"] .r-insp-actions [data-action="rename"]')) && !(await disabled(ann.page, '#r-inspector [data-insp-folder="kingdoms"] .r-insp-actions [data-action="delete"]')));
  check(K, "folders show no creator name", (await ann.page.locator("#regions .rfolder-head").allTextContents()).every((t) => !/\bby\b/.test(t)));
  await pickRegion(ann.page, "landmark-disc");
  const ownMove = !(await disabled(ann.page, '[data-region="landmark-disc"] [data-action="category"]'));
  await pickRegion(ann.page, "provinces");
  check(K, "she can move her own map and someone else's", ownMove && !(await disabled(ann.page, '[data-region="provinces"] [data-action="category"]')));
  await pickRegion(ann.page, "landmark-disc");
  await commits(ann.page, () => ann.page.selectOption('[data-region="landmark-disc"] [data-action="category"]', "kingdoms"));
  check(K, "her map goes into the owner's folder", (await inFolder(ann.page, "kingdoms")).includes("landmark-disc"), (await inFolder(ann.page, "kingdoms")).join());
  // Pin to the top of a folder, and reorder the pins.
  const kPins = () => cats().find((k) => k.id === "kingdoms")?.pinned;
  await pickRegion(ann.page, "landmark-disc");
  await commits(ann.page, () => ann.page.click('[data-region="landmark-disc"] [data-action="pin"]'));
  await pickRegion(ann.page, "provinces");
  await commits(ann.page, () => ann.page.click('[data-region="provinces"] [data-action="pin"]'));
  check(K, "Pin puts maps at the top of the folder, in the order pinned", JSON.stringify(kPins()) === '["landmark-disc","provinces"]' && (await inFolder(ann.page, "kingdoms")).join() === "landmark-disc,provinces", JSON.stringify([kPins(), await inFolder(ann.page, "kingdoms")]));
  await pickRegion(ann.page, "landmark-disc");
  const firstPinUp = await disabled(ann.page, '[data-region="landmark-disc"] [data-action="pin-up"]');
  await pickRegion(ann.page, "provinces");
  check(K, "the first pin can't go up, the last can't go down", firstPinUp && (await disabled(ann.page, '[data-region="provinces"] [data-action="pin-down"]')));
  await pickRegion(ann.page, "provinces");
  await commits(ann.page, () => ann.page.click('[data-region="provinces"] [data-action="pin-up"]'));
  check(K, "↑ reorders the pins", JSON.stringify(kPins()) === '["provinces","landmark-disc"]' && (await inFolder(ann.page, "kingdoms")).join() === "provinces,landmark-disc", JSON.stringify([kPins(), await inFolder(ann.page, "kingdoms")]));
  await pickRegion(ann.page, "provinces");
  await commits(ann.page, () => ann.page.click('[data-region="provinces"] [data-action="unpin"]'));
  check(K, "Unpin takes one off the top", JSON.stringify(kPins()) === '["landmark-disc"]');
  await pickRegion(ann.page, "landmark-disc");
  await commits(ann.page, () => ann.page.click('[data-region="landmark-disc"] [data-action="unpin"]'));
  check(K, "…and the list goes when the last pin does", kPins() === undefined);
  await addCategory(ann.page, "Ann's places");
  const mineCat = cats().find((k) => k.name === "Ann's places");
  check(K, "her new category has no creator", mineCat && mineCat.createdBy === undefined, JSON.stringify(mineCat));
  await pickFolder(ann.page, `${mineCat.id}`);
  check(K, "she can rename and delete it", !(await disabled(ann.page, `#r-inspector [data-insp-folder="${mineCat.id}"] .r-insp-actions [data-action="rename"]`)) && !(await disabled(ann.page, `#r-inspector [data-insp-folder="${mineCat.id}"] .r-insp-actions [data-action="delete"]`)));
  await ann.page.screenshot({ path: path.join(OUT, "categories-contributor.png"), fullPage: true });
  // The API takes the same rename.
  const cur = JSON.parse(mock.read("main", "content/categories.json"));
  cur.categories.find((k) => k.id === "kingdoms").name = "Mine now";
  const r = await forceCommit(ann.page, { path: "content/categories.json", content: JSON.stringify(cur, null, 2) + "\n" });
  check(K, "renaming someone else's category directly is allowed", r.status === 200, `${r.status} ${r.body?.message}`);
  await ann.ctx.close();

  const bo = await open("drafter-bo");
  await bo.page.goto(`${ADMIN}#regions`);
  await bo.page.waitForSelector("#regions .rfolder", { timeout: 15000 });
  await pickFolder(bo.page, "kingdoms");
  check(K, "an editor can rename and delete any category", !(await disabled(bo.page, '#r-inspector [data-insp-folder="kingdoms"] .r-insp-actions [data-action="rename"]')) && !(await disabled(bo.page, '#r-inspector [data-insp-folder="kingdoms"] .r-insp-actions [data-action="delete"]')));
  await pickRegion(bo.page, "provinces");
  check(K, "…and move anyone's map", !(await disabled(bo.page, '[data-region="provinces"] [data-action="category"]')));
  await commits(bo.page, async () => {
    await pickFolder(bo.page, "kingdoms");
    await bo.page.click('#r-inspector [data-insp-folder="kingdoms"] .r-insp-actions [data-action="rename"]');
    await bo.page.fill('dialog [data-field="category-name"]', "Realms");
    await bo.page.click('dialog [data-action="confirm-category"]');
  });
  check(K, "the editor renamed the owner's category", cats().some((k) => k.id === "kingdoms" && k.name === "Realms"));
  await bo.ctx.close();
});

/* ═════════════ 5. Transferring who created a region ═════════════ */
const T = "transfer";
await step(T, "only the owner and admins can hand a map over", async () => {
  const ann = await open("carto-ann");
  await ann.page.goto(`${ADMIN}#regions`);
  await ann.page.waitForSelector("#regions .rrow", { timeout: 15000 });
  await pickRegion(ann.page, "landmark-disc");
  check(T, "a contributor has no Transfer button", (await ann.page.locator('[data-region="landmark-disc"] [data-action="transfer"]').count()) === 0);
  const bo = await open("drafter-bo");
  await bo.page.goto(`${ADMIN}#regions`);
  await bo.page.waitForSelector("#regions .rrow", { timeout: 15000 });
  await pickRegion(bo.page, "landmark-disc");
  check(T, "an editor has no Transfer button", (await bo.page.locator('[data-region="landmark-disc"] [data-action="transfer"]').count()) === 0);
  const r = await forceCommit(bo.page, { path: "content/regions/landmark-disc.json", content: JSON.stringify({ ...regionOn("landmark-disc"), properties: { ...regionOn("landmark-disc").properties, createdBy: { id: 5003, login: "drafter-bo" }, updatedBy: { id: 5003, login: "drafter-bo" } } }) + "\n" });
  check(T, "API refuses an editor taking a map over", r.status === 403 && /owner or an admin/.test(r.body.message), `${r.status} ${r.body.message}`);
  await ann.ctx.close();
  await bo.ctx.close();
  const { ctx, page } = await open("e2e-user");
  await page.goto(`${ADMIN}#regions`);
  await page.waitForSelector("#regions .rrow", { timeout: 15000 });
  const n = mock.log.length;
  await pickRegion(page, "landmark-disc");
  await page.click('[data-region="landmark-disc"] [data-action="more"]');
  await pickRegion(page, "landmark-disc");
  await page.click('[data-region="landmark-disc"] [data-action="transfer"]');
  await page.waitForSelector("dialog[open] select");
  await page.selectOption("dialog[open] select", { label: "drafter-bo" });
  await page.click("dialog[open] .dlg-foot button:not(.ghost)");
  await waitFor(page, async () => mock.log.length > n);
  const t = regionOn("landmark-disc");
  check(T, "an admin hands it to drafter-bo; only the creator changes", t.properties.createdBy?.login === "drafter-bo" && t.properties.updatedBy?.login === "e2e-user", `${t.properties.createdBy?.login} / ${t.properties.updatedBy?.login}`);
  await ctx.close();
});

const O = "owner";
await step(O, "owner sees everything; a removed person is locked out", async () => {
  const { ctx, page } = await open("Flanz1");
  await page.goto(ADMIN);
  await page.waitForSelector("#tab-regions", { state: "visible", timeout: 15000 });
  check(O, "owner gets all three tabs", (await visible(page, "#tab-btn-maps")) && (await visible(page, "#tab-btn-regions")) && (await visible(page, "#tab-btn-users")));
  // Remove drafter-bo; their open session can't save any more.
  const bo = await open("drafter-bo");
  await bo.page.goto(`${ADMIN}#regions`);
  await bo.page.waitForSelector("#regions .rrow", { timeout: 15000 });
  await page.goto(`${ADMIN}#users`);
  await page.waitForSelector('#users [data-user="drafter-bo"]', { timeout: 15000 });
  await page.click('#users [data-user="drafter-bo"] [data-action="remove-user"]');
  const n = mock.log.length;
  await page.click("#users-save");
  await waitFor(page, async () => mock.log.length > n);
  check(O, "removed from access.json", !access().users.some((u) => u.login === "drafter-bo"));
  const r = await forceCommit(bo.page, { path: "content/regions/landmark-disc.json", delete: true });
  check(O, "a removed person's save is refused at once", r.status === 403, `${r.status} ${r.body.message}`);
  await bo.ctx.close();
  await ctx.close();
});

/* ═════════════ 6. Suggested changes ═════════════ */
const G = "suggest";
const sugCount = (page, list) => page.locator(`#suggestions [data-list="${list}"] [data-suggestion]`).count();
await step(G, "a contributor suggests a change; the owner reviews, accepts and declines", async () => {
  const ann = await open("carto-ann");
  await ann.page.goto(`${ADMIN}#regions`);
  await ann.page.waitForSelector("#regions .rrow", { timeout: 15000 });
  const headBefore = mock.refs.get("main");
  await pickRegion(ann.page, "provinces");
  await ann.page.click('[data-region="provinces"] [data-action="suggest-changes"]');
  await ann.page.waitForSelector("dialog.editor[open]");
  check(G, "the editor says it's a suggestion", /Suggest changes to provinces/.test((await ann.page.textContent("dialog.editor h2")) ?? "") && /Send suggestion/.test((await ann.page.textContent("dialog.editor .ed-save")) ?? ""));
  // Nothing changed yet: sending is refused with a hint.
  await ann.page.click("dialog.editor .ed-save");
  await ann.page.waitForSelector("dialog.editor .ed-msg.error");
  check(G, "an unchanged map can't be sent", /Change something first/.test((await ann.page.textContent("dialog.editor .ed-msg")) ?? ""));
  // Change the colour, then send.
  await ann.page.evaluate(() => {
    const c = document.querySelector('dialog.editor input[name="color"]');
    c.value = "#12ab34";
    c.dispatchEvent(new Event("input", { bubbles: true }));
    c.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await ann.page.click("dialog.editor .ed-save");
  await ann.page.waitForSelector("dialog.small-dlg textarea");
  await ann.page.fill("dialog.small-dlg textarea", "greener please");
  await ann.page.click("dialog.small-dlg .dlg-foot button:not(.ghost)");
  await waitFor(ann.page, async () => /Suggestion sent/.test((await ann.page.textContent("dialog.editor .ed-msg")) ?? ""));
  check(G, "sent without touching the repository", /Suggestion sent/.test((await ann.page.textContent("dialog.editor .ed-msg")) ?? "") && mock.refs.get("main") === headBefore);
  await ann.page.click("dialog.editor .pv-head button.ghost");
  await waitFor(ann.page, async () => (await sugCount(ann.page, "mine")) === 1);
  check(G, "the sender sees it under Your suggestions, waiting", (await sugCount(ann.page, "mine")) === 1 && /waiting/.test((await ann.page.textContent("#suggestions")) ?? ""));
  await ann.page.screenshot({ path: path.join(OUT, "suggest-sender.png"), fullPage: true });

  // Someone who may not edit provinces sees nothing; the owner sees it with Review and Decline.
  const simon = await open("LoopSimon");
  // The list loads the suggestions after the map rows (regions.ts doesn't wait for them): wait for that answer, and the
  // panel drawn from it, before looking, or the check passes before anything could show.
  const proposals = simon.page.waitForResponse((r) => r.request().method() === "GET" && new URL(r.url()).pathname === "/proposals", { timeout: 15000 }).catch(() => null);
  await simon.page.goto(`${ADMIN}#regions`);
  await simon.page.waitForSelector("#regions .rrow", { timeout: 15000 });
  const answer = await proposals;
  await simon.page.waitForTimeout(300);
  check(G, "a person who can't edit that map doesn't see the suggestion", answer?.status() === 200 && (await sugCount(simon.page, "review")) === 0 && (await sugCount(simon.page, "mine")) === 0, `proposals ${answer?.status() ?? "never answered"}`);
  await simon.ctx.close();

  const owner = await open("Flanz1");
  await owner.page.goto(`${ADMIN}#regions`);
  await owner.page.waitForSelector("#suggestions [data-list=\"review\"] [data-suggestion]", { timeout: 15000 });
  check(G, "the owner sees it to review, with the note", /carto-ann suggests changes to provinces/.test((await owner.page.textContent("#suggestions")) ?? "") && /greener please/.test((await owner.page.textContent("#suggestions")) ?? ""));
  await pickRegion(owner.page, "provinces");
  check(G, "the map card shows a badge", /1 suggestion/.test((await owner.page.textContent('[data-region="provinces"]')) ?? ""));
  await owner.page.click('#suggestions [data-action="review"]');
  await owner.page.waitForSelector("dialog.editor[open]");
  check(G, "Review opens the editor on the suggestion, with Accept and Decline", /Suggestion from carto-ann/.test((await owner.page.textContent("dialog.editor h2")) ?? "") && /Accept suggestion/.test((await owner.page.textContent("dialog.editor .ed-save")) ?? "") && (await owner.page.locator('dialog.editor [data-act="decline-suggestion"]').count()) === 1);
  check(G, "the editor shows the suggestion and the note", /greener please/.test((await owner.page.textContent("dialog.editor .ed-msg")) ?? ""));
  await owner.page.screenshot({ path: path.join(OUT, "suggest-review.png") });
  const n = mock.log.length;
  await owner.page.click("dialog.editor .ed-save");
  await waitFor(owner.page, async () => mock.log.length > n);
  const acc = regionOn("provinces");
  check(G, "accepting saves the suggested version as the owner", acc.properties.color === "#12ab34" && acc.properties.updatedBy?.login === "Flanz1" && !acc.properties.createdBy, JSON.stringify([acc.properties.color, acc.properties.updatedBy, acc.properties.createdBy]));
  check(G, "…in one commit that names the suggester", /carto-ann's suggestion for map provinces/.test(mock.commits.get(mock.refs.get("main")).message ?? ""));
  await waitFor(owner.page, async () => (await sugCount(owner.page, "review")) === 0);
  check(G, "…and the suggestion leaves the owner's list", (await sugCount(owner.page, "review")) === 0);
  await owner.page.click("dialog.editor .pv-head button.ghost");
  await waitFor(ann.page, async () => true);
  await ann.page.reload();
  await ann.page.waitForSelector("#regions .rrow", { timeout: 15000 });
  await waitFor(ann.page, async () => /accepted by Flanz1/.test((await ann.page.textContent("#suggestions")) ?? ""));
  check(G, "the sender sees it was accepted", /accepted by Flanz1/.test((await ann.page.textContent("#suggestions")) ?? ""));
  await ann.page.click('#suggestions [data-action="clear"]');
  await waitFor(ann.page, async () => (await sugCount(ann.page, "mine")) === 0);
  check(G, "and can clear it away", (await sugCount(ann.page, "mine")) === 0);

  // A second suggestion, declined with a reason.
  await pickRegion(ann.page, "provinces");
  await ann.page.click('[data-region="provinces"] [data-action="suggest-changes"]');
  await ann.page.waitForSelector("dialog.editor[open]");
  await ann.page.evaluate(() => {
    const c = document.querySelector('dialog.editor input[name="color"]');
    c.value = "#ff00ff";
    c.dispatchEvent(new Event("input", { bubbles: true }));
    c.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await ann.page.click("dialog.editor .ed-save");
  await ann.page.waitForSelector("dialog.small-dlg textarea");
  await ann.page.click("dialog.small-dlg .dlg-foot button:not(.ghost)");
  await waitFor(ann.page, async () => /Suggestion sent/.test((await ann.page.textContent("dialog.editor .ed-msg")) ?? ""));
  await ann.page.click("dialog.editor .pv-head button.ghost");
  await owner.page.reload();
  await owner.page.waitForSelector('#suggestions [data-list="review"] [data-suggestion]', { timeout: 15000 });
  await owner.page.click('#suggestions [data-action="decline"]');
  await owner.page.waitForSelector("dialog.small-dlg textarea");
  await owner.page.fill("dialog.small-dlg textarea", "too pink");
  await owner.page.click("dialog.small-dlg .dlg-foot button:not(.ghost)");
  await waitFor(owner.page, async () => (await sugCount(owner.page, "review")) === 0);
  check(G, "declining removes it from the owner's list and leaves the map alone", (await sugCount(owner.page, "review")) === 0 && regionOn("provinces").properties.color === "#12ab34");
  await ann.page.reload();
  await ann.page.waitForSelector("#regions .rrow", { timeout: 15000 });
  await waitFor(ann.page, async () => /declined by Flanz1: too pink/.test((await ann.page.textContent("#suggestions")) ?? ""));
  check(G, "the sender sees the decline and the reason", /declined by Flanz1: too pink/.test((await ann.page.textContent("#suggestions")) ?? ""));
  check(G, "no page errors", ann.errors.length === 0 && owner.errors.length === 0, [...ann.errors, ...owner.errors].join(" | ") || "none");
  await owner.ctx.close();
  await ann.ctx.close();
});

await browser.close();
site.close();
await finish(OUT, { results, sessionCheck: !!(await sessionFor("Flanz1")) });
