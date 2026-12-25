// What stands between a push and the live site (.github/workflows/deploy.yml): which jobs and steps must pass before the
// publish, and when the typecheck, lint and unit tests may be left out because only content changed (scripts/deploy-scope.mjs).
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import deploy from "../.github/workflows/deploy.yml?raw";
import { commitIn, isContent, liveCommit, scope } from "../scripts/deploy-scope.mjs";
import { tempDir } from "./temp.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const put = (dir: string, rel: string, text: string) => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), text);
};

/** The live commit, `change` made on top of it, and the runner's checkout of the result: that one commit alone, as actions/checkout makes it. */
function pushed(change: (dir: string) => void): { live: string; work: string } {
  const root = tempDir("wge-scope-");
  const origin = path.join(root, "origin");
  mkdirSync(origin);
  git(origin, "init", "-q", "-b", "main");
  git(origin, "config", "uploadpack.allowAnySHA1InWant", "true");
  git(origin, "config", "uploadpack.allowFilter", "true");
  put(origin, "content/regions/a.json", "{}\n");
  put(origin, "public/maps/world/x-1024.webp", "img\n");
  put(origin, "src/viewer/globe.ts", "export const a = 1;\n");
  git(origin, "add", "-A");
  git(origin, "commit", "-q", "-m", "live");
  const live = git(origin, "rev-parse", "HEAD");
  change(origin);
  git(origin, "add", "-A");
  git(origin, "commit", "-q", "--allow-empty", "-m", "pushed");
  const work = path.join(root, "work");
  git(root, "clone", "-q", "--depth", "1", `file://${origin}`, work);
  return { live, work };
}
const decide = (change: (dir: string) => void) => {
  const { live, work } = pushed(change);
  return scope(live, work);
};

/** One job, or one step, of deploy.yml. */
const job = (name: string): string => {
  const at = deploy.indexOf(`\n  ${name}:\n`);
  expect(at, name).toBeGreaterThan(0);
  return deploy.slice(at + 1).split(/\n(?= {2}\S)/)[0];
};
const step = (name: string): string => {
  const at = deploy.indexOf(`      - name: ${name}\n`);
  expect(at, name).toBeGreaterThan(0);
  return deploy.slice(at).split(/\n\n/)[0];
};

describe("leaving out the typecheck, lint and unit tests", () => {
  it("does so when every file that differs from the live commit is content", () => {
    expect(
      decide((d) => {
        put(d, "content/regions/a.json", '{"edited":true}\n');
        put(d, "content/pins/new.json", "{}\n");
        put(d, "content/incoming/world.png", "upload\n");
        rmSync(path.join(d, "public/maps/world/x-1024.webp"));
      }),
    ).toEqual({ contentOnly: true, why: expect.stringMatching(/^all 4 changed file\(s\)/) });
    expect(decide(() => {}).contentOnly).toBe(true);
  });

  it("doesn't when anything else differs too, even a source file that became content", () => {
    const edited = decide((d) => {
      put(d, "content/regions/a.json", '{"edited":true}\n');
      put(d, "src/viewer/globe.ts", "export const a = 2;\n");
    });
    expect(edited).toEqual({ contentOnly: false, why: expect.stringContaining("such as src/viewer/globe.ts") });
    expect(decide((d) => renameSync(path.join(d, "src/viewer/globe.ts"), path.join(d, "content/globe.json"))).contentOnly).toBe(false);
    expect(decide((d) => put(d, ".github/workflows/deploy.yml", "on: push\n")).contentOnly).toBe(false);
  });

  it("doesn't when the live commit is unknown or can't be fetched", () => {
    const { work } = pushed(() => {});
    expect(scope(null, work).contentOnly).toBe(false);
    expect(scope(SHA, work)).toEqual({ contentOnly: false, why: expect.stringContaining("couldn't compare") });
    expect(scope(SHA, tempDir("wge-no-repo-")).contentOnly).toBe(false);
  });

  it("counts only data under content/ and public/maps/ as content", () => {
    for (const f of ["content/slots.json", "content/incoming/globe-map.png", "public/maps/terra/abc-coast.bin"]) expect(isContent(f), f).toBe(true);
    for (const f of ["package.json", "contents/x.json", "src/content/x.json", "public/admin-theme-boot.js", "schema/map.schema.json", "content/x.test.ts", "content/x.mjs", "docs/manual.md"]) expect(isContent(f), f).toBe(false);
  });

  it("reads the live commit from version.txt, and takes anything else as unknown", async () => {
    expect(commitIn(`${SHA}\n`)).toBe(SHA);
    for (const text of ["", "<!doctype html>404", SHA.slice(0, 12), `${SHA}0`, `${SHA} ${SHA}`]) expect(commitIn(text), text).toBeNull();
    const urls: string[] = [];
    const answer = (body: string, status = 200) => async (url: string) => (urls.push(url), new Response(body, { status }));
    expect(await liveCommit("https://example.test/globe/", answer(`${SHA}\n`))).toBe(SHA);
    expect(urls[0]).toMatch(/^https:\/\/example\.test\/globe\/version\.txt\?nocache=\d+$/);
    expect(await liveCommit("https://example.test", answer(SHA, 404))).toBeNull();
    expect(await liveCommit("https://example.test", () => Promise.reject(new Error("offline")))).toBeNull();
  });

  // The reason the check can be left out at all. A test that needs content makes its own (see project() in tests/content.test.ts);
  // one that is about the repository's own content also has to run in deploy.yml's "Unit tests that read the content" step.
  it("is safe because the only unit test that reads the repository's own content still runs", () => {
    const readsContent = (code: string): boolean =>
      /\b(?:loadContent|contentPaths|joinParts|listIncoming|orphanSidecars)\(\s*\)|["'`](?:\.\.?\/)+(?:content|public\/maps)\//.test(code) || (/\bROOT\b/.test(code) && /["'`](?:content|public\/maps)(?:\/[^"'`]*)?["'`]/.test(code));
    for (const code of ["loadContent()", 'import slots from "../content/slots.json"', 'path.join(ROOT, "content/regions")']) expect(readsContent(code), code).toBe(true);
    const found = readdirSync(import.meta.dirname, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".ts") && f !== path.basename(import.meta.filename))
      .filter((f) => readsContent(readFileSync(path.join(import.meta.dirname, f), "utf8")));
    expect(found).toEqual(["worker-size.test.ts"]);
    expect(step("Unit tests that read the content")).toContain(`        if: steps.scope.outputs.content-only == 'true'\n        run: npx vitest run ${found.map((f) => `tests/${f}`).join(" ")}`);
  });
});

describe("deploy.yml", () => {
  it("publishes only when the e2e suites and the build both succeeded", () => {
    expect(job("deploy")).toContain("    needs: [target, e2e, build]\n");
    // A status function in the condition would switch off GitHub's own rule that every needed job must have succeeded.
    const condition = /\n {4}if: (.+)/.exec(job("deploy"))![1];
    expect(condition).toBe("needs.build.outputs.pending != 'true' && github.ref == 'refs/heads/main'");
    for (const name of ["target", "e2e", "build"]) expect(job(name), name).not.toMatch(/\n {4}if:|continue-on-error/);
  });

  it("tests and builds the same commit", () => {
    expect(job("e2e")).toContain("      ref: ${{ needs.target.outputs.sha }}\n");
    expect(job("build")).toContain("          ref: ${{ needs.target.outputs.sha }}\n");
  });

  it("validates every time, and runs the check unless only content changed on a push or the pull request passed it on the same files", () => {
    expect(step("Validate slots and maps")).not.toMatch(/\n {8}if:/);
    expect(step("See if only content changed")).toContain("        if: steps.validate.outputs.pending != 'true' && github.event_name == 'push'\n");
    expect(step("Typecheck, lint and test")).toContain("        if: steps.validate.outputs.pending != 'true' && steps.scope.outputs.content-only != 'true' && needs.target.outputs.checked != 'true'\n        run: npm run check");
  });

  // The validate step's own script, with a stand-in npm.
  it.skipIf(process.platform === "win32")("publishes valid content while an upload waits; invalid content waits for the upload, or fails", () => {
    const script = step("Validate slots and maps").split("run: |\n")[1].replace(/^ {10}/gm, "");
    const run = (valid: boolean, files: string[]) => {
      const dir = tempDir("wge-validate-");
      put(dir, "content/incoming/README.md", "drop images here\n");
      put(dir, "content/incoming/.gitkeep", "");
      for (const f of files) put(dir, `content/incoming/${f}`, "x");
      put(dir, "bin/npm", `#!/bin/sh\nexit ${valid ? 0 : 1}\n`);
      execFileSync("chmod", ["+x", path.join(dir, "bin/npm")]);
      put(dir, "output", "");
      const r = spawnSync("bash", ["--noprofile", "--norc", "-e", "-c", script], { cwd: dir, encoding: "utf8", env: { PATH: `${dir}/bin:${process.env.PATH}`, GITHUB_OUTPUT: path.join(dir, "output") } });
      return [r.status, readFileSync(path.join(dir, "output"), "utf8")];
    };
    expect(run(true, [])).toEqual([0, "pending=false\n"]);
    expect(run(true, ["world.png"])).toEqual([0, "pending=false\n"]);
    expect(run(false, ["world.png"])).toEqual([0, "pending=true\n"]);
    expect(run(false, [])).toEqual([1, ""]);
  });
});
