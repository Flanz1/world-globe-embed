import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PRESETS, parsePrefs, roleProperty, themeVars } from "../src/shared/theme-prefs.ts";
import { DEFAULT_SEED, ROLES, contrast, hctFromHex, hexFromHct, schemeFromSeed, type Role } from "../src/shared/hct.ts";

/** The theme block: src/admin/css/tokens.css. */
const css = readFileSync(new URL("../src/admin/css/tokens.css", import.meta.url), "utf8");
/** Every other admin stylesheet: the entry file, the area files beside tokens.css, and the ones a module imports. */
const ADMIN = new URL("../src/admin/", import.meta.url);
const sheets = [
  "admin.css",
  ...readdirSync(new URL("css/", ADMIN)).filter((f) => f.endsWith(".css") && f !== "tokens.css").map((f) => `css/${f}`),
  ...readdirSync(ADMIN).filter((f) => f.endsWith(".css") && f !== "admin.css"),
].map((f) => ({ f, text: readFileSync(new URL(f, ADMIN), "utf8") }));
/** The role values tokens.css declares between two theme markers. */
const declared = (from: string, to: string): Record<string, string> => {
  const block = css.slice(css.indexOf(from), css.indexOf(to));
  return Object.fromEntries([...block.matchAll(/--((?:md-sys-color|app)-[a-z-]+):\s*(#[0-9a-f]{6});/g)].map((m) => [m[1].replace(/^md-sys-color-/, ""), m[2]]));
};

/** Pairs of text (or icon) on a background that must reach WCAG AA, 4.5:1. */
const PAIRS: [Role, Role][] = [
  ["on-primary", "primary"],
  ["on-primary-container", "primary-container"],
  ["on-secondary", "secondary"],
  ["on-secondary-container", "secondary-container"],
  ["on-error", "error"],
  ["on-error-container", "error-container"],
  ["app-on-warn", "app-warn"],
  ["app-on-warn-container", "app-warn-container"],
  ["inverse-on-surface", "inverse-surface"],
];
const SURFACES: Role[] = ["surface", "surface-container-lowest", "surface-container-low", "surface-container", "surface-container-high", "surface-container-highest"];
const ON_SURFACES: Role[] = ["on-surface", "on-surface-variant", "primary", "error", "app-warn", "app-ok"];

describe("HCT", () => {
  it("round-trips colours through hue, chroma and tone", () => {
    for (const hex of ["#8a6a1f", "#036879", "#3f692b", "#b3261e", "#6750a4", "#ffffff", "#000000", "#808080"]) {
      const { hue, chroma, tone } = hctFromHex(hex);
      const back = hctFromHex(hexFromHct(hue, chroma, tone));
      expect(back.tone).toBeCloseTo(tone, 0);
      if (chroma > 5) expect(Math.abs(back.hue - hue)).toBeLessThan(2);
    }
  });
  it("keeps tone exact when the chroma has to be cut to fit sRGB", () => {
    const strong = hctFromHex(hexFromHct(85, 120, 90));
    expect(strong.tone).toBeCloseTo(90, 0);
    expect(strong.chroma).toBeLessThan(120);
  });
});

describe("Material You scheme", () => {
  for (const seed of [DEFAULT_SEED, "#036879", "#3f692b", "#a03a5c", "#5b4b9a", "#777777"])
    for (const dark of [false, true])
      it(`${seed} ${dark ? "dark" : "light"}: on-colours pass AA on their containers and surfaces`, () => {
        const s = schemeFromSeed(seed, dark);
        for (const r of ROLES) expect(s[r]).toMatch(/^#[0-9a-f]{6}$/);
        for (const [fg, bg] of PAIRS) expect(contrast(s[fg], s[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
        for (const bg of SURFACES) for (const fg of ON_SURFACES) expect(contrast(s[fg], s[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
        // Outlines of controls (text fields, outlined buttons) reach 3:1 on the surfaces they sit on.
        for (const bg of SURFACES.slice(0, 5)) expect(contrast(s.outline, s[bg]), `outline on ${bg}`).toBeGreaterThanOrEqual(3);
      });

  it("tokens.css declares the default (Rosé Pine) scheme, light and dark", () => {
    expect(declared("/* theme:light */", "/* theme:dark */")).toEqual(schemeFromSeed(DEFAULT_SEED, false));
    const dark = schemeFromSeed(DEFAULT_SEED, true);
    const darkBlock = css.slice(css.indexOf("/* theme:dark */"), css.indexOf("/* theme:end */"));
    // Dark is written twice: for prefers-color-scheme, and for the [data-theme=dark] override.
    const halves = darkBlock.split(':root[data-theme="dark"]');
    expect(halves).toHaveLength(2);
    for (const half of halves) {
      const got = Object.fromEntries([...half.matchAll(/--((?:md-sys-color|app)-[a-z-]+):\s*(#[0-9a-f]{6});/g)].map((m) => [m[1].replace(/^md-sys-color-/, ""), m[2]]));
      expect(got).toEqual(dark);
    }
  });

  it("uses no hard-coded UI colours outside the theme block", () => {
    expect(sheets.map((s) => s.f)).toEqual(expect.arrayContaining(["admin.css", "css/base.css", "css/shell.css", "css/maps.css", "css/editor.css", "css/base-maps.css"]));
    // Only tokens.css declares roles; the others use them.
    for (const { f, text } of sheets) expect(text, f).not.toMatch(/theme:(light|dark|end)|--md-sys-color-[a-z-]+:/);
    // Hex colours left after the roles are data/map colours, each commented as such, the map background token, or the
    // editor hint's fixed colours (a dark panel in both themes: its text #e8dcc8 and a reason's amber marker #ffb775).
    const rules = [css.slice(css.indexOf("/* theme:end */")), ...sheets.map((s) => s.text)].join("\n");
    const hexes = [...rules.matchAll(/#[0-9a-f]{3,8}\b/gi)].map((m) => m[0].toLowerCase());
    expect(hexes.filter((h) => !["#14120f", "#e8590c", "#e8dcc8", "#ffb775", "#ece2d0", "#fff", "#000"].includes(h))).toEqual([]);
  });
});

describe("account theme", () => {
  it("makes AA-contrast schemes for every preset and for odd custom colours, light and dark", () => {
    for (const seed of [...PRESETS.map((p) => p.seed), "#000000", "#ffffff", "#808080", "#ff0000", "#00ff00", "#0000ff", "#ffff00"]) {
      for (const dark of [false, true]) {
        const s = schemeFromSeed(seed, dark);
        for (const [fg, bg] of PAIRS) expect(contrast(s[fg], s[bg]), `${seed} ${dark ? "dark" : "light"} ${fg}/${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
  it("accepts only #rrggbb seeds and the three modes", () => {
    expect(parsePrefs({ seed: "#8a6a1f", mode: "dark" })).toEqual({ seed: "#8a6a1f", mode: "dark" });
    for (const bad of [null, {}, { seed: "#8A6A1F", mode: "dark" }, { seed: "red", mode: "dark" }, { seed: "#8a6a1f", mode: "auto" }, { seed: "#8a6a1f" }]) expect(parsePrefs(bad)).toBeNull();
  });
  it("names every role as tokens.css declares it, and the default's values are the stylesheet's", () => {
    const vars = themeVars(DEFAULT_SEED, false);
    expect(Object.keys(vars)).toHaveLength(ROLES.length);
    for (const [name, value] of Object.entries(vars)) {
      expect(name).toMatch(/^--[a-z-]+$/);
      expect(value).toMatch(/^#[0-9a-f]{6}$/);
      expect(css).toContain(`${name}: ${value};`);
    }
    expect(roleProperty("primary")).toBe("--md-sys-color-primary");
    expect(roleProperty("app-warn")).toBe("--app-warn");
  });
});

describe("the architecture overview page (docs/architecture/overview/overview.css)", () => {
  it("declares the same role block as tokens.css, byte for byte", () => {
    const page = readFileSync(new URL("../docs/architecture/overview/overview.css", import.meta.url), "utf8");
    const block = (text: string) => text.slice(text.indexOf("/* theme:light */"), text.indexOf("/* theme:end */"));
    expect(block(css).length).toBeGreaterThan(500);
    expect(block(page)).toBe(block(css));
  });
});
