/**
 * Folder layering (docs/architecture/04-folder-dependencies.md): which folder may import which. It reads every import
 * statement in src/, worker/src/ and scripts/ (relative specifiers, `import type` included, `export … from` and
 * dynamic `import()` too) and fails when one crosses a boundary the diagram forbids. A PR that changes a rule here
 * changes that diagram in the same PR. It also forbids value-import cycles inside src/shared. The scan itself is
 * scripts/lib/import-graph.mjs, which scripts/e2e/select.mjs shares.
 */
import { describe, expect, it } from "vitest";
import path from "node:path";
import { adjacency, cycles, importEdges, reach, type Edge } from "../scripts/lib/import-graph.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

type Layer = "shared" | "viewer" | "admin" | "editor" | "worker" | "scripts" | "e2e" | "other";

/** Files that use the DOM or a canvas: never reachable from the Worker. */
const DOM_FILES = ["src/shared/pin-icons.ts", "src/shared/route-draw.ts", "src/shared/raster.ts", "src/shared/raster-trace.ts", "src/shared/flat-tiles.ts"];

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

const EDGES = importEdges(ROOT, ["src", "worker/src", "scripts"]);

/**
 * src/admin files that reach the editor, directly or through other src/admin files: the editor must not import them
 * back, or the two form a cycle. Transitive so a re-export hub (regions.ts over its regions-*.ts parts) still counts.
 */
const OPENS_EDITOR = (() => {
  const admin = EDGES.filter((e) => layerOf(e.from) === "admin");
  const importers = adjacency(admin, true);
  return reach([...new Set(admin.filter((e) => layerOf(e.to) === "editor").map((e) => e.from))], (f) => importers.get(f) ?? []);
})();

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
    const out = adjacency(EDGES.filter((e) => !e.typeOnly));
    const seen = reach(["worker/src/index.ts"], (f) => out.get(f) ?? []);
    expect(seen.has("worker/src/handler.ts")).toBe(true);
    expect(DOM_FILES.filter((f) => seen.has(f))).toEqual([]);
  });

  it("src/shared has no value-import cycle", () => {
    // A cycle of value imports makes module start-up order matter (a constant read before its module ran). Type-only
    // imports are erased when bundled, so a cycle through one is allowed: put the shared value in a leaf module instead.
    expect(cycles([{ from: "a", to: "b" }, { from: "b", to: "a" }])).toEqual(["a -> b -> a"]);
    const shared = EDGES.filter((e) => !e.typeOnly && layerOf(e.from) === "shared" && layerOf(e.to) === "shared");
    expect(shared.length).toBeGreaterThan(0);
    expect(cycles(shared)).toEqual([]);
  });

  it("every known exception still exists (remove it from KNOWN when its fix lands)", () => {
    const stillBroken = (k: string) => EDGES.some((e) => `${e.from} -> ${e.to}` === k && broken(e));
    expect(Object.keys(KNOWN).filter((k) => !stillBroken(k))).toEqual([]);
  });
});
