/**
 * Picks the e2e suites a change needs, from the files it touched.
 *
 *   node scripts/e2e/select.mjs [base-ref]     prints suite names (space separated), or nothing
 *
 * TypeScript under src/ and worker/ is matched through the import graph: each suite's header names the
 * entry files its page or process loads (see readSuites), and a changed file selects every suite whose
 * entries import it, directly or not. So a change to the Regions tab selects the suites that load
 * the whole admin page (regions, roles), not the editor suites that only open the editor.
 * Other files (CSS, build scripts, schema, the suites themselves) have the rules in RULES. Some rules look inside
 * the change (a Context, see changes()): a dependency bump runs suites only when the build, the pages or the
 * suites use that package (not lint/typecheck/unit-test tools), and a suite whose header only changed its
 * `weight=` doesn't run. `--explain` says which changed file picked each suite.
 * Docs, tests/ and content/ select nothing, and `check` already typechecks, lints and builds everything.
 * The full suite runs nightly (e2e-nightly.yml), which covers what this leaves out.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { adjacency, importEdges, importsOf, reach, sourceFiles, workersOf } from "../lib/import-graph.mjs";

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
 * Files the editor imports but that the editor suites don't test (the Maps tab and its store, sign-in session,
 * categories): changes there don't select them. Roots keep the path from the entry; these are cut.
 */
const EDITOR_CUT = ["src/admin/regions.ts", "src/admin/regions-store.ts", "src/admin/session.ts", "src/admin/categories.ts", "src/admin/github.ts", "src/shared/access.ts", "src/shared/categories.ts"];

/**
 * The suite registry. A suite is any scripts/e2e/<name>.mjs whose first line is a header like
 *
 *   // e2e-suite: roots=EDITOR,VIEWER,src/shared/tiers.ts weight=5
 *
 * roots: the entry files its page or process loads (GROUPS names or repo paths). A suite whose roots
 *        include EDITOR is an editor suite: the import graph is cut at EDITOR_CUT for it.
 * weight: optional rough runtime, about seconds/5 on a CI job (default 1); the runner starts slow suites first
 *         and CI splits the jobs by it (shard). On CI the runner warns when one no longer fits (underweight).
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

/** The suites that share tiles.mjs. */
const TILES = ["tiles", "tiles-flat", "tiles-fetch"];

/** [pattern (or anything with a test()), suites | (match) => suites]; first match wins. [] = no e2e needed. */
const RULES = [
  [/^(docs|tests|content)\//, []],
  [/\.md$/, []],
  [/^scripts\/(e2e\/select|lib\/import-graph)\.(mjs|d\.mts)$/, []], // unit-tested in tests/e2e-select.test.ts and tests/layers.test.ts
  [/^scripts\/check-diagrams\.mjs$/, []], // checks docs/architecture only (its own workflow, diagrams.yml)
  [/^scripts\/e2e\/run\.mjs$/, ["view", "ring-select"]], // a quick smoke of the runner
  [/^scripts\/(e2e\/shards|playwright-version)\.mjs$/, ["view", "ring-select"]], // e2e.yml gets its job matrix and container from them: a quick smoke of that
  [/^\.github\/workflows\/e2e\.yml$/, ["view", "ring-select"]], // a quick smoke of the workflow
  [/^\.github\/actions\//, ["view", "ring-select"]], // the setup action, which e2e runs inside the Playwright container
  [/^scripts\/e2e\/(lib\/.*|(admin-api|temp)\.(mjs|d\.mts))$/, ALL], // the helpers every suite shares
  // One file with the checks of three suites: tiles-flat.mjs and tiles-fetch.mjs run tiles.mjs for their part.
  [/^scripts\/e2e\/tiles\.mjs$/, (m, f, ctx) => (weightOnly(f, ctx) ? [] : TILES)],
  // A suite's own file runs that suite, unless only the `weight=` in its header changed.
  [/^scripts\/e2e\/([\w-]+)\.mjs$/, (m, f, ctx) => (!ALL.includes(m[1]) || weightOnly(f, ctx) ? [] : [m[1]])],
  // Lint config only affects `npm run lint` (in check).
  [/^eslint\.config\.js$/, []],
  // The hand-kept copies check only compares source text with the other repository (its own workflow, copies.yml).
  [/^scripts\/(check-copies\.(mjs|d\.mts)|hand-kept-copies\.json)$|^\.github\/workflows\/copies\.yml$/, []],
  // Dependencies: only changes to packages the build, the pages or the suites use (see dependencySuites).
  [/^package(-lock)?\.json$/, (m, f, ctx) => dependencySuites(f, ctx)],
  [/^(vite\.config\.ts|tsconfig\.json)$/, ALL],
  // The editor's styles: its section of the admin stylesheet, and the route tool's sheet (editor/route-tool.ts imports
  // it, and the routes suite drives the route tool).
  [/^src\/admin\/(editor\/.*|css\/editor)\.css$/, () => [...EDITOR_SUITES]],
  [/^src\/admin\/routes\.css$/, () => [...new Set([...EDITOR_SUITES, "routes"])]],
  [/^(src\/admin\/.*\.css|admin\/.*)$/, ["regions", "roles"]],
  [/^src\/(viewer|shared)\/.*\.css$/, ["view", "region-embed"]],
  [/^(schema\/|scripts\/build-worker-validators|scripts\/lib\/schemas\.ts$)/, ["regions", "roles"]],
  // Worker code (including the generated validators.js) goes through the import graph; the rest (wrangler.toml…) runs roles.
  [/^worker\/(?!src\/.*\.(ts|js)$)/, ["roles"]],
  // Command-line tools, reports and other workflows' scripts: no suite would notice a change to them.
  [{ test: (f) => f.startsWith("scripts/") && !suiteScripts().has(f) }, []],
  [/^scripts\/(process-maps\.ts$|lib\/(process|coast|realign|svg-map))/, ["tiers", ...TILES, "upload", "coast"]],
  // What every embed page is made of: the suites that open one.
  [/^scripts\/lib\/(pages|build-boot)\.ts$/, () => ALL.filter((s) => SUITE_ROOTS[s].includes("src/viewer/boot.ts"))],
  [/^scripts\/lib\/facts\.ts$/, ["facts", "regions", "region-embed"]],
  // The rest of the build and page generation: every suite builds a fixture, and these two cover the admin and embed pages.
  [/^scripts\//, ["regions", "region-embed"]],
];

/** The scripts a suite runs or imports: what `npm run build` and the fixture run (and Vite's config), what the suites import, and what those import. */
let scripts;
function suiteScripts() {
  if (scripts) return scripts;
  const edges = importEdges(ROOT, ["scripts"]);
  const config = importsOf("vite.config.ts", readFileSync(path.join(ROOT, "vite.config.ts"), "utf8")).map((e) => e.to);
  const next = adjacency(edges);
  scripts = reach(["scripts/validate-content.ts", "scripts/generate-pages.ts", "scripts/process-maps.ts", ...config, ...ALL.map((s) => `scripts/e2e/${s}.mjs`)], (f) => next.get(f) ?? []);
  return scripts;
}

let graph;
/**
 * suite → Set of repo-relative files its entries import. One esbuild run over every suite's entries: what a file imports
 * doesn't depend on the suite, so each suite's set is a walk through the same metafile.
 * The cut is applied by walking the metafile's import edges (reach, scripts/lib/import-graph.mjs) rather than through
 * esbuild's `external`, which doesn't match absolute paths on Windows (so the cut silently did nothing there).
 * esbuild doesn't follow `new Worker(new URL(…))`, so the workers are entry points of their own and an edge leads to
 * each from the file that starts it: a suite whose page never starts one still doesn't run for it.
 */
function importGraph() {
  if (graph) return graph;
  const { buildSync } = createRequire(path.join(ROOT, "package.json"))("esbuild");
  const workers = new Map(sourceFiles(ROOT, "src").map((f) => [f, workersOf(f, readFileSync(path.join(ROOT, f), "utf8"))]).filter(([, w]) => w.length));
  const entries = new Set([...Object.values(SUITE_ROOTS).flat(), ...[...workers.values()].flat()]);
  const r = buildSync({
    entryPoints: [...entries].map((e) => path.join(ROOT, e)),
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
  const next = (f) => [...(inputs[f]?.imports ?? []).filter((imp) => !imp.external).map((imp) => norm(imp.path)), ...(workers.get(f) ?? [])].filter((p) => p in inputs);
  graph = Object.fromEntries(Object.entries(SUITE_ROOTS).map(([suite, roots]) => [suite, reach(roots, next, new Set(CUTS[suite]))]));
  return graph;
}

/**
 * What a change can be compared with, for the rules that look inside files (dependencies, suite headers):
 * before(file) / after(file) return the file's text at the merge base / at HEAD, or null (missing or unknown).
 * Without it those rules assume the worst.
 */
/** @typedef {{ before?: (f: string) => string | null, after?: (f: string) => string | null }} Context */

/** suite -> why it runs (the changed files and rules that picked it), in ALL's order. */
export function explain(files, ctx = {}) {
  const why = new Map();
  const add = (suites, reason) => {
    for (const s of suites) {
      if (!why.has(s)) why.set(s, []);
      if (!why.get(s).includes(reason)) why.get(s).push(reason);
    }
  };
  for (const f of files) {
    const rule = RULES.find(([re]) => re.test(f));
    if (rule) {
      const [re, suites] = rule;
      const picked = typeof suites === "function" ? suites(re.exec(f), f, ctx) : suites;
      const detail = Array.isArray(picked) ? "" : picked.why;
      add(Array.isArray(picked) ? picked : picked.suites, detail ? `${f} (${detail})` : f);
    } else if (/\.(ts|js)$/.test(f)) {
      const g = importGraph();
      add(Object.keys(g).filter((suite) => g[suite].has(f)), `${f} (imported by its page)`);
    }
  }
  return new Map(ALL.filter((s) => why.has(s)).map((s) => [s, why.get(s)]));
}

export function select(files, ctx = {}) {
  return [...explain(files, ctx).keys()];
}

/** True when the suite file's only change is the `weight=` in its header line. */
function weightOnly(file, ctx) {
  const a = ctx.before?.(file);
  const b = ctx.after?.(file);
  if (a == null || b == null) return false;
  const norm = (t) => t.replace(/\r\n/g, "\n").replace(/^(\/\/ e2e-suite:.*?)\s*\bweight=\d+/, "$1");
  return a !== b && norm(a) === norm(b);
}

/**
 * Packages only `npm run check` uses (typecheck, lint, unit tests). Nothing the e2e suites build or run
 * loads them, so a change that only touches these (and what only they depend on) needs no e2e.
 * Playwright is a devDependency the suites load, so a bump runs every suite (and moves the e2e container's image:
 * scripts/playwright-version.mjs).
 */
const CHECK_ONLY = /^(typescript|eslint|@eslint\/.+|@eslint-community\/.+|typescript-eslint|@typescript-eslint\/.+|globals|vitest|@vitest\/.+|@types\/.+)$/;
const DEP_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

/** The lockfile entries ("node_modules/…" paths) the e2e suites can load: every root dependency but CHECK_ONLY, and their dependencies. */
export function runtimePackages(lock) {
  const pkgs = lock.packages ?? {};
  const root = pkgs[""] ?? {};
  const resolve = (from, name) => {
    // Node's lookup: from/node_modules/name, then each enclosing node_modules up to the top.
    for (let dir = from; ; ) {
      const p = `${dir ? `${dir}/` : ""}node_modules/${name}`;
      if (p in pkgs) return p;
      if (!dir) return null;
      const i = dir.lastIndexOf("/node_modules/");
      dir = i < 0 ? "" : dir.slice(0, i);
    }
  };
  const seen = new Set();
  const todo = DEP_FIELDS.flatMap((k) => Object.keys(root[k] ?? {})).filter((n) => !CHECK_ONLY.test(n)).map((n) => resolve("", n)).filter(Boolean);
  while (todo.length) {
    const p = todo.pop();
    if (seen.has(p)) continue;
    seen.add(p);
    for (const k of DEP_FIELDS) for (const n of Object.keys(pkgs[p]?.[k] ?? {})) {
      const q = resolve(p, n);
      if (q && !seen.has(q)) todo.push(q);
    }
  }
  return seen;
}

/** Suites for a package.json / package-lock.json change: none when it only touches CHECK_ONLY packages, else all. */
function dependencySuites(file, ctx) {
  const all = (why) => ({ suites: ALL, why });
  let a, b;
  try {
    a = JSON.parse(ctx.before?.(file) ?? "null");
    b = JSON.parse(ctx.after?.(file) ?? "null");
  } catch {
    return all("can't be compared");
  }
  if (!a || !b) return all("can't be compared");
  if (file === "package.json") {
    const rest = (j) => JSON.stringify({ ...j, ...Object.fromEntries(DEP_FIELDS.map((k) => [k, undefined])) });
    if (rest(a) !== rest(b)) return all("scripts, overrides or settings changed");
    const changed = DEP_FIELDS.flatMap((k) => [...new Set([...Object.keys(a[k] ?? {}), ...Object.keys(b[k] ?? {})])].filter((n) => a[k]?.[n] !== b[k]?.[n]));
    const used = changed.filter((n) => !CHECK_ONLY.test(n));
    return used.length ? all(`changes ${used.join(", ")}`) : { suites: [], why: "" };
  }
  const pa = a.packages ?? {};
  const pb = b.packages ?? {};
  const changed = [...new Set([...Object.keys(pa), ...Object.keys(pb)])].filter((k) => k !== "" && JSON.stringify(pa[k]) !== JSON.stringify(pb[k]));
  const runtime = new Set([...runtimePackages(a), ...runtimePackages(b)]);
  const used = changed.filter((k) => runtime.has(k));
  const name = (k) => k.slice(k.lastIndexOf("node_modules/") + 13);
  const version = (k) => `${pa[k]?.version ?? "none"} → ${pb[k]?.version ?? "none"}`;
  if (!used.length) return { suites: [], why: "" };
  const shown = used.slice(0, 5).map((k) => `${name(k)} ${version(k)}`).join(", ");
  return all(`changes ${shown}${used.length > 5 ? ` and ${used.length - 5} more` : ""}`);
}

/** The files changed since base's merge base with HEAD, and a Context to look inside them. */
export function changes(base, cwd = ROOT) {
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 << 20 });
  const files = git("diff", "--name-only", `${base}...HEAD`).split("\n").filter(Boolean);
  const mb = git("merge-base", base, "HEAD").trim();
  const show = (rev) => (f) => {
    try {
      return git("show", `${rev}:${f}`);
    } catch {
      return null;
    }
  };
  return { files, ctx: { before: show(mb), after: show("HEAD") } };
}

/**
 * Splits suites into at most maxShards groups of about equal runtime, for parallel CI jobs.
 * A suite's cost is its weight, which includes the fixture copy and build it starts with. Groups aim at
 * `target` cost each (36: about 90 s, as a job runs two suites at a time), so a few small suites stay in one job instead of paying a job's start-up each.
 * Longest-first into the cheapest group. Returns groups of names, each slowest first; [] for no suites.
 */
export function shard(names, maxShards = 9, target = 36) {
  const weight = Object.fromEntries(EVERY.map((s) => [s.name, s.weight]));
  const cost = (n) => weight[n] ?? 1;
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

/** A weight of 1 is about this many seconds on a CI job. */
const WEIGHT_SECONDS = 5;
/**
 * The suites that took more than twice the time their weight stands for (and 15 s more than it, so that small ones
 * may vary), with the weight that fits: they make one CI job run long.
 */
export function underweight(results, suites = EVERY) {
  const weight = Object.fromEntries(suites.map((s) => [s.name, s.weight]));
  return results.filter((r) => r.secs > WEIGHT_SECONDS * weight[r.name] + Math.max(WEIGHT_SECONDS * weight[r.name], 15)).map((r) => ({ name: r.name, weight: weight[r.name], fits: Math.round(r.secs / WEIGHT_SECONDS) }));
}

/** Markdown: which suites run and why (for the job summary). */
export function explainMarkdown(files, why) {
  if (!why.size) return `No e2e suites needed for the ${files.length} changed file(s).`;
  return [`${why.size} of ${ALL.length} e2e suites, for ${files.length} changed file(s):`, "", "| Suite | Because of |", "|---|---|", ...[...why].map(([s, r]) => `| ${s} | ${r.slice(0, 3).map((x) => `\`${x}\``).join("<br>")}${r.length > 3 ? `<br>and ${r.length - 3} more` : ""} |`)].join("\n");
}

// node scripts/e2e/select.mjs [base] [--explain]: prints the suites; --explain also writes why to stderr
// (and to the job summary on GitHub Actions).
if (process.argv[1]?.endsWith("select.mjs")) {
  const args = process.argv.slice(2);
  const base = args.find((a) => !a.startsWith("--")) ?? "origin/main";
  const { files, ctx } = changes(base);
  const why = explain(files, ctx);
  if (args.includes("--explain")) {
    for (const [s, r] of why) console.error(`${s.padEnd(12)} ← ${r.join("; ")}`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### E2E suites\n\n${explainMarkdown(files, why)}\n`);
  }
  console.log([...why.keys()].join(" "));
}
