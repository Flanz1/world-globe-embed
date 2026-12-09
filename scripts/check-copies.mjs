/**
 * Hand-kept copies: code that world-globe-embed and fantasy-timeline each keep by hand (the two repositories share no
 * package). scripts/hand-kept-copies.json lists them for this repository: a whole file, or one function (`name`), and
 * where its twin lives in the other repository. For each one this script fetches the twin from the other repository's
 * default branch (both are public, raw.githubusercontent.com) and compares the code, comments and blank lines left
 * out. A workflow (`.yml`) has `#` comments, and its `name` is one step's (`- name: …`).
 *
 * A difference alone is not drift: some are intended, and each copy's header says which and names the other
 * repository's commit it was "last compared at". So when the two differ, the twin is fetched at that commit too:
 * unchanged since then means the differences are the known ones (a notice); changed means the other side moved on and
 * this copy needs a look (a warning). It never fails the build, because paired PRs land one after the other.
 *
 *   node scripts/check-copies.mjs           (in GitHub Actions the results are annotations on the files)
 *
 * Hand-kept copy, shared with the other repository (scripts/check-copies.mjs there; the list file is each
 * repository's own); last compared at 92aed76 (fantasy-timeline#67). Known difference, until fantasy-timeline mirrors
 * world-globe-embed#375: this copy also reads workflows (`#` comments, one step by name). After that: none.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HEADER = /hand-kept copy|kept by hand/i;
const COMPARED = /last compared at ([0-9a-f]{7,40})\b/i;
const BLOCK_START = /^\s*\/\*/;
const LINE_COMMENT = /^\s*\/\//;
const HASH_COMMENT = /^\s*#/;
/** Files whose comments are `#` lines (workflows) rather than `//` and `/* … *\/`. */
const HASH_FILE = /\.ya?ml$/i;
const CI = !!process.env.GITHUB_ACTIONS;

/** Lines of `text` without trailing spaces, so editors' whitespace never counts as a difference. */
const lines = (text) => text.replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/\s+$/, ""));

/** Where on line `j` the block opened on line `i` closes; on line `i` itself only after its `/*` (so `/*\/` doesn't). */
const closeIn = (all, i, j) => all[j].indexOf("*/", j === i ? all[i].indexOf("/*") + 2 : 0);

/**
 * Where the comment starting at line `i` ends: a `/* … *\/` block or a run of `//` lines (with `hash`, a run of `#`
 * lines). -1 when none starts there.
 */
function commentEnd(all, i, hash = false) {
  const line = hash ? HASH_COMMENT : LINE_COMMENT;
  let j = i;
  if (!hash && BLOCK_START.test(all[i])) while (j < all.length - 1 && closeIn(all, i, j) < 0) j++;
  else if (line.test(all[i])) while (j < all.length - 1 && line.test(all[j + 1])) j++;
  else return -1;
  return j;
}

/**
 * Code only: blank lines and comments that start a line (`//` lines, `/* … *\/` blocks) left out, so the two
 * repositories' own comments never count as a difference. Code after a block's closing `*\/` is kept; a comment at the
 * end of a code line counts as code (cutting it safely would need a parser for strings and regexes). With `hash` (a
 * workflow), the comments are `#` lines instead, a shell script's inside a `run: |` included. Any line that starts with
 * `#` counts, so a block scalar's own content that does (a Markdown heading in a heredoc) is left out too.
 */
export function codeOnly(all, hash = false) {
  const out = [];
  for (let i = 0; i < all.length; i++) {
    const end = commentEnd(all, i, hash);
    let l = all[i];
    if (end >= 0) {
      const close = !hash && BLOCK_START.test(all[i]) ? closeIn(all, i, end) : -1;
      l = close >= 0 ? all[end].slice(close + 2) : "";
      i = end;
    }
    if (l.trim() !== "") out.push(l);
  }
  return out.join("\n");
}

/** One workflow step, `- name: <name>` up to the next line indented no deeper (the next step or job), as region() returns it. */
function step(all, name) {
  const id = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const declares = new RegExp(`^( *)- name: (["']?)${id}\\2$`);
  const start = all.findIndex((l) => declares.test(l));
  if (start < 0) return null;
  const indent = declares.exec(all[start])[1].length;
  let end = all.length - 1;
  for (let i = start + 1; i < all.length; i++) {
    if (all[i].trim() === "" || HASH_COMMENT.test(all[i])) continue;
    if (all[i].length - all[i].trimStart().length <= indent) {
      end = i - 1;
      break;
    }
  }
  let top = start;
  while (top > 0 && HASH_COMMENT.test(all[top - 1])) top--;
  const header = all.slice(top, start).join("\n");
  return { code: codeOnly(all.slice(start, end + 1), true), compared: COMPARED.exec(header)?.[1] ?? null, line: start + 1 };
}

/**
 * The code of a copy in `text` (see codeOnly), plus the commit its header names as "last compared at": one function
 * (`name`; from its declaration to the first `}` at the start of a line, its header the comment right above), or the
 * whole file (its header the first comment that says it is a hand-kept copy). `file` is the copy's path: in a workflow
 * the comments are `#` lines and `name` is a step's. Null when it isn't there.
 */
export function region(text, name, file = "") {
  const hash = HASH_FILE.test(file);
  const all = lines(text);
  if (name && hash) return step(all, name);
  if (name) {
    const id = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const declares = new RegExp(`^(?:export\\s+)?(?:async\\s+)?(?:function\\*?\\s+|const\\s+|let\\s+)${id}(?![\\w$])`);
    const start = all.findIndex((l) => declares.test(l));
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
    const end = commentEnd(all, i, hash);
    if (end < 0) continue;
    const comment = all.slice(i, end + 1).join("\n");
    if (HEADER.test(comment)) {
      header = comment;
      break;
    }
    i = end;
  }
  return { code: codeOnly(all, hash), compared: COMPARED.exec(header)?.[1] ?? null, line: 1 };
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
  if (thereThen.code === thereNow.code) return { level: "notice", text: `${what}: differs from ${twin}, which hasn't changed since ${here.compared} (the known differences in its header; if this change edited the copy, check whether the twin needs the same).` };
  return { level: "warning", text: `${what}: ${twin} changed since ${here.compared}, when this copy was last compared. Compare them, then update this copy or its header.` };
}

/** A GitHub Actions annotation, its message and properties escaped so that neither can end the command or start one. */
const escData = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escProp = (s) => escData(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
export function annotation(level, file, line, text) {
  const where = file ? `file=${escProp(file)},line=${line},` : "";
  return `::${level} ${where}title=Hand-kept copies::${escData(text)}`;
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
  if (!list?.repo || !list.branch || !Array.isArray(list.copies)) throw new Error("scripts/hand-kept-copies.json needs repo, branch and copies");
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
      here = region(readFileSync(path.join(ROOT, copy.path), "utf8"), copy.name, copy.path);
    } catch {
      /* the file is gone: reported below */
    }
    try {
      const nowText = await get(list.branch, copy.other);
      const thereNow = nowText === null ? null : region(nowText, copy.otherName ?? copy.name, copy.other);
      let thereThen = null;
      if (here?.compared && thereNow && here.code !== thereNow.code) {
        const thenText = await get(here.compared, copy.other);
        thereThen = thenText === null ? null : region(thenText, copy.otherName ?? copy.name, copy.other);
      }
      v = verdict(copy, here, thereNow, thereThen);
    } catch (e) {
      v = { level: "warning", text: `${copy.name ?? copy.path}: couldn't compare with ${list.repo} (${e?.message ?? String(e)}).` };
    }
    if (v.level === "warning") warnings++;
    if (CI && v.level !== "ok") console.log(annotation(v.level, copy.path, here?.line ?? 1, v.text));
    else console.log(`${v.level.padEnd(7)} ${v.text}`);
  }
  console.log(`\n${list.copies.length} hand-kept copies compared with ${list.repo}; ${warnings} to look at.`);
}

// Never a failure, even when the check itself can't run (a broken list, no network): say so and exit 0.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch((e) => {
    const text = `the check couldn't run: ${e?.message ?? String(e)}`;
    console.log(CI ? annotation("warning", null, 0, text) : `warning ${text}`);
  });
}
