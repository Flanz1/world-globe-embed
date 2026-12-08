// e2e-suite: roots=ADMIN weight=6
/**
 * Browser checks for saving lots of regions at once from "Edit together" / a linked combined region, in
 * headless Chromium, signed in as an editor (not the owner), against the real admin API in front of the
 * mocked GitHub.
 *
 *   npm run e2e -- live-many
 *
 * 22 small regions. A save that changes 20 of them is split into commits the admin API accepts (16 files
 * each for an editor), nothing is lost, and the linked region goes in the last one. Exits non-zero if any check fails.
 */
import { mkdir } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { SLOT, MAP, makeFixture } from "./lib/fixture.mjs";
import { MockGitHub } from "./lib/mock-github.mjs";
import { useAdminApi } from "./admin-api.mjs";
import { port } from "./lib/ports.mjs";
import { pickRegion, selectionAct } from "./lib/regions-ui.mjs";
import { box, launchBrowser, recorder, serveDir } from "./lib/harness.mjs";

const OUT = path.resolve(".e2e/live-many");
const BRANCH = "test/live-many";
const SITE = `http://localhost:${port(4173)}`;
const E = "many";
await mkdir(OUT, { recursive: true });

const { check, step, finish } = recorder({ grouped: true });

const ME = { id: 5001, login: "e2e-user" };
const dir = await makeFixture({ quiet: true });
writeFileSync(
  path.join(dir, "content/access.json"),
  JSON.stringify({ $schema: "../schema/access.schema.json", users: [{ id: 45669787, login: "Flanz1", permissions: ["maps", "regions", "editOthers", "deleteOthers", "users"] }, { ...ME, permissions: ["regions"] }] }, null, 2) + "\n",
);
const N = 22;
const ids = Array.from({ length: N }, (_, i) => `many-${String(i).padStart(2, "0")}`);
ids.forEach((id, i) => {
  const w = 20 + (i % 11) * 12;
  const s = -60 + Math.floor(i / 11) * 14;
  writeFileSync(
    path.join(dir, `content/regions/${id}.json`),
    JSON.stringify({ $schema: "../../schema/region.schema.json", type: "Feature", id, properties: { slot: SLOT.slug, map: MAP.id, color: "#c0392b", fillOpacity: 0.3, label: true, partLabels: [`P ${i}`], created: "2026-11-12T12:00:00Z", createdBy: ME, updated: "2026-11-12T12:00:00Z", updatedBy: ME }, geometry: { type: "Polygon", coordinates: [box(w, s, w + 8, s + 10)] } }, null, 2) + "\n",
  );
});
execFileSync("npm", ["run", "build"], { shell: process.platform === "win32", cwd: dir, env: { ...process.env, VITE_CONTENT_BRANCH: BRANCH }, stdio: "pipe" });

const DIST = path.join(dir, "dist");
const server = serveDir(DIST, port(4173));

const browser = await launchBrowser();
const mock = new MockGitHub({ root: dir, branches: ["main", BRANCH] });
const mainAtStart = mock.refs.get("main");
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
await ctx.route("https://api.github.com/**", (r) => mock.handle(r));
await useAdminApi(ctx, mock, { branch: BRANCH, as: ME.login });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && !/^Failed to load resource/.test(m.text()) && errors.push(m.text()));
page.on("dialog", (d) => d.dismiss());

const read = (id) => JSON.parse(mock.read(BRANCH, `content/regions/${id}.json`) ?? "null");
const state = () => page.evaluate(() => document.querySelector("dialog.editor").wgeEditor.state());
const msg = () => page.textContent("dialog.editor .ed-msg");
async function saveAll(commits) {
  const n0 = mock.log.length;
  await page.click("dialog.editor .ed-save");
  const t0 = Date.now();
  while (mock.log.length < n0 + commits && Date.now() - t0 < 60000) await page.waitForTimeout(150);
  await page.waitForTimeout(600);
  return mock.log.slice(n0);
}
/** Save with nothing changed: waits for "Nothing to save" (cleared first) and a moment for a stray commit, not saveAll's full minute. */
async function saveNothing() {
  const n0 = mock.log.length;
  await page.evaluate(() => (document.querySelector("dialog.editor .ed-msg").textContent = ""));
  await page.click("dialog.editor .ed-save");
  await page.waitForFunction(() => /Nothing to save/.test(document.querySelector("dialog.editor .ed-msg")?.textContent ?? ""), null, { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(800);
  return { commits: mock.log.slice(n0), msg: (await msg()) ?? "" };
}
async function openTogether(picked, link) {
  await page.goto(`${SITE}/admin/#regions`);
  await page.waitForSelector(`#regions .rrow[data-region="${ids[0]}"]`, { timeout: 20000 });
  // Tick the maps in the list, then Combine… (linked) or Edit together on the selection bar.
  await selectionAct(page, picked, link ? "bulk-combine" : "bulk-together");
  if (link) {
    await page.waitForSelector("dialog.combine-dlg[open]");
    await page.check('dialog.combine-dlg input[name="keep-linked"]');
    await page.fill("dialog.combine-dlg input[type=text]", link);
    await page.click('dialog.combine-dlg [data-action="combine"]');
  }
  await page.waitForSelector("dialog.editor[open]");
  await page.waitForTimeout(1200);
}
async function relabelAll(tag) {
  const s = await state();
  for (let p = 0; p < s.parts.length; p++) await page.fill(`dialog.editor input[data-part-label="${p}"]`, `${tag} ${s.owners[p]}`);
}

const twenty = ids.slice(0, 20);
await step(E, "edit together: 20 changed maps", async () => {
  await openTogether(twenty, null);
  await relabelAll("T");
  const c = await saveAll(2);
  const paths = c.flatMap((x) => x.changes.map((ch) => ch.path));
  check(E, "saved as commits of at most 16 files each", c.length === 2 && c.every((x) => x.changes.length <= 16), c.map((x) => x.changes.length).join("+") + " " + (await msg()));
  check(E, "all 20 maps are in them, once", new Set(paths).size === 20 && paths.length === 20);
  check(E, "every map has its new label", twenty.every((id) => read(id).properties.partLabels[0] === `T ${id}`));
  check(E, "the other two are untouched", ids.slice(20).every((id) => read(id).properties.partLabels[0].startsWith("P ")));
  check(E, "the editor says it's saved", /Saved 20 maps in 2 commits/.test(await msg()), await msg());
  await page.click("dialog.editor .pv-head button.ghost");
});

await step(E, "linked map over 20 maps", async () => {
  await openTogether(twenty, "many-link");
  let c = await saveAll(1);
  check(E, "a new linked map is written on its own", c.length === 1 && c[0].changes.length === 1 && read("many-link")?.properties.linked.length === 20, JSON.stringify(c.map((x) => x.changes.map((y) => y.path))));
  await page.click("dialog.editor .pv-head button.ghost");
  await pickRegion(page, "many-link");
  await page.click('#regions .rcard[data-region="many-link"] [data-action="edit"]');
  await page.waitForSelector("dialog.editor[open]");
  await page.waitForTimeout(1200);
  await relabelAll("L");
  c = await saveAll(2);
  const last = c.at(-1)?.changes.map((x) => x.path) ?? [];
  check(E, "20 maps + the linked map: 2 commits, the linked map in the last", c.length === 2 && c.every((x) => x.changes.length <= 16) && last.includes("content/regions/many-link.json"), c.map((x) => x.changes.length).join("+"));
  check(E, "every map and the snapshot have the new labels", twenty.every((id) => read(id).properties.partLabels[0] === `L ${id}`) && read("many-link").properties.partLabels.every((l) => l.startsWith("L ")));
  const z = await saveNothing();
  check(E, "saving again finds nothing to do", z.commits.length === 0 && /Nothing to save/.test(z.msg), z.msg);
  await page.click("dialog.editor .pv-head button.ghost");
});

check(E, "main untouched", mock.refs.get("main") === mainAtStart);
check(E, "no errors in the admin page", errors.length === 0, errors.join(" | ") || "none");

await browser.close();
server.close();
await finish(OUT);
