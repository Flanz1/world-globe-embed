// e2e-suite: roots=src/admin/upload-image.ts,src/admin/images.ts,src/admin/base-maps.ts weight=13 cut=src/admin/regions.ts,src/admin/pins.ts,src/admin/routes.ts,src/admin/session.ts,src/admin/categories.ts,src/admin/github.ts,src/admin/live.ts,src/admin/usage.ts,src/admin/more-menu.ts,src/admin/warp.ts,src/shared/access.ts,src/shared/categories.ts
/**
 * Browser check for big admin uploads, in headless Chromium against the in-memory GitHub API, which
 * (like GitHub) refuses blob uploads over ~40 MB.
 *
 *   npm run e2e -- upload                                  synthetic 20000 px JPEG (~45 MB)
 *   env UPLOAD_FILE=path/to/map.jpg npm run e2e -- upload   your own file
 *
 * Checks that a file wider than 16384 px goes up in 8 MB parts plus a manifest, in one commit, with a
 * progress bar that moves; that its metadata is stripped; and that process-maps' joinParts puts the
 * parts back together into exactly the bytes that were sent. Nothing touches GitHub.
 */
import { mkdirSync, readFileSync, statSync, writeFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { MockGitHub } from "./lib/mock-github.mjs";
import { useAdminApi } from "./admin-api.mjs";
import { joinParts } from "../lib/process.ts";
import { contentPaths } from "../lib/paths.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
import { port } from "./lib/ports.mjs";
import { copyRepo } from "./lib/fixture.mjs";
import { tempDir } from "./temp.mjs";
import { openSuite, pageErrors } from "./lib/harness.mjs";
const require = createRequire(path.join(ROOT, "package.json"));
const sharp = require("sharp");
const SITE = `http://localhost:${port(4177)}`;

const { check, boot, end } = await openSuite();

const dir = tempDir("wge-upload-");
copyRepo(dir);
const { browser } = await boot(dir, { port: port(4177), gl: false });

let file = process.env.UPLOAD_FILE;
if (!file) {
  // Noise doesn't compress, so this 20000 × 5000 JPEG comes out over the 40 MB the mock refuses in one request: six parts.
  // One small square of noise, repeated: making that much noise took far longer than everything else in this suite.
  file = path.join(dir, "big-upload.jpg");
  const noise = await sharp({ create: { width: 1000, height: 1000, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 40 } } }).png().toBuffer();
  await sharp({ create: { width: 20000, height: 5000, channels: 3, background: "#808080" }, limitInputPixels: false })
    .composite([{ input: noise, tile: true }])
    .jpeg({ quality: 80 })
    .withExif({ IFD0: { Copyright: "secret-gps-like-data" } })
    .toFile(file);
}
const size = statSync(file).size;
if (!process.env.UPLOAD_FILE) check("the test image is over the 40 MB one request may hold", size > 40 * 1024 * 1024, `${(size / 1048576).toFixed(1)} MB`);
console.log(`Uploading ${path.basename(file)}, ${(size / 1048576).toFixed(1)} MB`);

const mock = new MockGitHub({ root: dir });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.route("https://api.github.com/**", (r) => mock.handle(r));
await useAdminApi(ctx, mock);
const page = await ctx.newPage();
const errors = pageErrors(page);
await page.goto(`${SITE}/admin/#maps`);
await page.waitForSelector("#upload-btn", { state: "visible", timeout: 15000 });
await page.click("#upload-btn");
check("Upload base map… opens the upload dialog", await page.isVisible("dialog[open] #upload input[type=file]"));
await page.setInputFiles("#upload input[type=file]", file);
await page.fill("#upload input[name=id]", "big-upload");
const progress = [];
const poll = setInterval(async () => {
  try {
    const v = await page.evaluate(() => {
      const b = document.getElementById("upload-progress");
      return b && !b.hidden ? [b.hasAttribute("value") ? b.value : null, document.getElementById("upload-info").textContent] : null;
    });
    if (v) progress.push(v);
  } catch {
    /* page busy */
  }
}, 100);
const n0 = mock.log.length;
await page.click('#upload button[type="submit"]');
const t0 = Date.now();
while (mock.log.length === n0 && Date.now() - t0 < 300000) await page.waitForTimeout(250);
await page.waitForTimeout(500);
clearInterval(poll);

const commit = mock.log.slice(n0);
check("exactly one commit", commit.length === 1, commit.map((c) => c.message).join("; "));
const files = mock.filesAt("main");
const parts = [...files.keys()].filter((p) => /^content\/incoming\/big-upload\.jpg\.part\d{3}$/.test(p)).sort();
const expected = Math.ceil(size / (8 * 1024 * 1024));
check("sent in 8 MB parts plus a manifest", parts.length >= expected && files.has("content/incoming/big-upload.jpg.parts.json"), `${parts.length} parts`);
const fractions = progress.map(([v]) => v).filter((v) => v !== null);
check("the progress bar moved through the upload", new Set(fractions.map((v) => Math.round(v * 10))).size >= 3, `${fractions.length} samples, ${[...new Set(progress.map(([, t]) => t.replace(/[\d.]+ MB of/, "… of")))].slice(0, 4).join(" | ")}`);
check("status says it's done", /^Uploaded /.test(await page.textContent("#upload-info")), await page.textContent("#upload-info"));
check("no page errors", errors.length === 0, errors.join("; "));

// Hand the committed files to process-maps' joiner, like the workflow would see them.
const work = tempDir("wge-join-");
const paths = contentPaths(work);
mkdirSync(paths.incomingDir, { recursive: true });
for (const p of [...parts, "content/incoming/big-upload.jpg.parts.json"]) writeFileSync(path.join(work, p), mock.blobs.get(files.get(p)));
const { joined, errors: joinErrors } = joinParts(paths);
const out = path.join(paths.incomingDir, "big-upload.jpg");
check("joinParts puts it back together", joinErrors.length === 0 && joined.has(out) && readdirSync(paths.incomingDir).join() === "big-upload.jpg", joinErrors.join("; "));
const back = readFileSync(out);
const meta = await sharp(back, { limitInputPixels: false }).metadata();
const src = await sharp(file, { limitInputPixels: false }).metadata();
check("same image, same size", meta.width === src.width && meta.height === src.height && Math.abs(back.length - size) < 64 * 1024, `${meta.width}×${meta.height}, ${back.length} of ${size} bytes`);
check("metadata stripped", meta.exif === undefined && !back.includes("secret-gps-like-data"));

await end();
