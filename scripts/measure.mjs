/**
 * Cold-load measurement in a headless browser, with the embed in a cross-origin iframe.
 *
 *   npm run build; and npm run measure
 *   SLUG=align QUERY='region=landmark-disc&view=flat' DIST=/path/to/dist npm run measure
 *
 * Serves dist/ on http://localhost:4173 (gzipped where a static host would, so byte counts are what readers download)
 * and a host page on http://127.0.0.1:4180 (different origin), then loads the host page in fresh browser contexts.
 * Records first paint, the viewer's wge-interactive and wge-hires marks, long tasks (main-thread stalls) and bytes.
 * Uses Playwright (a devDependency) and its Chromium (`npx playwright install chromium`).
 */
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const DIST = path.resolve(process.env.DIST || "dist");
const SLUG = process.env.SLUG || "inara";
// Extra query string for the embed, e.g. region=<id>&view=flat.
const QUERY = process.env.QUERY || "";
const RUNS = Number(process.env.RUNS || 3);
const OUT = path.resolve(".e2e");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".webp": "image/webp", ".json": "application/json", ".txt": "text/plain" };

/** Text files go out gzipped (like GitHub Pages does); images are already compressed. */
const GZIP = new Set([".html", ".js", ".css", ".json", ".txt"]);
const gzCache = new Map();
const site = createServer(async (req, res) => {
  let p = path.join(DIST, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (existsSync(p) && statSync(p).isDirectory()) p = path.join(p, "index.html");
  const rel = path.relative(DIST, p);
  if (rel.startsWith("..") || path.isAbsolute(rel) || !existsSync(p)) return res.writeHead(404).end();
  const ext = path.extname(p);
  const headers = { "Content-Type": TYPES[ext] ?? "application/octet-stream", "Cache-Control": "no-store", Vary: "Accept-Encoding" };
  let body = await readFile(p);
  if (GZIP.has(ext) && /\bgzip\b/.test(req.headers["accept-encoding"] ?? "")) {
    if (!gzCache.has(p)) gzCache.set(p, gzipSync(body, { level: 9 }));
    body = gzCache.get(p);
    headers["Content-Encoding"] = "gzip";
  }
  res.writeHead(200, headers);
  res.end(body);
}).listen(4173, "localhost");

const host = createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end(`<!doctype html><html><body style="margin:0;background:#202020;font:14px system-ui;color:#ddd">
<p style="padding:8px">Host page on another origin (stand-in for Obsidian Publish, dark theme)</p>
<iframe src="http://localhost:4173/v/${SLUG}/?${QUERY || "grid=1"}" width="100%" height="480"
 style="border:0;border-radius:8px;background:transparent" allow="fullscreen" title="globe"></iframe></body></html>`);
}).listen(4180, "127.0.0.1");

const PROFILES = [
  { name: "unthrottled (localhost)", net: null },
  { name: "10 Mbps / 60 ms RTT", net: { offline: false, latency: 60, downloadThroughput: (10e6 / 8), uploadThroughput: (5e6 / 8) } },
];

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist",
    // Keep the cross-origin iframe in-process so network throttling applies to it as well.
    "--disable-features=IsolateOrigins,site-per-process"],
});

const results = [];
for (const prof of PROFILES) {
  for (let i = 0; i < RUNS; i++) {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 560 }, deviceScaleFactor: 1 });
    // Long tasks (50 ms or more on the main thread) from the very start, in every frame.
    await ctx.addInitScript(() => {
      window.__wgeLong = [];
      try {
        new PerformanceObserver((l) => {
          for (const e of l.getEntries()) window.__wgeLong.push(e.duration);
        }).observe({ type: "longtask", buffered: true });
      } catch {
        /* no long-task timing */
      }
    });
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    if (prof.net) await cdp.send("Network.emulateNetworkConditions", prof.net);
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.goto("http://127.0.0.1:4180/");
    const frame = page.frames().find((f) => f.url().startsWith("http://localhost:4173/"));
    await frame.waitForFunction(() => document.documentElement.dataset.state === "hires" || document.documentElement.dataset.state === "fallback", null, { timeout: 30000 });
    // A moment for the upgrade's upload and crossfade to land in the long-task list.
    await page.waitForTimeout(600);
    const m = await frame.evaluate(() => {
      const paint = (n) => performance.getEntriesByName(n)[0]?.startTime ?? null;
      const res = performance.getEntriesByType("resource");
      const bytesOf = (test) => res.filter((r) => test(r.name)).reduce((n, r) => n + (r.encodedBodySize || 0), 0);
      const long = window.__wgeLong ?? [];
      return {
        crossOrigin: (() => { try { return window.parent.location.href && false; } catch { return true; } })(),
        state: document.documentElement.dataset.state,
        firstPaint: paint("first-paint"),
        fcp: paint("first-contentful-paint"),
        interactive: paint("wge-interactive"),
        hires: paint("wge-hires"),
        longCount: long.length,
        longTotal: long.reduce((a, b) => a + b, 0),
        longMax: long.length ? Math.max(...long) : 0,
        js: bytesOf((n) => /\.js(\?|$)/.test(n)),
        textures: bytesOf((n) => /\.webp(\?|$)/.test(n)),
        json: bytesOf((n) => /\.json(\?|$)/.test(n)),
        hiresTexture: performance.getEntriesByType("resource").filter((r) => r.name.endsWith(".webp")).map((r) => r.name.split("-").pop()).join(", "),
        threeLoaded: performance.getEntriesByType("resource").some((r) => /assets\/globe-/.test(r.name)),
        region: (() => {
          const r = performance.getEntriesByType("resource").find((x) => /\/regions\/[^/]+\.json$/.test(x.name));
          return r ? Math.round(r.responseEnd) : null;
        })(),
        bytes: performance.getEntriesByType("resource").reduce((n, r) => n + (r.encodedBodySize || 0), 0) +
          (performance.getEntriesByType("navigation")[0]?.encodedBodySize ?? 0),
      };
    });
    if (i === 0) {
      await page.waitForTimeout(800);
      await page.screenshot({ path: path.join(OUT, `host-${prof.net ? "throttled" : "fast"}.png`) });
    }
    results.push({ profile: prof.name, run: i + 1, ...m, errors: errors.join(" | ") || "none" });
    await ctx.close();
  }
}

// A poster-only screenshot: block the viewer module so only the inline LQIP poster shows.
{
  const ctx = await browser.newContext({ viewport: { width: 900, height: 560 } });
  await ctx.route(/assets\/globe-.*\.js$/, () => {});
  const page = await ctx.newPage();
  await page.goto("http://127.0.0.1:4180/");
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(OUT, "poster.png") });
  await ctx.close();
}

await browser.close();
site.close();
host.close();

const fmt = (v) => (v == null ? "n/a" : `${Math.round(v)} ms`);
const kb = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(2)} MB` : `${(n / 1024).toFixed(1)} KB`);
console.log(`\nEmbed: v/${SLUG}/?${QUERY || "grid=1"} (bytes as sent: text gzipped)`);
console.log("\n| Profile | Run | Cross-origin | First paint | FCP | Region JSON loaded | Interactive | Hi-res | Long tasks (n / total / max) | Three.js loaded | Textures loaded | JS | Textures | JSON | Total bytes | Errors |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const r of results)
  console.log(
    `| ${r.profile} | ${r.run} | ${r.crossOrigin} | ${fmt(r.firstPaint)} | ${fmt(r.fcp)} | ${fmt(r.region)} | ${fmt(r.interactive)} | ${fmt(r.hires)} | ${r.longCount} / ${fmt(r.longTotal)} / ${fmt(r.longMax)} | ${r.threeLoaded ? "yes" : "no"} | ${r.hiresTexture} | ${kb(r.js)} | ${kb(r.textures)} | ${kb(r.json)} | ${kb(r.bytes)} | ${r.errors} |`,
  );
// Medians per profile, so a run-to-run wobble doesn't hide (or fake) a change.
const median = (xs) => {
  const v = xs.filter((x) => x != null).sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : null;
};
console.log("\n| Profile | Interactive | Hi-res | Long-task total | Longest task | Total bytes |");
console.log("|---|---|---|---|---|---|");
for (const prof of PROFILES) {
  const rs = results.filter((r) => r.profile === prof.name);
  console.log(`| ${prof.name} | ${fmt(median(rs.map((r) => r.interactive)))} | ${fmt(median(rs.map((r) => r.hires)))} | ${fmt(median(rs.map((r) => r.longTotal)))} | ${fmt(median(rs.map((r) => r.longMax)))} | ${kb(median(rs.map((r) => r.bytes)))} |`);
}
console.log(`\nScreenshots in ${OUT}/`);
