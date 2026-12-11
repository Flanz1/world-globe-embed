// The embed's default colours come from the wiki's stylesheet (docs/wiki-theme.md): scripts/lib/wiki-theme.mjs reads
// the roles, scripts/sync-wiki-theme.mjs writes src/shared/wiki-theme.gen.ts, and embed-theme.ts builds on it.
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { contrast, declarations, parseModule, renderModule, selectorMode, themeDiff, toHexColour, wikiTheme } from "../scripts/lib/wiki-theme.mjs";
import { THEME_CSS } from "../src/shared/embed-theme.ts";
import { WIKI_THEME, WIKI_THEME_COMMIT } from "../src/shared/wiki-theme.gen.ts";

/** The wiki's stylesheet when the sync was added (Vite's ?raw would run it through Sass, so it is read as a file). */
const garmeley = fs.readFileSync("tests/fixtures/wiki-custom.scss", "utf8");
const garmeleyM3 = fs.readFileSync("tests/fixtures/wiki-custom-m3.scss", "utf8");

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

/** Default embed colours extracted from the wiki's Material 3 roles. */
const M3 = {
  light: { panel: "#fffaf3", text: "#575279", accent: "#9d4441", onAccent: "#fffaf3" },
  dark: { panel: "#191724", text: "#e0def4", accent: "#e6aaa8", onAccent: "#211f2e" },
};

/** The Sass the redesign uses, small: string variables, a one-line @function, mixins without arguments, @include. */
const SASS_ROLES = `
$sys: "--md-";
$accent-role: primary;
@function role($name) {
  @return var(#{$sys}#{$name});
}
@mixin light { --md-surface: #ffffff; --md-on-surface: #1b1b1f; --md-primary: #3f51b5; --md-surface-low: #f3f0f4; }
@mixin dark { --md-surface: #121212; --md-on-surface: #e6e1e5; --md-primary: #b9c3ff; --md-surface-low: #1d1b20; }
@mixin roots {
  :root { @include light; }
  :root[saved-theme="dark"] { @include dark; }
}
@include roots;
// At-rules are skipped, so their @includes are too, even of mixins this doesn't know.
@media (prefers-color-scheme: dark) {
  :root:not([saved-theme]) { @include dark; @include from-use; }
}
// So are rules that aren't the root.
.page { @include from-use; --background-primary: #ff0000; }
html:root,
body {
  --background-primary: #{role(surface)};
  --background-secondary: #{role('surface-low')};
  --text-normal: #{role("on-surface")};
  --interactive-accent: #{role($accent-role)};
}
`;

describe("the wiki theme", () => {
  it("keeps reading the original Rosé Pine stylesheet", () => {
    expect(wikiTheme(garmeley)).toEqual(TODAY);
  });

  it("is committed as generated, and the embed's tokens are built from it", () => {
    // The generator emits a different literal SHA on each sync. This test covers any revision.
    const commit: string = WIKI_THEME_COMMIT;
    expect(commit).toMatch(/^[0-9a-f]{40}$/);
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
    if (commit === PORTED_AT) {
      expect(WIKI_THEME).toEqual(TODAY);
      expect(THEME_CSS).toContain(":root{--wge-bg:#1f1d2e;--wge-on:#e0def4;--wge-accent:#e6aaa8;--wge-on-accent:#191724;");
      expect(THEME_CSS).toContain(":root[data-wge-theme=light]{--wge-bg:#fffaf3;--wge-on:#575279;--wge-accent:#d06c67;--wge-on-accent:#191724}");
    }
  });

  it("reads the wiki's M3 redesign: roles in named light and dark mixins, aliases through #{role(…)}", () => {
    expect(wikiTheme(garmeleyM3)).toEqual(M3);
    for (const { panel, text } of Object.values(M3)) expect(contrast(panel, text)).toBeGreaterThanOrEqual(7);
    expect(contrast("#211f2e", M3.light.accent)).toBeLessThan(4.5);
    const decls = declarations(garmeleyM3);
    // Every interpolation in the root rules is resolved; the @include dark for a system setting (in @media) is skipped.
    expect(decls.filter((d) => /#\{|\$/.test(d.value))).toEqual([]);
    expect(decls.filter((d) => d.name === "--md-sys-color-surface")).toEqual([
      { name: "--md-sys-color-surface", value: "#faf4ed", mode: "all" },
      { name: "--md-sys-color-surface", value: "#faf4ed", mode: "light" },
      { name: "--md-sys-color-surface", value: "#191724", mode: "dark" },
    ]);
    expect(decls.find((d) => d.name === "--background-primary")?.value).toBe("var(--md-sys-color-surface)");
    expect(decls.find((d) => d.name === "--nav-item-background-hover")?.value).toBe("color-mix(in srgb, var(--md-sys-color-on-surface) 8%, transparent)");
  });

  it.each(["var(--missing)", "color-mix(in srgb, white, black)", "#{unknown(x)}", "#f5eee9"])(
    "keeps the page surface when the optional panel is unreadable or below 7:1 (%s)",
    (value) => {
      expect(wikiTheme(garmeleyM3.replace("#fffaf3", value)).light.panel).toBe("#faf4ed");
    },
  );

  it("keeps the page surface when the alternate panel has insufficient accent contrast", () => {
    const source = garmeleyM3.replace("#9d4441", "#eeeeee");
    expect(wikiTheme(source).light.panel).toBe("#faf4ed");
  });

  it("reads the Sass the redesign uses, and only that", () => {
    expect(wikiTheme(SASS_ROLES)).toEqual({
      // The darkest background (#1d1b20) reaches only 2.48:1 on the light accent: light mode takes its panel.
      light: { panel: "#ffffff", text: "#1b1b1f", accent: "#3f51b5", onAccent: "#ffffff" },
      dark: { panel: "#121212", text: "#e6e1e5", accent: "#b9c3ff", onAccent: "#1d1b20" },
    });
    // `-` and `_` are the same in Sass names; a nested rule in a mixin nests where it is included.
    expect(declarations("$a_b: '--x'; @mixin m_1 { --y: var(#{$a-b}); &[saved-theme=dark] { --y: #000; } } :root { @include m-1; }")).toEqual([
      { name: "--y", value: "var(--x)", mode: "all" },
      { name: "--y", value: "#000", mode: "dark" },
    ]);
  });

  it("fails on Sass it doesn't read instead of guessing", () => {
    const roles = "--text-normal: #000; --interactive-accent: #00f;";
    // An @include in a root rule (or at the top level) that could set colours this can't see.
    expect(() => wikiTheme(`:root { @include from-use; ${roles} }`)).toThrow(/@include from-use in :root: no @mixin from-use is defined above it/);
    expect(() => wikiTheme(`:root { @include later; } @mixin later { --background-primary: #fff; }`)).toThrow(/no @mixin later is defined above it/);
    expect(() => wikiTheme(`@include from-use;`)).toThrow(/in the top level: no @mixin from-use/);
    expect(() => wikiTheme(`@mixin m($c) { --background-primary: $c; } :root { @include m(#fff); }`)).toThrow(/mixins with arguments aren't read/);
    expect(() => wikiTheme(`@mixin m { --background-primary: #fff; } :root { @include m(1); }`)).toThrow(/mixins with arguments aren't read/);
    expect(() => wikiTheme(`@mixin m { --background-primary: #fff; } :root { @include m { --x: #000; } }`)).toThrow(/content block isn't read/);
    expect(() => wikiTheme(`@mixin a { @include b; } @mixin b { @include a; } :root { @include a; }`)).toThrow(/a → b → a is a cycle/);
    // Interpolations it can't resolve are left as written, and a role that uses one says so.
    const sass = (s: string) => `$p: "--c-"; ${s} :root { --c-x: #fff; ${roles} }`;
    for (const [defs, value] of [
      ["", "#{nope(x)}"],
      ["", "#{$undefined}"],
      ["$c: lighten(#fff, 5%);", "#{$c}"],
      ["@function r($n) { @return $p + $n; }", "#{r(x)}"],
      ["@function r($n) { @if $n { @return var(--c-x); } @return var(--c-y); }", "#{r(x)}"],
      ["@function r($n, $m: 1) { @return var(#{$p}#{$n}); }", "#{r(x)}"],
      ["@function r($n) { @return var(#{$p}#{$n}); }", "#{r(x, y)}"],
      ["@function r($n) { @return r($n); }", "#{r(x)}"],
      ["", "#{constructor(x)}"],
      ["", "#{$__proto__}"],
    ])
      expect(() => wikiTheme(sass(`${defs} :root { --background-primary: ${value}; }`)), value).toThrow(/Sass variables aren't resolved/);
    // The same function, readable, resolves.
    expect(wikiTheme(sass(`@function r($n) { @return var(#{$p}#{$n}); } :root { --background-primary: #{r(x)}; }`)).light.panel).toBe("#ffffff");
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
