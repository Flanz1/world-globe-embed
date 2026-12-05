import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { removeTemp } from "../scripts/e2e/temp.mjs";
import { tempDir } from "./temp.ts";

describe("temp folders", () => {
  it("removing one never reaches what its links point at", () => {
    const real = tempDir("wge-t-");
    mkdirSync(path.join(real, "maps/terra"), { recursive: true });
    writeFileSync(path.join(real, "maps/terra/tile.webp"), "kept");
    writeFileSync(path.join(real, "package.json"), "kept");
    // What a fixture does: the real folders are linked into the copy (a junction on Windows, a symlink elsewhere).
    const copy = tempDir("wge-t-");
    mkdirSync(path.join(copy, "public/maps/own"), { recursive: true });
    writeFileSync(path.join(copy, "public/maps/own/tile.webp"), "x");
    symlinkSync(real, path.join(copy, "node_modules"), "junction");
    symlinkSync(path.join(real, "maps/terra"), path.join(copy, "public/maps/terra"), "junction");

    removeTemp(copy);

    expect(existsSync(copy)).toBe(false);
    expect(readFileSync(path.join(real, "maps/terra/tile.webp"), "utf8")).toBe("kept");
    expect(readFileSync(path.join(real, "package.json"), "utf8")).toBe("kept");
  });

  it("removing a folder that is already gone does nothing", () => {
    expect(() => removeTemp(path.join(tempDir("wge-t-"), "gone"))).not.toThrow();
  });

  it("a script's folders are gone once it exits, whatever its exit code; a kept one stays", () => {
    const temp = pathToFileURL(path.resolve(import.meta.dirname, "../scripts/e2e/temp.mjs")).href;
    const script = `import { tempDir } from ${JSON.stringify(temp)}; console.log(tempDir("wge-t-")); console.log(tempDir("wge-t-", { keep: true })); process.exit(3);`;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
    const [made, kept] = run.stdout.trim().split(/\r?\n/);
    const left = [existsSync(made), existsSync(kept)];
    removeTemp(kept);

    expect(run.status).toBe(3);
    expect(left).toEqual([false, true]);
  });
});
