// The failure issue of deploy.yml and process-maps.yml (review finding B6), reused by wiki-theme.yml and e2e-nightly.yml: one step, the same text in all, opens the
// issue when a run fails (or comments on the open one) and closes it when a later run goes through, as health.yml does.
// fantasy-timeline ports this step, so it keeps to `gh` and bash, with its inputs in env.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import deploy from "../.github/workflows/deploy.yml?raw";
import e2e from "../.github/workflows/e2e.yml?raw";
import nightly from "../.github/workflows/e2e-nightly.yml?raw";
import processMaps from "../.github/workflows/process-maps.yml?raw";
import wikiTheme from "../.github/workflows/wiki-theme.yml?raw";
import { tempDir } from "./temp.ts";

const STEP = "      - name: Open, comment on or close the failure issue\n";
/** As the runner starts bash. Without `--norc`, bash takes a socket on stdin (which Node gives it) for a remote login and reads
 *  ~/.bashrc, which can put another folder before the stand-in `gh` in PATH: the real `gh` would run. */
const BASH = ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c"];

/** The step's text, from its name to the end of the file (it is the last step of the last job). */
const stepOf = (workflow: string): string => {
  const at = workflow.indexOf(STEP);
  expect(at).toBeGreaterThan(0);
  return workflow.slice(at);
};
/** The report job, from its key to the end of the file. */
const reportOf = (workflow: string): string => workflow.slice(workflow.indexOf("\n  report:\n"));
/** The step's shell script, unindented. */
const scriptOf = (workflow: string): string =>
  stepOf(workflow)
    .split("run: |\n")[1]
    .split("\n")
    .map((l) => l.replace(/^ {10}/, ""))
    .join("\n");

describe("the failure issue step", () => {
  it("is the same in deploy.yml, process-maps.yml, wiki-theme.yml and e2e-nightly.yml", () => {
    expect(stepOf(processMaps)).toBe(stepOf(deploy));
    expect(stepOf(wikiTheme)).toBe(stepOf(deploy));
    expect(stepOf(nightly)).toBe(stepOf(deploy));
  });

  it("reports every wiki theme sync that wasn't cancelled, except on pull requests", () => {
    const job = reportOf(wikiTheme);
    expect(job).toContain("    if: ${{ !cancelled() && github.event_name != 'pull_request'");
    expect(job).toContain('      TITLE: "Wiki theme sync failed"\n');
    expect(job).toContain("      PASSED: ${{ needs.sync.result == 'success' && needs.pr.result != 'failure' }}\n");
    expect(job).toContain("      issues: write\n");
    expect(job).not.toMatch(/actions\/checkout|npm |npx /);
  });

  it("runs on every main run that wasn't cancelled, and each workflow says what passing means", () => {
    for (const [wf, title, passed] of [
      [deploy, '"Deploy failed"', "${{ needs.deploy.result == 'success' }}"],
      [processMaps, '"Process maps failed"', "${{ needs.push.result == 'success' }}"],
      [nightly, '"Nightly E2E failed"', "${{ needs.e2e.result == 'success' }}"],
    ]) {
      const job = reportOf(wf);
      expect(job).toContain("    if: ${{ !cancelled() && github.ref == 'refs/heads/main' }}\n");
      expect(job).toContain(`      TITLE: ${title}\n`);
      expect(job).toContain(`      PASSED: ${passed}\n`);
      expect(job).toContain("      issues: write\n");
      // No checkout or npm next to the token that writes issues.
      expect(job).not.toMatch(/actions\/checkout|npm |npx /);
    }
  });

  it("tells what an upload left in content/incoming/ holds back, and how to process it again", () => {
    const job = reportOf(processMaps);
    expect(job).toMatch(/still be in \\`content\/incoming\/\\`.*other saves still go live, unless something already needs the new map/);
    expect(job).toContain("**Re-run all jobs**"); // the push job refuses again when only the failed jobs are re-run
  });

  // The step's own script, with stand-ins for gh and date.
  it.skipIf(process.platform === "win32")("runs the nightly suites unless the last run passed on this very commit, and always on Sundays and by hand", () => {
    const script = nightly.slice(nightly.indexOf("        id: look\n")).split("run: |\n")[1].split(/\n\n/)[0].replace(/^ {10}/gm, "");
    const run = (last: string, { event = "schedule", day = 3 } = {}) => {
      const dir = tempDir("wge-nightly-");
      for (const [name, text] of [["gh", last], ["date", `echo ${day}`]]) fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
      execFileSync("bash", [...BASH, script], { cwd: dir, env: { PATH: `${dir}:${process.env.PATH}`, GITHUB_OUTPUT: path.join(dir, "output"), REPO: "o/r", EVENT: event, SHA: "abc" } });
      return fs.readFileSync(path.join(dir, "output"), "utf8").trim();
    };
    expect(run("echo success abc")).toBe("run=no");
    expect(run("echo success abc", { day: 7 })).toBe("run=yes");
    expect(run("echo success abc", { event: "workflow_dispatch" })).toBe("run=yes");
    for (const last of ["echo success def", "echo failure abc", "echo cancelled abc", "echo null null", "exit 1"]) expect(run(last), last).toBe("run=yes");
  });

  it("covers the nightly run of every suite, and leaves e2e.yml callable by Deploy", () => {
    expect(nightly).toMatch(/\n {2}schedule:\n {4}- cron: /);
    expect(nightly).toContain("    uses: ./.github/workflows/e2e.yml\n");
    expect(nightly).not.toMatch(/\n {6}base:/); // no base = all suites
    // One nightly run, not two; and no job that asks for more than the read access Deploy grants when it calls e2e.yml.
    expect(e2e).not.toMatch(/\n {2}schedule:/);
    expect(e2e).not.toMatch(/: write\b/);
  });

  // The script against a stand-in `gh` that records its calls (bash is on the CI runners; Windows has no plain bash).
  const run = (env: Record<string, string>, openIssue: string): string[] => {
    const dir = tempDir("wge-issue-");
    const log = path.join(dir, "calls");
    fs.writeFileSync(path.join(dir, "gh"), `#!/bin/sh\necho "$*" >> "${log}"\nif [ "$1 $2" = "issue list" ]; then echo "${openIssue}"; fi\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(dir, "body.md"), "body\n");
    execFileSync("bash", [...BASH, scriptOf(deploy)], {
      cwd: dir,
      env: { PATH: `${dir}:${process.env.PATH}`, TITLE: "Deploy failed", SHA: "abc1234", RUN_URL: "https://example.test/run/1", ...env },
    });
    return fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").slice(1) : [];
  };

  it.skipIf(process.platform === "win32")("opens, comments on and closes the issue", () => {
    expect(run({ FAILED: "true", PASSED: "false" }, "")).toEqual(["issue create --title Deploy failed --body-file body.md"]);
    expect(run({ FAILED: "true", PASSED: "false" }, "12")).toEqual(["issue comment 12 --body-file body.md"]);
    expect(run({ FAILED: "false", PASSED: "true" }, "12")).toEqual(["issue close 12 --comment Fixed: the [latest run](https://example.test/run/1) for `abc1234` went through."]);
    // Went through with no issue open, or neither failed nor passed (a job skipped on purpose): nothing to do.
    expect(run({ FAILED: "false", PASSED: "true" }, "")).toEqual([]);
    expect(run({ FAILED: "false", PASSED: "false" }, "12")).toEqual([]);
  });
});

// deploy.yml's embed usage issue: the scan never fails the deploy, so a scan that fell back opens this issue instead.
describe("the embed usage issue step", () => {
  const NAME = "      - name: Open, comment on or close the embed usage issue\n";
  const step = (): string => {
    const at = deploy.indexOf(NAME);
    expect(at).toBeGreaterThan(0);
    return deploy.slice(at, deploy.indexOf("\n      - name:", at + 1));
  };

  it("runs in the report job before the failure issue step, and can't stop it", () => {
    expect(deploy.indexOf(NAME)).toBeGreaterThan(deploy.indexOf("\n  report:\n"));
    expect(deploy.indexOf(NAME)).toBeLessThan(deploy.indexOf(STEP));
    expect(step()).toContain("        continue-on-error: true\n");
    expect(step()).toContain("          USAGE: ${{ needs.build.outputs.usage }}\n");
  });

  const run = (env: Record<string, string>, openIssue: string): string[] => {
    const dir = tempDir("wge-usage-issue-");
    const log = path.join(dir, "calls");
    fs.writeFileSync(path.join(dir, "gh"), `#!/bin/sh\necho "$*" >> "${log}"\nif [ "$1 $2" = "issue list" ]; then echo "${openIssue}"; fi\n`, { mode: 0o755 });
    const script = step()
      .split("run: |\n")[1]
      .split("\n")
      .map((l) => l.replace(/^ {10}/, ""))
      .join("\n");
    execFileSync("bash", [...BASH, script], { cwd: dir, env: { PATH: `${dir}:${process.env.PATH}`, RUN_URL: "https://example.test/run/1", WARNING: "", ...env } });
    return fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [];
  };

  it.skipIf(process.platform === "win32")("opens, comments on and closes the issue, and stays quiet when nothing was scanned", () => {
    const list = 'issue list --state open --search "Embed usage scan failed" in:title --json number,title --jq [.[] | select(.title == "Embed usage scan failed") | .number][0] // empty';
    expect(run({ USAGE: "previous", WARNING: "Couldn't read 10 of 10 notes" }, "")).toEqual([list, "issue create --title Embed usage scan failed --body-file usage.md"]);
    expect(run({ USAGE: "none" }, "7")).toEqual([list, "issue comment 7 --body-file usage.md"]);
    expect(run({ USAGE: "scanned" }, "7")).toEqual([list, "issue close 7 --comment Fixed: the [latest run](https://example.test/run/1) read the wiki's notes."]);
    expect(run({ USAGE: "scanned" }, "")).toEqual([list]);
    // A recent usage.json kept, or a build that didn't run: no call at all.
    expect(run({ USAGE: "kept" }, "7")).toEqual([]);
    expect(run({ USAGE: "" }, "7")).toEqual([]);
  });
});
