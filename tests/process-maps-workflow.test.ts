// The push job of process-maps.yml: which paths it may commit, and the race guard that refuses (without committing)
// when a file it would write or delete changed on main after the SHA the upload was processed on. Runs the step's own
// script against local git repositories (the workflow's text is the code under test, as in failure-issue.test.ts).
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import processMaps from "../.github/workflows/process-maps.yml?raw";
import { tempDir } from "./temp.ts";

const STEP = "      - name: Commit processed maps\n";
const stepScript = (): string => {
  const at = processMaps.indexOf(STEP);
  expect(at).toBeGreaterThan(0);
  const rest = processMaps.slice(at).split("        run: |\n")[1];
  return rest
    .slice(0, rest.indexOf("\n\n  # Pushes made with the workflow token"))
    .split("\n")
    .map((l) => l.replace(/^ {10}/, ""))
    .join("\n");
};

const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } }).trim();
const put = (dir: string, rel: string, text: string) => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), text);
};

/** An origin with one commit of main (the one the upload was processed on), a clone of it, and the artifact the process job would hand over. */
function setup(written: Record<string, string>, deleted: string[] = ["content/incoming/world.png"]) {
  const root = tempDir("wge-w-");
  const origin = path.join(root, "origin.git");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(origin, "config", "uploadpack.allowAnySHA1InWant", "true");
  const seed = path.join(root, "seed");
  mkdirSync(seed);
  git(seed, "init", "-q", "-b", "main");
  put(seed, "content/regions/a.json", "A0\n");
  put(seed, "content/pins/p.json", "P0\n");
  put(seed, "content/maps/world.json", "M0\n");
  put(seed, "content/incoming/world.png", "img\n");
  put(seed, "other.txt", "x\n");
  git(seed, "add", "-A");
  git(seed, "commit", "-q", "-m", "base");
  git(seed, "push", "-q", `file://${origin}`, "main");
  const base = git(seed, "rev-parse", "HEAD");
  const work = path.join(root, "work");
  git(root, "clone", "-q", "--depth", "1", `file://${origin}`, work);

  const temp = path.join(root, "runner");
  const processed = path.join(temp, "processed");
  const stage = path.join(root, "stage");
  mkdirSync(processed, { recursive: true });
  mkdirSync(stage);
  for (const [rel, text] of Object.entries(written)) put(stage, rel, text);
  writeFileSync(path.join(processed, "written.lst"), Object.keys(written).map((f) => `${f}\0`).join(""));
  writeFileSync(path.join(processed, "deleted.lst"), deleted.map((f) => `${f}\0`).join(""));
  execFileSync("tar", ["-cf", path.join(processed, "written.tar"), "--null", "-T", path.join(processed, "written.lst")], { cwd: stage });

  const run = () => {
    const out = path.join(root, "github-output");
    writeFileSync(out, "");
    const r = spawnSync("bash", ["-e", "-c", stepScript()], { cwd: work, encoding: "utf8", env: { ...process.env, RUNNER_TEMP: temp, GITHUB_OUTPUT: out, BASE: base, GIT_TERMINAL_PROMPT: "0" } });
    return { status: r.status, text: `${r.stdout}${r.stderr}`, output: readFileSync(out, "utf8") };
  };
  /** Someone else's commit on main after `base` (an admin save). */
  const elsewhere = (rel: string, text: string) => {
    const other = path.join(root, "other-clone");
    git(root, "clone", "-q", `file://${origin}`, other);
    put(other, rel, text);
    git(other, "add", "-A");
    git(other, "commit", "-q", "-m", "admin save");
    git(other, "push", "-q", "origin", "main");
  };
  const head = () => git(origin, "rev-parse", "main");
  const show = (rel: string) => git(origin, "show", `main:${rel}`);
  return { base, run, elsewhere, head, show, origin };
}

describe("process-maps.yml push job", () => {
  it("allows moved regions, pins, routes and slots.json next to the map output, and nothing else", () => {
    const good = setup({ "content/regions/a.json": "A1\n", "content/pins/p.json": "P1\n", "content/routes/r.json": "R1\n", "content/slots.json": "S1\n", "content/maps/world.json": "M1\n", "public/maps/world/x-ref.webp": "ref\n" });
    const r = good.run();
    expect(r.status, r.text).toBe(0);
    expect(r.output).toContain("committed=true");
    expect(good.show("content/regions/a.json")).toBe("A1");
    expect(good.show("content/slots.json")).toBe("S1");
    expect(() => good.show("content/incoming/world.png")).toThrow();

    for (const bad of [".github/workflows/x.yml", "scripts/x.ts", "content/access.json", "content/categories.json", "content/slots.json.bak", "package.json"]) {
      const s = setup({ [bad]: "evil\n" });
      const before = s.head();
      const rr = s.run();
      expect(rr.status, bad).toBe(1);
      expect(rr.text).toMatch(/Unexpected path from processing/);
      expect(s.head()).toBe(before);
    }
  }, 30_000); // seven git repos: over the default 5 s on a busy runner

  it("fails without committing when a file it writes changed on main after the processed commit", () => {
    const s = setup({ "content/pins/p.json": "P-moved\n", "content/maps/world.json": "M1\n" });
    s.elsewhere("content/pins/p.json", "P-edited-in-admin\n");
    const after = s.head();
    const r = s.run();
    expect(r.status).toBe(1);
    expect(r.text).toMatch(/changed on main after it was processed.*Nothing was committed.*Re-run all jobs/s);
    expect(r.text).toContain("changed on main: content/pins/p.json");
    expect(r.output).not.toContain("committed=true");
    expect(s.head()).toBe(after);
    expect(s.show("content/pins/p.json")).toBe("P-edited-in-admin");
  });

  it("fails when a file it deletes changed on main (the upload was replaced meanwhile)", () => {
    const s = setup({ "content/maps/world.json": "M1\n" });
    s.elsewhere("content/incoming/world.png", "newer upload\n");
    expect(s.run().status).toBe(1);
  });

  it("goes ahead (rebasing) when main only changed other files", () => {
    const s = setup({ "content/pins/p.json": "P-moved\n" });
    s.elsewhere("content/regions/a.json", "A-edited\n");
    const r = s.run();
    expect(r.status, r.text).toBe(0);
    expect(s.show("content/pins/p.json")).toBe("P-moved");
    expect(s.show("content/regions/a.json")).toBe("A-edited");
  });

  it("fails when it moves content and a region, pin or route was added on main meanwhile (drawn on the old image)", () => {
    const s = setup({ "content/pins/p.json": "P-moved\n", "content/maps/world.json": "M1\n" });
    s.elsewhere("content/regions/new-one.json", "drawn on the old image\n");
    const after = s.head();
    const r = s.run();
    expect(r.status).toBe(1);
    expect(r.text).toMatch(/added on main after this upload was processed.*Nothing was committed/s);
    expect(r.text).toContain("added on main: content/regions/new-one.json");
    expect(s.head()).toBe(after);
  });

  it("doesn't mind added items when it moves no content (a plain map upload)", () => {
    const s = setup({ "content/maps/world.json": "M1\n" });
    s.elsewhere("content/regions/new-one.json", "new\n");
    const r = s.run();
    expect(r.status, r.text).toBe(0);
    expect(r.output).toContain("committed=true");
  });

  it("refuses to run without the processed commit", () => {
    const s = setup({ "content/pins/p.json": "P1\n" });
    const r = spawnSync("bash", ["-e", "-c", stepScript()], { cwd: path.dirname(path.dirname(s.origin)) });
    expect(r.status).not.toBe(0);
  });

  it("is wired up: the process job reports the commit it ran on, the report job still needs process and push", () => {
    expect(processMaps).toContain('echo "base=$(git rev-parse HEAD)" >> "$GITHUB_OUTPUT"');
    expect(processMaps).toContain("BASE: ${{ needs.process.outputs.base }}");
    expect(processMaps).toContain("    needs: [process, push]");
    expect(processMaps).toMatch(/push:\n {4}needs: process\n {4}if: needs\.process\.outputs\.changed == 'true'\n(?:.*\n)*? {4}permissions:\n {6}contents: write/);
  });
});
