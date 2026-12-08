/**
 * Folder layering (docs/architecture/04-folder-dependencies.md): which folder may import which. It reads every import
 * statement in src/, worker/src/ and scripts/ (relative specifiers, `import type` included, `export … from` and
 * dynamic `import()` too) and fails when one crosses a boundary the diagram forbids. A PR that changes a rule here
 * changes that diagram in the same PR. It also forbids value-import cycles inside src/shared.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");

type Layer = "shared" | "viewer" | "admin" | "editor" | "worker" | "scripts" | "e2e" | "other";

interface Edge {
  from: string;
  to: string;
  typeOnly: boolean;
}

/** Files that use the DOM or a canvas: never reachable from the Worker. */
const DOM_FILES = ["src/shared/pin-icons.ts", "src/shared/route-draw.ts", "src/shared/raster.ts", "src/shared/flat-tiles.ts"];

/** The only files outside scripts/e2e/ that may import from it, and the only e2e file that may import the Worker. */
const SCRIPTS_INTO_E2E = ["scripts/preflight.mjs", "scripts/readme-shots.mjs"];
const E2E_INTO_WORKER = ["scripts/e2e/admin-api.mjs"];

/** The message contract the admin page may import types from (never code). */
const VIEWER_CONTRACT = "src/viewer/contract.ts";

/**
 * Edges that break a rule today, each with the finding that removes it (docs/architecture/review.md). Remove the
 * line when the fix lands; the last test fails while a listed edge no longer exists, so the list can't go stale.
 */
const KNOWN: Record<string, string> = {};

function layerOf(p: string): Layer {
  if (p.startsWith("src/admin/editor/")) return "editor";
  if (p.startsWith("src/admin/")) return "admin";
  if (p.startsWith("src/viewer/")) return "viewer";
  if (p.startsWith("src/shared/")) return "shared";
  if (p.startsWith("worker/src/")) return "worker";
  if (p.startsWith("scripts/e2e/")) return "e2e";
  if (p.startsWith("scripts/")) return "scripts";
  return "other";
}

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(path.join(ROOT, dir))) {
    if (name === "node_modules" || name === "generated" || name.startsWith(".")) continue;
    const rel = `${dir}/${name}`;
    if (statSync(path.join(ROOT, rel)).isDirectory()) sources(rel, out);
    else if (/\.(ts|mts|mjs|js)$/.test(name) && !/\.d\.m?ts$/.test(name)) out.push(rel);
  }
  return out;
}

const IMPORT = /^\s*(import|export)\s+(type\s+)?([^'";]*?)\s*from\s*["']([^"']+)["']|^\s*import\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/gm;

/**
 * Comments that start a line (`// …` and `/* … *\/` blocks) are blanked so a commented-out import is not read as
 * an edge. Only line-leading ones: a `/*` inside a string (a glob like "src/**\/*.ts") must not eat real code.
 */
const COMMENTS = /^\s*\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm;

function edgesOf(file: string): Edge[] {
  const text = readFileSync(path.join(ROOT, file), "utf8").replace(COMMENTS, "");
  const out: Edge[] = [];
  for (const m of text.matchAll(IMPORT)) {
    const spec = m[4] ?? m[5] ?? m[6];
    if (!spec?.startsWith(".")) continue;
    const to = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
    // `import type …`, or `import { type A, type B }` where every name is a type.
    const names = m[3] ?? "";
    const braces = /^\{([^}]*)\}$/.exec(names.trim());
    const items = braces ? braces[1].split(",").map((s) => s.trim()).filter(Boolean) : [];
    const allTypes = items.length > 0 && items.every((s) => s.startsWith("type "));
    out.push({ from: file, to, typeOnly: !!m[2] || allTypes });
  }
  return out;
}

const FILES = ["src", "worker/src", "scripts"].flatMap((d) => sources(d));
const EDGES = FILES.flatMap(edgesOf);

/**
 * src/admin files that reach the editor, directly or through other src/admin files: the editor must not import them
 * back, or the two form a cycle. Transitive so a re-export hub (regions.ts over its regions-*.ts parts) still counts.
 */
const OPENS_EDITOR = new Set(EDGES.filter((e) => layerOf(e.from) === "admin" && layerOf(e.to) === "editor").map((e) => e.from));
for (let grew = true; grew; ) {
  grew = false;
  for (const e of EDGES) {
    if (layerOf(e.from) === "admin" && OPENS_EDITOR.has(e.to) && !OPENS_EDITOR.has(e.from)) {
      OPENS_EDITOR.add(e.from);
      grew = true;
    }
  }
}

/**
 * Import cycles among the given edges, each as its files in order ("a -> b -> a"). A depth-first walk that reports
 * a cycle whenever it reaches a file still on its path, so every cyclic group yields at least one.
 */
function cyclesOf(edges: Edge[]): string[] {
  const out = new Map<string, string[]>();
  for (const e of edges) out.set(e.from, [...(out.get(e.from) ?? []), e.to]);
  const done = new Set<string>();
  const stack: string[] = [];
  const found: string[] = [];
  const walk = (f: string) => {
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

/** Why an edge breaks the layering, or null when it is allowed. */
function broken(e: Edge): string | null {
  const a = layerOf(e.from);
  const b = layerOf(e.to);
  if (a === b) return null;
  switch (a) {
    case "shared":
      return "src/shared imports nothing outside itself";
    case "viewer":
      return b === "shared" ? null : "src/viewer imports only src/shared";
    case "admin":
      if (b === "shared" || b === "editor") return null;
      if (e.to === VIEWER_CONTRACT && e.typeOnly) return null;
      return "src/admin imports src/shared, src/admin/editor, and only types from src/viewer/contract.ts";
    case "editor":
      if (b === "shared") return null;
      if (e.to === VIEWER_CONTRACT && e.typeOnly) return null;
      if (b === "admin") return OPENS_EDITOR.has(e.to) ? `the editor must not import ${e.to}, which opens the editor (a cycle)` : null;
      return "src/admin/editor imports src/shared, src/admin utilities, and only types from src/viewer/contract.ts";
    case "worker":
      if (b !== "shared") return "worker/src imports only src/shared";
      return DOM_FILES.includes(e.to) ? `the Worker has no DOM: ${e.to} uses it` : null;
    case "scripts":
      if (b === "shared") return null;
      if (b === "e2e" && SCRIPTS_INTO_E2E.includes(e.from)) return null;
      return "scripts/ imports only src/shared (and scripts/e2e from preflight and readme-shots)";
    case "e2e":
      if (b === "shared" || b === "scripts") return null;
      if (b === "worker" && E2E_INTO_WORKER.includes(e.from)) return null;
      return "scripts/e2e imports src/shared and scripts/ (and the Worker only from admin-api.mjs)";
    default:
      return null;
  }
}

describe("folder layering (docs/architecture/04-folder-dependencies.md)", () => {
  it("reads the import statements", () => {
    // A sanity check on the parser: these edges exist and are classified as expected.
    expect(EDGES.some((e) => e.from === "src/viewer/boot.ts" && e.to === "src/shared/params.ts")).toBe(true);
    expect(EDGES.find((e) => e.from === "src/admin/slot-settings.ts" && e.to === VIEWER_CONTRACT)?.typeOnly).toBe(true);
    expect(EDGES.some((e) => layerOf(e.from) === "admin" && e.to === "src/admin/editor/editor.ts")).toBe(true);
    // The Maps tab opens the editor (through regions.ts or its parts), so it is an opener.
    expect(OPENS_EDITOR.has("src/admin/regions.ts")).toBe(true);
  });

  it("no import crosses a forbidden boundary", () => {
    const bad = EDGES.flatMap((e) => {
      const why = broken(e);
      const key = `${e.from} -> ${e.to}`;
      return why && !KNOWN[key] ? [`${key}: ${why}`] : [];
    });
    expect(bad).toEqual([]);
  });

  it("the Worker reaches no DOM file, directly or through src/shared", () => {
    // Type-only imports are erased when the Worker is bundled, so only value imports are followed.
    const out = new Map<string, string[]>();
    for (const e of EDGES) if (!e.typeOnly) out.set(e.from, [...(out.get(e.from) ?? []), e.to]);
    const seen = new Set<string>();
    const walk = (f: string) => {
      if (seen.has(f)) return;
      seen.add(f);
      for (const t of out.get(f) ?? []) walk(t);
    };
    walk("worker/src/index.ts");
    expect(seen.has("worker/src/handler.ts")).toBe(true);
    expect(DOM_FILES.filter((f) => seen.has(f))).toEqual([]);
  });

  it("src/shared has no value-import cycle", () => {
    // A cycle of value imports makes module start-up order matter (a constant read before its module ran). Type-only
    // imports are erased when bundled, so a cycle through one is allowed: put the shared value in a leaf module instead.
    expect(cyclesOf([{ from: "a", to: "b", typeOnly: false }, { from: "b", to: "a", typeOnly: false }])).toEqual(["a -> b -> a"]);
    const shared = EDGES.filter((e) => !e.typeOnly && layerOf(e.from) === "shared" && layerOf(e.to) === "shared");
    expect(shared.length).toBeGreaterThan(0);
    expect(cyclesOf(shared)).toEqual([]);
  });

  it("every known exception still exists (remove it from KNOWN when its fix lands)", () => {
    const stillBroken = (k: string) => EDGES.some((e) => `${e.from} -> ${e.to}` === k && broken(e));
    expect(Object.keys(KNOWN).filter((k) => !stillBroken(k))).toEqual([]);
  });
});
