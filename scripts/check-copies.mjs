/**
 * Hand-kept copies: code that world-globe-embed and fantasy-timeline each keep by hand (the two repositories share no
 * package). scripts/hand-kept-copies.json lists them for this repository: a whole file, or one function (`name`), and
 * where its twin lives in the other repository. For each one this script fetches the twin from the other repository's
 * default branch (both are public, raw.githubusercontent.com) and compares the code, comments and blank lines left
 * out.
 *
 * A difference alone is not drift: some are intended, and each copy's header says which and names the other
 * repository's commit it was "last compared at". So when the two differ, the twin is fetched at that commit too:
 * unchanged since then means the differences are the known ones (a notice); changed means the other side moved on and
 * this copy needs a look (a warning). It never fails the build, because paired PRs land one after the other.
 *
 *   node scripts/check-copies.mjs           (in GitHub Actions the results are annotations on the files)
 *
 * Hand-kept copy, shared with the other repository (scripts/check-copies.mjs there; the list file is each
 * repository's own). Known difference: none.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HEADER = /hand-kept copy|kept by hand/i;
const COMPARED = /last compared at ([0-9a-f]{7,40})\b/i;
const BLOCK_START = /^\s*\/\*/;
const LINE_COMMENT = /^\s*\/\//;

/** Lines of `text` without trailing spaces, so editors' whitespace never counts as a difference. */
const lines = (text) => text.replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/\s+$/, ""));

/** Where the comment starting at line `i` ends: a `/* … *\/` block or a run of `//` lines. -1 when none starts there. */
function commentEnd(all, i) {
  let j = i;
  if (BLOCK_START.test(all[i])) while (j < all.length - 1 && !all[j].includes("*/")) j++;
  else if (LINE_COMMENT.test(all[i])) while (j < all.length - 1 && LINE_COMMENT.test(all[j + 1])) j++;
  else return -1;
  return j;
}

/**
 * Code only: blank lines and comments that start a line (`//` lines, `/* … *\/` blocks) left out, so the two
 * repositories' own comments never count as a difference. Code after a block's closing `*\/` is kept; a comment at the
 * end of a code line counts as code (cutting it safely would need a parser for strings and regexes).
 */
export function codeOnly(all) {
  const out = [];
  for (let i = 0; i < all.length; i++) {
    const end = commentEnd(all, i);
    let l = all[i];
    if (end >= 0) {
      const close = all[end].indexOf("*/");
      l = BLOCK_START.test(all[i]) && close >= 0 ? all[end].slice(close + 2) : "";
      i = end;
    }
    if (l.trim() !== "") out.push(l);
  }
  return out.join("\n");
}

/**
 * The code of a copy in `text` (see codeOnly), plus the commit its header names as "last compared at": one function
 * (`name`; from its declaration to the first `}` at the start of a line, its header the comment right above), or the
 * whole file (its header the first comment that says it is a hand-kept copy). Null when it isn't there.
 */
export function region(text, name) {
  const all = lines(text);
  if (name) {
    const start = all.findIndex((l) => new RegExp(`^(?:export\\s+)?(?:async\\s+)?(?:function\\*?\\s+|const\\s+|let\\s+)${name}\\b`).test(l));
    if (start < 0) return null;
    const end = all.findIndex((l, i) => i > start && /^};?$/.test(l));
    if (end < 0) return null;
    let top = start;
    while (top > 0 && /^\s*(\/\/|\/?\*)/.test(all[top - 1])) top--;
    const header = all.slice(top, start).join("\n");
    return { code: codeOnly(all.slice(start, end + 1)), compared: COMPARED.exec(header)?.[1] ?? null, line: start + 1 };
  }
  let header = "";
  for (let i = 0; i < all.length; i++) {
    const end = commentEnd(all, i);
    if (end < 0) continue;
    const comment = all.slice(i, end + 1).join("\n");
    if (HEADER.test(comment)) {
      header = comment;
      break;
    }
    i = end;
  }
  return { code: codeOnly(all), compared: COMPARED.exec(header)?.[1] ?? null, line: 1 };
}

/** What to say about one copy: "ok", a "notice" (known differences) or a "warning" (look at it), and why. */
export function verdict(copy, here, thereNow, thereThen) {
  const what = copy.name ? `${copy.name} (${copy.path})` : copy.path;
  const twin = `${copy.repo} ${copy.other}${copy.name ? `#${copy.otherName ?? copy.name}` : ""}`;
  if (!here) return { level: "warning", text: `${what}: the copy isn't in this repository any more; update scripts/hand-kept-copies.json.` };
  if (!thereNow) return { level: "warning", text: `${what}: its twin ${twin} wasn't found on ${copy.repo}'s default branch.` };
  if (here.code === thereNow.code) return { level: "ok", text: `${what}: identical to ${twin}.` };
  if (!here.compared) return { level: "warning", text: `${what}: differs from ${twin}, and its header names no "last compared at <commit>".` };
  if (!thereThen) return { level: "warning", text: `${what}: differs from ${twin}, and ${copy.repo}@${here.compared} (its "last compared at") couldn't be read.` };
  if (thereThen.code === thereNow.code) return { level: "notice", text: `${what}: differs from ${twin} only as at ${here.compared} (the known differences in its header).` };
  return { level: "warning", text: `${what}: ${twin} changed since ${here.compared}, when this copy was last compared. Compare them, then update this copy or its header.` };
}

async function fetchText(repo, ref, file) {
  const res = await fetch(`https://raw.githubusercontent.com/${repo}/${ref}/${file}`, {
    headers: { "User-Agent": "hand-kept-copies-check" },
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${repo}@${ref} ${file}: HTTP ${res.status}`);
  return res.text();
}

async function main() {
  const list = JSON.parse(readFileSync(path.join(ROOT, "scripts/hand-kept-copies.json"), "utf8"));
  const ci = !!process.env.GITHUB_ACTIONS;
  const cache = new Map();
  const get = (ref, file) => {
    const key = `${ref}:${file}`;
    if (!cache.has(key)) cache.set(key, fetchText(list.repo, ref, file));
    return cache.get(key);
  };
  let warnings = 0;
  for (const c of list.copies) {
    const copy = { ...c, repo: list.repo, other: c.other ?? c.path };
    let v;
    let here = null;
    try {
      here = region(readFileSync(path.join(ROOT, copy.path), "utf8"), copy.name);
    } catch {
      /* the file is gone: reported below */
    }
    try {
      const nowText = await get(list.branch, copy.other);
      const thereNow = nowText === null ? null : region(nowText, copy.otherName ?? copy.name);
      let thereThen = null;
      if (here?.compared && thereNow && here.code !== thereNow.code) {
        const thenText = await get(here.compared, copy.other);
        thereThen = thenText === null ? null : region(thenText, copy.otherName ?? copy.name);
      }
      v = verdict(copy, here, thereNow, thereThen);
    } catch (e) {
      v = { level: "warning", text: `${copy.name ?? copy.path}: couldn't compare with ${list.repo} (${e.message}).` };
    }
    if (v.level === "warning") warnings++;
    if (ci && v.level !== "ok") console.log(`::${v.level} file=${copy.path},line=${here?.line ?? 1},title=Hand-kept copy::${v.text}`);
    else console.log(`${v.level.padEnd(7)} ${v.text}`);
  }
  console.log(`\n${list.copies.length} hand-kept copies compared with ${list.repo}; ${warnings} to look at.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
