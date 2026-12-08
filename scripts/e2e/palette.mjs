// e2e-suite: roots=EDITOR weight=3
/**
 * Browser checks for the editor's tool palette, in headless Chromium.
 *
 *   npm run e2e -- palette
 *
 * 1. Wide screens: Select first on its own, then Draw, Reshape, Tidy and Place with a text heading each, two columns, 15
 *    tools; the tooltips keep the keys. In a window 700 px tall all 15 fit without scrolling.
 * 2. A tool that needs something first is dimmed (aria-disabled, not disabled), its reason is its tooltip and its
 *    description, and choosing it shows the reason in the hint bar and changes nothing else: a new map has no parts and
 *    was never saved; one part is not enough to Combine; Combine needs a picked part. The reasons go when the need is met.
 * 3. The palette is one toolbar: one Tab stop, the arrow keys, Home and End move between the tools (dimmed ones too) and
 *    never move the selected part; V, P, F and B still pick their tools.
 * 4. Phones and tablets (860 px and below): a row of four group buttons (a radio group named Tool groups), Select first
 *    in every group, nothing scrolls sideways at 375 px, tools are at least 44 px, only the tool row shows at the sheet's
 *    peek height, a tap on the top edge of a group button picks the group (the sheet's handle doesn't take it), choosing a
 *    tool from the keyboard switches to its group and keeps the focus in the toolbar (or where it was, outside it), a dimmed
 *    tool's reason is on screen.
 * 5. A narrow map on a wide screen (900 px, inspector docked): the hint and a reason sit above the minimap, wide enough to
 *    read, clear of the zoom controls and the minimap.
 *
 * Runs against the mock GitHub and admin API. Screenshots (light and dark, 375, 768, 900, 1440 and 1440 x 700, each with a
 * dimmed tool's reason too) and report.json go to .e2e/palette/.
 */
import { mkdir } from "node:fs/promises";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { makeFixture, SLOT } from "./lib/fixture.mjs";
import { MockGitHub } from "./lib/mock-github.mjs";
import { port } from "./lib/ports.mjs";
import { newMap, partAct, pickRegion } from "./lib/regions-ui.mjs";
import { useAdminApi } from "./admin-api.mjs";
import { adminPages, box, launchBrowser, recorder, serveDir } from "./lib/harness.mjs";

const OUT = path.resolve(".e2e/palette");
const BRANCH = "test/palette";
const SITE = `http://localhost:${port(4173)}`;
await mkdir(OUT, { recursive: true });

const { check, step, finish } = recorder({ grouped: true });

const OWNER = { id: 45669787, login: "Flanz1" };
const stamp = "2026-11-14T10:00:00Z";
const dir = await makeFixture({ quiet: true });
// A map of three parts (Combine needs two) and the fixture's one-part landmark-disc.
mkdirSync(path.join(dir, "content/regions"), { recursive: true });
writeFileSync(
  path.join(dir, "content/regions/three-parts.json"),
  JSON.stringify(
    {
      $schema: "../../schema/region.schema.json",
      type: "Feature",
      id: "three-parts",
      properties: { name: "Three parts", slot: SLOT.slug, map: "landmarks", color: "#00e5ff", fillOpacity: 0.25, label: true, createdBy: OWNER, created: stamp, updatedBy: OWNER, updated: stamp },
      geometry: { type: "MultiPolygon", coordinates: [[box(-60, -10, -40, 10)], [box(-20, -10, 0, 10)], [box(20, -10, 40, 10)]] },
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

const W = "wide";
const D = "dimmed";
const K = "keys";
const P = "phone";

/** The tools, in the order the palette shows them: data-tool or data-act, and the name under the icon. */
const ORDER = [
  ["select", "Select"], ["polygon", "Polygon"], ["freehand", "Freehand"], ["fill", "Fill"], ["add-part", "Part"],
  ["cut-hole", "Cut"], ["split", "Split"], ["combine", "Combine"], ["extend", "Extend"], ["province-border", "Border"],
  ["simplify", "Simplify"], ["smooth", "Smooth"], ["pin-tool", "Pin"], ["route-tool", "Route"], ["comment-tool", "Comments"],
];
const sel = (id) => (["select", "polygon", "freehand", "fill"].includes(id) ? `dialog.editor [data-tool="${id}"]` : `dialog.editor [data-act="${id}"]`);

/** Every tool button: what it is, its name, dimmed or not, its reason (title and description), pressed, on screen, its box. */
const tools = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("dialog.editor .ed-rail button")].map((b) => {
      const r = b.getBoundingClientRect();
      const d = b.getAttribute("aria-describedby");
      return {
        id: b.dataset.tool ?? b.dataset.act,
        name: (b.querySelector(".ed-lbl")?.textContent ?? "").trim(),
        dim: b.getAttribute("aria-disabled") === "true",
        disabled: b.disabled || b.hasAttribute("disabled"),
        title: b.title,
        why: d ? (document.getElementById(d)?.textContent ?? "") : "",
        pressed: b.getAttribute("aria-pressed"),
        tab: b.tabIndex,
        shown: b.getClientRects().length > 0,
        x: r.left, y: r.top, w: r.width, h: r.height,
      };
    }),
  );
/** Clicks a tool that may be dimmed: Playwright treats aria-disabled as not enabled and would wait, so skip its checks. */
const choose = (page, id) => page.click(sel(id), { force: true });
const byId = (list, id) => list.find((t) => t.id === id);
const hintWords = (page) => page.evaluate(() => document.querySelector("dialog.editor .ed-hint-words")?.textContent ?? "");
const hintNote = (page) => page.evaluate(() => document.querySelector("dialog.editor .ed-hint")?.classList.contains("ed-hint-note") ?? false);
const activeId = (page) => page.evaluate(() => document.activeElement?.dataset?.tool ?? document.activeElement?.dataset?.act ?? document.activeElement?.getAttribute("role") ?? document.activeElement?.tagName);
const pressedTool = (page) => page.getAttribute("dialog.editor button.tool[aria-pressed=true]", "data-tool").catch(() => null);
const canvasBox = (page) => page.locator("dialog.editor canvas.ed-canvas").boundingBox();
const parts = (page) => page.evaluate(() => JSON.stringify(document.querySelector("dialog.editor").wgeEditor.state().parts));
/** The editor's next frame has run (the palette follows the editor's state from there). */
const settle = (page, ms = 250) => page.waitForTimeout(ms);

async function openMap(as, id, opts) {
  const o = await adminPage(as, opts);
  await pickRegion(o.page, id);
  await o.page.click(`#r-inspector .rcard[data-region="${id}"] [data-action="edit"]`);
  await o.page.waitForSelector("dialog.editor[open] .ed-rail", { timeout: 10000 }).catch(() => {
    throw new Error(`the editor didn't open: ${o.errors.join(" | ")}`);
  });
  await settle(o.page, 500);
  return o;
}
async function openNew(as, opts) {
  const o = await adminPage(as, opts);
  await newMap(o.page, SLOT.slug);
  await o.page.waitForSelector("dialog.editor[open] .ed-rail", { timeout: 10000 }).catch(() => {
    throw new Error(`the editor didn't open: ${o.errors.join(" | ")}`);
  });
  await settle(o.page, 500);
  return o;
}
/** Screen position of a lon / lat in the open editor. */
const at = (page, lon, lat) =>
  page.evaluate(([lon, lat]) => {
    const d = document.querySelector("dialog.editor");
    const r = d.querySelector("canvas.ed-canvas").getBoundingClientRect();
    const [x, y] = d.wgeEditor.toScreen(lon, lat);
    return [r.left + x, r.top + y];
  }, [lon, lat]);

/* ── 1. Wide screens: the grouping ── */
await step(W, "grouping, columns, tooltips and the 700 px fit", async () => {
  const { ctx, page, errors } = await openMap("Flanz1", "three-parts");
  const list = await tools(page);
  check(W, "15 tools in the order Select, Draw, Reshape, Tidy, Place, each with its name under the icon", JSON.stringify(list.map((t) => [t.id, t.name])) === JSON.stringify(ORDER), JSON.stringify(list.map((t) => [t.id, t.name])));
  const layout = await page.evaluate(() => {
    const rail = document.querySelector("dialog.editor .ed-rail");
    const groups = [...rail.querySelectorAll(".ed-tgroup")].map((g) => {
      const head = g.querySelector(".ed-gh");
      const bs = [...g.querySelectorAll("button")];
      return { name: head.textContent, headTag: head.tagName, label: g.getAttribute("aria-labelledby") === head.id, role: g.getAttribute("role"), tools: bs.map((b) => b.dataset.tool ?? b.dataset.act), cols: new Set(bs.map((b) => Math.round(b.getBoundingClientRect().left))).size, headBelowPrev: head.getBoundingClientRect().height > 0 };
    });
    const first = rail.firstElementChild;
    return { role: rail.getAttribute("role"), label: rail.getAttribute("aria-label"), first: first.dataset.tool, groups, width: rail.getBoundingClientRect().width, headButtons: rail.querySelectorAll(".ed-gh button").length };
  });
  check(W, "the rail is one labelled toolbar with Select first, outside the groups", layout.role === "toolbar" && layout.label === "Tools" && layout.first === "select", JSON.stringify([layout.role, layout.label, layout.first]));
  check(W, "four groups with headings Draw, Reshape, Tidy, Place, in order", JSON.stringify(layout.groups.map((g) => g.name)) === JSON.stringify(["Draw", "Reshape", "Tidy", "Place"]) && layout.groups.every((g) => g.role === "group" && g.label), JSON.stringify(layout.groups.map((g) => g.name)));
  check(W, "Draw has Polygon, Freehand, Fill, Part; Reshape Cut, Split, Combine, Extend, Border; Tidy Simplify, Smooth; Place Pin, Route, Comments",
    JSON.stringify(layout.groups.map((g) => g.tools)) === JSON.stringify([["polygon", "freehand", "fill", "add-part"], ["cut-hole", "split", "combine", "extend", "province-border"], ["simplify", "smooth"], ["pin-tool", "route-tool", "comment-tool"]]),
    JSON.stringify(layout.groups.map((g) => g.tools)));
  check(W, "headings are text, not buttons, and every group is two columns wide", layout.headButtons === 0 && layout.groups.every((g) => g.headTag === "SPAN" && g.cols === 2), JSON.stringify(layout.groups.map((g) => g.cols)));
  check(W, "the palette is narrow: under 150 px", layout.width < 150, String(layout.width));
  const title = (id) => byId(list, id).title;
  check(W, "the tooltips keep the keys: Select (V), Polygon (P), Freehand (F), Fill (B), Pin (I), Route (R)", /\(V\)/.test(title("select")) && /\(P\)/.test(title("polygon")) && /\(F\)/.test(title("freehand")) && /\(B\)/.test(title("fill")) && /\(I\)/.test(title("pin-tool")) && /\(R\)/.test(title("route-tool")), [title("select"), title("polygon"), title("fill")].map((t) => t.slice(0, 20)).join(" | "));
  check(W, "Combine (C) and Extend (E) keep their keys while dimmed or not", /\(C\)/.test(title("combine")) && /\(E\)/.test(title("extend")), `${title("combine").slice(0, 60)} | ${title("extend").slice(0, 40)}`);
  check(W, "the Part tool is named Part under its icon and Add part to a screen reader", await page.getAttribute(sel("add-part"), "aria-label") === "Add part");
  check(W, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(W, "all 15 tools fit a window 700 px tall", async () => {
  for (const scheme of ["light", "dark"]) {
    const { ctx, page } = await openMap("Flanz1", "three-parts", { viewport: { width: 1440, height: 700 }, colorScheme: scheme });
    const fit = await page.evaluate(() => {
      const rail = document.querySelector("dialog.editor .ed-rail");
      const rr = rail.getBoundingClientRect();
      const bs = [...rail.querySelectorAll("button")].map((b) => b.getBoundingClientRect());
      return { scrolls: rail.scrollHeight > rail.clientHeight + 1, inside: bs.every((r) => r.top >= rr.top - 0.5 && r.bottom <= rr.bottom + 0.5 && r.bottom <= window.innerHeight), n: bs.length, last: Math.max(...bs.map((r) => r.bottom)), rail: [rr.top, rr.bottom] };
    });
    check(W, `${scheme}: at 1440 x 700 the rail has 15 tools, none clipped, no scrolling`, fit.n === 15 && !fit.scrolls && fit.inside, JSON.stringify(fit));
    await page.screenshot({ path: path.join(OUT, `palette-1440x700-${scheme}.png`) });
    await ctx.close();
  }
});

/* ── 2. A tool that needs something first ── */
await step(D, "a new map: what needs a part or a saved map is dimmed and says why", async () => {
  const { ctx, page, errors } = await openNew("Flanz1");
  const list = await tools(page);
  const dim = list.filter((t) => t.dim).map((t) => t.id);
  check(D, "Cut, Split, Combine, Extend, Border, Simplify, Smooth, Pin, Route and Comments are dimmed; Select, Polygon, Freehand, Fill and Part are not",
    JSON.stringify(dim) === JSON.stringify(["cut-hole", "split", "combine", "extend", "province-border", "simplify", "smooth", "pin-tool", "route-tool", "comment-tool"]), JSON.stringify(dim));
  check(D, "a dimmed tool uses aria-disabled, never the disabled attribute (it stays in the toolbar)", list.every((t) => !t.disabled), JSON.stringify(list.filter((t) => t.disabled).map((t) => t.id)));
  check(D, "each reason is the tooltip and the accessible description", list.filter((t) => t.dim).every((t) => t.why && t.title.endsWith(t.why) && t.title.startsWith(t.name === "Part" ? "Add part" : t.name)), JSON.stringify(list.filter((t) => t.dim && !(t.why && t.title.endsWith(t.why))).map((t) => [t.id, t.title, t.why])));
  check(D, "Cut says to draw a part first; Combine needs two parts; Pin and Route say to save the map first; Comments say so too",
    byId(list, "cut-hole").why === "Draw a part first, then cut it." && byId(list, "combine").why === "Combine needs at least two parts." && /^Save the map first/.test(byId(list, "pin-tool").why) && /^Save the map first/.test(byId(list, "route-tool").why) && /Save the map first/.test(byId(list, "comment-tool").why),
    JSON.stringify([byId(list, "cut-hole").why, byId(list, "combine").why, byId(list, "pin-tool").why, byId(list, "comment-tool").why]));
  check(D, "the tool names a person reads are unchanged: Comments keeps its name", byId(list, "comment-tool").name === "Comments" && (await page.getAttribute(sel("comment-tool"), "aria-label")) === "Comments");

  const before = { tool: await pressedTool(page), parts: await parts(page) };
  await choose(page, "cut-hole");
  await settle(page, 150);
  check(D, "choosing Cut shows its reason in the hint bar and changes nothing else", (await hintNote(page)) && /Cut · Draw a part first, then cut it\./.test(await hintWords(page)) && (await pressedTool(page)) === before.tool && (await parts(page)) === before.parts, `${await hintWords(page)} | ${await pressedTool(page)}`);
  await page.screenshot({ path: path.join(OUT, "palette-dimmed-reason-1440-light.png") });
  await choose(page, "pin-tool");
  await settle(page, 150);
  check(D, "choosing Pin says to save the map first, and the Pin tool stays off", /Pin · Save the map first/.test(await hintWords(page)) && (await page.getAttribute(sel("pin-tool"), "aria-pressed")) === "false", await hintWords(page));
  await choose(page, "comment-tool");
  await settle(page, 150);
  check(D, "choosing Comments says why, and the Comments tool stays off", /Comments · /.test(await hintWords(page)) && (await page.getAttribute(sel("comment-tool"), "aria-pressed")) === "false", await hintWords(page));
  await page.locator("dialog.editor canvas.ed-canvas").focus();
  await page.keyboard.press("i");
  await settle(page, 150);
  check(D, "the I key says why too instead of turning Pin on", /Pin · Save the map first/.test(await hintWords(page)) && (await page.getAttribute(sel("pin-tool"), "aria-pressed")) === "false", await hintWords(page));
  check(D, "the status region has the reason for screen readers", (await page.locator("dialog.editor .ed-palette [role=status]").textContent()) !== "", await page.locator("dialog.editor .ed-palette [role=status]").textContent());

  // Draw a part: the tools that act on a part wake up; Combine still needs a second one; Pin still needs a saved map.
  await page.click(sel("polygon"));
  const cv = await canvasBox(page);
  for (const [fx, fy] of [[0.4, 0.4], [0.6, 0.4], [0.6, 0.6], [0.4, 0.6]]) {
    await page.mouse.click(cv.x + cv.width * fx, cv.y + cv.height * fy);
    await page.waitForTimeout(60);
  }
  await page.keyboard.press("Enter");
  await settle(page, 400);
  const drawn = await tools(page);
  check(D, "after one part is drawn Cut, Split, Extend, Border, Simplify and Smooth are available", ["cut-hole", "split", "extend", "province-border", "simplify", "smooth"].every((id) => !byId(drawn, id).dim && byId(drawn, id).title !== "" && !byId(drawn, id).why), JSON.stringify(drawn.filter((t) => t.dim).map((t) => t.id)));
  check(D, "Combine still needs a second part; Pin and Route still need a saved map", byId(drawn, "combine").why === "Combine needs at least two parts." && !!byId(drawn, "pin-tool").why && !!byId(drawn, "route-tool").why, JSON.stringify(drawn.filter((t) => t.dim).map((t) => t.id)));
  check(D, "an available tool's tooltip is its own words again (no reason in it)", /Draw a shape to cut away/.test(byId(drawn, "cut-hole").title), byId(drawn, "cut-hole").title.slice(0, 60));
  // The normal flow (the saved fixture's parts are locked, so it is checked on this new, unlocked part): choose Select in the palette, click the part, press an arrow. The click puts the focus on the map, so the key reaches the editor.
  await page.click(sel("select"));
  await page.mouse.click(cv.x + cv.width * 0.5, cv.y + cv.height * 0.5);
  await settle(page, 200);
  // The new part comes up locked: unlock it from the Parts list's dock, then click it again so the focus is on the map.
  if (await page.evaluate(() => document.querySelector("dialog.editor").wgeEditor.state().locked?.[0] === true)) {
    await page.getByRole("tab", { name: "Parts", exact: true }).click();
    await partAct(page, 0, "part-lock");
  }
  await page.mouse.click(cv.x + cv.width * 0.5, cv.y + cv.height * 0.5);
  await settle(page, 200);
  const still = await parts(page);
  check(D, "after the palette, a click on a part moves the focus to the map", await page.evaluate(() => document.activeElement?.matches("canvas.ed-canvas") === true), await activeId(page));
  await page.keyboard.press("ArrowRight");
  await settle(page, 100);
  check(D, "…and an arrow key then nudges the part", (await parts(page)) !== still, await page.evaluate(() => {
    const d = document.querySelector("dialog.editor");
    return `tool ${d.querySelector(".ed-rail [aria-pressed=true]")?.dataset.tool}; selected ${d.wgeEditor.selectedPart()}; drawing ${JSON.stringify(d.wgeEditor.drawing())}; msg "${d.querySelector(".ed-msg")?.textContent}"; hint "${d.querySelector(".ed-hint")?.textContent}"`;
  }));
  await page.click(sel("cut-hole"));
  await settle(page, 150);
  check(D, "an available tool works: Cut arms the drawing tool and its hint names it", /Cut/.test(await hintWords(page)) && !(await hintNote(page)), await hintWords(page));
  check(D, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(D, "a saved map of three parts: Combine needs a picked part; one part is not enough; Pin and Comments are available", async () => {
  const { ctx, page } = await openMap("Flanz1", "three-parts");
  let list = await tools(page);
  check(D, "nothing is dimmed except Combine (nothing is selected yet)", JSON.stringify(list.filter((t) => t.dim).map((t) => t.id)) === JSON.stringify(["combine"]), JSON.stringify(list.filter((t) => t.dim).map((t) => t.id)));
  check(D, "Combine asks to pick the parts first", /^Pick the parts to combine first/.test(byId(list, "combine").why), byId(list, "combine").why);
  const [x, y] = await at(page, -50, 0);
  await page.mouse.click(x, y);
  await settle(page, 300);
  list = await tools(page);
  check(D, "selecting a part wakes Combine up", !byId(list, "combine").dim && !byId(list, "combine").why, JSON.stringify(byId(list, "combine")));
  await page.keyboard.press("Escape");
  await settle(page, 300);
  list = await tools(page);
  check(D, "deselecting dims it again", byId(list, "combine").dim, JSON.stringify(byId(list, "combine")));
  await choose(page, "combine");
  await settle(page, 150);
  check(D, "choosing it says what to do", /Combine · Pick the parts to combine first/.test(await hintWords(page)), await hintWords(page));
  await ctx.close();

  const one = await openMap("Flanz1", "landmark-disc");
  list = await tools(one.page);
  check(D, "a one-part map: Combine says it needs two parts; Pin and Comments are not dimmed", byId(list, "combine").why === "Combine needs at least two parts." && !byId(list, "pin-tool").dim && !byId(list, "route-tool").dim && !byId(list, "comment-tool").dim, JSON.stringify(list.filter((t) => t.dim).map((t) => [t.id, t.why])));
  await one.ctx.close();
});

/* ── 3. The toolbar's keys ── */
await step(K, "one Tab stop, arrow keys, Home and End, and the tool keys", async () => {
  const { ctx, page } = await openMap("Flanz1", "three-parts");
  let list = await tools(page);
  check(K, "exactly one tool has tabindex 0, the current one", list.filter((t) => t.tab === 0).length === 1 && byId(list, "select").tab === 0, JSON.stringify(list.filter((t) => t.tab === 0).map((t) => t.id)));
  // A part selected, Select tool: arrow keys in the editor nudge the part; inside the toolbar they must only move the focus.
  // The saved parts load locked (a locked part never nudges), so unlock this one (L) and check an arrow on the map
  // does move it: otherwise "didn't move" below would pass however the toolbar handled the keys.
  const [x, y] = await at(page, -50, 0);
  await page.mouse.click(x, y);
  await settle(page, 200);
  await page.keyboard.press("l");
  await settle(page, 150);
  await page.locator("dialog.editor canvas.ed-canvas").focus();
  const unnudged = await parts(page);
  await page.keyboard.press("ArrowRight");
  await settle(page, 150);
  const before = await parts(page);
  check(K, "control: the part is unlocked and an arrow on the map nudges it", before !== unnudged && (await page.evaluate(() => document.querySelector("dialog.editor").wgeEditor.state().locked?.[0])) === false, await page.evaluate(() => JSON.stringify(document.querySelector("dialog.editor").wgeEditor.state().locked)));
  await page.focus(sel("select"));
  check(K, "Tab from the rail leaves it in one step (the toolbar is one stop)", await (async () => {
    await page.keyboard.press("Tab");
    return !(await page.evaluate(() => document.activeElement?.closest(".ed-rail") !== null));
  })(), await activeId(page));
  await page.focus(sel("select"));
  await page.keyboard.press("ArrowRight");
  check(K, "→ moves to the next tool (Polygon)", (await activeId(page)) === "polygon", await activeId(page));
  await page.keyboard.press("ArrowDown");
  check(K, "↓ moves to the tool below in the same column (Fill)", (await activeId(page)) === "fill", await activeId(page));
  await page.keyboard.press("ArrowRight");
  check(K, "→ again goes to Part", (await activeId(page)) === "add-part", await activeId(page));
  await page.keyboard.press("ArrowUp");
  check(K, "↑ goes back up (Freehand)", (await activeId(page)) === "freehand", await activeId(page));
  await page.keyboard.press("End");
  check(K, "End goes to the last tool (Comments)", (await activeId(page)) === "comment-tool", await activeId(page));
  await page.keyboard.press("Home");
  check(K, "Home goes to the first (Select)", (await activeId(page)) === "select", await activeId(page));
  list = await tools(page);
  check(K, "the Tab stop follows the focus: one tool, the focused one", list.filter((t) => t.tab === 0).length === 1 && byId(list, "select").tab === 0, JSON.stringify(list.filter((t) => t.tab === 0).map((t) => t.id)));
  check(K, "the arrow keys didn't move the selected part", (await parts(page)) === before);
  // Dimmed tools are reachable and say why on Enter.
  await page.locator("dialog.editor canvas.ed-canvas").focus();
  await page.keyboard.press("Escape");
  await settle(page, 300);
  await page.focus(sel("select"));
  for (let i = 0; i < 7; i++) await page.keyboard.press("ArrowRight");
  const combine = byId(await tools(page), "combine");
  check(K, "a dimmed tool (Combine) takes the focus", (await activeId(page)) === "combine" && combine.dim, `${await activeId(page)} ${combine.dim}`);
  await page.keyboard.press("Enter");
  await settle(page, 150);
  check(K, "Enter on it says why (hint bar) and leaves the focus there", /Combine · Pick the parts to combine first/.test(await hintWords(page)) && (await activeId(page)) === "combine", await hintWords(page));
  await page.locator("dialog.editor canvas.ed-canvas").focus();
  await page.keyboard.press("c");
  await settle(page, 150);
  check(K, "the C key says why too while Combine is dimmed", /Combine · /.test(await hintWords(page)) && !(await page.locator("dialog.editor .ed-combine").isVisible()), await hintWords(page));
  // Tool keys.
  await page.locator("dialog.editor canvas.ed-canvas").focus();
  for (const [key, tool] of [["p", "polygon"], ["f", "freehand"], ["b", "fill"], ["v", "select"]]) {
    await page.keyboard.press(key);
    await settle(page, 150);
    check(K, `the ${key.toUpperCase()} key picks ${tool}`, (await pressedTool(page)) === tool, String(await pressedTool(page)));
  }
  check(K, "the active tool is pressed (tonal) and the others are not", (await tools(page)).filter((t) => t.pressed === "true").map((t) => t.id).join() === "select");
  await ctx.close();
});

/* ── 4. Phones and tablets: tool groups ── */
const GROUP_TOOLS = { Draw: ["select", "polygon", "freehand", "fill", "add-part"], Reshape: ["select", "cut-hole", "split", "combine", "extend", "province-border"], Tidy: ["select", "simplify", "smooth"], Place: ["select", "pin-tool", "route-tool", "comment-tool"] };
const shownTools = async (page) => (await tools(page)).filter((t) => t.shown).map((t) => t.id);
/** The group buttons (a radio group): name, chosen, Tab stop, on screen. */
const tabs = (page) =>
  page.evaluate(() => [...document.querySelectorAll("dialog.editor .ed-gtabs [role=radio]")].map((t) => ({ name: t.textContent.trim(), on: t.getAttribute("aria-checked") === "true", tab: t.tabIndex, shown: t.getClientRects().length > 0 })));
/** Where the focus is: in the toolbar, on the map, or else. */
const focusIn = (page) => page.evaluate(() => (document.activeElement?.closest("dialog.editor .ed-rail") ? "rail" : document.activeElement?.matches("canvas.ed-canvas") ? "canvas" : document.activeElement?.tagName ?? "none"));

await step(P, "375 px: four group buttons, Select first in each, nothing scrolls sideways, 44 px tools", async () => {
  const { ctx, page, errors } = await openMap("Flanz1", "three-parts", { viewport: { width: 375, height: 812 } });
  let tb = await tabs(page);
  check(P, "four group buttons in a radio group: Draw, Reshape, Tidy, Place; Draw is chosen first", JSON.stringify(tb.map((t) => t.name)) === JSON.stringify(["Draw", "Reshape", "Tidy", "Place"]) && tb[0].on && tb.every((t) => t.shown), JSON.stringify(tb));
  const named = await page.getByRole("radiogroup", { name: "Tool groups", exact: true }).count();
  const radios = await page.getByRole("radiogroup", { name: "Tool groups", exact: true }).getByRole("radio").count();
  check(P, "the radio group is named Tool groups, holds the four, has one Tab stop and no tab roles", named === 1 && radios === 4 && tb.filter((t) => t.tab === 0).length === 1 && (await page.locator("dialog.editor .ed-gtabs [role=tab], dialog.editor .ed-gtabs[role=tablist]").count()) === 0, JSON.stringify([named, radios, tb.map((t) => t.tab)]));
  for (const [name, ids] of Object.entries(GROUP_TOOLS)) {
    await page.click(`dialog.editor .ed-gtab[data-group="${name.toLowerCase()}"]`);
    await settle(page, 150);
    const shown = await shownTools(page);
    check(P, `${name}: Select first, then ${ids.slice(1).join(", ")}`, JSON.stringify(shown) === JSON.stringify(ids), JSON.stringify(shown));
    const m = await page.evaluate(() => {
      const rail = document.querySelector("dialog.editor .ed-rail");
      const bs = [...rail.querySelectorAll("button")].filter((b) => b.getClientRects().length).map((b) => b.getBoundingClientRect());
      return { sideways: rail.scrollWidth > rail.clientWidth + 1, page: document.documentElement.scrollWidth > window.innerWidth, small: bs.filter((r) => r.width < 44 || r.height < 44).length, inside: bs.every((r) => r.left >= 0 && r.right <= window.innerWidth), row: new Set(bs.map((r) => Math.round(r.top))).size };
    });
    check(P, `${name}: one row, nothing scrolls sideways, every tool at least 44 px, all on screen`, !m.sideways && !m.page && m.small === 0 && m.inside && m.row === 1, JSON.stringify(m));
  }
  tb = await tabs(page);
  check(P, "choosing a tab doesn't change the tool", tb.find((t) => t.on).name === "Place" && (await pressedTool(page)) === "select", `${tb.find((t) => t.on).name} ${await pressedTool(page)}`);
  check(P, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

await step(P, "peek: the group tabs and the tool row show, with the inspector's tabs under them", async () => {
  const { ctx, page } = await openMap("Flanz1", "three-parts", { viewport: { width: 375, height: 812 } });
  const m = await page.evaluate(() => {
    const side = document.querySelector("dialog.editor .ed-side");
    const sr = side.getBoundingClientRect();
    const r = (q) => document.querySelector(q).getBoundingClientRect();
    const inSheet = (q) => {
      const b = r(q);
      return b.top >= sr.top - 0.5 && b.bottom <= sr.bottom + 0.5 && b.height > 0;
    };
    const tabs = [...document.querySelectorAll("dialog.editor .ed-tab")].filter((t) => t.getClientRects().length);
    return { snap: side.dataset.snap, height: sr.height, tabsIn: inSheet("dialog.editor .ed-gtabs"), railIn: inSheet("dialog.editor .ed-rail"), inspectorTabs: tabs.length > 0 && tabs.every((t) => t.getBoundingClientRect().bottom <= sr.bottom + 0.5), body: document.querySelector("dialog.editor .ed-side-body").getBoundingClientRect().height, canvas: r("dialog.editor canvas.ed-canvas").height, within: sr.bottom <= window.innerHeight + 0.5 };
  });
  check(P, "the sheet opens at peek, the group tabs and the tool row are inside it, the inspector's tabs too", m.snap === "peek" && m.tabsIn && m.railIn && m.inspectorTabs && m.within, JSON.stringify(m));
  check(P, "peek leaves the map most of the screen (at least 70%)", m.canvas / 812 > 0.7, JSON.stringify([m.height, m.canvas]));
  // The handle's touch area hangs below it, over the group buttons' top edge: the buttons must be on top of it.
  const sheet = () => page.evaluate(() => { const s = document.querySelector("dialog.editor .ed-side"); return { snap: s.dataset.snap, height: Math.round(s.getBoundingClientRect().height) }; });
  const before = await sheet();
  for (const g of ["reshape", "tidy"]) {
    const b = await page.locator(`dialog.editor .ed-gtab[data-group="${g}"]`).boundingBox();
    await page.mouse.click(b.x + b.width / 2, b.y + 3);
    await settle(page, 300);
    const on = (await tabs(page)).find((t) => t.on)?.name.toLowerCase();
    const after = await sheet();
    check(P, `a tap 3 px below the top of ${g} picks the group and leaves the sheet's height alone`, on === g && after.snap === before.snap && after.height === before.height, JSON.stringify({ on, before, after }));
  }
  await ctx.close();
});

await step(P, "choosing a tool from the keyboard switches to its group", async () => {
  const { ctx, page } = await openMap("Flanz1", "three-parts", { viewport: { width: 375, height: 812 } });
  const on = async () => (await tabs(page)).find((t) => t.on)?.name;
  await page.locator("dialog.editor canvas.ed-canvas").focus();
  await page.keyboard.press("i");
  await settle(page, 250);
  check(P, "I (Pin) brings the Place group forward, Pin pressed", (await on()) === "Place" && (await page.getAttribute(sel("pin-tool"), "aria-pressed")) === "true" && (await shownTools(page)).includes("pin-tool"), `${await on()}`);
  await page.keyboard.press("Escape");
  await page.keyboard.press("p");
  await settle(page, 250);
  check(P, "P (Polygon) goes back to Draw", (await on()) === "Draw" && (await pressedTool(page)) === "polygon", `${await on()} ${await pressedTool(page)}`);
  await page.keyboard.press("v");
  await page.mouse.click(...(await at(page, -50, 0)));
  await settle(page, 200);
  await page.keyboard.press("e");
  await settle(page, 250);
  check(P, "E (Extend) brings Reshape forward", (await on()) === "Reshape", `${await on()}`);
  // Group buttons by keyboard: a part is selected, unlocked and Select is on, so an arrow on the map nudges it (checked
  // first); the arrows on the group buttons must not.
  await page.keyboard.press("Escape");
  await page.keyboard.press("v");
  await page.mouse.click(...(await at(page, -50, 0)));
  await settle(page, 200);
  await page.keyboard.press("l");
  await settle(page, 150);
  await page.locator("dialog.editor canvas.ed-canvas").focus();
  const unnudged = await parts(page);
  await page.keyboard.press("ArrowRight");
  await settle(page, 150);
  const before = await parts(page);
  check(P, "control: an arrow on the map nudges the selected part", before !== unnudged);
  await page.focus('dialog.editor .ed-gtab[aria-checked="true"]');
  await page.keyboard.press("ArrowRight");
  check(P, "→ on the group buttons moves along them (Tidy), focus with it", (await on()) === "Tidy" && (await page.evaluate(() => document.activeElement?.textContent)) === "Tidy", `${await on()}`);
  await page.keyboard.press("Home");
  check(P, "Home goes to Draw", (await on()) === "Draw", `${await on()}`);
  await page.keyboard.press("ArrowLeft");
  check(P, "← from Draw wraps to Place, as in any radio group", (await on()) === "Place", `${await on()}`);
  await page.keyboard.press("ArrowDown");
  check(P, "↓ from Place wraps to Draw", (await on()) === "Draw", `${await on()}`);
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowUp");
  check(P, "End goes to Place, ↑ to Tidy", (await on()) === "Tidy", `${await on()}`);
  check(P, "the arrows on the group buttons never moved the selected part", (await parts(page)) === before);
  await ctx.close();
});

await step(P, "the focus stays in the toolbar when a key switches the group", async () => {
  const { ctx, page } = await openMap("Flanz1", "three-parts", { viewport: { width: 375, height: 812 } });
  const on = async () => (await tabs(page)).find((t) => t.on)?.name;
  await page.click('dialog.editor .ed-gtab[data-group="reshape"]');
  await page.focus(sel("cut-hole"));
  await page.keyboard.press("i");
  await settle(page, 250);
  const a = await activeId(page);
  check(P, "on Cut, I (Pin) brings Place forward and the focus moves to a tool on show in the toolbar, not the page", (await on()) === "Place" && (await focusIn(page)) === "rail" && (await shownTools(page)).includes(a), `${await on()} ${await focusIn(page)} ${a}`);
  // Escape turns Pin off (with no tool on it would close the editor).
  await page.keyboard.press("Escape");
  await settle(page, 150);
  await page.locator("dialog.editor canvas.ed-canvas").focus();
  await page.keyboard.press("p");
  await settle(page, 250);
  check(P, "on the map, P (Polygon) brings Draw forward and the focus stays on the map", (await on()) === "Draw" && (await focusIn(page)) === "canvas", `${await on()} ${await focusIn(page)}`);
  // Crossing 860 px with the focus on a tool of a group that isn't shown on the other side.
  await page.setViewportSize({ width: 1200, height: 812 });
  await settle(page, 300);
  await page.focus(sel("smooth"));
  await page.setViewportSize({ width: 375, height: 812 });
  await settle(page, 300);
  check(P, "on Smooth, narrowing the window past 860 px keeps the focus in the toolbar", (await focusIn(page)) === "rail" && (await shownTools(page)).includes(await activeId(page)), `${await focusIn(page)} ${await activeId(page)}`);
  await page.focus(sel("polygon"));
  await page.setViewportSize({ width: 1200, height: 812 });
  await settle(page, 300);
  check(P, "on Polygon, widening it keeps the focus on Polygon", (await activeId(page)) === "polygon", String(await activeId(page)));
  await page.locator("dialog.editor canvas.ed-canvas").focus();
  await page.setViewportSize({ width: 375, height: 812 });
  await settle(page, 300);
  check(P, "on the map, crossing 860 px leaves the focus on the map", (await focusIn(page)) === "canvas", String(await focusIn(page)));
  await ctx.close();
});

await step(P, "a dimmed tool's reason is on screen on a phone", async () => {
  const { ctx, page } = await openNew("Flanz1", { viewport: { width: 375, height: 812 } });
  await page.click('dialog.editor .ed-gtab[data-group="reshape"]');
  await choose(page, "cut-hole");
  await settle(page, 200);
  const m = await page.evaluate(() => {
    const el = document.querySelector("dialog.editor .ed-hint");
    const r = el.getBoundingClientRect();
    const sheet = document.querySelector("dialog.editor .ed-side").getBoundingClientRect().top;
    return { text: el.querySelector(".ed-hint-words").textContent, left: r.left, right: r.right, top: r.top, bottom: r.bottom, sheet, radius: getComputedStyle(el).borderTopLeftRadius, clipped: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1 };
  });
  check(P, "the reason shows whole, inside the screen, above the sheet", /Draw a part first, then cut it\./.test(m.text) && m.left >= 0 && m.right <= 375 && m.top >= 0 && m.bottom <= m.sheet && !m.clipped, JSON.stringify(m));
  check(P, "the reason floats with rounded corners", m.radius !== "0px", m.radius);
  await page.screenshot({ path: path.join(OUT, "palette-dimmed-reason-375-light.png") });
  await ctx.close();
});

/* ── 5. A narrow map on a wide screen: the hint and a reason ── */
const N = "narrow";
/** The hint's box and the boxes it must stay clear of. */
const hintPlace = (page) =>
  page.evaluate(() => {
    const box = (q) => { const r = document.querySelector(q).getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; };
    const hit = (a, b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
    const hint = box("dialog.editor .ed-hint"), map = box("dialog.editor .ed-canvas-wrap"), zoom = box("dialog.editor .ed-map-br"), mini = box("dialog.editor .ed-mini");
    const el = document.querySelector("dialog.editor .ed-hint");
    return { hint, map: map.w, note: el.classList.contains("ed-hint-note"), inside: hint.l >= map.l && hint.r <= map.r && hint.t >= map.t && hint.b <= map.b, overZoom: hit(hint, zoom), overMini: hit(hint, mini), docked: !document.querySelector("dialog.editor .ed-side").matches("[data-folded=true]"), clipped: el.scrollHeight > el.clientHeight + 1 };
  });
await step(N, "900 px, inspector docked: the hint and a dimmed tool's reason are readable and clear of the map's controls", async () => {
  const { ctx, page, errors } = await openNew("Flanz1", { viewport: { width: 900, height: 800 } });
  const plain = await hintPlace(page);
  check(N, "the inspector is docked and the map is narrow (under 640 px)", plain.docked && plain.map <= 640, JSON.stringify(plain));
  check(N, "the hint is wider than 200 px, inside the map, clear of the zoom controls and the minimap", plain.hint.w > 200 && plain.inside && !plain.overZoom && !plain.overMini, JSON.stringify(plain));
  for (const tool of ["cut-hole", "combine"]) {
    await choose(page, tool);
    await settle(page, 200);
    const m = await hintPlace(page);
    check(N, `${tool}: the reason is one line or wider than 200 px, whole, inside the map, clear of the zoom controls and the minimap`, m.note && (m.hint.w > 200 || m.hint.h <= 32) && !m.clipped && m.inside && !m.overZoom && !m.overMini, JSON.stringify(m));
  }
  await page.screenshot({ path: path.join(OUT, "palette-dimmed-reason-900-light.png") });
  check(N, "no errors in the admin page", errors.length === 0, errors.join(" | "));
  await ctx.close();
});

/* ── Pictures: light and dark at 375, 768, 900 and 1440, each with a dimmed tool's reason ── */
await step(W, "screenshots", async () => {
  for (const scheme of ["light", "dark"]) {
    for (const [w, h] of [[1440, 900], [900, 800], [768, 900], [375, 812]]) {
      const { ctx, page } = await openMap("Flanz1", "three-parts", { viewport: { width: w, height: h }, colorScheme: scheme });
      if (w < 861) await page.click('dialog.editor .ed-gtab[data-group="reshape"]');
      await settle(page, 200);
      await page.screenshot({ path: path.join(OUT, `palette-${w}-${scheme}.png`) });
      await choose(page, "combine");
      await settle(page, 200);
      await page.screenshot({ path: path.join(OUT, `palette-dimmed-reason-${w}-${scheme}.png`) });
      await ctx.close();
    }
  }
});

await browser.close();
site.close();
await finish(OUT);
