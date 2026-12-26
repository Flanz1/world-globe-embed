/**
 * What every browser suite (and hand-run tool) in this folder has in common: a static server for the built fixture,
 * the headless Chromium launch, the check recorder with its report.json / summary / exit-code tail, and the page
 * helpers that are the same in every suite. A helper is not a suite (no `// e2e-suite:` line); a change here
 * selects every suite (select.mjs RULES).
 *
 *   const { OUT, check, step, boot, end } = await openSuite("name", { grouped: true });  // check(group, name, ok, detail); flat: check(name, ok, detail)
 *   const dir = …                                                            // fixture.mjs's, then the suite's own changes to it
 *   const { browser } = await boot(dir, { branch: BRANCH });                 // { gl: false }: no software-GL flags
 *   …
 *   await end();                                                             // closes both, writes OUT/report.json, prints "N/N checks passed", exits
 *
 * What differs between suites stays in the suite and is a parameter here (the report's shape, the extra browser
 * flags, a commit wait's timeout, which admin tab a page opens on).
 */
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { port } from "./ports.mjs";
import { waitedOut } from "./waited-out.mjs";

const require = createRequire(import.meta.url);
// Loaded here (not by the suites) so that ci-timeouts.mjs, which run.mjs preloads, patches the same module.
const { chromium } = require("playwright");

/**
 * Records checks and prints them. Grouped suites call check(group, name, ok, detail) and print `✓ [group] name`;
 * flat ones check(name, ok, detail). step(group, name, fn) runs one block of checks and records a failed check if it
 * throws (flat recorders name it "group: name", or take step(name, fn)). finish(out, report) writes `out/report.json`
 * (the results, or `report` when a suite adds more to it; none without `out`), prints `N/N checks passed` and the
 * failed ones, and exits 1 if any check failed or none ran at all (a suite that checked nothing hasn't passed).
 */
export function recorder({ grouped = false } = {}) {
  const results = [];
  const check = grouped
    ? (group, name, ok, detail = "") => {
        results.push({ group, name, ok: !!ok, detail: String(detail) });
        console.log(`${ok ? "✓" : "✗"} [${group}] ${name}${detail ? ` (${detail})` : ""}`);
      }
    : (name, ok, detail = "") => {
        results.push({ name, ok: !!ok, detail: String(detail) });
        console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` (${detail})` : ""}`);
      };
  async function step(group, name, fn) {
    if (typeof name === "function") [group, name, fn] = ["", group, name];
    try {
      await fn();
    } catch (e) {
      const detail = `threw: ${(e && e.message) || e}`.slice(0, 400);
      if (grouped) check(group, name, false, detail);
      else check(group ? `${group}: ${name}` : name, false, detail);
    }
  }
  async function finish(out, report = results) {
    if (out) await writeFile(path.join(out, "report.json"), JSON.stringify(report, null, 2));
    const failed = results.filter((r) => !r.ok);
    const list = failed.map((f) => `  ${f.group ? `[${f.group}] ` : ""}${f.name} ${f.detail}`).join("\n");
    console.log(`\n${results.length - failed.length}/${results.length} checks passed${failed.length ? `; failed:\n${list}` : ""}`);
    if (!results.length) console.log("No checks ran: failing the suite (it crashed before checking anything, or every check was skipped).");
    process.exit(failed.length || !results.length ? 1 : 0);
  }
  return { results, check, step, finish };
}

/** The suite's main site, and its admin page. */
export const SITE = `http://localhost:${port(4173)}`;
export const ADMIN = `${SITE}/admin/`;

/**
 * Starts suite `name`: makes .e2e/<name>/ (OUT; none without a name) and its recorder, whose check, step, results and
 * finish it passes on. For the usual lifecycle of one built site and one browser:
 *
 *   boot(dir, options)    `npm run build` in the fixture `dir` for `options.branch`, then serve → { DIST, browser }
 *   serve(dist, options)  for a suite that builds itself: serves `dist` and launches the browser → browser.
 *                         Options: port (the main site's by default), gl and args (launchBrowser).
 *   close()               closes the browser and the server
 *   end(report)           close(), then finish(OUT, report)
 */
export async function openSuite(name, { grouped = false } = {}) {
  const OUT = name && path.resolve(".e2e", name);
  if (OUT) await mkdir(OUT, { recursive: true });
  const rec = recorder({ grouped });
  let server, browser;
  async function serve(dist, { port: at = port(4173), gl, args } = {}) {
    server = serveDir(dist, at);
    try {
      browser = await launchBrowser({ gl, args });
    } catch (e) {
      server.close();
      server = undefined;
      throw e;
    }
    return browser;
  }
  async function boot(dir, { branch, ...options } = {}) {
    const DIST = buildSite(dir, branch);
    return { DIST, browser: await serve(DIST, options) };
  }
  async function close() {
    const [b, s] = [browser, server];
    browser = server = undefined;
    try {
      await b?.close();
    } finally {
      s?.close();
    }
  }
  async function end(report) {
    await close();
    await rec.finish(OUT, report);
  }
  return { ...rec, OUT, serve, boot, close, end };
}

/** Builds the site in the fixture `dir` (`npm run build`), for content branch `branch` if given; returns its dist folder. */
export function buildSite(dir, branch) {
  const env = branch ? { ...process.env, VITE_CONTENT_BRANCH: branch } : process.env;
  execFileSync("npm", ["run", "build"], { shell: process.platform === "win32", cwd: dir, env, stdio: "pipe" });
  return path.join(dir, "dist");
}

/** Writes `data` to the JSON file `rel` under `dir`, formatted like the content files, making its folder if needed. */
export function putJson(dir, rel, data) {
  const file = path.join(dir, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
}

/** put(rel, data): putJson into `dir`. */
export const jsonWriter = (dir) => (rel, data) => putJson(dir, rel, data);

/** Rewrites the JSON file `rel` under `dir` after `edit` has changed its data in place. */
export function editJson(dir, rel, edit) {
  const data = JSON.parse(readFileSync(path.join(dir, rel), "utf8"));
  edit(data);
  putJson(dir, rel, data);
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".webp": "image/webp", ".json": "application/json", ".txt": "text/plain" };

/** Serves the built site in `dist` (no caching) on localhost:port; close() it when done. */
export function serveDir(dist, port) {
  return createServer(async (req, res) => {
    try {
      let p = path.join(dist, decodeURIComponent(new URL(req.url, "http://x").pathname));
      if (existsSync(p) && statSync(p).isDirectory()) p = path.join(p, "index.html");
      if (!p.startsWith(dist) || !existsSync(p)) return res.writeHead(404).end();
      const body = await readFile(p);
      res.writeHead(200, { "Content-Type": TYPES[path.extname(p)] ?? "application/octet-stream", "Cache-Control": "no-store" });
      res.end(body);
    } catch (e) {
      // A malformed URL or a file that vanished mid-read: answer instead of leaving an unhandled rejection and a hung request.
      if (!res.headersSent) res.writeHead(e instanceof URIError ? 400 : 500);
      res.end();
    }
  }).listen(port, "localhost");
}

/** Headless Chromium with software GL (the embeds need WebGL). `gl: false` for suites that only drive the admin page. */
export function launchBrowser({ gl = true, args = [] } = {}) {
  return chromium.launch({ args: gl ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", ...args] : args });
}

/** A closed box as a ring: west, south, east, north. */
export const box = (w, s, e, n) => [[w, s], [e, s], [e, n], [w, n], [w, s]];

/** The page's uncaught errors, collected into (and returned as) `errors`. */
export function pageErrors(page, errors = []) {
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
}

/** pageErrors plus the console's errors, except failed resource loads. */
export function allErrors(page, errors = []) {
  pageErrors(page, errors);
  page.on("console", (m) => m.type() === "error" && !/^Failed to load resource/.test(m.text()) && errors.push(m.text()));
  return errors;
}

/** Dismisses every dialog the page opens, collecting their messages into (and returned as) `dialogs`. */
export function dismissDialogs(page, dialogs = []) {
  page.on("dialog", (d) => (dialogs.push(d.message()), d.dismiss()));
  return dialogs;
}

/**
 * waitFor(page, fn, ms): polls `fn` until it is truthy or `ms` have passed; it doesn't throw, the next check reports
 * (and a line in the log, waitedOut).
 */
export const poller = (defaultMs) => async (page, fn, ms = defaultMs) => {
  const t0 = Date.now();
  const at = new Error();
  while (!(await fn())) {
    if (Date.now() - t0 >= ms) return waitedOut("waitFor", Date.now() - t0, at);
    await page.waitForTimeout(100);
  }
};

/** Waits until the embed (a page or frame) has drawn: it sets data-state on <html>. */
export const ready = (pageOrFrame) => pageOrFrame.waitForFunction(() => ["hires", "interactive", "fallback"].includes(document.documentElement.dataset.state), null, { timeout: 30000 });

/** Calls a method of the open region editor (dialog.editor's wgeEditor) in the page. */
export const editorCall = (page) => (fn, ...args) => page.evaluate(([fn, args]) => document.querySelector("dialog.editor").wgeEditor[fn](...args), [fn, args]);

/** The parsed JSON file `p` on the mock's `branch`, or null. */
export const branchReader = (mock, branch) => (p) => (mock.read(branch, p) ? JSON.parse(mock.read(branch, p).toString()) : null);

/** waitCommit(page, n): until the mock has more than n commits (at most `timeout` ms), then `settle` ms for the page to react. */
export const commitWaiter = (mock, { timeout = 15000, settle = 400 } = {}) => async (page, n) => {
  const t0 = Date.now();
  const at = new Error();
  while (mock.log.length <= n && Date.now() - t0 < timeout) await page.waitForTimeout(100);
  if (mock.log.length <= n) waitedOut("waitCommit", Date.now() - t0, at);
  await page.waitForTimeout(settle);
};

/** A new context with GitHub and the admin API mocked, signed in as `as`; `storage`: localStorage entries to preset. */
async function adminContext({ browser, mock, useAdminApi, branch, as, storage }, context) {
  const ctx = await browser.newContext({ deviceScaleFactor: 1, ...context });
  if (storage) await ctx.addInitScript((s) => Object.entries(s).forEach(([k, v]) => localStorage.setItem(k, v)), storage);
  await ctx.route("https://api.github.com/**", (r) => mock.handle(r));
  await useAdminApi(ctx, mock, { branch, as });
  return ctx;
}

/**
 * adminPage(as, options) opens the admin page on `site` signed in as `as`, with GitHub and the admin API mocked, and
 * resolves to { ctx, page, errors } (errors: allErrors) once `wait` is on the page. Options: viewport, colorScheme,
 * storage (localStorage entries to preset), tab ("regions") and wait (a selector that shows the tab has loaded). The
 * suite passes `useAdminApi` itself: importing admin-api.mjs sets VITE_ADMIN_API, which must happen before the suite
 * builds its fixture, and suites without an admin page must not get it.
 */
export function adminPages({ browser, mock, site, branch, useAdminApi }) {
  return async function adminPage(as, { viewport = { width: 1440, height: 900 }, colorScheme, storage, tab = "regions", wait = "#regions .rrow" } = {}) {
    const ctx = await adminContext({ browser, mock, useAdminApi, branch, as, storage }, { viewport, colorScheme });
    const page = await ctx.newPage();
    const errors = allErrors(page);
    await page.goto(`${site}/admin/#${tab}`);
    await page.waitForSelector(wait, { timeout: 15000 });
    return { ctx, page, errors };
  };
}

/**
 * The one admin page of a suite that drives it from start to end: signed in and mocked like adminPages (the owner
 * unless `as`), 1440 × 900, not yet navigated → { ctx, page, errors (allErrors), dialogs (dismissDialogs) }.
 */
export async function adminTab(options) {
  const ctx = await adminContext(options, { viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  return { ctx, page, errors: allErrors(page), dialogs: dismissDialogs(page) };
}

/**
 * open(as, options) for suites that call the admin API through the Worker handler (not through the admin page's
 * GitHub calls): a page with `useAdminApi` mounted on `adminUrl`, resolving to { ctx, page, api, errors }. Options:
 * viewport, colorScheme, mock (instead of the default one). `csp` collects Content-Security-Policy violations in
 * window.__csp.
 */
export function apiPages({ browser, mock, adminUrl, useAdminApi, csp = false }) {
  return async function open(as, { viewport = { width: 1440, height: 900 }, colorScheme, mock: m = mock } = {}) {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, colorScheme });
    if (csp) {
      await ctx.addInitScript(() => {
        window.__csp = [];
        document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
      });
    }
    const handle = await useAdminApi(ctx, m, { branch: "main", as, adminUrl });
    const page = await ctx.newPage();
    return { ctx, page, api: handle, errors: pageErrors(page) };
  };
}
