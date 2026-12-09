// The Playwright version the lockfile installs, for the e2e job's container image (.github/workflows/e2e.yml): the
// image mcr.microsoft.com/playwright:v<version>-noble holds the browser build that exact release expects, so it is read
// from package-lock.json instead of being written down twice (Dependabot bumps the lockfile, not the workflow).
//
//   node scripts/playwright-version.mjs   prints it; in GitHub Actions also writes playwright=<version> to $GITHUB_OUTPUT
//
// Needs no npm ci: it only reads package-lock.json. Fails with an error annotation when the version can't be read, or
// when playwright and playwright-core disagree (the image matches one release, so both must).
//
// Hand-kept copy, shared with fantasy-timeline (scripts/playwright-version.mjs there), last compared at a520cac.
// Known differences: PACKAGES and the plain-release message. This repository installs playwright (the e2e suites drive
// Chromium through it), not @playwright/test, which the timeline's test runner needs.

import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES = ["playwright", "playwright-core"];

/** The one Playwright version in a parsed package-lock.json (lockfileVersion 2 or 3), or an Error saying why not. */
export function playwrightVersion(lock) {
  const found = PACKAGES.map((name) => [name, lock?.packages?.[`node_modules/${name}`]?.version]);
  const missing = found.filter(([, v]) => typeof v !== "string").map(([name]) => name);
  if (missing.length) throw new Error(`package-lock.json has no installed version for ${missing.join(", ")}`);
  const versions = new Set(found.map(([, v]) => v));
  if (versions.size > 1) throw new Error(`package-lock.json installs different Playwright versions: ${found.map(([n, v]) => `${n} ${v}`).join(", ")}`);
  const [version] = versions;
  // Only a plain release has an image (and nothing else may reach the image name).
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`playwright ${version} is not a plain release (x.y.z), so there is no image for it`);
  return version;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const version = playwrightVersion(JSON.parse(readFileSync(path.join(ROOT, "package-lock.json"), "utf8")));
    console.log(version);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `playwright=${version}\n`);
  } catch (e) {
    console.log(process.env.GITHUB_ACTIONS ? `::error title=Playwright version::${e.message}` : `error: ${e.message}`);
    process.exit(1);
  }
}
