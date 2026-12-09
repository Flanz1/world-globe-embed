// The embed's default colours come from the wiki's stylesheet (docs/wiki-theme.md): scripts/lib/wiki-theme.mjs reads
// the roles, scripts/sync-wiki-theme.mjs writes src/shared/wiki-theme.gen.ts, and embed-theme.ts builds on it.
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { contrast, declarations, parseModule, renderModule, selectorMode, themeDiff, toHexColour, wikiTheme } from "../scripts/lib/wiki-theme.mjs";
import { THEME_CSS } from "../src/shared/embed-theme.ts";
import { WIKI_THEME, WIKI_THEME_COMMIT } from "../src/shared/wiki-theme.gen.ts";

/** The wiki's stylesheet when the sync was added (Vite's ?raw would run it through Sass, so it is read as a file). */
const garmeley = fs.readFileSync("tests/fixtures/wiki-custom.scss", "utf8");

/** The wiki's commit (LoopSimon/Garmeley) that src/shared/wiki-theme.gen.ts was first generated from, the fixture's. */
const PORTED_AT = "6a0ea24f0abb3412bfca64985f252ec22c41a9f3";

/** The wiki's colours when the sync was added: the Rosé Pine defaults the embed had by hand before. */
const TODAY = {
  light: { panel: "#fffaf3", text: "#575279", accent: "#d06c67", onAccent: "#191724" },
  dark: { panel: "#1f1d2e", text: "#e0def4", accent: "#e6aaa8", onAccent: "#191724" },
};

/** A redesign: other palette names, other nesting and colour notations, the same role variables. */
const RESTRUCTURED = `
@use "./variables.scss" as *;
// A new palette, nothing named like Rosé Pine.
html {
  --sand-50: rgb(250 247 240);
  --ink-900: #1b2a3a;
  --ember: hsl(18deg 80% 45%);
  --night: #0e1116;
  --mist: rgba(230, 236, 242, 1);
  --glow: hsl(28, 90%, 70%);
  --background-primary: var(--surface, var(--sand-50));
  --text-normal: var(--ink-900);
  --interactive-accent: var(--ember);
  --background-secondary: var(--night);
  &[saved-theme="dark"] {
    --surface: #161b22;
    --text-normal: var(--mist);
    --interactive-accent: var(--glow);
  }
}
@media (prefers-color-scheme: dark) {
  :root { --background-primary: #ff0000; }
}
.page { --background-primary: #00ff00; }
`;

describe("the wiki theme", () => {
  it("reads today's wiki stylesheet as the colours the embed already had", () => {
    expect(wikiTheme(garmeley)).toEqual(TODAY);
  });

  it("is committed as generated, and the embed's tokens are built from it", () => {
    expect(WIKI_THEME_COMMIT).toMatch(/^[0-9a-f]{40}$/);
    // Whatever the wiki's colours are: four #rrggbb per mode, and the text on the accent picked by the rule in
    // scripts/lib/wiki-theme.mjs (it reads at 4.5:1, or reads better than the mode's panel and text would).
    for (const mode of ["light", "dark"] as const) {
      const c = WIKI_THEME[mode];
      expect(Object.keys(c).sort(), mode).toEqual(["accent", "onAccent", "panel", "text"]);
      for (const v of Object.values(c)) expect(v, mode).toMatch(/^#[0-9a-f]{6}$/);
      const on = contrast(c.onAccent, c.accent);
      expect(on >= 4.5 || on >= Math.max(contrast(c.panel, c.accent), contrast(c.text, c.accent)), `${mode} onAccent ${c.onAccent} on ${c.accent}`).toBe(true);
    }
    const d = WIKI_THEME.dark;
    const l = WIKI_THEME.light;
    expect(THEME_CSS).toContain(`:root{--wge-bg:${d.panel};--wge-on:${d.text};--wge-accent:${d.accent};--wge-on-accent:${d.onAccent};`);
    expect(THEME_CSS).toContain(`:root[data-wge-theme=light]{--wge-bg:${l.panel};--wge-on:${l.text};--wge-accent:${l.accent};--wge-on-accent:${l.onAccent}}`);
    // Generated from the wiki as it was when the sync was added, it holds the colours the embed had by hand before (and
    // the CSS it inlined), so that change moved no colour. Once the bot's pull request takes a newer wiki commit, the
    // colours may change, and the checks above are the ones that stay.
    if (WIKI_THEME_COMMIT === PORTED_AT) {
      expect(WIKI_THEME).toEqual(TODAY);
      expect(THEME_CSS).toContain(":root{--wge-bg:#1f1d2e;--wge-on:#e0def4;--wge-accent:#e6aaa8;--wge-on-accent:#191724;");
      expect(THEME_CSS).toContain(":root[data-wge-theme=light]{--wge-bg:#fffaf3;--wge-on:#575279;--wge-accent:#d06c67;--wge-on-accent:#191724}");
    }
  });

  it("follows the roles through a restructured palette", () => {
    expect(wikiTheme(RESTRUCTURED)).toEqual({
      // The darkest background reaches only 4.28:1 on the light accent, so light mode takes its panel (4.12:1, more
      // than the text's 3.3:1).
      light: { panel: "#faf7f0", text: "#1b2a3a", accent: "#cf4e17", onAccent: "#faf7f0" },
      dark: { panel: "#161b22", text: "#e6ecf2", accent: "#f7ae6e", onAccent: "#0e1116" },
    });
    expect(contrast("#0e1116", "#cf4e17")).toBeLessThan(4.5);
  });

  it("falls back to Quartz's own variables, and picks the text on the accent by contrast", () => {
    const quartz = `:root { --light: #ffffff; --dark: #2b2b2b; --secondary: #284b63; }
      :root[saved-theme="dark"] { --light: #161618; --dark: #ebebec; --secondary: #7b97aa; }`;
    // No dark --background-secondary: the darkest background is dark mode's panel (#161618), which reads on both accents
    // only in dark mode; in light mode the panel (white) contrasts more with #284b63 than the text does.
    expect(wikiTheme(quartz)).toEqual({
      light: { panel: "#ffffff", text: "#2b2b2b", accent: "#284b63", onAccent: "#ffffff" },
      dark: { panel: "#161618", text: "#ebebec", accent: "#7b97aa", onAccent: "#161618" },
    });
    expect(contrast("#161618", "#284b63")).toBeLessThan(4.5);
  });

  it("says what is missing instead of guessing", () => {
    expect(() => wikiTheme("")).toThrow(/no custom properties/);
    expect(() => wikiTheme(":root { --background-primary: #fff; --text-normal: #000; }")).toThrow(/accent: none of --interactive-accent, --secondary/);
    expect(() => wikiTheme(":root { --background-primary: var(--gone); }")).toThrow(/--background-primary → --gone is not defined/);
    expect(() => wikiTheme(":root { --a: var(--b); --b: var(--a); --background-primary: var(--a); }")).toThrow(/cycle/);
    expect(() => wikiTheme(":root { --background-primary: color-mix(in srgb, red, blue); }")).toThrow(/not an opaque hex, rgb\(\) or hsl\(\) colour/);
    expect(() => wikiTheme(":root { --background-primary: $bg; }")).toThrow(/Sass variables aren't resolved/);
    expect(() => wikiTheme(":root { --background-primary: white; }")).toThrow(/named colours aren't read/);
  });

  it("reads hex, rgb() and hsl() colours, opaque only", () => {
    expect(toHexColour("#ABC")).toBe("#aabbcc");
    expect(toHexColour("#aabbccff")).toBe("#aabbcc");
    expect(toHexColour("rgb(255, 0, 128)")).toBe("#ff0080");
    expect(toHexColour("rgb(100% 0% 50%)")).toBe("#ff0080");
    expect(toHexColour("hsl(3, 53%, 61%)")).toBe("#d06c67");
    expect(toHexColour("hsl(2 55% 78% / 1)")).toBe("#e6aaa8");
    expect(toHexColour("rgba(68, 66, 86, 0.5)")).toBeNull();
    expect(toHexColour("#aabbcc80")).toBeNull();
    expect(toHexColour("var(--x)")).toBeNull();
  });

  it("only takes the page root's rules, per mode", () => {
    expect(selectorMode(":root")).toBe("all");
    expect(selectorMode('html[saved-theme="dark"] body')).toBe("dark");
    expect(selectorMode("body.theme-light")).toBe("light");
    expect(selectorMode('[saved-theme="light"] .page')).toBeNull();
    expect(selectorMode('html[saved-theme="dark"] body.theme-light')).toBeNull();
    expect(declarations(".page { --x: #fff; } @media (x) { :root { --y: #fff; } }")).toEqual([]);
  });

  it("writes a module it can read back, and lists what changed", () => {
    const text = renderModule(TODAY, { repo: "o/r", path: "p.scss", commit: "a".repeat(40) });
    expect(parseModule(text)).toEqual(TODAY);
    expect(parseModule(fs.readFileSync("src/shared/wiki-theme.gen.ts", "utf8"))).toEqual(WIKI_THEME);
    expect(themeDiff(TODAY, TODAY)).toEqual([]);
    expect(themeDiff(TODAY, { ...TODAY, dark: { ...TODAY.dark, accent: "#123456" } })).toEqual(["| dark | accent | `#e6aaa8` | `#123456` |"]);
  });
});
