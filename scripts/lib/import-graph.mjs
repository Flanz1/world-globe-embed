/**
 * The repo's import graph, shared by tests/layers.test.ts (folder layering and value-import cycles, from a regex scan of
 * every source file) and scripts/e2e/select.mjs (which files each e2e suite's pages load, from esbuild's metafile).
 * Relative specifiers only: packages are never part of it. A web worker counts as an import of the file that starts it.
 * Plain Node (no TypeScript) so select.mjs can run it as is; the types are in import-graph.d.mts.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/** `import … from`, `export … from` (with `type`), a bare `import "…"`, and a dynamic `import("…")`. */
const IMPORT = /^\s*(import|export)\s+(type\s+)?([^'";]*?)\s*from\s*["']([^"']+)["']|^\s*import\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/gm;

/** A web worker started with `new Worker(new URL("…", import.meta.url))`: the bundlers ship the file, but it is no import. */
const WORKER = /new (?:Shared)?Worker\(\s*new URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*\)/g;

/**
 * Comments that start a line (`// …` and `/* … *\/` blocks) are blanked so a commented-out import is not read as
 * an edge. Only line-leading ones: a `/*` inside a string (a glob like "src/**\/*.ts") must not eat real code.
 */
const COMMENTS = /^\s*\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm;

/** Source files (.ts, .mts, .mjs, .js; not .d.ts) under `dir`, repo-relative, without node_modules, generated/ and dot folders. */
export function sourceFiles(root, dir, out = []) {
  for (const name of readdirSync(path.join(root, dir))) {
    if (name === "node_modules" || name === "generated" || name.startsWith(".")) continue;
    const rel = `${dir}/${name}`;
    if (statSync(path.join(root, rel)).isDirectory()) sourceFiles(root, rel, out);
    else if (/\.(ts|mts|mjs|js)$/.test(name) && !/\.d\.m?ts$/.test(name)) out.push(rel);
  }
  return out;
}

const resolveFrom = (file, spec) => path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));

/** The repo files `text`, the source of the repo file `file`, starts as web workers. */
export function workersOf(file, text) {
  return [...text.replace(COMMENTS, "").matchAll(WORKER)].filter((m) => m[1].startsWith(".")).map((m) => resolveFrom(file, m[1]));
}

/** The relative imports in `text`, the source of the repo file `file`, and the workers it starts, as edges to repo paths. */
export function importsOf(file, text) {
  const out = workersOf(file, text).map((to) => ({ from: file, to, typeOnly: false }));
  for (const m of text.replace(COMMENTS, "").matchAll(IMPORT)) {
    const spec = m[4] ?? m[5] ?? m[6];
    if (!spec?.startsWith(".")) continue;
    const to = resolveFrom(file, spec);
    // `import type …`, or `import { type A, type B }` where every name is a type.
    const names = m[3] ?? "";
    const braces = /^\{([^}]*)\}$/.exec(names.trim());
    const items = braces ? braces[1].split(",").map((s) => s.trim()).filter(Boolean) : [];
    const allTypes = items.length > 0 && items.every((s) => s.startsWith("type "));
    out.push({ from: file, to, typeOnly: !!m[2] || allTypes });
  }
  return out;
}

/** Every relative import edge of the source files under `dirs` (repo-relative). */
export function importEdges(root, dirs) {
  return dirs.flatMap((d) => sourceFiles(root, d)).flatMap((f) => importsOf(f, readFileSync(path.join(root, f), "utf8")));
}

/** The files reachable from `roots` along `next` (a file → the files it leads to), never entering one in `cut`. */
export function reach(roots, next, cut = new Set()) {
  const seen = new Set();
  const todo = roots.filter((r) => !cut.has(r));
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    for (const t of next(f)) if (!cut.has(t) && !seen.has(t)) todo.push(t);
  }
  return seen;
}

/** `edges` as a lookup: file → the files it imports (forward) or is imported by (`reverse`), in edge order. */
export function adjacency(edges, reverse = false) {
  const out = new Map();
  for (const e of edges) {
    const [a, b] = reverse ? [e.to, e.from] : [e.from, e.to];
    if (!out.has(a)) out.set(a, []);
    out.get(a).push(b);
  }
  return out;
}

/**
 * Import cycles among `edges`, each as its files in order ("a -> b -> a"). A depth-first walk that reports a cycle
 * whenever it reaches a file still on its path, so every cyclic group yields at least one.
 */
export function cycles(edges) {
  const out = adjacency(edges);
  const done = new Set();
  const stack = [];
  const found = [];
  const walk = (f) => {
    const at = stack.indexOf(f);
    if (at >= 0) {
      found.push([...stack.slice(at), f].join(" -> "));
      return;
    }
    if (done.has(f)) return;
    stack.push(f);
    for (const t of out.get(f) ?? []) walk(t);
    stack.pop();
    done.add(f);
  };
  for (const f of [...out.keys()].sort()) walk(f);
  return found;
}
