// What a deploy leaves out because the pull request passed it on the same files (scripts/already-tested.mjs), and the parts of
// ci.yml, e2e.yml and deploy.yml it relies on.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import ci from "../.github/workflows/ci.yml?raw";
import deploy from "../.github/workflows/deploy.yml?raw";
import e2e from "../.github/workflows/e2e.yml?raw";
import { alreadyTested, passedSuites } from "../scripts/already-tested.mjs";
import { tempDir } from "./temp.ts";

const TREE = "0123456789abcdef0123456789abcdef01234567";
const artifact = (name: string, id: number, more: object = {}) => ({ name, expired: false, workflow_run: { id, repository_id: 1, head_repository_id: 1 }, ...more });
const step = (name: string, conclusion: string | null = "success") => ({ name, conclusion });

/** A repository's REST API: the artifacts by name, and the runs with their jobs. */
function api(artifacts: ReturnType<typeof artifact>[], runs: Record<number, { path?: string; event?: string; conclusion?: string; steps?: ReturnType<typeof step>[] }>) {
  return async (url: string): Promise<unknown> => {
    const name = /^actions\/artifacts\?.*name=(.+)$/.exec(url)?.[1];
    if (name) return { artifacts: artifacts.filter((a) => a.name === name) };
    const [, id, jobs] = /^actions\/runs\/(\d+)(\/jobs)?/.exec(url)!;
    const run = runs[Number(id)];
    return jobs ? { jobs: [{ name: "e2e (1: snap +1)", steps: run.steps }] } : { id: Number(id), event: run.event ?? "pull_request", conclusion: run.conclusion ?? "success", path: run.path ?? ".github/workflows/e2e.yml" };
  };
}

describe("alreadyTested", () => {
  it("names the suites that passed on the same tree, and whether the check did", async () => {
    const get = api([artifact(`checked-${TREE}`, 1), artifact(`e2e-tree-${TREE}`, 2), artifact(`e2e-tree-${TREE}`, 3)], {
      1: { path: ".github/workflows/ci.yml" },
      2: { steps: [step("Set up job"), step("Run ./.github/actions/setup"), step("Run snap pan"), step("Run tiles", "failure"), step("Run view", null)] },
      3: { steps: [step("Run view")] },
    });
    const { suites, checked } = await alreadyTested(TREE, get);
    expect(checked).toBe(true);
    expect(suites).toEqual(["pan", "snap", "view"]);
    expect(await alreadyTested(TREE.replace("0", "f"), get)).toEqual({ suites: [], checked: false });
  });

  it("counts nothing from forks, expired artifacts, other workflows or other events", async () => {
    const fork = { workflow_run: { id: 1, repository_id: 1, head_repository_id: 2 } };
    const none = { suites: [], checked: false };
    const both = (id: number, more = {}) => [artifact(`checked-${TREE}`, id, more), artifact(`e2e-tree-${TREE}`, id, more)];
    const steps = [step("Run view")];
    expect(await alreadyTested(TREE, api(both(1, fork), { 1: { steps } }))).toEqual(none);
    expect(await alreadyTested(TREE, api(both(1, { expired: true }), { 1: { steps } }))).toEqual(none);
    expect(await alreadyTested(TREE, api(both(1), { 1: { steps, path: ".github/workflows/other.yml" } }))).toEqual(none);
    expect(await alreadyTested(TREE, api(both(1), { 1: { steps, event: "workflow_dispatch" } }))).toEqual(none);
  });

  it("doesn't count a check whose run was started again and failed", async () => {
    const get = api([artifact(`checked-${TREE}`, 1)], { 1: { path: ".github/workflows/ci.yml", conclusion: "failure" } });
    expect((await alreadyTested(TREE, get)).checked).toBe(false);
  });

  it("counts nothing when the API can't be read", async () => {
    expect(await alreadyTested(TREE, () => Promise.reject(new Error("HTTP 403")))).toEqual({ suites: [], checked: false });
  });

  it("takes only the steps of the e2e jobs that name suites", () => {
    const steps = [step("Run ./.github/actions/setup"), step("Run actions/checkout@abc"), step("Pick suites"), step("Run"), step("Run $(id)")];
    expect(passedSuites([{ name: "e2e (1: view)", steps }, { name: "e2e (2: pan)" }, { name: "pick", steps: [step("Run view")] }])).toEqual([]);
  });
});

describe("the workflows", () => {
  it("name the tree the way the script looks it up, the check only after it passed", () => {
    expect(ci).toContain("name: checked-${{ needs.static.outputs.tree }}");
    expect(ci).toContain("- name: Every part passed\n");
    expect(ci.indexOf("- name: Every part passed\n")).toBeLessThan(ci.indexOf("Note what was checked"));
    expect(e2e).toContain("name: e2e-tree-${{ steps.pick.outputs.tree }}");
    expect(e2e).toContain("      - name: Run ${{ matrix.suites }}\n");
    expect(e2e.match(/- name: Run /g)).toHaveLength(1);
    expect(e2e).toContain("    name: e2e (${{ matrix.name }})\n");
  });

  it("skip only on a push", () => {
    expect(deploy).toMatch(/id: tested\n {8}if: github\.event_name == 'push'\n/);
  });

  // The pick step's own script, with stand-ins for git and node.
  it.skipIf(process.platform === "win32")("leave the passed suites out of the picked ones, and never out of a run of all suites", () => {
    const script = e2e.slice(e2e.indexOf("      - name: Pick suites\n")).split("run: |\n")[1].split(/\n {6}\S/)[0].replace(/^ {10}/gm, "");
    const run = (env: Record<string, string>, select = 'echo "snap pan view"') => {
      const dir = tempDir("wge-pick-");
      mkdirSync(path.join(dir, "bin"));
      const bin = (name: string, text: string) => writeFileSync(path.join(dir, "bin", name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
      bin("git", 'case "$1" in rev-parse) echo tree;; esac');
      bin("node", `case "$1" in *select.mjs) ${select};; *shards.mjs) shift; echo "[$*]";; *) cat >/dev/null;; esac`);
      const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], { cwd: dir, encoding: "utf8", env: { PATH: `${dir}/bin:${process.env.PATH}`, GITHUB_OUTPUT: path.join(dir, "output"), RUNNER_TEMP: dir, EVENT: "push", CALLED: "true", SINCE: "", PASSED: "", INPUT: "", BASE: "", ...env } });
      if (r.status !== 0) return { failed: r.status };
      return Object.fromEntries(readFileSync(path.join(dir, "output"), "utf8").trim().split("\n").map((l) => l.split("=")));
    };
    expect(run({ SINCE: "abc" })).toEqual({ run: "yes", tree: "tree", matrix: "[snap pan view]" });
    expect(run({ SINCE: "abc", PASSED: "view snap tiles" })).toEqual({ run: "yes", tree: "tree", matrix: "[pan]" });
    expect(run({ SINCE: "abc", PASSED: "view snap pan" })).toEqual({ run: "no", tree: "tree" });
    expect(run({ PASSED: "view snap pan" })).toEqual({ run: "yes", tree: "tree", matrix: "[]" });
    // A picker that breaks must stop the deploy, not pass as "nothing to test".
    expect(run({ SINCE: "abc" }, "exit 3")).toEqual({ failed: 3 });
  });
});
