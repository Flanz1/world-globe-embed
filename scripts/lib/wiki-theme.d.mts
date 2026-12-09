// Hand-kept copy, shared with fantasy-timeline (scripts/lib/wiki-theme.d.mts there); last compared at 92aed76 (fantasy-timeline#67).
// Known difference: none.
/** Types for wiki-theme.mjs (the wiki's theme, read for the embed's default colours). */
export interface Colours {
  panel: string;
  text: string;
  accent: string;
  onAccent: string;
}
export interface Theme {
  light: Colours;
  dark: Colours;
}
export interface Declaration {
  name: string;
  value: string;
  mode: "all" | "light" | "dark";
}
export const ROLES: { panel: string[]; text: string[]; accent: string[] };
export function selectorMode(sel: string): "all" | "light" | "dark" | null;
export function declarations(scss: string): Declaration[];
export function toHexColour(value: string): string | null;
export function contrast(a: string, b: string): number;
export function wikiTheme(scss: string): Theme;
export function themeDiff(before: Theme | null | undefined, after: Theme): string[];
export function renderModule(theme: Theme, source: { repo: string; path: string; commit: string }): string;
export function parseModule(text: string): Theme | null;
