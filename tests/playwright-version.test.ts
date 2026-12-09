// The e2e job's container image takes its version from package-lock.json (scripts/playwright-version.mjs), so a
// Dependabot bump of playwright moves the image with it. Ported from fantasy-timeline (tests/playwright-version.test.ts),
// which checks @playwright/test as well; this repository installs playwright alone. diagrams.yml uses the same image.
import { describe, expect, it } from "vitest";
import { playwrightVersion } from "../scripts/playwright-version.mjs";
import lock from "../package-lock.json";
import pkg from "../package.json";
import e2e from "../.github/workflows/e2e.yml?raw";
import diagrams from "../.github/workflows/diagrams.yml?raw";

const at = (versions: Record<string, string | undefined>) => ({
  packages: Object.fromEntries(Object.entries(versions).map(([name, version]) => [`node_modules/${name}`, version === undefined ? {} : { version }])),
});

describe("the e2e container's Playwright version", () => {
  it("is read from this repository's lockfile, and matches package.json", () => {
    const version = playwrightVersion(lock);
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    expect((pkg.devDependencies as Record<string, string>).playwright).toBe(version);
  });

  it("is one version for playwright and playwright-core", () => {
    expect(playwrightVersion(at({ playwright: "1.2.3", "playwright-core": "1.2.3" }))).toBe("1.2.3");
    expect(() => playwrightVersion(at({ playwright: "1.2.4", "playwright-core": "1.2.3" }))).toThrow(/different/);
  });

  it("fails clearly when the lockfile has no version, or one without an image", () => {
    expect(() => playwrightVersion({})).toThrow(/no installed version for playwright, playwright-core/);
    expect(() => playwrightVersion(at({ playwright: undefined, "playwright-core": "1.2.3" }))).toThrow(/for playwright$/);
    expect(() => playwrightVersion(at({ playwright: "1.2.3-beta", "playwright-core": "1.2.3-beta" }))).toThrow(/plain release/);
  });

  it("is what e2e.yml's and diagrams.yml's containers use (no version written in the workflows)", () => {
    for (const wf of [e2e, diagrams]) {
      expect(wf).toContain("image: mcr.microsoft.com/playwright:v${{ needs.version.outputs.playwright }}-noble");
      expect(wf).not.toMatch(/playwright:v\d/);
      expect(wf).not.toMatch(/playwright@\d/);
    }
  });
});
