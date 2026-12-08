// e2e-suite: roots=ADMIN weight=1
/**
 * Browser checks for changing a region's id (More… → Change id… on the Regions tab), in headless Chromium.
 *
 *   npm run e2e -- rename
 *
 * The dialog warns that old embeds break and keeps Rename off until the id is valid, free and the box is ticked;
 * renaming moves the file (new id inside it, old file gone), updates a region that shows it as an underlay and the
 * folder that lists it, and the card appears under the new id with a note. A contributor can't change someone
 * else's region.
 *
 * Runs against the mock GitHub and admin API (no live data). Screenshots and report.json go to .e2e/rename/.
 */
import { mkdir } from "node:fs/promises";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { makeFixture } from "./lib/fixture.mjs";
import { MockGitHub } from "./lib/mock-github.mjs";
import { port } from "./lib/ports.mjs";
import { pickRegion } from "./lib/regions-ui.mjs";
import { ADMIN_API, useAdminApi } from "./admin-api.mjs";
import { adminPages, branchReader, commitWaiter, launchBrowser, recorder, serveDir } from "./lib/harness.mjs";

const OUT = path.resolve(".e2e/rename");
const BRANCH = "test/rename";
const SITE = `http://localhost:${port(4173)}`;
await mkdir(OUT, { recursive: true });

const { check, finish } = recorder();

const dir = await makeFixture({ quiet: true });
const regionsDir = path.join(dir, "content/regions");
const base = JSON.parse(readFileSync(path.join(regionsDir, "big-ring.json"), "utf8"));
const other = structuredClone(base);
other.id = "shows-ring";
other.properties.layerGroups = [{ name: "Rings", regions: [{ id: "big-ring" }] }];
writeFileSync(path.join(regionsDir, "shows-ring.json"), JSON.stringify(other));
writeFileSync(path.join(dir, "content/categories.json"), JSON.stringify({ categories: [{ id: "rings", name: "Rings", regions: ["big-ring"] }] }));
const accessFile = path.join(dir, "content/access.json");
const access = JSON.parse(readFileSync(accessFile, "utf8"));
access.users.push({ id: 5002, login: "carto-ann", permissions: ["regions"] });
writeFileSync(accessFile, JSON.stringify(access, null, 2) + "\n");
execFileSync("npm", ["run", "build"], { shell: process.platform === "win32", cwd: dir, env: { ...process.env, VITE_CONTENT_BRANCH: BRANCH }, stdio: "pipe" });
const DIST = path.join(dir, "dist");

const site = serveDir(DIST, port(4173));

const browser = await launchBrowser();
const mock = new MockGitHub({ root: dir, branches: ["main", BRANCH] });
const ID = "big-ring";
const FILE = `content/regions/${ID}.json`;
const onBranch = branchReader(mock, BRANCH);
const waitCommit = commitWaiter(mock);
const adminPage = adminPages({ browser, mock, useAdminApi, site: SITE, branch: BRANCH });

try {
  const owner = await adminPage("Flanz1");
  const { page } = owner;
  const card = (id) => page.locator(`#regions .rcard[data-region="${id}"]`);
  await pickRegion(page, ID);
  // Rename… changes only the display name: one commit, same id and file.
  {
    const n = mock.log.length;
    await page.click(`#regions .rcard[data-region="${ID}"] [data-action="more"]`);
    await page.locator(`.rmenu[data-region="${ID}"] button:has-text("Rename")`).click();
    const nd = page.locator("dialog.name-dlg[open]");
    await nd.waitFor();
    check("Rename… opens a name dialog with Save off until the name changes", await nd.locator('[data-action="name-save"]').isDisabled());
    await nd.locator('input[name="display-name"]').fill("The Big Ring Union");
    await page.screenshot({ path: path.join(OUT, "rename-name-1440.png") });
    await page.setViewportSize({ width: 375, height: 800 });
    await page.screenshot({ path: path.join(OUT, "rename-name-375.png") });
    await page.setViewportSize({ width: 1440, height: 900 });
    await nd.locator('[data-action="name-save"]').click();
    await waitCommit(page, n);
    const f = onBranch(FILE);
    check("the name is saved with its capitals, the id and file are unchanged", f?.id === ID && f.properties.name === "The Big Ring Union" && mock.log.length === n + 1, JSON.stringify(f?.properties.name));
    check("the list shows the new name", (await page.locator(`#regions .rrow[data-region="${ID}"] .rrow-name`).textContent()) === "The Big Ring Union");
    await pickRegion(page, ID);
  }
  // Maps: Rename… changes only the map's name.
  {
    await page.goto(`${SITE}/admin/#maps`);
    await page.waitForSelector('#maps [data-action="rename-map"]', { timeout: 15000 });
    const btn = page.locator('#maps [data-action="rename-map"]').first();
    const mapId = await btn.getAttribute("data-map");
    const n = mock.log.length;
    await btn.click();
    const nd = page.locator("dialog.name-dlg[open]");
    await nd.waitFor();
    await nd.locator('input[name="display-name"]').fill("Inara, Second Age");
    await nd.locator('[data-action="name-save"]').click();
    await waitCommit(page, n);
    const f = onBranch(`content/maps/${mapId}.json`);
    check("a map's name changes, its id and sizes stay", f?.id === mapId && f.name === "Inara, Second Age" && !!f.sizes, JSON.stringify(f?.name));
    await page.goto(`${SITE}/admin/#regions`);
    await page.waitForSelector("#regions .rrow", { timeout: 15000 });
    await pickRegion(page, ID);
  }
  await page.click(`#regions .rcard[data-region="${ID}"] [data-action="more"]`);
  await page.locator(`.rmenu[data-region="${ID}"] button:has-text("Change id")`).click();
  const dlg = page.locator("dialog.rename-dlg[open]");
  await dlg.waitFor();
  const go = dlg.locator('[data-action="rename-go"]');
  check("the dialog warns that old embeds break", /stop working/.test(await dlg.locator('[role="note"]').textContent()));
  check("it names the map that will be updated", /shows-ring/.test(await dlg.locator('[data-role="rename-refs"]').textContent()));
  check("Rename is off while the id is unchanged", await go.isDisabled());
  const field = dlg.locator('[data-role="new-id"]');
  await field.fill("Bad Id");
  check("an invalid id shows an error and keeps Rename off", (await dlg.locator('[data-role="rename-error"]').textContent()).length > 0 && (await go.isDisabled()));
  await field.fill("shows-ring");
  check("a taken id is refused", /taken/.test(await dlg.locator('[data-role="rename-error"]').textContent()) && (await go.isDisabled()));
  await field.fill("small-ring");
  check("a free id still needs the box ticked", (await go.isDisabled()) && /Tick the box/.test((await go.getAttribute("title")) ?? ""));
  check("the new embed address is shown", /v\/[^/]+\/\?region=small-ring/.test(await dlg.locator('[data-role="new-url"]').textContent()));
  await page.screenshot({ path: path.join(OUT, "dialog.png") });
  await dlg.locator("#rename-ack").check();
  check("ticking the box enables Rename", !(await go.isDisabled()));
  const n0 = mock.log.length;
  await go.click();
  await waitCommit(page, n0 + 1);
  const moved = onBranch("content/regions/small-ring.json");
  check("the map is saved under the new id, the old file is gone", moved?.id === "small-ring" && !onBranch(FILE) && moved.properties.updatedBy.login === "Flanz1" && moved.geometry.coordinates[0].length > 1000);
  check("a map that showed it now shows the new id", onBranch("content/regions/shows-ring.json")?.properties.layerGroups?.[0]?.regions?.[0]?.id === "small-ring");
  check("the folder lists the new id", JSON.stringify(onBranch("content/categories.json")?.categories?.[0]?.regions) === '["small-ring"]');
  await page.waitForSelector('#regions .rrow[data-region="small-ring"]', { timeout: 15000 });
  check("the card shows under the new id with a note about the old embeds", (await card(ID).count()) === 0 && /Renamed from big-ring/.test(await card("small-ring").locator("[data-renamed]").textContent()));
  const ann = await adminPage("carto-ann");
  await pickRegion(ann.page, "small-ring");
  await ann.page.click(`#regions .rcard[data-region="small-ring"] [data-action="more"]`);
  const changeIdBtn = ann.page.locator(`.rmenu[data-region="small-ring"] button:has-text("Change id")`);
  check("a contributor can't change the id of someone else's map", (await changeIdBtn.count()) === 1 && (await changeIdBtn.isDisabled()), `${await changeIdBtn.count()} button(s)`);
  check("…nor rename it", await ann.page.locator(`.rmenu[data-region="small-ring"] button:has-text("Rename")`).isDisabled());
  // Straight to the admin API, as a curious contributor might: the same move Change id makes (old file out, new in).
  const headBefore = mock.refs.get(BRANCH);
  const tried = await ann.page.evaluate(
    async ({ api, repo, branch, from, to, content }) => {
      const t = sessionStorage.getItem("wge-admin-session");
      const go = async (method, p, body) => {
        const r = await fetch(`${api}/gh/repos/${repo}${p}`, { method, headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
        const b = await r.json().catch(() => ({}));
        if (r.status >= 300) throw { status: r.status, message: b.message };
        return b;
      };
      try {
        const head = (await go("GET", `/git/ref/heads/${branch}`)).object.sha;
        const tree = (await go("GET", `/git/commits/${head}`)).tree.sha;
        const blob = (await go("POST", "/git/blobs", { content: btoa(unescape(encodeURIComponent(content))), encoding: "base64" })).sha;
        const t2 = (await go("POST", "/git/trees", { base_tree: tree, tree: [{ path: from, mode: "100644", type: "blob", sha: null }, { path: to, mode: "100644", type: "blob", sha: blob }] })).sha;
        const c = (await go("POST", "/git/commits", { message: "forced rename", tree: t2, parents: [head] })).sha;
        await go("PATCH", `/git/refs/heads/${branch}`, { sha: c, force: false });
        return { status: 200 };
      } catch (e) {
        return e.status ? e : { status: 0, message: String(e) };
      }
    },
    { api: ADMIN_API, repo: mock.repo, branch: BRANCH, from: "content/regions/small-ring.json", to: "content/regions/ann-ring.json", content: JSON.stringify({ ...moved, id: "ann-ring" }) },
  );
  check("…and the admin API refuses the move", tried.status === 403 && mock.refs.get(BRANCH) === headBefore && !!onBranch("content/regions/small-ring.json") && !onBranch("content/regions/ann-ring.json"), `${tried.status} ${tried.message ?? ""}`);
  await ann.ctx.close();
  check("no errors in the admin page", owner.errors.length === 0, owner.errors.join(" | "));
  await owner.ctx.close();
} catch (e) {
  check("ran to the end", false, `threw: ${(e && e.message) || e}`.slice(0, 400));
}

await browser.close();
site.close();
await finish(OUT);
