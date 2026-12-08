// e2e-suite: roots=ADMIN weight=3
/**
 * Browser checks for the Maps tab's keyboard shortcuts, in headless Chromium.
 *
 *   npm run e2e -- maps-keys
 *
 * `/` focuses Search maps (and never types into it), N is New map (with several slots: the slot menu), ? and the ⋮
 * menu's Keyboard shortcuts… open the dialog (focus goes back where it was), Delete asks first and does nothing when the
 * person may not delete. The list is one Tab stop; ↑ ↓ → ← Home End move focus only (they never pick), folders open and
 * close, Space ticks, Esc leaves the ticks. Focus stays on the same row across a redraw. Grid view walks the tiles.
 * Nothing fires while typing, with a dialog or menu open, with Ctrl / Alt / Meta held, on another tab or on the editor
 * page, and arrows with the focus outside the list leave the page's scrolling alone.
 *
 * Runs against the mock GitHub and admin API. Screenshots and report.json go to .e2e/maps-keys/.
 */
import { mkdir } from "node:fs/promises";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { makeFixture } from "./lib/fixture.mjs";
import { MockGitHub } from "./lib/mock-github.mjs";
import { port } from "./lib/ports.mjs";
import { pickRegion } from "./lib/regions-ui.mjs";
import { useAdminApi } from "./admin-api.mjs";
import { adminPages, launchBrowser, recorder, serveDir } from "./lib/harness.mjs";

const OUT = path.resolve(".e2e/maps-keys");
const BRANCH = "test/maps-keys";
const SITE = `http://localhost:${port(4173)}`;
await mkdir(OUT, { recursive: true });

const { check, step, finish } = recorder({ grouped: true });

const dir = await makeFixture({ quiet: true });
const regionsDir = path.join(dir, "content/regions");
const disc = JSON.parse(readFileSync(path.join(regionsDir, "landmark-disc.json"), "utf8"));
const copies = (prefix, n) =>
  Array.from({ length: n }, (_, i) => {
    const id = `${prefix}-${String(i).padStart(2, "0")}`;
    writeFileSync(path.join(regionsDir, `${id}.json`), JSON.stringify({ ...disc, id, properties: { ...disc.properties, name: `${prefix} ${i}` } }, null, 2) + "\n");
    return id;
  });
const subs = copies("sub", 3);
const more = copies("more", 14);
// Folders: Lands (two maps and a subfolder with three) and More (fourteen, so the Grid view has more than one row of tiles).
writeFileSync(
  path.join(dir, "content/categories.json"),
  JSON.stringify(
    {
      categories: [
        { id: "lands", name: "Lands", regions: ["big-ring", "landmark-disc"] },
        { id: "inner", name: "Inner", parent: "lands", regions: subs },
        { id: "more", name: "More", regions: more },
      ],
    },
    null,
    2,
  ) + "\n",
);
// Someone else made landmark-disc, and drafter-bo may not delete other people's maps.
const ANN = { id: 5002, login: "carto-ann" };
disc.properties.createdBy = ANN;
writeFileSync(path.join(regionsDir, "landmark-disc.json"), JSON.stringify(disc, null, 2) + "\n");
writeFileSync(
  path.join(dir, "content/access.json"),
  JSON.stringify(
    {
      $schema: "../schema/access.schema.json",
      users: [
        { id: 45669787, login: "Flanz1", permissions: ["maps", "regions", "editOthers", "deleteOthers", "users"] },
        { id: 5002, login: "carto-ann", permissions: ["regions"] },
        { id: 5003, login: "drafter-bo", permissions: ["regions", "editOthers"] },
      ],
    },
    null,
    2,
  ) + "\n",
);
execFileSync("npm", ["run", "build"], { shell: process.platform === "win32", cwd: dir, env: { ...process.env, VITE_CONTENT_BRANCH: BRANCH }, stdio: "pipe" });
const site = serveDir(path.join(dir, "dist"), port(4173));
const browser = await launchBrowser({ gl: false });
const mock = new MockGitHub({ root: dir, branches: ["main", BRANCH] });
const adminPage = adminPages({ browser, mock, useAdminApi, site: SITE, branch: BRANCH });
const storage = { "globe-admin-collapsed-folders": "[]" };

const K = "keys";
const D = "dialog";
const T = "tab stop";
const N = "moving";
const F = "folders";
const X = "ticking";
const R = "redraw";
const G = "grid";
const B = "blocked";
const P = "permission";

/** Presses a key and lets the page settle. */
const press = async (p, key) => {
  await p.keyboard.press(key);
  await p.waitForTimeout(80);
};
/** The focused list item as `r:<id>` / `f:<id>` (else its id or tag). */
const active = (p) =>
  p.evaluate(() => {
    const a = document.activeElement;
    if (!a) return "";
    return a.dataset?.pick !== undefined ? `r:${a.dataset.pick}` : a.dataset?.pickFolder !== undefined ? `f:${a.dataset.pickFolder}` : a.id || a.tagName;
  });
/** The rows (r:) and folder heads (f:) on screen in `root`, top to bottom. */
const shown = (p, root = "#r-tree") =>
  p.evaluate(
    (r) =>
      [...document.querySelectorAll(`${r} [data-pick], ${r} [data-pick-folder]`)]
        .filter((e) => e.getClientRects().length)
        .map((e) => (e.dataset.pick !== undefined ? `r:${e.dataset.pick}` : `f:${e.dataset.pickFolder}`)),
    root,
  );
const focusItem = (p, key, root = "#r-tree") =>
  p.evaluate(
    ([k, r]) => {
      const [kind, ...id] = k.split(":");
      const sel = kind === "r" ? `[data-pick="${CSS.escape(id.join(":"))}"]` : `[data-pick-folder="${CSS.escape(id.join(":"))}"]`;
      document.querySelector(`${r} ${sel}`).focus();
    },
    [key, root],
  );
const inTree = (p, root = "#r-tree") => p.evaluate((r) => !!document.activeElement?.closest(r), root);
const dialogs = (p) => p.locator("dialog[open]").count();
const overview = (p) => p.locator("#r-inspector [data-insp-overview]").count();
const stops = (p, root = "#r-tree") => p.evaluate((r) => [...document.querySelectorAll(`${r} [data-pick], ${r} [data-pick-folder]`)].filter((e) => e.tabIndex === 0).length, root);
/** Records, in the page, which keys had their default action cancelled (after maps-keys.ts has seen them). */
const watchPrevented = (p) =>
  p.evaluate(() => {
    window.__prevented = [];
    document.addEventListener("keydown", (e) => e.defaultPrevented && window.__prevented.push(e.key));
  });
const prevented = (p) => p.evaluate(() => window.__prevented);

try {
  const { ctx, page, errors } = await adminPage("Flanz1", { storage });
  await page.waitForSelector('#r-tree [data-pick-folder="more"]', { timeout: 15000 });
  const hashAtStart = await page.evaluate(() => location.hash);
  await watchPrevented(page);

  await step(K, "/ , N and ? on the Maps screen", async () => {
    await page.evaluate(() => document.activeElement?.blur());
    await press(page, "/");
    check(K, "/ focuses Search maps", (await active(page)) === "r-search");
    check(K, "…and does not type into it", (await page.inputValue("#r-search")) === "");
    await page.fill("#r-search", "abc");
    await page.evaluate(() => document.querySelector("#r-new").focus());
    await press(page, "/");
    check(K, "/ selects the text already in the search", await page.evaluate(() => { const s = document.querySelector("#r-search"); return s.selectionStart === 0 && s.selectionEnd === 3; }));
    await page.keyboard.type("x/Nn?");
    check(K, "while typing in the search, / N n and ? are just letters, and nothing opens", (await page.inputValue("#r-search")) === "x/Nn?" && (await dialogs(page)) === 0 && (await page.locator(".rmenu:popover-open").count()) === 0, await page.inputValue("#r-search"));
    await page.fill("#r-search", "");
    await page.evaluate(() => document.activeElement?.blur());
    await page.locator("#r-search").evaluate((el) => el.dispatchEvent(new Event("input")));
    await press(page, "N");
    const slots = await page.locator(".rmenu:popover-open [data-new-slot]").count();
    check(K, "N is New map: with several slots it opens the menu of slots", slots >= 2, String(slots));
    await press(page, "Escape");
    await page.evaluate(() => document.activeElement?.blur());
    await press(page, "n");
    check(K, "a lower-case n does the same", (await page.locator(".rmenu:popover-open [data-new-slot]").count()) >= 2);
    await press(page, "Escape");
    const tips = await page.evaluate(() => ({ nt: document.querySelector("#r-new").title, nk: document.querySelector("#r-new").getAttribute("aria-keyshortcuts"), sk: document.querySelector("#r-search").getAttribute("aria-keyshortcuts"), st: document.querySelector("#r-search").title }));
    check(K, "New map and Search maps name their key in the tooltip and carry aria-keyshortcuts", /\(N\)/.test(tips.nt) && tips.nk === "N" && tips.sk === "/" && /\//.test(tips.st), JSON.stringify(tips));
  });

  await step(D, "the Keyboard shortcuts dialog", async () => {
    await page.evaluate(() => document.activeElement?.blur());
    await focusItem(page, "r:big-ring");
    await press(page, "?");
    check(D, "? opens the Keyboard shortcuts dialog", (await page.locator("dialog.keys-dlg[open] h2").textContent()) === "Keyboard shortcuts");
    const kbds = await page.locator("dialog.keys-dlg kbd").allTextContents();
    check(D, "…listing the keys (/, N, arrows, Home, End, Space, Enter, Delete, Esc, ?)", ["/", "N", "?", "↑", "↓", "→", "←", "Home", "End", "Space", "Enter", "Delete", "Esc"].every((k) => kbds.includes(k)), JSON.stringify(kbds));
    check(D, "…with Close in the header", (await page.locator("dialog.keys-dlg .pv-head button").textContent()) === "Close");
    await page.screenshot({ path: path.join(OUT, "dialog.png") });
    await press(page, "/");
    await press(page, "n");
    await press(page, "?");
    check(D, "with the dialog open, / N and ? do nothing", (await dialogs(page)) === 1 && (await page.locator(".rmenu:popover-open").count()) === 0 && (await active(page)) !== "r-search");
    await press(page, "Escape");
    check(D, "Esc closes it and focus goes back to the row that had it", (await dialogs(page)) === 0 && (await active(page)) === "r:big-ring", await active(page));
    await page.click('#r-more button[data-action="more"]');
    const items = await page.locator(".rmenu:popover-open button").allTextContents();
    check(D, "the ⋮ menu has Keyboard shortcuts…", items.includes("Keyboard shortcuts…"), JSON.stringify(items));
    await page.click('.rmenu:popover-open [data-action="keys"]');
    await page.waitForSelector("dialog.keys-dlg[open]");
    check(D, "…which opens the same dialog", (await page.locator("dialog.keys-dlg[open] h2").textContent()) === "Keyboard shortcuts");
    await page.click("dialog.keys-dlg .pv-head button");
    await page.waitForTimeout(150);
    check(D, "Close puts the focus back on the ⋮ button", await page.evaluate(() => document.activeElement === document.querySelector('#r-more button[data-action="more"]')));
    await page.click('#r-more button[data-action="more"]');
    await press(page, "?");
    check(D, "with the ⋮ menu open, ? does nothing", (await dialogs(page)) === 0);
    await press(page, "Escape");
  });

  await step(T, "the list is one Tab stop", async () => {
    check(T, "exactly one row or folder takes the Tab stop", (await stops(page)) === 1, String(await stops(page)));
    check(T, "checkboxes and folder arrows are out of the Tab order", await page.evaluate(() => [...document.querySelectorAll("#r-tree input.bulk-box, #r-tree .rfolder-toggle")].every((e) => e.tabIndex === -1)));
    await page.focus("#r-collapse");
    await press(page, "Tab");
    check(T, "Tab from Collapse all enters the list", await inTree(page), await active(page));
    await press(page, "ArrowDown");
    await press(page, "ArrowDown");
    const at = await active(page);
    await press(page, "Tab");
    check(T, "the next Tab leaves the list", !(await inTree(page)), await active(page));
    await press(page, "Shift+Tab");
    check(T, "Shift+Tab comes back to the row that had the focus", (await active(page)) === at && (await stops(page)) === 1, `${await active(page)} vs ${at}`);
  });

  await step(N, "arrows, Home and End move focus and pick nothing", async () => {
    const all = await shown(page);
    check(N, "the list shows folders and maps", all.length > 10 && all[0] === "f:lands", all.slice(0, 4).join(","));
    await focusItem(page, all[0]);
    await press(page, "ArrowDown");
    check(N, "↓ goes to the next visible row", (await active(page)) === all[1], `${await active(page)} vs ${all[1]}`);
    await press(page, "ArrowUp");
    check(N, "↑ goes back", (await active(page)) === all[0]);
    await press(page, "End");
    check(N, "End goes to the last row", (await active(page)) === all.at(-1), await active(page));
    await press(page, "ArrowDown");
    check(N, "↓ at the end stays put", (await active(page)) === all.at(-1));
    await press(page, "Home");
    check(N, "Home goes to the first row", (await active(page)) === all[0]);
    check(N, "none of it picked anything: the pane still shows the overview and the address is unchanged", (await overview(page)) === 1 && (await page.evaluate(() => location.hash)) === hashAtStart, await page.evaluate(() => location.hash));
    await page.screenshot({ path: path.join(OUT, "focus.png") });
    // Arrows with the focus outside the list leave the page alone.
    await page.focus("#r-new");
    const before = (await prevented(page)).length;
    await press(page, "ArrowDown");
    await press(page, "Home");
    await press(page, "End");
    check(N, "arrows, Home and End with the focus outside the list do nothing and are not cancelled", (await active(page)) === "r-new" && (await prevented(page)).length === before, JSON.stringify((await prevented(page)).slice(before)));
  });

  await step(F, "→ and ← on folders", async () => {
    await page.evaluate(() => document.activeElement?.blur());
    const kids = await page.evaluate(() => [...document.querySelectorAll('#r-tree .rfolder[data-category="lands"] > .rfolder-body [data-pick], #r-tree .rfolder[data-category="lands"] > .rfolder-body [data-pick-folder]')].map((e) => (e.dataset.pick !== undefined ? `r:${e.dataset.pick}` : `f:${e.dataset.pickFolder}`)));
    await focusItem(page, "f:lands");
    await press(page, "ArrowRight");
    check(F, "→ on an open folder goes to its first child", (await active(page)) === kids[0] && kids.includes("f:inner"), `${await active(page)} vs ${kids[0]}`);
    await press(page, "ArrowLeft");
    check(F, "← on a map goes up to its folder", (await active(page)) === "f:lands", await active(page));
    await press(page, "ArrowLeft");
    check(F, "← on an open folder closes it", await page.locator('#r-tree .rfolder[data-category="lands"]').evaluate((el) => el.classList.contains("closed")));
    check(F, "…and the focus stays on it", (await active(page)) === "f:lands");
    check(F, "…with the Tab stop still on a row that shows", (await stops(page)) === 1);
    const hidden = await shown(page);
    check(F, "its maps leave the list of rows", !hidden.includes("r:big-ring") && !hidden.includes("f:inner"));
    await press(page, "ArrowLeft");
    check(F, "← on a closed top-level folder stays put", (await active(page)) === "f:lands");
    await press(page, "ArrowDown");
    check(F, "↓ skips the closed folder's maps", (await active(page)) === "f:more", await active(page));
    await focusItem(page, "f:lands");
    await press(page, "ArrowRight");
    check(F, "→ on a closed folder opens it", !(await page.locator('#r-tree .rfolder[data-category="lands"]').evaluate((el) => el.classList.contains("closed"))));
    check(F, "…and stays on it", (await active(page)) === "f:lands");
    await focusItem(page, "f:inner");
    await press(page, "ArrowLeft");
    await press(page, "ArrowLeft");
    check(F, "← on a closed subfolder goes up to its folder", (await active(page)) === "f:lands", await active(page));
    await focusItem(page, "f:inner");
    await press(page, "ArrowRight");
    check(F, "→ opens the subfolder again", !(await page.locator('#r-tree .rfolder[data-category="inner"]').evaluate((el) => el.classList.contains("closed"))));
    check(F, "folding picked nothing", (await overview(page)) === 1);
  });

  await step(X, "Space ticks, Esc leaves", async () => {
    await focusItem(page, "r:big-ring");
    await press(page, " ");
    check(X, "Space on a map ticks it and the selection bar opens", (await page.isChecked('#r-tree .rrow[data-region="big-ring"] input.bulk-box')) && (await page.locator(".bulk-bar").isVisible()), await page.locator(".bulk-count").textContent());
    check(X, "…the focus stays on the row, and nothing was picked", (await active(page)) === "r:big-ring" && (await overview(page)) === 1);
    await press(page, "ArrowDown");
    await press(page, " ");
    check(X, "Space on another map ticks it too", /2/.test((await page.locator(".bulk-count").textContent()) ?? ""), await page.locator(".bulk-count").textContent());
    await press(page, " ");
    check(X, "Space again unticks it", /1/.test((await page.locator(".bulk-count").textContent()) ?? ""), await page.locator(".bulk-count").textContent());
    await press(page, "Escape");
    check(X, "Esc leaves the selection", !(await page.locator(".bulk-bar").isVisible()) && (await page.locator("#r-tree .rrow.selected").count()) === 0);
    await focusItem(page, "f:more");
    await press(page, " ");
    check(X, "Space on a folder ticks every map in it", /14/.test((await page.locator(".bulk-count").textContent()) ?? ""), await page.locator(".bulk-count").textContent());
    await press(page, " ");
    check(X, "…and again unticks them", !(await page.locator(".bulk-bar").isVisible()));
    await page.screenshot({ path: path.join(OUT, "ticking.png") });
  });

  await step(R, "focus survives a redraw", async () => {
    await focusItem(page, "r:landmark-disc");
    await page.evaluate(() => (document.activeElement.__old = true));
    await page.evaluate(() => document.querySelector("#r-sort").dispatchEvent(new Event("change")));
    const same = await page.evaluate(() => ({ pick: document.activeElement?.dataset?.pick, fresh: !document.activeElement?.__old }));
    check(R, "after the list is drawn again the same map's (new) row has the focus", same.pick === "landmark-disc" && same.fresh, JSON.stringify(same));
    check(R, "…and it is still the one Tab stop", (await stops(page)) === 1);
    await press(page, " ");
    check(R, "ticking redraws the whole list: the focus is still on that map", (await active(page)) === "r:landmark-disc");
    await press(page, " ");
    await focusItem(page, "r:landmark-disc");
    await page.fill("#r-search", "big");
    await page.waitForTimeout(150);
    check(R, "a redraw that removes the row does not throw or leave two Tab stops", (await stops(page)) <= 1 && errors.length === 0, errors.join(" | "));
    await page.fill("#r-search", "");
    await page.waitForTimeout(150);
  });

  await step(K, "Delete asks first", async () => {
    const commits = mock.log.length;
    await focusItem(page, "r:landmark-disc");
    await press(page, "Delete");
    check(K, "Delete on a map in the list opens the Delete map dialog for it", (await page.locator("dialog.danger[open] h2").textContent().catch(() => "")) === "Delete map" && /landmark-disc/.test((await page.locator("dialog.danger[open]").textContent()) ?? ""));
    await press(page, "Escape");
    check(K, "…and Esc leaves the map alone", (await dialogs(page)) === 0 && mock.log.length === commits && (await page.locator('#r-tree [data-pick="landmark-disc"]').count()) === 1);
    await pickRegion(page, "dateline-box");
    await page.focus("#r-new");
    await press(page, "Delete");
    check(K, "with the focus elsewhere, Delete is about the picked map", /dateline-box/.test((await page.locator("dialog.danger[open]").textContent().catch(() => "")) ?? ""));
    await press(page, "Escape");
    await focusItem(page, "f:lands");
    await press(page, "Delete");
    check(K, "Delete on a folder does nothing", (await dialogs(page)) === 0);
    await focusItem(page, "r:big-ring");
    await press(page, " ");
    await focusItem(page, "r:landmark-disc");
    await press(page, " ");
    await press(page, "Delete");
    check(K, "with maps ticked, Delete opens the selection bar's delete dialog", (await dialogs(page)) === 1 && /2/.test((await page.locator("dialog[open]").textContent()) ?? ""));
    await press(page, "Escape");
    await press(page, "Escape");
    check(K, "nothing was deleted", mock.log.length === commits, `${mock.log.length - commits} calls`);
    await page.evaluate(() => (location.hash = "#regions"));
    await page.waitForSelector("#r-inspector [data-insp-overview]", { timeout: 5000 });
  });

  await step(G, "Grid view", async () => {
    await page.click("#r-view-grid");
    await page.waitForSelector("#r-grid .r-tile");
    const tiles = await shown(page, "#r-grid");
    check(G, "the tiles are one Tab stop", (await stops(page, "#r-grid")) === 1 && (await stops(page)) === 0, `${await stops(page, "#r-grid")} / ${await stops(page)}`);
    const first = tiles.find((t) => t.startsWith("r:more-"));
    await focusItem(page, first, "#r-grid");
    await press(page, "ArrowRight");
    check(G, "→ goes to the next tile", (await active(page)) === tiles[tiles.indexOf(first) + 1], await active(page));
    await press(page, "ArrowLeft");
    check(G, "← goes back", (await active(page)) === first);
    await press(page, "ArrowDown");
    const below = await page.evaluate(() => {
      const a = document.activeElement;
      const first = document.querySelector('#r-grid [data-pick="more-00"]').getBoundingClientRect();
      const r = a.getBoundingClientRect();
      return { id: a.dataset.pick, lower: r.top >= first.bottom - 2, across: Math.abs(r.left - first.left) < first.width / 2 };
    });
    check(G, "↓ goes to the tile in the next row, straight below", below.lower && below.across, JSON.stringify(below));
    await press(page, "ArrowUp");
    check(G, "↑ goes back up", (await active(page)) === first, await active(page));
    await press(page, "End");
    check(G, "End goes to the last tile", (await active(page)) === tiles.at(-1), await active(page));
    await press(page, "Home");
    check(G, "Home goes to the first tile", (await active(page)) === tiles[0], await active(page));
    await press(page, " ");
    check(G, "Space ticks a tile", (await page.locator(".bulk-bar").isVisible()) && /1/.test((await page.locator(".bulk-count").textContent()) ?? ""));
    check(G, "…and nothing was picked", (await overview(page)) === 1);
    await press(page, "Escape");
    await page.screenshot({ path: path.join(OUT, "grid.png") });
    await page.click("#r-view-list");
    await page.waitForSelector("#r-tree .rrow");
  });

  await step(B, "nothing fires where it shouldn't", async () => {
    await page.evaluate(() => document.activeElement?.blur());
    for (const combo of ["Control+/", "Alt+n", "Control+?", "Meta+n"]) await press(page, combo);
    check(B, "with Ctrl, Alt or Meta held, nothing happens", (await active(page)) !== "r-search" && (await dialogs(page)) === 0 && (await page.locator(".rmenu:popover-open").count()) === 0);
    await page.evaluate(() => {
      const d = document.createElement("div");
      d.id = "typing";
      d.contentEditable = "true";
      document.body.append(d);
      d.focus();
    });
    await page.keyboard.type("n/?");
    check(B, "in a contenteditable, the keys are just letters", ((await page.textContent("#typing")) ?? "") === "n/?" && (await dialogs(page)) === 0);
    await page.evaluate(() => document.querySelector("#typing").remove());
    await page.click("#tab-btn-health");
    await page.waitForSelector("#tab-health:not([hidden])");
    for (const k of ["/", "n", "?", "Delete"]) await press(page, k);
    check(B, "on another tab, nothing happens", (await dialogs(page)) === 0 && (await active(page)) !== "r-search");
    await page.click("#tab-btn-regions");
    await page.waitForSelector("#tab-regions:not([hidden])");
    await page.evaluate(() => document.activeElement?.blur());
    await press(page, "?");
    check(B, "…and back on Maps they work again", (await dialogs(page)) === 1);
    await press(page, "Escape");
  });

  check(K, "no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();

  // The editor page: nothing fires under it (a fresh page, opened straight on the editor's address).
  const ed = await adminPage("Flanz1", { storage });
  await step(B, "the editor", async () => {
    const p = ed.page;
    await p.evaluate(() => (location.hash = "#regions/dateline-box/edit"));
    const opened = await p.waitForSelector("dialog.editor[open]", { timeout: 20000 }).then(() => true, () => false);
    check(B, "the editor opens from its address", opened);
    if (!opened) return;
    await p.evaluate(() => document.activeElement?.blur());
    const before = await p.locator("dialog.keys-dlg").count();
    for (const k of ["/", "?", "Delete"]) await press(p, k);
    check(B, "while the editor is open, / ? and Delete do nothing to the Maps screen", (await p.locator("dialog.keys-dlg").count()) === before && (await p.locator("dialog.danger").count()) === 0 && (await active(p)) !== "r-search");
  });
  await ed.ctx.close();

  // Someone who may not delete other people's maps.
  const bo = await adminPage("drafter-bo", { storage });
  await step(P, "Delete without permission", async () => {
    const p = bo.page;
    await focusItem(p, "r:landmark-disc");
    await press(p, "Delete");
    check(P, "Delete does nothing when the person may not delete the map", (await dialogs(p)) === 0);
    await press(p, " ");
    await press(p, "Delete");
    check(P, "…nor for ticked maps they may not delete", (await dialogs(p)) === 0);
    await press(p, "Escape");
  });
  await bo.ctx.close();

  // A phone: the dialog fits.
  const phone = await adminPage("Flanz1", { viewport: { width: 375, height: 812 }, storage });
  await step(D, "phone", async () => {
    const p = phone.page;
    await p.click('#r-more button[data-action="more"]');
    await p.click('.rmenu:popover-open [data-action="keys"]');
    await p.waitForSelector("dialog.keys-dlg[open]");
    const w = await p.evaluate(() => ({ page: document.documentElement.scrollWidth, dlg: document.querySelector("dialog.keys-dlg").scrollWidth - document.querySelector("dialog.keys-dlg").clientWidth }));
    check(D, "at 375 px nothing scrolls sideways, in the page or the dialog", w.page <= 375 && w.dlg <= 0, JSON.stringify(w));
    await p.screenshot({ path: path.join(OUT, "dialog-phone.png") });
  });
  await phone.ctx.close();

  // Pictures for the pull request: the focus ring on a row and the dialog, light and dark, at 1440 and 375 px.
  for (const scheme of ["light", "dark"]) {
    for (const [w, h] of [[1440, 900], [375, 812]]) {
      const shot = await adminPage("Flanz1", { viewport: { width: w, height: h }, colorScheme: scheme, storage });
      await step(D, `screenshots ${scheme} ${w}`, async () => {
        const p = shot.page;
        if (w === 1440) {
          await focusItem(p, "r:big-ring");
          await press(p, "ArrowDown");
          await press(p, "ArrowDown");
          await p.screenshot({ path: path.join(OUT, `focus-${scheme}-${w}.png`) });
          await press(p, "?");
        } else {
          await p.click('#r-more button[data-action="more"]');
          await p.click('.rmenu:popover-open [data-action="keys"]');
        }
        await p.waitForSelector("dialog.keys-dlg[open]");
        await p.waitForTimeout(200);
        await p.screenshot({ path: path.join(OUT, `keys-${scheme}-${w}.png`) });
      });
      await shot.ctx.close();
    }
  }
} finally {
  await browser.close();
  site.close();
}
await finish(OUT);
