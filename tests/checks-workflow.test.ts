// ci.yml runs `npm run check` in parts, each on its own runner. Together they must check what `npm run check` does, and `check`,
// the result the ruleset on main requires, must not pass (or be skipped, which counts as passing) unless every part did.
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import pkg from "../package.json";
import ci from "../.github/workflows/ci.yml?raw";

const job = (name: string): string => {
  const at = ci.indexOf(`\n  ${name}:\n`);
  expect(at, name).toBeGreaterThan(0);
  return ci.slice(at + 1).split(/\n(?= {2}\S)/)[0];
};

describe("ci.yml", () => {
  it("runs every part of npm run check", () => {
    expect(pkg.scripts.check, "a new part needs a step in ci.yml too").toBe("npm run typecheck && npm run lint && npm test");
    expect(job("static")).toContain("- run: npm run typecheck\n");
    expect(job("lint")).toContain("- run: npm run lint\n");
    expect(pkg.scripts.test).toBe("vitest run");
    expect(job("tests")).toContain("- run: npm test -- --shard=${{ matrix.shard }}/${{ strategy.job-total }}\n");
  });

  it("runs every shard: 1 to the number of jobs", () => {
    const shards = /\n {8}shard: \[([\d, ]+)\]\n/.exec(job("tests"))![1].split(", ").map(Number);
    expect(shards).toEqual(shards.map((_, i) => i + 1));
    // Another matrix axis would raise job-total, and part of the shards would never run.
    expect(job("tests").match(/\n {6}matrix:\n(?: {8}.*\n)+/)![0].match(/\n {8}[^#\s][^:]*:/g)).toEqual(["\n        shard:"]);
  });

  it("lets no part fail or be left out unseen", () => {
    expect(ci).not.toContain("continue-on-error");
    // Neither the jobs nor a step in them.
    for (const name of ["static", "lint", "tests"]) expect(job(name), name).not.toMatch(/\n(?: {4}| {6}- | {8})if:/);
    expect(job("check")).toContain("    needs: [static, lint, tests]\n");
    expect(job("check")).toContain("    if: ${{ always() }}\n");
  });

  it.skipIf(process.platform === "win32")("passes only when every part succeeded", () => {
    const step = job("check").split("- name: Every part passed\n")[1].split(/\n {6}\S/)[0];
    expect(step).toContain("          STATIC: ${{ needs.static.result }}\n          LINT: ${{ needs.lint.result }}\n          TESTS: ${{ needs.tests.result }}\n");
    const script = step.split("run: |\n")[1].replace(/^ {10}/gm, "");
    const run = (STATIC: string, LINT: string, TESTS: string) => spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], { env: { PATH: process.env.PATH, STATIC, LINT, TESTS } }).status;
    expect(run("success", "success", "success")).toBe(0);
    for (const bad of ["failure", "cancelled", "skipped", ""]) {
      expect(run(bad, "success", "success"), `static ${bad}`).not.toBe(0);
      expect(run("success", bad, "success"), `lint ${bad}`).not.toBe(0);
      expect(run("success", "success", bad), `tests ${bad}`).not.toBe(0);
    }
  });
});
