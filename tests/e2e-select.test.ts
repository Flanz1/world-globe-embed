import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { transformSync } from "esbuild";
import { importsOf, sourceFiles } from "../scripts/lib/import-graph.mjs";
import { select, shard, explain, runtimePackages, underweight, ALL, GROUPS, QUARANTINED, readSuites } from "../scripts/e2e/select.mjs";

const E2E = path.resolve(import.meta.dirname, "../scripts/e2e");

// The first select() builds the import graph of every entry (an esbuild metafile), which takes several seconds on a
// busy machine or CI runner (it shares the runner with the image-processing tests): allow it time.
describe("e2e suite selection", { timeout: 60_000 }, () => {
  it("runs nothing for docs, tests and content", () => {
    expect(select(["README.md", "docs/x.md", "tests/a.test.ts", "content/regions/a.json"])).toEqual([]);
  });
  it("the hand-kept copies check and its workflow need no e2e", () => {
    expect(select(["scripts/check-copies.mjs", "scripts/check-copies.d.mts", "scripts/hand-kept-copies.json", ".github/workflows/copies.yml"])).toEqual([]);
  });
  it("a Regions tab / categories change runs only the admin-page suites", () => {
    expect(select(["src/admin/regions.ts", "src/admin/regions-store.ts", "src/admin/categories.ts", "src/shared/categories.ts", "src/admin/admin.css", "admin/index.html", "schema/categories.schema.json", "worker/src/handler.ts", "scripts/lib/content.ts"])).toEqual(ALL.filter((x) => ["regions", "region-embed", "maps-list", "maps-keys", "comments", "rename", "roles", "theme", "live", "live-many", "trash", "health", "health-gaps", "bulk", "bulk-pins", "warp", "align", "snackbar", "header", "usage-live", "admin-load"].includes(x)));
  });
  it("an editor change runs the editor suites", () => {
    const s = select(["src/admin/editor/snap.ts"]);
    for (const x of ["cut", "merge", "locks", "coast", "ring-select", "snap", "layers", "palette"]) expect(s).toContain(x);
    expect(s).not.toContain("tiles");
    expect(s).not.toContain("upload");
  });
  it("a viewer change runs the viewer and embed suites, not the roles or editor-only ones", () => {
    const s = select(["src/viewer/flat.ts"]);
    expect(s).toContain("view");
    expect(s).not.toContain("roles");
    expect(s).not.toContain("cut");
  });
  it("a suite's own file selects just that suite; shared harness files select all", () => {
    expect(select(["scripts/e2e/locks.mjs"])).toEqual(["locks"]);
    // The three tiles suites are parts of one file.
    expect(select(["scripts/e2e/tiles.mjs"]).sort()).toEqual(["tiles", "tiles-fetch", "tiles-flat"]);
    expect(select(["scripts/e2e/tiles-flat.mjs"])).toEqual(["tiles-flat"]);
    expect(select(["scripts/e2e/lib/fixture.mjs"])).toEqual(ALL);
    expect(select(["scripts/e2e/lib/ci-timeouts.mjs"])).toEqual(ALL);
    expect(select(["scripts/e2e/lib/regions-ui.mjs"])).toEqual(ALL);
    expect(select(["scripts/e2e/lib/harness.mjs"])).toEqual(ALL);
    expect(select(["scripts/e2e/temp.mjs"])).toEqual(ALL);
    expect(select(["scripts/e2e/select.mjs", "tests/e2e-select.test.ts"])).toEqual([]);
    // Its import graph helper is unit-tested here and in tests/layers.test.ts, like select.mjs itself.
    expect(select(["scripts/lib/import-graph.mjs", "scripts/lib/import-graph.d.mts"])).toEqual([]);
  });
  it("e2e.yml changes run the smoke suites matching run.mjs", () => {
    expect(select([".github/workflows/e2e.yml"])).toEqual(select(["scripts/e2e/run.mjs"]));
    expect(select([".github/workflows/e2e.yml"])).toEqual(ALL.filter((x) => ["view", "ring-select"].includes(x)));
  });
  it("a change to the setup action runs the same smoke suites (e2e runs it in the Playwright container)", () => {
    expect(select([".github/actions/setup/action.yml"])).toEqual(select([".github/workflows/e2e.yml"]));
  });
  it("the editor's CSS (src/admin/css/editor.css, routes.css) runs the editor suites", () => {
    const editor = readSuites().filter((x) => x.editor && !x.quarantine).map((x) => x.name);
    expect(editor.length).toBeGreaterThan(0);
    expect(select(["src/admin/css/editor.css"]).sort()).toEqual([...editor].sort());
    expect(select(["src/admin/routes.css"]).sort()).toEqual([...new Set([...editor, "routes"])].sort());
  });
  it("shards.mjs (e2e.yml's job matrix) runs the workflow smoke", () => {
    expect(select(["scripts/e2e/shards.mjs"])).toEqual(select([".github/workflows/e2e.yml"]));
  });
  it("a script no suite runs needs no e2e: command-line tools, reports, other workflows' scripts", () => {
    for (const f of ["align.ts", "lib/align-cli.ts", "content-health.ts", "coast.ts", "deploy-scope.mjs", "embed-usage.ts", "lib/usage-scan.ts", "import-map.ts", "preflight.mjs", "readme-shots.mjs", "sync-wiki-theme.mjs", "lib/wiki-theme.mjs"])
      expect(select([`scripts/${f}`]), f).toEqual([]);
    // It writes the version of the container e2e.yml runs in.
    expect(select(["scripts/playwright-version.mjs"])).toEqual(select([".github/workflows/e2e.yml"]));
  });
  it("a script the build, the fixture or a suite uses runs the suites that show what it makes", () => {
    for (const f of ["process-maps.ts", "lib/process.ts", "lib/realign.ts", "lib/svg-map.ts", "lib/coast-build.ts"]) expect(select([`scripts/${f}`]).sort(), f).toEqual(["coast", "tiers", "tiles", "tiles-fetch", "tiles-flat", "upload"]);
    for (const f of ["generate-pages.ts", "validate-content.ts", "lib/content.ts", "lib/paths.ts", "lib/atlas.ts", "lib/landing.ts"]) expect(select([`scripts/${f}`]).sort(), f).toEqual(["region-embed", "regions"]);
    expect(select(["scripts/lib/facts.ts"])).toContain("facts");
    // The page around every embed: each suite whose header names the viewer.
    for (const f of ["pages.ts", "build-boot.ts"]) expect(select([`scripts/lib/${f}`]).sort(), f).toEqual(readSuites().filter((s) => !s.quarantine && s.roots.includes("src/viewer/boot.ts")).map((s) => s.name).sort());
    for (const s of ["view", "embed-small", "region-embed", "regions"]) expect(select(["scripts/lib/pages.ts"])).toContain(s);
  });
  it("the embed half and the admin half of the regions checks each run for their own page", () => {
    expect(select(["src/viewer/globe.ts"])).toContain("region-embed");
    expect(select(["src/viewer/globe.ts"])).not.toContain("regions");
    // The editor's preview is the viewer, fed by messages: the files that take them run the admin half too.
    for (const f of ["src/viewer/boot.ts", "src/viewer/region-ui.ts"]) expect(select([f]), f).toEqual(expect.arrayContaining(["regions", "region-embed"]));
    expect(select(["src/admin/regions.ts"])).toContain("regions");
    expect(select(["src/admin/regions.ts"])).not.toContain("region-embed");
  });
  it("the worker's generated validators go through the import graph like its TypeScript", () => {
    expect(select(["worker/src/generated/validators.js"])).toEqual(select(["worker/src/handler.ts"]));
    expect(select(["worker/wrangler.toml"])).toEqual(["roles"]);
  });
  it("the schema table selects what a change to the validator generator does", () => {
    expect(select(["scripts/lib/schemas.ts"])).toEqual(select(["scripts/build-worker-validators.ts"]));
    expect(select(["scripts/lib/schemas.ts"]).sort()).toEqual(["regions", "roles"]);
  });
  it("worker/src/index.ts changes select all WORKER-rooted suites", () => {
    const s = select(["worker/src/index.ts"]);
    expect(s).toEqual(select(["worker/src/handler.ts"]));
    for (const x of ["comments", "health", "roles", "theme"]) expect(s).toContain(x);
  });
  it("a web worker counts as imported by the file that starts it", () => {
    expect(importsOf("src/viewer/a.ts", 'const w = new Worker(new URL("./b-worker.ts", import.meta.url), { type: "module" });')).toEqual([{ from: "src/viewer/a.ts", to: "src/viewer/b-worker.ts", typeOnly: false }]);
    expect(importsOf("src/viewer/a.ts", 'const u = new URL("./b.png", import.meta.url);')).toEqual([]);
    expect(select(["src/viewer/overlay-worker.ts"])).toEqual(select(["src/viewer/globe-overlay.ts"]));
    expect(select(["src/viewer/overlay-worker.ts"])).toContain("view");
    expect(select(["src/admin/align-worker.ts"])).toEqual(select(["src/admin/align-client.ts"]));
    expect(select(["src/admin/align-worker.ts"])).toContain("align");
  });
  it("every source file with code in it is covered by some suite", () => {
    // Files that are only types (contract.ts, ctx.ts) compile to nothing, so no browser check can see them.
    const code = (f: string) => transformSync(readFileSync(path.resolve(E2E, "../..", f), "utf8"), { loader: "ts" }).code.trim() !== "";
    expect([...sourceFiles(path.resolve(E2E, "../.."), "src"), ...sourceFiles(path.resolve(E2E, "../.."), "worker/src")].filter((f) => select([f]).length === 0 && code(f))).toEqual([]);
  });
});

describe("e2e suite registry (the header line of each scripts/e2e/<name>.mjs)", () => {
  it("finds the suites, slowest first", () => {
    for (const s of ["layers", "regions", "region-embed", "roles", "view", "recovery"]) expect(ALL).toContain(s);
    const w = readSuites().map((s) => s.weight);
    expect(w).toEqual([...w].sort((a, b) => b - a));
  });
  it("every root a suite names exists", () => {
    for (const s of readSuites()) {
      expect(s.roots.length, `${s.name} names no roots`).toBeGreaterThan(0);
      for (const r of s.roots) expect(existsSync(path.resolve(E2E, "../..", r)), `${s.name}: ${r}`).toBe(true);
    }
  });
  it("header tokens are group names or paths", () => {
    for (const file of readdirSync(E2E).filter((f) => f.endsWith(".mjs"))) {
      const h = /^\/\/ e2e-suite: roots=(\S+)/.exec(readFileSync(path.join(E2E, file), "utf8"));
      if (h) for (const t of h[1].split(",")) expect(t in GROUPS || t.includes("/"), `${file}: unknown group ${t}`).toBe(true);
    }
  });
  it("a browser check without a header is marked as a hand-run tool, not forgotten", () => {
    for (const file of readdirSync(E2E).filter((f) => f.endsWith(".mjs"))) {
      const src = readFileSync(path.join(E2E, file), "utf8");
      if (!/makeFixture\(/.test(src)) continue;
      expect(/^\/\/ e2e-(suite|tool):/.test(src), `${file}: add a "// e2e-suite: roots=..." first line (or "// e2e-tool:" if it is run by hand)`).toBe(true);
    }
  });
  it("quarantined suites name their issue and are never selected", () => {
    for (const [name, issue] of Object.entries(QUARANTINED)) {
      expect(issue, `${name}: quarantine= must be an issue number`).toMatch(/^\d+$/);
      expect(ALL).not.toContain(name);
      expect(select(["scripts/e2e/lib/fixture.mjs"])).not.toContain(name);
    }
  });
});

describe("e2e CI shards", () => {
  it("puts every suite in exactly one job, at most maxShards jobs", () => {
    const groups = shard(ALL, 6);
    expect(groups.length).toBeGreaterThan(1);
    expect(groups.length).toBeLessThanOrEqual(6);
    expect(groups.flat().sort()).toEqual([...ALL].sort());
  });
  it("keeps a couple of small suites in one job", () => {
    expect(shard(["header", "snackbar"]).map((g) => g.sort())).toEqual([["header", "snackbar"]]);
    expect(shard([])).toEqual([]);
  });
  it("names the suites that take more than twice their weight (5 s each) and 15 s over it, with the weight that fits", () => {
    const suites = [{ name: "a", weight: 6 }, { name: "b", weight: 6 }, { name: "small", weight: 1 }];
    expect(underweight([{ name: "a", secs: 60 }, { name: "b", secs: 61 }, { name: "small", secs: 20 }], suites)).toEqual([{ name: "b", weight: 6, fits: 12 }]);
    expect(underweight([{ name: "small", secs: 21 }], suites)).toEqual([{ name: "small", weight: 1, fits: 4 }]);
    expect(underweight([{ name: "view", secs: 10_000 }])).toHaveLength(1);
  });
  it("balances jobs by weight", () => {
    const w = Object.fromEntries(readSuites().map((s) => [s.name, s.weight]));
    const costs = shard(ALL, 6).map((g) => g.reduce((t, n) => t + w[n], 0));
    const heaviest = Math.max(...Object.values(w));
    expect(Math.max(...costs) - Math.min(...costs)).toBeLessThanOrEqual(heaviest);
  });
});

describe("e2e selection that looks inside the change", () => {
  const ctx = (before: Record<string, string>, after: Record<string, string>) => ({ before: (f: string) => before[f] ?? null, after: (f: string) => after[f] ?? null });
  const pkg = (dev: Record<string, string>, extra: object = {}) => JSON.stringify({ name: "x", scripts: { build: "vite build" }, dependencies: { three: "^1.0.0" }, devDependencies: dev, ...extra });
  const lock = (pkgs: Record<string, object>) => JSON.stringify({ lockfileVersion: 3, packages: { "": { dependencies: { three: "^1" }, devDependencies: { vite: "^1", eslint: "^1", vitest: "^1" } }, ...pkgs } });

  it("a lint / unit-test tool bump runs no suites", () => {
    const before = { "package.json": pkg({ vite: "^1.0.0", eslint: "^9.0.0" }), "package-lock.json": lock({ "node_modules/vite": { version: "1.0.0" }, "node_modules/eslint": { version: "9.0.0", dependencies: { "only-eslint": "^1" } }, "node_modules/only-eslint": { version: "1.0.0" } }) };
    const after = { "package.json": pkg({ vite: "^1.0.0", eslint: "^9.1.0" }), "package-lock.json": lock({ "node_modules/vite": { version: "1.0.0" }, "node_modules/eslint": { version: "9.1.0", dependencies: { "only-eslint": "^1" } }, "node_modules/only-eslint": { version: "1.1.0" } }) };
    expect(select(["package.json", "package-lock.json"], ctx(before, after))).toEqual([]);
  });
  it("a bump of something the build uses, even deep down, runs every suite and says why", () => {
    const tree = (v: string) => lock({ "node_modules/vite": { version: "1.0.0", dependencies: { rolldown: "^1" } }, "node_modules/rolldown": { version: v }, "node_modules/eslint": { version: "9.0.0" } });
    const why = explain(["package-lock.json"], ctx({ "package-lock.json": tree("1.0.0") }, { "package-lock.json": tree("1.0.1") }));
    expect([...why.keys()]).toEqual(ALL);
    expect(why.get(ALL[0])?.[0]).toContain("rolldown 1.0.0 → 1.0.1");
  });
  it("a package both a tool and the build use counts as used", () => {
    const tree = (v: string) => lock({ "node_modules/vite": { version: "1", dependencies: { shared: "^1" } }, "node_modules/eslint": { version: "9", dependencies: { shared: "^1" } }, "node_modules/shared": { version: v } });
    expect(select(["package-lock.json"], ctx({ "package-lock.json": tree("1.0.0") }, { "package-lock.json": tree("1.0.1") }))).toEqual(ALL);
  });
  it("nested copies resolve the way Node finds them", () => {
    const l = JSON.parse(lock({ "node_modules/vite": { version: "1", dependencies: { a: "^2" } }, "node_modules/vite/node_modules/a": { version: "2" }, "node_modules/a": { version: "1" }, "node_modules/eslint": { version: "9", dependencies: { a: "^1" } } }));
    const r = runtimePackages(l);
    expect(r.has("node_modules/vite/node_modules/a")).toBe(true);
    expect(r.has("node_modules/a")).toBe(false);
  });
  it("package.json scripts or overrides changing, or no way to compare, runs every suite", () => {
    expect(select(["package.json"], ctx({ "package.json": pkg({}) }, { "package.json": pkg({}, { overrides: { x: "1" } }) }))).toEqual(ALL);
    expect(select(["package.json"])).toEqual(ALL);
    expect(select(["package-lock.json"], ctx({}, {}))).toEqual(ALL);
  });
  it("a suite whose header only changed its weight doesn't run; any other change does", () => {
    const f = "scripts/e2e/view.mjs";
    const body = "\nconsole.log(1);\n";
    expect(select([f], ctx({ [f]: "// e2e-suite: roots=VIEWER weight=2" + body }, { [f]: "// e2e-suite: roots=VIEWER weight=3" + body }))).toEqual([]);
    expect(select([f], ctx({ [f]: "// e2e-suite: roots=VIEWER weight=2" + body }, { [f]: "// e2e-suite: roots=VIEWER,ADMIN weight=3" + body }))).toEqual(["view"]);
    expect(select([f], ctx({ [f]: "// e2e-suite: roots=VIEWER weight=2" + body }, { [f]: "// e2e-suite: roots=VIEWER weight=2\nconsole.log(2);\n" }))).toEqual(["view"]);
    expect(select([f])).toEqual(["view"]);
  });
  it("lint config needs no e2e", () => {
    expect(select(["eslint.config.js"])).toEqual([]);
  });
  it("the diagram check and its workflow need no e2e", () => {
    expect(select(["scripts/check-diagrams.mjs", ".github/workflows/diagrams.yml", "docs/architecture/overview/app.js"])).toEqual([]);
  });
  it("explain names the file that picked each suite", () => {
    const why = explain(["src/admin/editor/snap.ts"]);
    expect(why.get("snap")).toEqual(["src/admin/editor/snap.ts (imported by its page)"]);
  });
});
