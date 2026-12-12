/**
 * The embed's own UI colours (corner buttons, legend, pin and region cards, ruler). Map, region and pin colours are
 * data and never change with the theme.
 *
 * Every UI colour comes from four base tokens on <html>: --wge-bg (panel colour), --wge-on (text and icons),
 * --wge-accent and --wge-on-accent. The rest (translucent panels, muted text, hover, lines) are mixed from them, so
 * changing a base token restyles everything.
 *
 * Where the theme comes from, strongest first:
 *   1. ?theme=dark|light pins the mode; ?accent=, ?panel=, ?text= pin those colours (hex, `#` written as %23).
 *   2. A `{ type: "wge-theme", ... }` message from the page around the iframe (see docs/wiki-theme.md), so the
 *      embed matches a host page's theme exactly and follows it when the reader switches.
 *   3. Otherwise the reader's light/dark setting (prefers-color-scheme), with the wiki's own colours: the DARK and
 *      LIGHT defaults below come from the wiki's stylesheet through wiki-theme.gen.ts.
 *
 * No DOM here: boot.ts applies what these functions return.
 *
 * Hand-kept copy, shared with fantasy-timeline (https://github.com/Flanz1/fantasy-timeline/blob/master/src/shared/embed-theme.ts).
 * The two copies are kept in step by hand: change both in paired PRs. scripts/check-copies.mjs compares them (comments
 * left out); last compared at 9c9eafa (fantasy-timeline).
 * Known difference: this copy adds the DARK and LIGHT defaults (built from wiki-theme.gen.ts, which it imports) and THEME_CSS (the base-token CSS that page.ts inlines). See docs/architecture/02-embed-contract.md, "Hand-kept copies".
 */

import { WIKI_THEME } from "./wiki-theme.gen.ts";

export type EmbedTheme = "auto" | "dark" | "light";

/** Base tokens a page or the URL may set. */
export interface ThemeColours {
  /** Panel colour (#rrggbb). */
  panel?: string;
  /** Text and icon colour. */
  text?: string;
  accent?: string;
}

/** "dark", "light" or "auto" ("page" and "system" are accepted for "auto"); undefined for anything else. */
export function parseTheme(v: string | null | undefined): EmbedTheme | undefined {
  const s = v?.trim().toLowerCase();
  if (s === "dark" || s === "light") return s;
  if (s === "auto" || s === "page" || s === "system") return "auto";
  return undefined;
}

const byte = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0");

/**
 * A colour from a URL or a message as #rrggbb, or undefined. Accepts #rgb, #rrggbb (alpha is dropped) and the
 * rgb()/rgba() strings getComputedStyle returns. Anything else (names, var(), url()) is rejected, so the value is
 * always safe to put in a style.
 */
export function parseColour(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length > 64) return undefined;
  const s = v.trim().toLowerCase();
  const hex = /^#?([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
  if (hex) {
    const h = hex[1];
    return h.length <= 4 ? `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}` : `#${h.slice(0, 6)}`;
  }
  const num = String.raw`(\d+(?:\.\d*)?|\.\d+)`;
  const rgb = new RegExp(String.raw`^rgba?\(\s*${num}[\s,]+${num}[\s,]+${num}\s*(?:[,/]\s*${num}%?\s*)?\)$`).exec(s);
  if (rgb) return `#${byte(+rgb[1])}${byte(+rgb[2])}${byte(+rgb[3])}`;
  return undefined;
}

/** Relative luminance (WCAG) of a #rrggbb colour. */
export function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

/** WCAG contrast ratio of two #rrggbb colours. */
export const contrastRatio = (a: string, b: string): number => {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
};

/** Near-black or white, whichever reads better on `bg`. */
export const onColour = (bg: string): string => (contrastRatio(bg, "#1b1812") >= contrastRatio(bg, "#ffffff") ? "#1b1812" : "#ffffff");

/** Inline custom properties for the given colours (only the ones that are set). */
export function themeVars(c: ThemeColours): Record<string, string> {
  const out: Record<string, string> = {};
  if (c.panel) out["--wge-bg"] = c.panel;
  if (c.text) out["--wge-on"] = c.text;
  if (c.accent) {
    out["--wge-accent"] = c.accent;
    out["--wge-on-accent"] = onColour(c.accent);
  }
  return out;
}

/** Reads ?theme=, ?accent=, ?panel=, ?text=. */
export function themeParams(search: string): { theme?: EmbedTheme; colours: ThemeColours } {
  const q = new URLSearchParams(search);
  const colours: ThemeColours = {};
  for (const k of ["panel", "text", "accent"] as const) {
    const v = parseColour(q.get(k));
    if (v) colours[k] = v;
  }
  return { theme: parseTheme(q.get("theme")), colours };
}

/** A `wge-theme` message from the page around the embed, checked field by field (it comes from any origin). */
export function parseThemeMessage(d: unknown): { theme?: "dark" | "light"; colours: ThemeColours } | null {
  if (!d || typeof d !== "object" || (d as { type?: unknown }).type !== "wge-theme") return null;
  const m = d as Record<string, unknown>;
  const t = parseTheme(typeof m.theme === "string" ? m.theme : undefined);
  const colours: ThemeColours = {};
  for (const k of ["panel", "text", "accent"] as const) {
    const v = parseColour(m[k]);
    if (v) colours[k] = v;
  }
  return { ...(t === "dark" || t === "light" ? { theme: t } : {}), colours };
}

/* Defaults: the wiki's own colours (its quartz/styles/custom.scss: panel --background-primary, text --text-normal,
   accent --interactive-accent; on-accent the darkest background), generated into wiki-theme.gen.ts by
   scripts/sync-wiki-theme.mjs, which a daily workflow runs so the embeds follow a redesign of the wiki. */
const tokens = (c: { panel: string; text: string; accent: string; onAccent: string }): string =>
  `--wge-bg:${c.panel};--wge-on:${c.text};--wge-accent:${c.accent};--wge-on-accent:${c.onAccent}`;
const DARK = tokens(WIKI_THEME.dark);
const LIGHT = tokens(WIKI_THEME.light);

/**
 * Base tokens for each mode and the colours mixed from them. html[data-wge-theme] is "dark", "light" or "auto";
 * inline --wge-* properties on <html> (from the URL or the page) win over all of these.
 *
 * Text stays at WCAG AA (4.5:1) on what it is really drawn on (tests/embed-contrast.test.ts): secondary text
 * (--wge-muted) is the full text colour, since the old 72% mix fell below 4.5:1 on the wiki's light panels, so
 * cards and lists set labels apart by size and weight. The translucent panels are opaque enough for text to keep 4.5:1
 * over a black backdrop: the wiki's dark map frame behind a light embed, or a dark map. fantasy-timeline's
 * src/css/tokens.css mixes the same.
 */
export const THEME_CSS =
  `:root{${DARK};` +
  "--wge-panel:color-mix(in srgb,var(--wge-bg) 90%,transparent);" +
  "--wge-solid:color-mix(in srgb,var(--wge-bg) 92%,transparent);" +
  "--wge-chip:color-mix(in srgb,var(--wge-bg) 88%,transparent);" +
  "--wge-muted:var(--wge-on);" +
  "--wge-off:color-mix(in srgb,var(--wge-on) 80%,var(--wge-bg));" +
  "--wge-hover:color-mix(in srgb,var(--wge-on) 12%,transparent);" +
  "--wge-line:color-mix(in srgb,var(--wge-on) 18%,transparent);" +
  "--wge-pressed:color-mix(in srgb,var(--wge-accent) 24%,transparent);" +
  "--wge-blur:blur(6px)}" +
  `:root[data-wge-theme=light]{${LIGHT}}` +
  `@media (prefers-color-scheme:light){:root[data-wge-theme=auto]{${LIGHT}}}`;
