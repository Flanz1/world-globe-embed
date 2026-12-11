/**
 * The embed's text must read at WCAG AA (4.5:1) on what it is really drawn on: the colours THEME_CSS mixes from the four
 * --wge-* base tokens, worked out the way the browser's color-mix() does (sRGB), and the translucent panels composited
 * over what can show through them (the host page, the wiki's dark map frame, black or white map). Checked for each way
 * the base tokens arrive: the bundled defaults (wiki-theme.gen.ts, no host message), the wiki's page colours, and the
 * wiki's own `wge-theme` message (its surface-container-low, on-surface and primary), light and dark.
 *
 * The design review of 11 December 2026 found the muted labels (72% text into panel) at about 3:1 in light embeds; this
 * is its regression test, with the region card's and route card's labels, the date scrubber's ends and the pin and route
 * lists' counts. The same mixes are in fantasy-timeline's src/css/tokens.css (its tests/embed-contrast.test.ts).
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { THEME_CSS, contrastRatio, onColour } from "../src/shared/embed-theme.ts";
import { WIKI_THEME } from "../src/shared/wiki-theme.gen.ts";
import { EMBED_FRAME_STYLE, defaultEmbedOptions, regionEmbedCode } from "../src/shared/embed.ts";

type Rgba = [number, number, number, number];

const src = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

/** The custom properties of THEME_CSS's first rule (`:root{…}`: the dark defaults and every mixed token). */
function rootVars(): Map<string, string> {
  const body = THEME_CSS.slice(THEME_CSS.indexOf(":root{") + 6, THEME_CSS.indexOf("}"));
  const out = new Map<string, string>();
  for (const d of body.matchAll(/(--[\w-]+):([^;]+)/g)) out.set(d[1], d[2].trim());
  return out;
}

/** Splits at top-level commas. */
function args(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const c of s) {
    if (c === "(") depth++;
    if (c === ")") depth--;
    if (c === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

const hexToRgba = (h: string): Rgba => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16), 1];
const toHex = (c: Rgba): string => `#${c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
/** A colour over an opaque backdrop. */
const over = (c: Rgba, back: string): string => {
  const b = hexToRgba(back);
  return toHex([0, 1, 2].map((i) => c[i] * c[3] + b[i] * (1 - c[3])).concat(1) as Rgba);
};

/** Resolves #rrggbb, var(), `transparent` and color-mix(in srgb, …) (premultiplied, as CSS Color 5 defines it). */
function resolve(value: string, vars: Map<string, string>, seen: string[] = []): Rgba {
  const v = value.trim();
  if (/^#[0-9a-f]{6}$/i.test(v)) return hexToRgba(v.toLowerCase());
  if (v === "transparent") return [0, 0, 0, 0];
  const ref = /^var\((--[\w-]+)\)$/.exec(v);
  if (ref) {
    if (seen.includes(ref[1])) throw new Error(`cycle: ${[...seen, ref[1]].join(" → ")}`);
    const next = vars.get(ref[1]);
    if (next === undefined) throw new Error(`${ref[1]} is not defined`);
    return resolve(next, vars, [...seen, ref[1]]);
  }
  const mix = /^color-mix\((.*)\)$/.exec(v);
  if (mix) {
    const [space, a, b] = args(mix[1]);
    expect(space).toBe("in srgb");
    const part = (s: string) => {
      const m = /^(.*?)\s+(\d+(?:\.\d+)?)%$/.exec(s);
      return m ? { c: resolve(m[1], vars, seen), p: +m[2] / 100 } : { c: resolve(s, vars, seen), p: undefined };
    };
    const x = part(a);
    const y = part(b);
    const p = x.p ?? (y.p === undefined ? 0.5 : 1 - y.p);
    const alpha = x.c[3] * p + y.c[3] * (1 - p);
    const ch = [0, 1, 2].map((i) => (alpha === 0 ? 0 : (x.c[i] * x.c[3] * p + y.c[i] * y.c[3] * (1 - p)) / alpha));
    return [ch[0], ch[1], ch[2], alpha];
  }
  throw new Error(`cannot resolve "${v}"`);
}

interface Base {
  bg: string;
  on: string;
  accent: string;
  onAccent: string;
}
const fromHost = (bg: string, on: string, accent: string): Base => ({ bg, on, accent, onAccent: onColour(accent) });
const fromGen = (c: { panel: string; text: string; accent: string; onAccent: string }): Base => ({ bg: c.panel, on: c.text, accent: c.accent, onAccent: c.onAccent });

const PALETTES: [string, Base][] = [
  ["the bundled light defaults (no host message)", fromGen(WIKI_THEME.light)],
  ["the bundled dark defaults (no host message)", fromGen(WIKI_THEME.dark)],
  // The wiki's light and dark page surface, on-surface and primary: what the bundled fallback resolves to.
  ["the wiki's light page colours", fromHost("#faf4ed", "#575279", "#9d4441")],
  ["the wiki's dark page colours", fromHost("#191724", "#e0def4", "#e6aaa8")],
  // What the wiki posts to an embed that asks (panel = surface-container-low).
  ["the wiki's light wge-theme message", fromHost("#f5eee9", "#575279", "#9d4441")],
  ["the wiki's dark wge-theme message", fromHost("#211f2e", "#e0def4", "#e6aaa8")],
];

/** What shows through a translucent panel besides the host page: the wiki's dark map frame, a black or a white map. */
const BACKDROPS = ["#14120f", "#000000", "#ffffff"];

/** The `background:color-mix(in srgb,var(--wge-on) N%,transparent)` of a pill rule (`.wpl-pill{` / `.wrl-pill{`). */
function pillFill(file: string, rule: string): string {
  const text = src(file);
  const body = text.slice(text.indexOf(`${rule}{`) + rule.length + 1);
  const m = /background:(color-mix\(in srgb,var\(--wge-on\) \d+%,transparent\))/.exec(body.slice(0, body.indexOf("}")));
  expect(m, `${file} ${rule} background`).not.toBeNull();
  return m![1];
}

describe.each(PALETTES)("embedded, with %s", (_name, base) => {
  const vars = rootVars();
  vars.set("--wge-bg", base.bg);
  vars.set("--wge-on", base.on);
  vars.set("--wge-accent", base.accent);
  vars.set("--wge-on-accent", base.onAccent);
  const colour = (name: string) => resolve(`var(${name})`, vars);

  it("secondary text (cards' labels, the scrubber's ends) is the full text colour", () => {
    const muted = colour("--wge-muted");
    expect(muted[3]).toBe(1);
    expect(toHex(muted)).toBe(base.on);
  });

  it("keeps text and labels at 4.5:1 on every panel, over the host page, the dark map frame, black and white", () => {
    for (const panel of ["--wge-panel", "--wge-solid", "--wge-chip"]) {
      const c = colour(panel);
      for (const back of [base.bg, ...BACKDROPS]) {
        const bg = over(c, back);
        expect(contrastRatio(toHex(colour("--wge-off")), bg), `switch outline on ${panel} over ${back}`).toBeGreaterThanOrEqual(3);
        expect(contrastRatio(toHex(colour("--wge-on")), bg), `text on ${panel} over ${back}`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(toHex(colour("--wge-muted")), bg), `muted on ${panel} over ${back}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("keeps the pin and route lists' names and counts at 4.5:1 on a shown entry's tinted pill", () => {
    for (const [file, rule] of [["src/viewer/pins.ts", ".wpl-pill"], ["src/viewer/routes.ts", ".wrl-pill"]] as const) {
      const fill = resolve(pillFill(file, rule), vars);
      for (const back of [base.bg, ...BACKDROPS]) {
        const panel = over(colour("--wge-panel"), back);
        const pill = over(fill, panel);
        expect(contrastRatio(base.on, pill), `${rule} over ${back}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("keeps the accent's own text readable (pin card links, pressed switches)", () => {
    expect(contrastRatio(base.onAccent, base.accent)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("where the embed's small labels get their colour", () => {
  /** A rule's declarations, from the first `selector{` in a file. */
  const rule = (file: string, selector: string) => {
    const text = src(file);
    const at = text.indexOf(`${selector}{`);
    expect(at, `${file}: ${selector}`).toBeGreaterThanOrEqual(0);
    return text.slice(at + selector.length + 1, text.indexOf("}", at));
  };

  it("uses --wge-muted, never a fading opacity, for labels, kinds and counts", () => {
    const labels: [string, string][] = [
      ["src/viewer/region-card.ts", ".wfact .sub,.wfact .muted"],
      ["src/viewer/region-card.ts", ".wfact dt"],
      ["src/viewer/region-card.ts", ".wfact li small"],
      ["src/viewer/routes.ts", ".wrt-card .kind"],
      ["src/viewer/routes.ts", ".wrt-card dt"],
      ["src/viewer/timeline.ts", ".wtl-ends"],
      ["src/viewer/pins.ts", ".wpin-card .kind"],
    ];
    for (const [file, sel] of labels) {
      const decls = rule(file, sel);
      expect(decls, `${file} ${sel}`).toContain("color:var(--wge-muted)");
      expect(decls, `${file} ${sel}`).not.toMatch(/opacity/);
    }
    for (const [file, sel] of [
      ["src/viewer/pins.ts", ".wpl-pill .n"],
      ["src/viewer/routes.ts", ".wrl-pill .n"],
      ["src/viewer/pins.ts", ".wpl-chip[aria-pressed=false] .wpl-pill span:not(.n)"],
      ["src/viewer/routes.ts", ".wrl-chip[aria-pressed=false] .wrl-pill span:not(.n)"],
    ] as const)
      expect(rule(file, sel), `${file} ${sel}`).not.toMatch(/opacity/);
  });

  it("stills the pin name tooltip's fade when the reader asks for less motion", () => {
    expect(src("src/viewer/pins.ts")).toContain("@media (prefers-reduced-motion:reduce){.wpin::after{transition:none}}");
  });
});

describe("embed code handed out to paste", () => {
  it("matches the wiki's embed defaults: no border, 12 px radius, the dark map background", () => {
    expect(EMBED_FRAME_STYLE).toBe("border:0;border-radius:12px;background:#14120f");
    const code = regionEmbedCode("https://maps.example.org/", "inara", "Inara", { id: "vael", name: "Vael" }, defaultEmbedOptions({}));
    expect(code).toContain(`style="${EMBED_FRAME_STYLE}"`);
  });

  it("is built from that one style everywhere the site generates it", () => {
    // Test pages under scripts/e2e/ and scripts/measure.mjs are hosts of their own, not code a reader copies.
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(new URL(`../${dir}`, import.meta.url))) {
        const path = `${dir}/${name}`;
        if (statSync(new URL(`../${path}`, import.meta.url)).isDirectory()) walk(path);
        else if (/\.(ts|mjs)$/.test(name)) files.push(path);
      }
    };
    walk("src");
    walk("scripts/lib");
    const generators = files.filter((f) => /<iframe src=/.test(src(f)) && /width="100%"/.test(src(f)));
    expect(generators.sort()).toEqual(["scripts/lib/landing.ts", "src/admin/base-maps.ts", "src/admin/editor/route-embed.ts", "src/shared/embed.ts"]);
    for (const f of generators) {
      expect(src(f), f).toContain("EMBED_FRAME_STYLE");
      expect(src(f), f).not.toMatch(/border-radius:8px;background:transparent/);
    }
  });
});
