import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const WORKFLOW = path.join(ROOT, ".github/workflows/admin-api.yml");

const workflowText = () => readFileSync(WORKFLOW, "utf8").replace(/\r\n/g, "\n");

/**
 * The `on.push.paths` globs of admin-api.yml (a plain list of quoted strings, so no YAML parser needed). The list
 * carries the anchor `&paths`, which `on.pull_request.paths` reuses.
 */
function pushPaths(): string[] {
  const text = workflowText();
  const block = /^ {4}paths: &paths\n((?: {6}(?:- .*|#.*)\n)+)/m.exec(text);
  if (!block) throw new Error("admin-api.yml: no on.push.paths list");
  return [...block[1].matchAll(/^ {6}- "([^"]+)"/gm)].map((m) => m[1]);
}

/** GitHub's path globs, as far as admin-api.yml uses them: `**` any depth, `*` within one segment. */
const globRe = (g: string) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\0").replace(/\*/g, "[^/]*").replace(/\0/g, ".*")}$`);

/** Every repo file the Worker bundle (wrangler.toml's main, worker/src/index.ts) is built from. */
function workerInputs(): string[] {
  const { buildSync } = createRequire(path.join(ROOT, "package.json"))("esbuild");
  const r = buildSync({
    entryPoints: [path.join(ROOT, "worker/src/index.ts")],
    absWorkingDir: ROOT,
    bundle: true,
    write: false,
    metafile: true,
    outdir: "out",
    platform: "neutral",
    packages: "external",
    logLevel: "silent",
  });
  return Object.keys(r.metafile.inputs).map((f) => f.replace(/\\/g, "/"));
}

describe("admin-api.yml deploys the Worker when anything it is built from changes", { timeout: 60_000 }, () => {
  it("its push paths cover every file the Worker bundle imports", () => {
    const globs = pushPaths().map(globRe);
    const inputs = workerInputs();
    expect(inputs).toContain("worker/src/handler.ts");
    expect(inputs.some((f) => f.startsWith("src/shared/"))).toBe(true);
    const missed = inputs.filter((f) => !globs.some((g) => g.test(f)));
    expect(missed, "add these to on.push.paths in .github/workflows/admin-api.yml").toEqual([]);
  });

  it("pull requests touching the same paths run its tests", () => {
    expect(workflowText()).toMatch(/^ {2}pull_request:\n {4}paths: \*paths\n/m);
  });
});
