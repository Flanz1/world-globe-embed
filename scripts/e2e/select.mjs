/**
 * Picks the e2e suites a change needs, from the files it touched.
 *
 *   node scripts/e2e/select.mjs [base-ref]     prints suite names (space separated), or nothing
 *
 * TypeScript under src/ and worker/ is matched through the import graph: each suite's header names the
 * entry files its page or process loads (see readSuites), and a changed file selects every suite whose
 * entries import it, directly or not. So a change to the Regions tab selects the suites that load
 * the whole admin page (regions, roles), not the editor suites that only open the editor.
 * Other files (CSS, build scripts, schema, the suites themselves) have the rules in RULES.
 * Docs, tests/ and content/ select nothing, and `check` already typechecks, lints and builds everything.
 * The full suite runs nightly (e2e.yml), which covers what this leaves out.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const HERE = path.join(ROOT, "scripts/e2e");

/** Shorthands a suite header may use for groups of entry files. */
export const GROUPS = {
  ADMIN: ["src/admin/main.ts"],
  EDITOR: ["src/admin/editor/editor.ts"],
  VIEWER: ["src/viewer/boot.ts", "src/viewer/globe.ts", "src/viewer/flat.ts", "src/viewer/region-ui.ts"],
  WORKER: ["worker/src/handler.ts", "worker/src/index.ts"],
};
/**
 * Files the editor imports but that the editor suites don't test (the Regions tab, sign-in session,
 * categories): changes there don't select them. Roots keep the path from the entry; these are cut.
 */
const EDITOR_CUT = ["src/admin/regions.ts", "src/admin/session.ts", "src/admin/categories.ts", "src/admin/github.ts", "src/shared/access.ts", "src/shared/categories.ts"];

/**
 * The suite registry. A suite is any scripts/e2e/<name>.mjs whose first line is a header like
 *
 *   // e2e-suite: roots=EDITOR,VIEWER,src/shared/tiers.ts weight=5
 *
 * roots: the entry files its page or process loads (GROUPS names or repo paths). A suite whose roots
 *        include EDITOR is an editor suite: the import graph is cut at EDITOR_CUT for it.
 * weight: optional rough runtime, about seconds/15 on a CI job (default 1); the runner starts slow suites first
 *         and CI splits the jobs by it (shard). Refresh from the PASS lines of a full run when they drift.
 * cut:    optional comma-separated files to cut the import graph at (changes there don't select the
 *         suite), for suites that load a page but test only part of it. Editor suites default to EDITOR_CUT.
 *
 * Adding a suite is just adding its file with the header: no shared list to edit, so parallel
 * branches that each add a suite don't conflict here.
 */
export function readSuites(dir = HERE) {
  const suites = [];
  for (const file of readdirSync(dir).sort()) {
    const m = /^([\w-]+)\.mjs$/.exec(file);
    if (!m) continue;
    const first = readFileSync(path.join(dir, file), "utf8").split("\n", 1)[0];
    const h = /^\/\/ e2e-suite:(.*)$/.exec(first);
    if (!h) continue;
    const attrs = Object.fromEntries([...h[1].matchAll(/(\w+)=(\S+)/g)].map((a) => [a[1], a[2]]));
    const tokens = (attrs.roots ?? "").split(",").filter(Boolean);
    const roots = tokens.flatMap((t) => GROUPS[t] ?? [t]);
    const editor = tokens.includes("EDITOR");
    const cut = attrs.cut ? attrs.cut.split(",").filter(Boolean) : editor ? EDITOR_CUT : [];
    suites.push({ name: m[1], roots, editor, cut, weight: Number(attrs.weight) || 1, quarantine: attrs.quarantine ?? "" });
  }
  return suites.sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name));
}

const EVERY = readSuites();
/**
 * Quarantined suites (header `quarantine=<issue>`): known-flaky, skipped by path selection and full runs until
 * their issue is fixed. They still run when named: `npm run e2e tiles`. Name -> issue number.
 */
export const QUARANTINED = Object.fromEntries(EVERY.filter((s) => s.quarantine).map((s) => [s.name, s.quarantine]));
const SUITES = EVERY.filter((s) => !s.quarantine);
/** Every suite that runs by default, slowest first. */
export const ALL = SUITES.map((s) => s.name);
/** Entry files each suite exercises. Editor suites cut the graph at EDITOR_CUT. */
export const SUITE_ROOTS = Object.fromEntries(SUITES.map((s) => [s.name, s.roots]));
const EDITOR_SUITES = new Set(SUITES.filter((s) => s.editor).map((s) => s.name));
const CUTS = Object.fromEntries(SUITES.map((s) => [s.name, s.cut]));

/** [pattern, suites | (match) => suites]; first match wins. [] = no e2e needed. */
const RULES = [
  [/^(docs|tests|content)\//, []],
  [/\.md$/, []],
  [/^scripts\/e2e\/select\.(mjs|d\.mts)$/, []], // unit-tested in tests/e2e-select.test.ts
  [/^scripts\/e2e\/run\.mjs$/, ["view", "ring-select"]], // a quick smoke of the runner
  [/^\.github\/workflows\/e2e\.yml$/, ["view", "ring-select"]], // a quick smoke of the workflow
  [/^scripts\/e2e\/(fixture|ports|mock-github|admin-api|ci-timeouts|regions-ui)\.(mjs|d\.mts)$/, ALL],
  [/^scripts\/e2e\/([\w-]+)\.mjs$/, (m) => (ALL.includes(m[1]) ? [m[1]] : [])],
  [/^(package(-lock)?\.json|vite\.config\.ts|tsconfig\.json|eslint\.config\.js)$/, ALL],
  [/^src\/admin\/editor\/.*\.css$/, () => [...EDITOR_SUITES]],
  [/^(src\/admin\/.*\.css|admin\/.*)$/, ["regions", "roles"]],
  [/^src\/(viewer|shared)\/.*\.css$/, ["view", "regions"]],
  [/^(schema\/|scripts\/build-worker-validators)/, ["regions", "roles"]],
  [/^worker\/(?!src\/.*\.ts$)/, ["roles"]],
  [/^scripts\/(process-maps|import-map|coast)\.ts$|^scripts\/lib\/(process|coast)/, ["tiers", "tiles", "upload", "coast"]],
  // Build and page generation: every suite builds a fixture, and `regions` covers the admin and embed pages.
  [/^scripts\//, ["regions"]],
];

let graph;
/**
 * suite → Set of repo-relative files its entries import. Built once with esbuild.
 * The cut is applied by walking the metafile's import edges rather than through esbuild's `external`,
 * which doesn't match absolute paths on Windows (so the cut silently did nothing there).
 */
function importGraph() {
  if (graph) return graph;
  const { buildSync } = createRequire(path.join(ROOT, "package.json"))("esbuild");
  graph = {};
  for (const [suite, entries] of Object.entries(SUITE_ROOTS)) {
    const r = buildSync({
      entryPoints: entries.map((e) => path.join(ROOT, e)),
      absWorkingDir: ROOT,
      bundle: true,
      write: false,
      metafile: true,
      outdir: "out",
      platform: "browser",
      packages: "external",
      logLevel: "silent",
      loader: { ".css": "empty" },
      define: { "import.meta.env": "{}" },
    });
    const norm = (f) => f.replace(/\\/g, "/");
    const inputs = Object.fromEntries(Object.entries(r.metafile.inputs).map(([f, v]) => [norm(f), v]));
    const cut = new Set(CUTS[suite]);
    const seen = new Set();
    const todo = entries.filter((e) => !cut.has(e));
    while (todo.length) {
      const f = todo.pop();
      if (seen.has(f)) continue;
      seen.add(f);
      for (const imp of inputs[f]?.imports ?? []) {
        const p = norm(imp.path);
        if (!imp.external && p in inputs && !cut.has(p) && !seen.has(p)) todo.push(p);
      }
    }
    graph[suite] = seen;
  }
  return graph;
}

export function select(files) {
  const out = new Set();
  for (const f of files) {
    const rule = RULES.find(([re]) => re.test(f));
    if (rule) {
      const [re, suites] = rule;
      for (const s of typeof suites === "function" ? suites(re.exec(f)) : suites) out.add(s);
    } else if (/\.(ts|js)$/.test(f)) {
      const g = importGraph();
      for (const [suite, files] of Object.entries(g)) if (files.has(f)) out.add(suite);
    }
  }
  return ALL.filter((s) => out.has(s));
}

/**
 * Splits suites into at most maxShards groups of about equal runtime, for parallel CI jobs.
 * A suite's cost is its weight plus SETUP (the fixture copy and build every suite does). Groups aim at
 * `target` cost each, so a few small suites stay in one job instead of paying a job's start-up each.
 * Longest-first into the cheapest group. Returns groups of names, each slowest first; [] for no suites.
 */
export const SETUP = 1;
export function shard(names, maxShards = 8, target = 20) {
  const weight = Object.fromEntries(EVERY.map((s) => [s.name, s.weight]));
  const cost = (n) => (weight[n] ?? 1) + SETUP;
  const sorted = [...names].sort((a, b) => cost(b) - cost(a) || a.localeCompare(b));
  const total = sorted.reduce((t, n) => t + cost(n), 0);
  const k = Math.max(0, Math.min(maxShards, sorted.length, Math.ceil(total / target)));
  const groups = Array.from({ length: k }, () => ({ cost: 0, names: [] }));
  for (const n of sorted) {
    const g = groups.reduce((a, b) => (b.cost < a.cost ? b : a));
    g.names.push(n);
    g.cost += cost(n);
  }
  return groups.map((g) => g.names);
}

if (process.argv[1]?.endsWith("select.mjs")) {
  const base = process.argv[2] ?? "origin/main";
  const files = execFileSync("git", ["diff", "--name-only", `${base}...HEAD`], { encoding: "utf8" }).split("\n").filter(Boolean);
  console.log(select(files).join(" "));
}
