/**
 * Reads the wiki's theme stylesheet (a Quartz `custom.scss`) and works out the four colours the embed's UI is built
 * from (src/shared/embed-theme.ts), for light and dark. Pure: no network and no files, so tests feed it fixtures and
 * scripts/sync-wiki-theme.mjs feeds it the live file.
 *
 * It reads roles, not palette names, so a redesign can rename or restructure the palette:
 *   panel  = --background-primary, or Quartz's --light
 *   text   = --text-normal, or Quartz's --dark, or --darkgray
 *   accent = --interactive-accent, or Quartz's --secondary
 *   onAccent (text on the accent) = the darkest background, the dark mode's --background-secondary (or its panel),
 *     in both modes while it reaches 4.5:1 on that mode's accent; otherwise whichever of the mode's panel and text
 *     has the higher contrast on it.
 *
 * Which rules count: those whose selector is the page root (`:root`, `html`, `body`), optionally for one mode
 * (`[saved-theme="dark"]`, as Quartz marks it, or `.theme-dark`), nested rules (`&[saved-theme=…]`) included.
 * In a mode, a variable is looked up in that mode's rules first, then in the rules for every mode; the last
 * declaration wins, and `var()` chains are followed the same way. `@media` and other at-rules are skipped.
 * Colours may be hex, rgb() or hsl(), and must be opaque.
 *
 * Dependency-free on purpose, so fantasy-timeline can keep a copy with the generator.
 *
 * Hand-kept copy, shared with fantasy-timeline (scripts/lib/wiki-theme.mjs there); last compared at 92aed76 (fantasy-timeline#67).
 * Known difference: none in the code (there, the colours go to a stylesheet, so renderModule and parseModule are used
 * only by its tests).
 */

/** The roles, each with the variables that may define it, strongest first. */
export const ROLES = {
  panel: ["--background-primary", "--light"],
  text: ["--text-normal", "--dark", "--darkgray"],
  accent: ["--interactive-accent", "--secondary"],
};
/** The darkest background, for text on the accent (see the header). */
const DARK_BASE = ["--background-secondary", ...ROLES.panel];
/** WCAG AA for normal text. */
const MIN_CONTRAST = 4.5;

/** The stylesheet without comments (`/* … *\/` and `//` to the end of a line, outside strings and url()). */
function stripComments(src) {
  let out = "";
  let quote = "";
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      out += c;
      if (c === "\\") out += src[++i] ?? "";
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") {
      quote = c;
      out += c;
    } else if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end < 0 ? src.length : end + 1;
      out += " ";
    } else if (c === "/" && src[i + 1] === "/" && !/url\([^)]*$/i.test(out.slice(-200)) && src[i - 1] !== ":") {
      const end = src.indexOf("\n", i);
      i = end < 0 ? src.length : end - 1;
    } else out += c;
  }
  return out;
}

/** Splits a selector list at top-level commas. */
const splitList = (s) => {
  const parts = [];
  let depth = 0;
  let cur = "";
  for (const c of s) {
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    if (c === "," && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += c;
  }
  parts.push(cur);
  return parts.map((p) => p.trim().replace(/\s+/g, " ")).filter(Boolean);
};

/** Nested selectors resolved against their parents (`&` replaced, or a descendant otherwise). */
const nest = (parents, child) =>
  parents.length === 0
    ? splitList(child)
    : parents.flatMap((p) => splitList(child).map((c) => (c.includes("&") ? c.replaceAll("&", p) : `${p} ${c}`)));

const ROOT_PART = /^(?::root|html|body)?((?:\[saved-theme=(["']?)(?:light|dark)\2\]|\.theme-(?:light|dark)|:root)*)$/;

/**
 * What a selector means here: "all" (the root, for every mode), "light" or "dark" (the root in that mode), or null
 * (anything else, which this script ignores).
 */
export function selectorMode(sel) {
  let mode = "all";
  for (const part of sel.split(" ")) {
    const m = ROOT_PART.exec(part);
    if (!m || part === "") return null;
    for (const [, which] of part.matchAll(/(?:saved-theme=["']?|\.theme-)(light|dark)/g)) {
      if (mode !== "all" && mode !== which) return null;
      mode = which;
    }
  }
  return mode;
}

/**
 * The custom property declarations of the root rules, in source order, each with the modes it applies to.
 * @returns {{ name: string, value: string, mode: "all" | "light" | "dark" }[]}
 */
export function declarations(scss) {
  const src = stripComments(scss);
  const out = [];
  /** Stack of open blocks: the selectors of a rule, or null for an at-rule (whose contents are skipped). */
  const stack = [];
  let buf = "";
  const inAtRule = () => stack.some((s) => s === null);
  const selectors = () => stack.at(-1) ?? [];
  const flushDecl = () => {
    const d = /^\s*(--[\w-]+)\s*:([\s\S]*)$/.exec(buf);
    if (d && !inAtRule() && stack.length) {
      for (const sel of selectors()) {
        const mode = selectorMode(sel);
        if (mode) out.push({ name: d[1], value: d[2].trim().replace(/\s*!important$/i, ""), mode });
      }
    }
    buf = "";
  };
  let quote = "";
  let paren = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      buf += c;
      if (c === "\\") buf += src[++i] ?? "";
      else if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    // SCSS interpolation (#{…}) is part of the text, not a block; a value using it is not a colour this reads.
    if (c === "#" && src[i + 1] === "{") {
      const end = src.indexOf("}", i);
      buf += src.slice(i, end < 0 ? src.length : end + 1);
      i = end < 0 ? src.length : end;
      continue;
    }
    if (c === "(") paren++;
    if (c === ")") paren--;
    if (paren > 0) {
      buf += c;
      continue;
    }
    if (c === "{") {
      const head = buf.trim();
      buf = "";
      if (head.startsWith("@") || inAtRule()) stack.push(null);
      else stack.push(nest(selectors(), head));
    } else if (c === "}") {
      flushDecl();
      stack.pop();
    } else if (c === ";") flushDecl();
    else buf += c;
  }
  return out;
}

/** A variable's value in a mode: that mode's last declaration, else the last one for every mode. */
function lookup(decls, mode, name) {
  for (const want of [mode, "all"]) {
    for (let i = decls.length - 1; i >= 0; i--) if (decls[i].name === name && decls[i].mode === want) return decls[i].value;
  }
  return undefined;
}

/** A value with its `var()`s replaced, in the same mode. Throws on a cycle or an undefined variable without fallback. */
function substitute(decls, mode, value, seen = []) {
  let out = "";
  let i = 0;
  while (i < value.length) {
    const at = value.indexOf("var(", i);
    if (at < 0) {
      out += value.slice(i);
      break;
    }
    out += value.slice(i, at);
    let depth = 0;
    let end = at + 3;
    for (; end < value.length; end++) {
      if (value[end] === "(") depth++;
      else if (value[end] === ")" && --depth === 0) break;
    }
    const inner = value.slice(at + 4, end);
    const comma = inner.indexOf(",");
    const name = (comma < 0 ? inner : inner.slice(0, comma)).trim();
    const fallback = comma < 0 ? undefined : inner.slice(comma + 1).trim();
    if (seen.includes(name)) throw new Error(`${mode}: ${[...seen, name].join(" → ")} is a cycle`);
    const v = lookup(decls, mode, name);
    if (v !== undefined) out += substitute(decls, mode, v, [...seen, name]);
    else if (fallback !== undefined) out += substitute(decls, mode, fallback, seen);
    else throw new Error(`${mode}: ${[...seen, name].join(" → ")} is not defined`);
    i = end + 1;
  }
  return out.trim();
}

const hex2 = (n) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0");
const toHex = ([r, g, b]) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

/** A number or percentage of `full` (as CSS reads rgb() channels and alpha). */
const amount = (s, full) => (s.endsWith("%") ? (parseFloat(s) / 100) * full : parseFloat(s));

/** hsl() to sRGB 0-255, as CSS Color 4 defines it. */
function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360;
  const f = (n) => {
    const k = (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    return (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255;
  };
  return [f(0), f(8), f(4)];
}

/** A CSS colour as #rrggbb, or null if it isn't an opaque hex, rgb() or hsl() colour. */
export function toHexColour(value) {
  const v = value.trim().toLowerCase();
  let m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(v);
  if (m) {
    let h = m[1];
    if (h.length <= 4) h = [...h].map((c) => c + c).join("");
    if (h.length === 8) {
      if (h.slice(6) !== "ff") return null;
      h = h.slice(0, 6);
    }
    return `#${h}`;
  }
  m = /^(rgba?|hsla?)\(([^)]*)\)$/.exec(v);
  if (!m) return null;
  const parts = m[2].includes(",") ? m[2].split(",").map((p) => p.trim()) : m[2].replace("/", " / ").split(/\s+/).filter((p) => p && p !== "/");
  if (parts.length < 3 || parts.length > 4) return null;
  if (parts.length === 4 && amount(parts[3], 1) < 1) return null;
  if (!parts.slice(0, 3).every((p) => /^[+-]?(\d+\.?\d*|\.\d+)(%|deg)?$/.test(p))) return null;
  if (m[1].startsWith("rgb")) return toHex(parts.slice(0, 3).map((p) => amount(p, 255)));
  const [h, s, l] = parts.map((p) => parseFloat(p));
  return toHex(hslToRgb(h, s / 100, l / 100));
}

/** WCAG relative luminance of #rrggbb. */
const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** WCAG contrast ratio of two #rrggbb colours. */
export const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** The first of `names` defined in `mode`, as #rrggbb. Throws with what was tried and why it failed. */
function role(decls, mode, what, names) {
  for (const name of names) {
    if (lookup(decls, mode, name) === undefined) continue;
    const value = substitute(decls, mode, `var(${name})`);
    const hex = toHexColour(value);
    if (!hex) {
      const hint = /[$#]\{|\$[\w-]/.test(value) ? " (Sass variables aren't resolved: give the colour itself, or a var())" : /^[a-z]+$/i.test(value) ? " (named colours aren't read)" : "";
      throw new Error(`${mode} ${what}: ${name} is "${value}", which is not an opaque hex, rgb() or hsl() colour${hint}`);
    }
    return hex;
  }
  throw new Error(`${mode} ${what}: none of ${names.join(", ")} is defined`);
}

/**
 * The embed's colours from the wiki's stylesheet. Throws an Error saying what is missing when a role can't be read
 * (expected while the wiki is being redesigned).
 * @returns {{ light: Colours, dark: Colours }} where Colours is { panel, text, accent, onAccent }, each #rrggbb
 */
export function wikiTheme(scss) {
  const decls = declarations(scss);
  if (!decls.length) throw new Error("no custom properties on :root, html or body");
  const base = role(decls, "dark", "text-on-accent base", DARK_BASE);
  const modes = {};
  for (const mode of ["light", "dark"]) {
    const panel = role(decls, mode, "panel", ROLES.panel);
    const text = role(decls, mode, "text", ROLES.text);
    const accent = role(decls, mode, "accent", ROLES.accent);
    const onAccent =
      contrast(base, accent) >= MIN_CONTRAST ? base : contrast(panel, accent) >= contrast(text, accent) ? panel : text;
    modes[mode] = { panel, text, accent, onAccent };
  }
  return { light: modes.light, dark: modes.dark };
}

/** The colours that differ between two themes, as Markdown table rows ("| mode | role | old | new |"). */
export function themeDiff(before, after) {
  const rows = [];
  for (const mode of ["light", "dark"]) {
    for (const key of ["panel", "text", "accent", "onAccent"]) {
      const a = before?.[mode]?.[key];
      const b = after[mode][key];
      if (a !== b) rows.push(`| ${mode} | ${key} | ${a ? `\`${a}\`` : "–"} | \`${b}\` |`);
    }
  }
  return rows;
}

/** The generated module's text. `commit` is the Garmeley commit the stylesheet was read at. */
export function renderModule(theme, { repo, path, commit }) {
  return `/**
 * Generated by scripts/sync-wiki-theme.mjs from the wiki's theme: do not edit by hand. The embed's default colours
 * (src/shared/embed-theme.ts) are built from these, so the embeds match the wiki and follow its redesigns. The
 * wiki-theme workflow runs the script daily and opens a pull request when the colours change.
 *
 * Source: https://github.com/${repo}/blob/${commit}/${path}
 * Roles: panel --background-primary, text --text-normal, accent --interactive-accent (with Quartz fallbacks);
 * onAccent is the darkest background while it reads on the accent (see scripts/lib/wiki-theme.mjs).
 */
export const WIKI_THEME_COMMIT = "${commit}";

export const WIKI_THEME = ${JSON.stringify(theme, null, 2)} as const;
`;
}

/** The theme in a generated module's text, or null when it has none. */
export function parseModule(text) {
  const m = /export const WIKI_THEME = (\{[\s\S]*?\n\}) as const;/.exec(text);
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}
