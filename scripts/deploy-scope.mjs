// Whether a deploy may leave out `npm run check` (typecheck, lint, unit tests) because only content changed since the live
// site was built (.github/workflows/deploy.yml, step "See if only content changed"). On the same code the check can only give
// the same result again: the unit tests that read content/ or public/maps/ run anyway (tests/deploy-scope.test.ts keeps their
// list complete).
//
//   SITE=https://… node scripts/deploy-scope.mjs   prints the decision; in GitHub Actions also writes content-only=<true|false>
//
// The live commit comes from the site's version.txt, not from the last successful Deploy run: a run that published nothing
// because an upload was waiting also ends in success, and it never ran the check. Whatever is live did pass it, itself or
// through the live commit before it with the same code. Anything unclear (no version.txt, a commit that can't be fetched, a git
// error) means the check runs. `npm run validate` checks the content itself and runs on every deploy.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** The commit in a version.txt, or null when it holds anything else (a 404 page, an empty file, a short SHA). */
export const commitIn = (text) => /^\s*([0-9a-f]{40})\s*$/.exec(text)?.[1] ?? null;

/** Content the check never reads. Code under content/ isn't: eslint and vitest would pick it up there. */
export const isContent = (file) => /^(content|public\/maps)\/./.test(file) && !/\.[cm]?[jt]sx?$/i.test(file);

/** Compares the live commit (null when unknown) with the checked out one in `cwd`: may the check be left out, and why. */
export function scope(live, cwd = process.cwd()) {
  if (!live) return { contentOnly: false, why: "the live commit is unknown" };
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  let files;
  try {
    // The checkout holds one commit. File contents aren't needed to list what differs, so they aren't fetched.
    git("fetch", "-q", "--no-tags", "--depth=1", "--filter=blob:none", "origin", live);
    // --no-renames: a file moved out of src/ into content/ must show up as the source file it was.
    files = git("diff", "--name-only", "--no-renames", "-z", live, "HEAD").split("\0").filter(Boolean);
  } catch (e) {
    return { contentOnly: false, why: `git couldn't compare with the live commit ${live}: ${String(e.stderr || e.message).trim()}` };
  }
  const other = files.filter((f) => !isContent(f));
  if (other.length) return { contentOnly: false, why: `${other.length} changed file(s) since the live commit ${live} aren't content, such as ${other[0]}` };
  return { contentOnly: true, why: `all ${files.length} changed file(s) since the live commit ${live} are content` };
}

/** The live site's commit, or null. */
export async function liveCommit(site, get = fetch) {
  try {
    const res = await get(`${site.replace(/\/+$/, "")}/version.txt?nocache=${Date.now()}`, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
    return res.ok ? commitIn(await res.text()) : null;
  } catch {
    return null;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { contentOnly, why } = scope(process.env.SITE ? await liveCommit(process.env.SITE) : null);
  console.log(`${contentOnly ? "Leaving out the typecheck, lint and unit tests" : "Running the typecheck, lint and unit tests"}: ${why}.`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `content-only=${contentOnly}\n`);
}
