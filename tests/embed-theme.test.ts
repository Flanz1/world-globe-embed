import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { THEME_CSS, contrastRatio, onColour, parseColour, parseTheme, parseThemeMessage, themeParams, themeVars } from "../src/shared/embed-theme.ts";
import { CRITICAL_CSS } from "../src/shared/page.ts";
import { LEGEND_CSS } from "../src/viewer/region-ui.ts";
import { defaultEmbedOptions, regionEmbedUrl } from "../src/shared/embed.ts";

describe("embed theme", () => {
  it("parses the theme param", () => {
    expect(parseTheme("dark")).toBe("dark");
    expect(parseTheme(" Light ")).toBe("light");
    expect(parseTheme("page")).toBe("auto");
    expect(parseTheme("blue")).toBeUndefined();
    expect(parseTheme(null)).toBeUndefined();
  });

  it("accepts hex and rgb() colours only", () => {
    expect(parseColour("#C9A94E")).toBe("#c9a94e");
    expect(parseColour("c9a94e")).toBe("#c9a94e");
    expect(parseColour("#abc")).toBe("#aabbcc");
    expect(parseColour("#11223344")).toBe("#112233");
    expect(parseColour("rgb(30, 30, 30)")).toBe("#1e1e1e");
    expect(parseColour("rgba(255,0,128,0.5)")).toBe("#ff0080");
    expect(parseColour("rgb(1 2 3 / 50%)")).toBe("#010203");
    for (const bad of ["red", "var(--x)", "url(x)", "#12", "rgb(1,2)", "#fff;background:url(x)", 5, null, "x".repeat(100)]) expect(parseColour(bad)).toBeUndefined();
  });

  it("reads the URL", () => {
    expect(themeParams("?theme=light&accent=%23ff0000&panel=zzz")).toEqual({ theme: "light", colours: { accent: "#ff0000" } });
    expect(themeParams("?view=flat")).toEqual({ theme: undefined, colours: {} });
  });

  it("checks page messages field by field", () => {
    expect(parseThemeMessage({ type: "wge-theme", theme: "light", panel: "rgb(255, 255, 255)", text: "#222", accent: "expression(x)" })).toEqual({
      theme: "light",
      colours: { panel: "#ffffff", text: "#222222" },
    });
    expect(parseThemeMessage({ type: "wge-theme", theme: "auto" })).toEqual({ colours: {} });
    expect(parseThemeMessage({ type: "wge-region" })).toBeNull();
    expect(parseThemeMessage("wge-theme")).toBeNull();
  });

  it("picks readable text for a custom accent", () => {
    for (const a of ["#c9a94e", "#8a6a1f", "#7c3aed", "#fde047", "#000000", "#ffffff"]) expect(contrastRatio(a, onColour(a))).toBeGreaterThanOrEqual(4.5);
    expect(themeVars({ accent: "#fde047" })).toEqual({ "--wge-accent": "#fde047", "--wge-on-accent": "#1b1812" });
  });

  it("keeps text readable on both built-in panels", () => {
    const base = (sel: string) => Object.fromEntries([...THEME_CSS.slice(THEME_CSS.indexOf(sel)).matchAll(/--wge-(bg|on|accent|on-accent):(#[0-9a-f]{6})/g)].slice(0, 4).map((m) => [m[1], m[2]]));
    for (const t of [base(":root{"), base(":root[data-wge-theme=light]")]) {
      expect(contrastRatio(t.on, t.bg)).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(t["on-accent"], t.accent)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.accent, t.bg)).toBeGreaterThanOrEqual(3);
    }
  });

  it("has no hard-coded UI colours left in the embed's panels", () => {
    expect(CRITICAL_CSS).toContain(THEME_CSS);
    const panels = (css: string, sel: string[]) => css.split("}").filter((r) => sel.some((s) => r.includes(s)));
    const card = readFileSync(new URL("../src/viewer/region-card.ts", import.meta.url), "utf8");
    const ruler = readFileSync(new URL("../src/viewer/ruler.ts", import.meta.url), "utf8");
    for (const rule of [...panels(CRITICAL_CSS, ["#ui", ".rkey", ".rlayers", ".rgroup", "#hint", ".rnote"]), ...panels(LEGEND_CSS, [".rkey"]), ...panels(card, [".wfact "]), ...panels(ruler, [".rl{", ".rl button"])])
      expect(rule).not.toMatch(/#[0-9a-f]{6}\b|rgba\(/i);
  });

  it("adds theme and accent to region embed code only when set", () => {
    const o = defaultEmbedOptions({});
    expect(regionEmbedUrl("https://x.test/", "s", { id: "r" }, o)).not.toMatch(/theme|accent/);
    expect(regionEmbedUrl("https://x.test/", "s", { id: "r" }, { ...o, theme: "light", accent: "#7C3AED" })).toMatch(/&theme=light&accent=7c3aed$/);
    expect(regionEmbedUrl("https://x.test/", "s", { id: "r" }, { ...o, theme: "auto", accent: "nope" })).not.toMatch(/theme|accent/);
  });
});
