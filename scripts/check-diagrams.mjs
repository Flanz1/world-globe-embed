/**
 * Draws every architecture diagram the way the overview page does (docs/architecture/overview/) in a headless browser,
 * and fails if any can't be drawn: a Mermaid syntax error, a page error, a console error or a file that didn't load.
 * It also checks that each diagram's boxes and arrows became interactive, and a few interactions (full screen with the
 * details sheet on top, Esc, the modal phone drawer). Run by .github/workflows/diagrams.yml.
 *
 *   node scripts/check-diagrams.mjs                  check docs/architecture
 *   node scripts/check-diagrams.mjs --root <dir>     check another copy of docs/architecture (its overview/ included)
 *   node scripts/check-diagrams.mjs --shots <dir>    also save screenshots (light and dark; desktop, tablet and phone width)
 *
 * Needs Playwright (not a dependency of this repo): `npm install --no-save playwright@1.63.0`, and
 * `npx playwright install chromium` if the browser isn't there. Mermaid and Panzoom load from cdn.jsdelivr.net.
 */
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const ROOT = path.resolve(opt("--root") ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "../docs/architecture"));
const SHOTS = opt("--shots") ? path.resolve(opt("--shots")) : null;

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".md": "text/markdown", ".svg": "image/svg+xml", ".png": "image/png" };
const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  const rel = decodeURIComponent(url.pathname).replace(/\/$/, "/index.html");
  const file = path.resolve(ROOT, `.${rel}`);
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) return res.writeHead(403).end();
  try {
    const body = await readFile(file);
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-store" }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}/overview/`;

let chromium;
try {
  ({ chromium } = await import("playwright"));
} catch {
  console.error("Playwright isn't installed: npm install --no-save playwright@1.63.0");
  process.exit(2);
}
const browser = await chromium.launch();
const problems = [];

/** A page that records everything that went wrong on it. Google Fonts is allowed to fail (the page falls back). */
async function open(context, hash = "") {
  const page = await context.newPage();
  const where = () => decodeURIComponent(new URL(page.url()).hash || "#");
  page.on("pageerror", (e) => problems.push(`${where()}: page error: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && problems.push(`${where()}: console error: ${m.text()}`));
  page.on("requestfailed", (r) => !/fonts\.(googleapis|gstatic)\.com/.test(r.url()) && problems.push(`${where()}: didn't load ${r.url()}: ${r.failure()?.errorText}`));
  page.on("response", (r) => r.status() >= 400 && !/fonts\./.test(r.url()) && problems.push(`${where()}: ${r.status()} for ${r.url()}`));
  await page.goto(BASE + hash);
  await page.waitForFunction(() => window.overview, null, { timeout: 30_000 });
  await page.evaluate(() => window.overview.ready);
  return page;
}

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await open(context);
  const results = await page.evaluate(() => window.overview.checkAll());
  if (!results.length) problems.push("the page found no diagrams in README.md");
  for (const r of results) {
    const line = `${r.id}: ${r.ok ? "ok" : "FAILED"} · ${r.bound}/${r.nodes} boxes, ${r.boundEdges}/${r.edges} arrows interactive${r.size ? ` · ${r.size.w}×${r.size.h}` : ""}`;
    console.log(line);
    if (!r.ok) problems.push(`${r.id}: ${r.error}`);
    else {
      if (!r.nodes || r.bound < r.nodes) problems.push(`${r.id}: only ${r.bound} of ${r.nodes} boxes could be found in the drawing`);
      if (r.boundEdges < r.edges) problems.push(`${r.id}: only ${r.boundEdges} of ${r.edges} arrows could be found in the drawing`);
    }
  }
  // Both themes draw: the dark one too (its colours are read from the page's roles).
  await page.evaluate(() => window.overview.setTheme("dark"));
  await page.evaluate(() => window.overview.show(document.querySelector("#nav a")?.dataset.diagram));
  if ((await page.locator("#viewport").getAttribute("data-state")) !== "ready") problems.push("the first diagram didn't draw in the dark theme");
  // Full screen keeps the details sheet on top; Esc closes the sheet first, then leaves full screen.
  await page.evaluate(() => window.overview.setTheme("system"));
  await page.evaluate(() => window.overview.show(document.querySelector("#nav a")?.dataset.diagram));
  await page.locator("#viewport").focus();
  await page.keyboard.press("f");
  if (!(await page.locator("#viewport.full").count())) problems.push("F didn't put the diagram in full screen");
  const first = await page.evaluate(() => document.querySelector("#stage [data-node]")?.dataset.node);
  await page.evaluate((id) => window.overview.openSheet(id), first);
  await page.waitForTimeout(400);
  const onTop = await page.evaluate(() => {
    const r = document.getElementById("sheet").getBoundingClientRect();
    return document.getElementById("sheet").contains(document.elementFromPoint(r.left + r.width / 2, r.top + 40));
  });
  if (!onTop) problems.push("in full screen the details sheet is hidden behind the diagram");
  await page.keyboard.press("Escape");
  if (await page.locator("#sheet.open").count()) problems.push("Esc didn't close the details sheet");
  await page.locator("#viewport").focus();
  await page.keyboard.press("f");
  if (await page.locator("#viewport.full").count()) problems.push("F didn't leave full screen");
  // On a phone the drawer is modal: the page behind it can't be reached.
  await page.setViewportSize({ width: 375, height: 800 });
  await page.locator("#menu-btn").click();
  if (!(await page.evaluate(() => document.getElementById("main").inert))) problems.push("the open phone drawer leaves the page behind it reachable");
  await page.keyboard.press("Escape");
  if (await page.evaluate(() => document.getElementById("main").inert || document.getElementById("drawer").classList.contains("open"))) problems.push("Esc didn't close the phone drawer");
  // No page scrolls sideways at phone width.
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (wide > 0) problems.push(`at 375 px the page scrolls ${wide} px sideways`);
  await context.close();

  if (SHOTS) {
    await mkdir(SHOTS, { recursive: true });
    const first = results[0]?.id;
    const seq = results.find((r) => /sign-in/.test(r.id))?.id ?? results[5]?.id;
    const shots = [
      { name: "desktop-light", w: 1440, h: 900, scheme: "light", id: first },
      { name: "desktop-dark", w: 1440, h: 900, scheme: "dark", id: first },
      { name: "desktop-dark-details", w: 1440, h: 900, scheme: "dark", id: first, sheet: "gapi" },
      { name: "desktop-light-sequence", w: 1440, h: 900, scheme: "light", id: seq, hover: true },
      { name: "tablet-dark", w: 768, h: 1024, scheme: "dark", id: first, scroll: true },
      { name: "phone-light", w: 375, h: 812, scheme: "light", id: first, scroll: true },
      { name: "phone-dark", w: 375, h: 812, scheme: "dark", id: first, scroll: true },
      { name: "phone-light-details", w: 375, h: 812, scheme: "light", id: first, sheet: "gapi" },
    ];
    for (const s of shots) {
      const ctx = await browser.newContext({ viewport: { width: s.w, height: s.h }, colorScheme: s.scheme, deviceScaleFactor: s.w < 600 ? 2 : 1 });
      const p = await open(ctx, `#/${s.id}`);
      await p.waitForSelector('#viewport[data-state="ready"]');
      if (s.sheet) {
        await p.evaluate((id) => window.overview.openSheet(id), s.sheet);
        await p.waitForTimeout(400);
      }
      if (s.scroll) await p.evaluate(() => scrollTo(0, document.querySelector(".tools").getBoundingClientRect().top + scrollY - 72));
      if (s.hover) await p.evaluate(() => window.overview.highlight()); // as when the pointer is on its first box
      await p.waitForTimeout(250);
      const file = path.join(SHOTS, `overview-${s.name}.png`);
      await p.screenshot({ path: file });
      console.log(`saved ${file}`);
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}

if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  process.exit(1);
}
console.log("\nEvery diagram draws.");
