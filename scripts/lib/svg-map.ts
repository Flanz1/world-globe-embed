/**
 * Vector base maps: turns an uploaded SVG (an Illustrator export, or any plain SVG) into the vector map the viewers
 * draw (src/shared/vector.ts), and renders the raster that every other part of the pipeline keeps using (textures,
 * poster, coast lines, the re-upload alignment) from that same vector map, so the two always agree.
 *
 * What carries over: paths and basic shapes with flat fills and strokes, compound paths (holes, by their fill rule),
 * group and element transforms, opacity, dashes, <use> of symbols, and text (as upright labels). What can't be bent
 * onto a sphere is left out with a warning: embedded images, filters, masks and clipping paths (the artboard itself
 * still clips), and gradients and patterns (drawn in one of their colours).
 *
 * The SVG is only ever parsed here, never rendered as uploaded: the raster comes from a fresh SVG written from the
 * parsed shapes, so scripts, external references and the like in an upload go nowhere.
 */
import { createRequire } from "node:module";
import type * as Clip from "polygon-clipping";
import sharp from "sharp";
import { VECTOR_RASTER_WIDTH, VECTOR_VERSION, Z_KEEP, isSvgText, svgArtboard, vectorRasterSize, Z_OFFSET, Z_SCALE, type VectorItem, type VectorLabel, type VectorMap, type VectorRing, type VectorStyle } from "../../src/shared/vector.ts";

type Pt = [number, number];

// polygon-clipping is CommonJS: a namespace import gets its functions under Vite but not under plain Node (process-maps).
const clip = createRequire(import.meta.url)("polygon-clipping") as typeof Clip;

/* ── Sniffing and size ── */

/** Whether the bytes are an SVG document (by contents: an <svg element near the start, after any XML prolog). */
export const isSvg = (buf: Uint8Array): boolean => isSvgText(Buffer.from(buf.subarray(0, 4096)).toString("utf8"));

/** Largest SVG accepted (as the admin's upload limit). */
export const SVG_MAX_BYTES = 100 * 1024 * 1024;
/** Most elements one SVG may draw, <use> copies included. */
export const MAX_ELEMENTS = 2_000_000;

/** Elements never drawn where they stand (a <use> may still draw a symbol's children). */
const SKIPPED = new Set(["defs", "clipPath", "mask", "pattern", "symbol", "marker", "style", "script", "metadata", "title", "desc", "linearGradient", "radialGradient", "filter"]);

/* ── XML ── */

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  /** Text content directly inside (for <text>, <tspan>, <style>). */
  text: string;
  /** Text and child elements in document order (how <text> and its <tspan>s interleave). */
  seq: (string | XmlNode)[];
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decodeEntities = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "";
    }
    return ENT[e.toLowerCase()] ?? m;
  });

/** A small XML parser, enough for SVG: elements, attributes, text, CDATA; comments, PIs and doctypes are skipped. */
export function parseXml(src: string): XmlNode {
  const root: XmlNode = { name: "#root", attrs: {}, children: [], text: "", seq: [] };
  const addText = (t: string) => {
    const top = stack[stack.length - 1];
    top.text += t;
    top.seq.push(t);
  };
  const stack: XmlNode[] = [root];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const lt = src.indexOf("<", i);
    if (lt < 0) break;
    if (lt > i) addText(decodeEntities(src.slice(i, lt)));
    if (src.startsWith("<!--", lt)) {
      const e = src.indexOf("-->", lt + 4);
      i = e < 0 ? n : e + 3;
    } else if (src.startsWith("<![CDATA[", lt)) {
      const e = src.indexOf("]]>", lt + 9);
      addText(src.slice(lt + 9, e < 0 ? n : e));
      i = e < 0 ? n : e + 3;
    } else if (src.startsWith("<?", lt)) {
      const e = src.indexOf("?>", lt + 2);
      i = e < 0 ? n : e + 2;
    } else if (src.startsWith("<!", lt)) {
      // DOCTYPE, possibly with an internal subset in [ ].
      let j = lt + 2;
      let depth = 0;
      while (j < n && !(src[j] === ">" && depth === 0)) {
        if (src[j] === "[") depth++;
        else if (src[j] === "]") depth--;
        j++;
      }
      i = j + 1;
    } else if (src[lt + 1] === "/") {
      const e = src.indexOf(">", lt);
      const name = src.slice(lt + 2, e < 0 ? n : e).trim();
      // Close up to the matching element (tolerates stray closers).
      for (let k = stack.length - 1; k > 0; k--)
        if (stack[k].name === name) {
          stack.length = k;
          break;
        }
      i = e < 0 ? n : e + 1;
    } else {
      // Start tag: name, then attributes up to > (quotes may hold >).
      let j = lt + 1;
      while (j < n && !/[\s/>]/.test(src[j])) j++;
      const node: XmlNode = { name: src.slice(lt + 1, j), attrs: {}, children: [], text: "", seq: [] };
      let selfClose = false;
      for (;;) {
        while (j < n && /\s/.test(src[j])) j++;
        if (j >= n) break;
        if (src[j] === ">") {
          j++;
          break;
        }
        if (src[j] === "/" && src[j + 1] === ">") {
          selfClose = true;
          j += 2;
          break;
        }
        let k = j;
        while (k < n && !/[\s=/>]/.test(src[k])) k++;
        const an = src.slice(j, k);
        j = k;
        while (j < n && /\s/.test(src[j])) j++;
        let val = "";
        if (src[j] === "=") {
          j++;
          while (j < n && /\s/.test(src[j])) j++;
          const q = src[j];
          if (q === '"' || q === "'") {
            const e = src.indexOf(q, j + 1);
            val = src.slice(j + 1, e < 0 ? n : e);
            j = e < 0 ? n : e + 1;
          } else {
            let e = j;
            while (e < n && !/[\s>]/.test(src[e])) e++;
            val = src.slice(j, e);
            j = e;
          }
        }
        if (an) node.attrs[an] = decodeEntities(val);
        if (!an) j++;
      }
      stack[stack.length - 1].children.push(node);
      stack[stack.length - 1].seq.push(node);
      if (!selfClose) stack.push(node);
      i = j;
    }
  }
  return root;
}

/* ── Size ── */

/** The artboard: the root's viewBox, else its width and height. */
export function artboardOf(svg: XmlNode): { x: number; y: number; w: number; h: number } | null {
  const vb = (svg.attrs.viewBox ?? "").trim().split(/[\s,]+/).map(Number);
  if (vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0) return { x: vb[0], y: vb[1], w: vb[2], h: vb[3] };
  const w = parseFloat(svg.attrs.width ?? "");
  const h = parseFloat(svg.attrs.height ?? "");
  return w > 0 && h > 0 && !/%$/.test(svg.attrs.width ?? "") && !/%$/.test(svg.attrs.height ?? "") ? { x: 0, y: 0, w, h } : null;
}

const svgRoot = (doc: XmlNode): XmlNode | null => doc.children.find((c) => localName(c.name) === "svg") ?? null;
const localName = (n: string) => n.slice(n.indexOf(":") + 1);

/** Artboard size of an SVG file's text, without converting anything (for inspect). */
export const svgSize = svgArtboard;

/** The raster process-maps renders for a vector map of this artboard. */
export const rasterSize = vectorRasterSize;

/* ── Transforms ── */

/** [a, b, c, d, e, f] as in SVG matrix(): x' = a x + c y + e, y' = b x + d y + f. */
type M = [number, number, number, number, number, number];
const ID: M = [1, 0, 0, 1, 0, 0];
const mul = (m: M, n: M): M => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m: M, x: number, y: number): Pt => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const scaleOf = (m: M) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));

export function parseTransform(s: string | undefined): M {
  let m: M = ID;
  if (!s) return m;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let t: RegExpExecArray | null;
  while ((t = re.exec(s))) {
    const a = t[2].trim().split(/[\s,]+/).filter(Boolean).map(Number);
    if (a.some((x) => !Number.isFinite(x))) continue;
    let n: M = ID;
    switch (t[1]) {
      case "matrix":
        if (a.length === 6) n = a as M;
        break;
      case "translate":
        n = [1, 0, 0, 1, a[0] ?? 0, a[1] ?? 0];
        break;
      case "scale":
        n = [a[0] ?? 1, 0, 0, a[1] ?? a[0] ?? 1, 0, 0];
        break;
      case "rotate": {
        const r = ((a[0] ?? 0) * Math.PI) / 180;
        const [cx, cy] = [a[1] ?? 0, a[2] ?? 0];
        n = mul(mul([1, 0, 0, 1, cx, cy], [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0]), [1, 0, 0, 1, -cx, -cy]);
        break;
      }
      case "skewX":
        n = [1, 0, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 1, 0, 0];
        break;
      case "skewY":
        n = [1, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0];
        break;
    }
    m = mul(m, n);
  }
  return m;
}

/* ── Paths: parsed and flattened to polylines in user units ── */

interface Sub {
  pts: Pt[];
  closed: boolean;
}

/** Flattens SVG path data into subpaths, curves within `tol` (user units, before the transform). */
export function flattenPath(d: string, tol: number): Sub[] {
  const toks = d.match(/[a-df-z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/gi) ?? [];
  const subs: Sub[] = [];
  let cur: Sub | null = null;
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let cmd = "";
  // Last control point (for S/T reflection) and the command that left it.
  let qx = 0;
  let qy = 0;
  let last = "";
  let i = 0;
  const num = () => (i < toks.length && !/^[a-z]$/i.test(toks[i]) ? Number(toks[i++]) : NaN);
  const lineTo = (nx: number, ny: number) => {
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
    if (!cur) {
      cur = { pts: [[x, y]], closed: false };
      subs.push(cur);
    }
    cur.pts.push([nx, ny]);
    x = nx;
    y = ny;
  };
  const cubic = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number): boolean => {
    if (!Number.isFinite(x1 + y1 + x2 + y2 + x3 + y3)) return false;
    const x0 = x;
    const y0 = y;
    // Segments needed for a chord error under tol: (3/4)·max|second difference of the control points| / n² ≤ tol.
    const dd = Math.max(Math.hypot(x0 - 2 * x1 + x2, y0 - 2 * y1 + y2), Math.hypot(x1 - 2 * x2 + x3, y1 - 2 * y2 + y3));
    const steps = Math.max(1, Math.min(256, Math.ceil(Math.sqrt((0.75 * dd) / Math.max(1e-9, tol)))));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const u = 1 - t;
      lineTo(u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3, u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3);
    }
    return true;
  };
  const quad = (x1: number, y1: number, x2: number, y2: number): boolean => cubic(x + (2 / 3) * (x1 - x), y + (2 / 3) * (y1 - y), x2 + (2 / 3) * (x1 - x2), y2 + (2 / 3) * (y1 - y2), x2, y2);
  const arc = (rx: number, ry: number, phi: number, large: boolean, sweep: boolean, x2: number, y2: number) => {
    if (!Number.isFinite(rx + ry + phi + x2 + y2)) return;
    // SVG arc to centre parameterisation (SVG 1.1 F.6.5).
    const x1 = x;
    const y1 = y;
    // An arc to its own start point draws nothing (SVG 1.1 F.6.2).
    if (x1 === x2 && y1 === y2) return;
    rx = Math.abs(rx);
    ry = Math.abs(ry);
    if (!rx || !ry) return lineTo(x2, y2);
    const p = (phi * Math.PI) / 180;
    const cp = Math.cos(p);
    const sp = Math.sin(p);
    const dx = (x1 - x2) / 2;
    const dy = (y1 - y2) / 2;
    const x1p = cp * dx + sp * dy;
    const y1p = -sp * dx + cp * dy;
    const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
    if (lam > 1) {
      rx *= Math.sqrt(lam);
      ry *= Math.sqrt(lam);
    }
    const num2 = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
    const co = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num2 / (rx * rx * y1p * y1p + ry * ry * x1p * x1p)));
    const cxp = (co * rx * y1p) / ry;
    const cyp = (-co * ry * x1p) / rx;
    const cx = cp * cxp - sp * cyp + (x1 + x2) / 2;
    const cy = sp * cxp + cp * cyp + (y1 + y2) / 2;
    const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
    let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
    if (!sweep && dt > 0) dt -= 2 * Math.PI;
    else if (sweep && dt < 0) dt += 2 * Math.PI;
    const r = Math.max(rx, ry);
    const steps = Math.max(2, Math.min(360, Math.ceil(Math.abs(dt) / (2 * Math.acos(Math.max(-1, 1 - tol / r))))));
    for (let s = 1; s <= steps; s++) {
      const t = t1 + (dt * s) / steps;
      if (s === steps) lineTo(x2, y2);
      else lineTo(cx + rx * Math.cos(t) * cp - ry * Math.sin(t) * sp, cy + rx * Math.cos(t) * sp + ry * Math.sin(t) * cp);
    }
  };
  while (i < toks.length) {
    if (/^[a-z]$/i.test(toks[i])) cmd = toks[i++];
    else if (!cmd) {
      i++;
      continue;
    }
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    const ox = rel ? x : 0;
    const oy = rel ? y : 0;
    switch (C) {
      case "M": {
        const nx = num() + ox;
        const ny = num() + oy;
        if (!Number.isFinite(nx) || !Number.isFinite(ny)) break;
        cur = { pts: [[nx, ny]], closed: false };
        subs.push(cur);
        x = sx = nx;
        y = sy = ny;
        // Further pairs are implicit line-tos.
        cmd = rel ? "l" : "L";
        break;
      }
      case "L":
        lineTo(num() + ox, num() + oy);
        break;
      case "H":
        lineTo(num() + ox, y);
        break;
      case "V":
        lineTo(x, num() + oy);
        break;
      case "C": {
        const a = [num() + ox, num() + oy, num() + ox, num() + oy, num() + ox, num() + oy];
        if (cubic(a[0], a[1], a[2], a[3], a[4], a[5])) {
          qx = a[2];
          qy = a[3];
        }
        break;
      }
      case "S": {
        const [rx1, ry1] = last === "C" || last === "S" ? [2 * x - qx, 2 * y - qy] : [x, y];
        const a = [num() + ox, num() + oy, num() + ox, num() + oy];
        if (cubic(rx1, ry1, a[0], a[1], a[2], a[3])) {
          qx = a[0];
          qy = a[1];
        }
        break;
      }
      case "Q": {
        const a = [num() + ox, num() + oy, num() + ox, num() + oy];
        if (quad(a[0], a[1], a[2], a[3])) {
          qx = a[0];
          qy = a[1];
        }
        break;
      }
      case "T": {
        const [cx1, cy1] = last === "Q" || last === "T" ? [2 * x - qx, 2 * y - qy] : [x, y];
        const a = [num() + ox, num() + oy];
        if (quad(cx1, cy1, a[0], a[1])) {
          qx = cx1;
          qy = cy1;
        }
        break;
      }
      case "A": {
        const rx = num();
        const ry = num();
        const phi = num();
        // Flags may be written without separators ("a1 1 0 01 1 1").
        const flag = () => {
          const t = toks[i];
          if (!t) return false;
          if (t.length > 1 && (t[0] === "0" || t[0] === "1")) {
            toks[i] = t.slice(1);
            return t[0] === "1";
          }
          i++;
          return t === "1";
        };
        const large = flag();
        const sweep = flag();
        arc(rx, ry, phi, large, sweep, num() + ox, num() + oy);
        break;
      }
      case "Z":
        if (cur) {
          cur.closed = true;
          cur = null;
        }
        x = sx;
        y = sy;
        break;
      default:
        i++;
    }
    last = C;
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("bad path data");
  }
  return subs.filter((s) => s.pts.length >= 2);
}

const ellipseSub = (cx: number, cy: number, rx: number, ry: number, tol: number): Sub => {
  const r = Math.max(rx, ry);
  const steps = Math.max(8, Math.min(720, Math.ceil(Math.PI / Math.acos(Math.max(-1, 1 - tol / Math.max(r, 1e-9))))));
  const pts: Pt[] = [];
  for (let s = 0; s < steps; s++) {
    const t = (2 * Math.PI * s) / steps;
    pts.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t)]);
  }
  return { pts, closed: true };
};

const pointsOf = (s: string | undefined): Pt[] => {
  const a = (s ?? "").trim().split(/[\s,]+/).filter(Boolean).map(Number);
  const out: Pt[] = [];
  for (let i = 0; i + 1 < a.length; i += 2) if (Number.isFinite(a[i]) && Number.isFinite(a[i + 1])) out.push([a[i], a[i + 1]]);
  return out;
};

/* ── Styles ── */

const NAMED: Record<string, string> = {
  black: "#000000", white: "#ffffff", red: "#ff0000", green: "#008000", blue: "#0000ff", yellow: "#ffff00", cyan: "#00ffff", aqua: "#00ffff",
  magenta: "#ff00ff", fuchsia: "#ff00ff", gray: "#808080", grey: "#808080", silver: "#c0c0c0", maroon: "#800000", olive: "#808000",
  lime: "#00ff00", navy: "#000080", purple: "#800080", teal: "#008080", orange: "#ffa500", brown: "#a52a2a", tan: "#d2b48c",
  beige: "#f5f5dc", ivory: "#fffff0", khaki: "#f0e68c", wheat: "#f5deb3", gold: "#ffd700", darkgreen: "#006400", forestgreen: "#228b22",
  seagreen: "#2e8b57", steelblue: "#4682b4", skyblue: "#87ceeb", lightblue: "#add8e6", darkblue: "#00008b", sienna: "#a0522d",
  chocolate: "#d2691e", peru: "#cd853f", sandybrown: "#f4a460", darkgray: "#a9a9a9", darkgrey: "#a9a9a9", lightgray: "#d3d3d3", lightgrey: "#d3d3d3",
};

/** A colour as #rrggbb plus its own alpha, or null for none; "url(#…)" is resolved by the caller. */
export function parseColor(v: string): { hex: string; a: number } | null {
  const s = v.trim().toLowerCase();
  if (!s || s === "none" || s === "transparent") return null;
  const h2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  let m: RegExpExecArray | null;
  if ((m = /^#([0-9a-f]{3,4})$/.exec(s))) return { hex: `#${[...m[1].slice(0, 3)].map((c) => c + c).join("")}`, a: m[1].length === 4 ? parseInt(m[1][3] + m[1][3], 16) / 255 : 1 };
  if ((m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(s))) return { hex: `#${m[1]}`, a: m[2] ? parseInt(m[2], 16) / 255 : 1 };
  if ((m = /^rgba?\(([^)]*)\)$/.exec(s))) {
    const p = m[1].split(/[\s,/]+/).filter(Boolean);
    const c = p.slice(0, 3).map((x) => (x.endsWith("%") ? (parseFloat(x) * 255) / 100 : parseFloat(x)));
    if (c.length < 3 || c.some((x) => !Number.isFinite(x))) return null;
    const a = p[3] === undefined ? 1 : p[3].endsWith("%") ? parseFloat(p[3]) / 100 : parseFloat(p[3]);
    return { hex: `#${c.map(h2).join("")}`, a: Number.isFinite(a) ? Math.max(0, Math.min(1, a)) : 1 };
  }
  if (NAMED[s]) return { hex: NAMED[s], a: 1 };
  return null;
}

/** Inherited and own presentation properties, as CSS property names. */
type Props = Record<string, string>;
const INHERITED = new Set([
  "fill", "fill-opacity", "fill-rule", "stroke", "stroke-opacity", "stroke-width", "stroke-dasharray", "stroke-linecap", "stroke-linejoin",
  "font-family", "font-size", "font-weight", "font-style", "letter-spacing", "text-anchor", "visibility",
]);
const PROPS = [...INHERITED, "opacity", "display", "clip-path", "mask", "filter"];

/** CSS rules from <style> blocks: class and id selectors (with comma lists), the way Illustrator writes them. */
function parseCss(text: string): { cls: Map<string, Props>; ids: Map<string, Props>; tags: Map<string, Props> } {
  const out = { cls: new Map<string, Props>(), ids: new Map<string, Props>(), tags: new Map<string, Props>() };
  const body = text.replace(/\/\*[\s\S]*?\*\//g, "");
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const decl = parseDecl(m[2]);
    for (const sel of m[1].split(",").map((s) => s.trim())) {
      const target = /^\.[\w-]+$/.test(sel) ? out.cls.set(sel.slice(1), { ...out.cls.get(sel.slice(1)), ...decl }) : /^#[\w-]+$/.test(sel) ? out.ids.set(sel.slice(1), { ...out.ids.get(sel.slice(1)), ...decl }) : /^[a-z]+$/i.test(sel) ? out.tags.set(sel, { ...out.tags.get(sel), ...decl }) : null;
      void target;
    }
  }
  return out;
}
function parseDecl(s: string): Props {
  const p: Props = {};
  for (const d of s.split(";")) {
    const k = d.indexOf(":");
    if (k < 0) continue;
    const name = d.slice(0, k).trim().toLowerCase();
    const v = d.slice(k + 1).replace(/!important/i, "").trim();
    if (name && v) p[name] = v;
  }
  return p;
}

/* ── Conversion ── */

export interface ConvertResult {
  map: VectorMap;
  /** Things in the SVG that couldn't be carried over (each once). */
  warnings: string[];
  /** Number of areas and lines written. */
  shapes: number;
}

interface Ctx {
  m: M;
  props: Props;
  opacity: number;
  layer: string;
}

/** Converts SVG text to a vector map. Throws when it has no artboard or nothing drawable. */
export function convertSvg(text: string): ConvertResult {
  if (text.length > SVG_MAX_BYTES) throw new Error(`the SVG is over ${SVG_MAX_BYTES / 1024 / 1024} MB`);
  const doc = parseXml(text);
  const svg = svgRoot(doc);
  if (!svg) throw new Error("no <svg> element");
  const art = artboardOf(svg);
  if (!art) throw new Error("the SVG has no viewBox (or width and height) to take the map's size from");
  const warnings = new Set<string>();
  const ids = new Map<string, XmlNode>();
  const css = { cls: new Map<string, Props>(), ids: new Map<string, Props>(), tags: new Map<string, Props>() };
  // Ids and stylesheets anywhere in the file (iteratively: nesting depth is up to the upload).
  for (const todo = [svg]; todo.length; ) {
    const n = todo.pop()!;
    if (n.attrs.id) ids.set(n.attrs.id, n);
    if (localName(n.name) === "style") {
      const c = parseCss(n.text);
      for (const k of ["cls", "ids", "tags"] as const) for (const [a, b] of c[k]) css[k].set(a, { ...css[k].get(a), ...b });
    }
    for (let i = n.children.length - 1; i >= 0; i--) todo.push(n.children[i]);
  }

  // Artboard → image frame: user units to degrees.
  const W = art.w;
  const H = art.h;
  const toGeo = ([x, y]: Pt): Pt => [((x - art.x) / W) * 360 - 180, 90 - ((y - art.y) / H) * 180];
  // Curves are flattened to within 0.004°: under half a CSS pixel at the closest zoom either viewer allows (globe
  // ~110 px/° on a large screen, flat 60 px/°), and finer than traced artwork's own grid.
  const tolArt = (W * 0.004) / 360;
  // 1/3600° steps: a thirtieth of a CSS pixel at the closest zoom.
  const Q = 3600;

  const styles: VectorStyle[] = [];
  const styleKey = new Map<string, number>();
  const styleIndex = (s: VectorStyle): number => {
    const k = JSON.stringify(s);
    let i = styleKey.get(k);
    if (i === undefined) {
      i = styles.length;
      styles.push(s);
      styleKey.set(k, i);
    }
    return i;
  };
  const layers: { n: string; items: VectorItem[] }[] = [];
  const labels: VectorLabel[] = [];
  let shapes = 0;
  const layerOf = (name: string) => {
    let l = layers[layers.length - 1];
    if (!l || l.n !== name) {
      l = { n: name, items: [] };
      layers.push(l);
    }
    return l;
  };

  const paintOf = (v: string | undefined, what: string): { hex: string; a: number } | null => {
    if (!v) return null;
    const u = /^url\(\s*['"]?#([^'")]+)['"]?\s*\)/.exec(v.trim());
    if (u) {
      const g = ids.get(u[1]);
      const stops = g ? collectStops(g) : [];
      if (!stops.length) {
        warnings.add(`a ${what} uses a pattern or a missing gradient: drawn without it`);
        return null;
      }
      warnings.add(`gradients can't be drawn on the globe: each is drawn in its middle colour`);
      return stops[Math.floor(stops.length / 2)];
    }
    return parseColor(v);
  };
  const collectStops = (g: XmlNode): { hex: string; a: number }[] => {
    let node: XmlNode | undefined = g;
    for (let k = 0; node && k < 8; k++) {
      const stops = node.children.filter((c) => localName(c.name) === "stop");
      if (stops.length)
        return stops.flatMap((s) => {
          const p = { ...parseDecl(s.attrs.style ?? "") };
          const c = parseColor(p["stop-color"] ?? s.attrs["stop-color"] ?? "#000");
          return c ? [{ hex: c.hex, a: c.a * Number(p["stop-opacity"] ?? s.attrs["stop-opacity"] ?? 1) }] : [];
        });
      const href: string | undefined = node.attrs.href ?? node.attrs["xlink:href"];
      node = href?.startsWith("#") ? ids.get(href.slice(1)) : undefined;
    }
    return [];
  };

  /** The element's own properties: presentation attributes < CSS (tag, class, id) < style attribute. */
  const ownProps = (n: XmlNode): Props => {
    const p: Props = {};
    for (const k of PROPS) if (n.attrs[k] !== undefined) p[k] = n.attrs[k];
    Object.assign(p, css.tags.get(localName(n.name)));
    for (const c of (n.attrs.class ?? "").split(/\s+/).filter(Boolean)) Object.assign(p, css.cls.get(c));
    if (n.attrs.id) Object.assign(p, css.ids.get(n.attrs.id));
    Object.assign(p, parseDecl(n.attrs.style ?? ""));
    return p;
  };
  const len = (v: string | undefined, fallback: number) => {
    const x = parseFloat(v ?? "");
    return Number.isFinite(x) ? x : fallback;
  };

  /** One shape: its subpaths in user units, painted with the context's properties. */
  const emit = (subs: Sub[], c: Ctx) => {
    const p = c.props;
    if (p.visibility === "hidden" || p.visibility === "collapse") return;
    const fillC = p.fill === undefined ? { hex: "#000000", a: 1 } : paintOf(p.fill, "fill");
    const strokeC = paintOf(p.stroke, "stroke");
    const k = scaleOf(c.m);
    const sw = len(p["stroke-width"], 1) * k;
    const fo = (fillC?.a ?? 1) * len(p["fill-opacity"], 1);
    const so = (strokeC?.a ?? 1) * len(p["stroke-opacity"], 1);
    const o = c.opacity;
    if (o <= 0) return;
    const dash = (p["stroke-dasharray"] ?? "").split(/[\s,]+/).map(parseFloat).filter((x) => Number.isFinite(x) && x >= 0);
    const strokeStyle = (): VectorStyle | null => {
      if (!strokeC || so <= 0 || sw <= 0) return null;
      const s: VectorStyle = { s: strokeC.hex, sw: round(sw, 4) };
      if (so < 1) s.so = round(so, 3);
      if (dash.length && dash.some((x) => x > 0)) s.d = dash.map((x) => round(x * k, 3));
      const lc = p["stroke-linecap"];
      if (lc === "round" || lc === "square") s.lc = lc;
      const lj = p["stroke-linejoin"];
      if (lj === "round" || lj === "bevel") s.lj = lj;
      if (o < 1) s.o = round(o, 3);
      return s;
    };
    const pts = subs.map((s) => ({ pts: s.pts.map((q) => apply(c.m, q[0], q[1])), closed: s.closed }));
    const layer = layerOf(c.layer);
    const closedSubs = pts.filter((s) => s.pts.length >= 3);
    // Fill: every subpath counts as closed for filling, as in SVG.
    let clipped = false;
    if (fillC && fo > 0 && closedSubs.length) {
      const polys = fillPolygons(closedSubs.map((s) => s.pts), p["fill-rule"] === "evenodd" ? "evenodd" : "nonzero", art);
      const geo = polys.polygons.map((poly) => poly.map((r) => r.map(toGeo)));
      const wide = geo.some((poly) => lonSpan(poly[0]) > 180);
      const split = wide ? geo.flatMap(splitWide) : geo;
      const pieces = split.flatMap((poly) => chunkPolygon(poly));
      // Split, chunked or cut by the artboard: the stroke goes out as lines, so the cuts aren't outlined.
      clipped = polys.clipped || pieces.length > geo.length;
      if (pieces.length) {
        const st: VectorStyle = { f: fillC.hex };
        if (fo < 1) st.fo = round(fo, 3);
        if (o < 1) st.o = round(o, 3);
        // A stroke on a shape the artboard didn't cut goes with it; on a cut one it is drawn as lines, so the cut edge isn't outlined.
        const ss = strokeStyle();
        if (ss && !clipped) Object.assign(st, ss, o < 1 ? { o: round(o, 3) } : {});
        layer.items.push({ s: styleIndex(st), k: "a", p: pieces.map((poly) => poly.map((r, ri) => encodeRing(orient(r, ri === 0), Q, true))) });
        shapes++;
      }
    }
    const ss = strokeStyle();
    if (ss && (clipped || !fillC || fo <= 0)) {
      const lines: Pt[][] = [];
      for (const s of pts) {
        const line = s.closed ? [...s.pts, s.pts[0]] : s.pts;
        for (const piece of clipLine(line, art)) lines.push(...chunkLine(piece));
      }
      if (lines.length) {
        layer.items.push({ s: styleIndex(ss), k: "l", p: lines.map((l) => [encodeRing(l.map(toGeo), Q, false)]) });
        shapes++;
      }
    }
  };

  /**
   * A <text>'s lines, each where it starts (user units) with the properties of its first piece. Pieces (<tspan>s) on
   * one line join as written: Illustrator kerns by splitting a word into positioned tspans, which must not gain spaces.
   * A piece starts a new line when it moves down (another y, or a dy); whitespace that is only indentation between
   * pieces (it holds a line break) is dropped.
   */
  const textLines = (n: XmlNode, props: Props): { x: number; y: number; t: string; props: Props }[] => {
    const lines: { x: number; y: number; t: string; props: Props }[] = [];
    let x = 0;
    let y = 0;
    let cur: (typeof lines)[number] | null = null;
    const firstNum = (v: string | undefined) => (v === undefined ? undefined : len(v.trim().split(/[\s,]+/)[0], 0));
    /** em/ex lengths (Illustrator writes dy="1.2em" for line breaks); plain numbers are user units. */
    const offset = (v: string | undefined, p: Props) => {
      const s = v?.trim().split(/[\s,]+/)[0];
      if (!s) return 0;
      const f = parseFloat(s);
      if (!Number.isFinite(f)) return 0;
      const size = len(p["font-size"], 16);
      return /em$/.test(s) ? f * size : /ex$/.test(s) ? f * size * 0.5 : f;
    };
    const visit = (node: XmlNode, p: Props, depth: number) => {
      if (depth > 16) return;
      const ny = firstNum(node.attrs.y);
      const dy = offset(node.attrs.dy, p);
      let down = false;
      if (ny !== undefined) {
        down = !!cur && Math.abs(ny - y) > 1e-9;
        y = ny;
      }
      if (dy) {
        y += dy;
        down = true;
      }
      const nx = firstNum(node.attrs.x);
      if (nx !== undefined) x = nx;
      x += offset(node.attrs.dx, p);
      // A line starts with its first piece that has text: an empty <text> takes the position and style of its first
      // <tspan> (Illustrator puts both on the tspan).
      if (!cur || down || !cur.t.trim()) {
        if (cur && !cur.t.trim()) lines.pop();
        cur = { x, y, t: "", props: p };
        lines.push(cur);
      }
      for (const c of node.seq) {
        if (typeof c === "string") {
          if (/[\r\n]/.test(c) && !c.trim()) continue;
          cur!.t += c;
          continue;
        }
        const cn = localName(c.name);
        if (cn === "tspan") {
          const own = ownProps(c);
          if (own.display !== "none") visit(c, { ...p, ...own }, depth + 1);
        } else if (cn === "textPath") warnings.add("text on a path was left out (convert it to outlines, or set it as point text, in Illustrator)");
      }
    };
    visit(n, props, 0);
    for (const l of lines) l.t = l.t.replace(/\s+/g, " ").trim();
    return lines.filter((l) => l.t);
  };

  /**
   * Elements the file draws, <use> copies included, counted before drawing anything: a few nested <use>s can multiply
   * a small file without end. Each element is counted once (memoised), so this is quick whatever the copies add up to.
   */
  // It follows walk: what walk skips isn't counted, a <use> counts its target (a symbol's children). A count cut short (by
  // the depth limit or a <use> loop) isn't kept for reuse, so it can't stand in for the same element drawn elsewhere.
  const tooMany = () => new Error(`the SVG draws more than ${MAX_ELEMENTS.toLocaleString("en")} elements (counting <use> copies): simplify it or expand the symbols in Illustrator`);
  const counted = new Map<XmlNode, number>();
  const counting = new Set<XmlNode>();
  const expanded = (n: XmlNode, depth: number, viaUse = false): { c: number; exact: boolean } => {
    const name = localName(n.name);
    if (SKIPPED.has(name) && !(viaUse && name === "symbol")) return { c: 0, exact: true };
    const hit = counted.get(n);
    if (hit !== undefined) return { c: hit, exact: true };
    if (counting.has(n) || depth > 64) return { c: 0, exact: false };
    counting.add(n);
    let c = 1;
    let exact = true;
    const href = name === "use" ? (n.attrs.href ?? n.attrs["xlink:href"] ?? "") : "";
    const ref = href.startsWith("#") ? ids.get(href.slice(1)) : undefined;
    const add = (r: { c: number; exact: boolean }) => {
      c = Math.min(MAX_ELEMENTS + 1, c + r.c);
      exact &&= r.exact;
    };
    for (const ch of n.children) {
      if (c > MAX_ELEMENTS) break;
      add(expanded(ch, depth + 1));
    }
    if (ref && c <= MAX_ELEMENTS) add(expanded(ref, depth + 1, true));
    counting.delete(n);
    if (exact) counted.set(n, c);
    return { c, exact };
  };
  if (expanded(svg, 0).c > MAX_ELEMENTS) throw tooMany();
  /** Elements drawn so far: a hard stop should anything get past the count. */
  let drawn = 0;
  /** Elements being drawn, outermost first: a <use> of one of them would never end. */
  const drawing = new Set<XmlNode>();
  const walk = (n: XmlNode, parent: Ctx, depth: number) => {
    if (depth > 64) return;
    if (++drawn > MAX_ELEMENTS) throw tooMany();
    const name = localName(n.name);
    if (SKIPPED.has(name)) return;
    if (name === "foreignObject") return void warnings.add("foreignObject content was left out");
    if (name === "image") return void warnings.add("embedded images can't be drawn on the globe: left out (trace or expand them in Illustrator)");
    const own = ownProps(n);
    if (own.display === "none") return;
    const props: Props = {};
    for (const [k, v] of Object.entries(parent.props)) if (INHERITED.has(k)) props[k] = v;
    Object.assign(props, own);
    if (own["clip-path"] && own["clip-path"] !== "none") warnings.add("clipping paths were ignored (only the artboard clips the map)");
    if (own.mask && own.mask !== "none") warnings.add("masks were ignored");
    if (own.filter && own.filter !== "none") warnings.add("filters and effects were ignored (expand appearance in Illustrator first)");
    const m = mul(parent.m, parseTransform(n.attrs.transform));
    const opacity = parent.opacity * Math.max(0, Math.min(1, len(own.opacity, 1)));
    // Top-level groups are Illustrator's layers.
    const layer = depth === 1 && name === "g" ? layerName(n) : parent.layer;
    const c: Ctx = { m, props, opacity, layer };
    const num = (a: string, d = 0) => len(n.attrs[a], d);
    switch (name) {
      case "svg":
      case "g":
      case "a":
      case "switch":
        drawing.add(n);
        for (const ch of n.children) walk(ch, c, depth + 1);
        drawing.delete(n);
        return;
      case "use": {
        const href = n.attrs.href ?? n.attrs["xlink:href"] ?? "";
        const ref = href.startsWith("#") ? ids.get(href.slice(1)) : undefined;
        if (!ref) return;
        if (drawing.has(ref)) return void warnings.add("a <use> that refers to itself was left out");
        const cu: Ctx = { ...c, m: mul(m, [1, 0, 0, 1, num("x"), num("y")]) };
        drawing.add(ref);
        if (localName(ref.name) === "symbol") for (const ch of ref.children) walk(ch, cu, depth + 1);
        else walk(ref, cu, depth + 1);
        drawing.delete(ref);
        return;
      }
      case "path":
        try {
          emit(flattenPath(n.attrs.d ?? "", tolArt / Math.max(1e-12, scaleOf(m))), c);
        } catch {
          warnings.add("a path with broken path data was left out");
        }
        return;
      case "rect": {
        const [x, y, w, h] = [num("x"), num("y"), num("width"), num("height")];
        if (w > 0 && h > 0)
          emit(
            [{ pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], closed: true }],
            c,
          );
        return;
      }
      case "circle": {
        const r = num("r");
        if (r > 0) emit([ellipseSub(num("cx"), num("cy"), r, r, tolArt / Math.max(1e-12, scaleOf(m)))], c);
        return;
      }
      case "ellipse": {
        const [rx, ry] = [num("rx"), num("ry")];
        if (rx > 0 && ry > 0) emit([ellipseSub(num("cx"), num("cy"), rx, ry, tolArt / Math.max(1e-12, scaleOf(m)))], c);
        return;
      }
      case "line":
        emit([{ pts: [[num("x1"), num("y1")], [num("x2"), num("y2")]], closed: false }], { ...c, props: { ...props, fill: "none" } });
        return;
      case "polyline":
      case "polygon": {
        const pts = pointsOf(n.attrs.points);
        if (pts.length >= 2) emit([{ pts, closed: name === "polygon" }], c);
        return;
      }
      case "text": {
        if (props.visibility === "hidden") return;
        for (const line of textLines(n, props)) {
          const fp = line.props;
          if (fp.visibility === "hidden") continue;
          const [ax, ay] = apply(m, line.x, line.y);
          if (ax < art.x || ax > art.x + W || ay < art.y || ay > art.y + H) continue;
          const size = len(fp["font-size"], 16) * scaleOf(m);
          const fill = paintOf(fp.fill ?? "#000", "text fill");
          const lab: VectorLabel = { t: line.t, at: roundPt(toGeo([ax, ay])), size: round(size, 3) };
          if (fill && fill.hex !== "#000000") lab.f = fill.hex;
          if (fp["font-family"]) lab.ff = fp["font-family"].replace(/["<>;{}]/g, "'").slice(0, 200);
          if (fp["font-weight"] && /^(bold|bolder|lighter|normal|[1-9]00)$/.test(fp["font-weight"])) lab.fw = fp["font-weight"];
          if (fp["font-style"] === "italic" || fp["font-style"] === "oblique") lab.fs = fp["font-style"];
          const anchor = fp["text-anchor"];
          if (anchor === "middle" || anchor === "end") lab.a = anchor;
          const rot = (Math.atan2(m[1], m[0]) * 180) / Math.PI;
          if (Math.abs(rot) > 0.05) lab.r = round(rot, 2);
          const ls = parseFloat(fp["letter-spacing"] ?? "");
          if (Number.isFinite(ls) && ls) lab.ls = round(ls * scaleOf(m), 3);
          const to = opacity * (fill?.a ?? 1) * len(fp["fill-opacity"], 1);
          if (to < 1) lab.o = round(to, 3);
          labels.push(lab);
        }
        return;
      }
      default:
        return;
    }
  };
  walk(svg, { m: ID, props: {}, opacity: 1, layer: "Map" }, 0);
  if (!shapes && !labels.length) throw new Error("the SVG has no shapes with a fill or stroke inside its artboard");
  const map: VectorMap = { v: VECTOR_VERSION, w: W, h: H, q: Q, styles, layers: layers.filter((l) => l.items.length), labels };
  return { map, warnings: [...warnings], shapes };
}

/** An Illustrator layer's name: data-name, else the id with Illustrator's escapes (_x5F_ → _, _ → space) undone. */
function layerName(n: XmlNode): string {
  const raw = n.attrs["data-name"] ?? n.attrs["inkscape:label"] ?? n.attrs.id ?? "Layer";
  const name = n.attrs["data-name"] || n.attrs["inkscape:label"] ? raw : raw.replace(/_x([0-9A-F]{2})_/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))).replace(/_/g, " ").replace(/\s+\d+$/, (s) => s);
  return name.trim().slice(0, 120) || "Layer";
}

const round = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;
const roundPt = ([x, y]: Pt): [number, number] => [round(x, 5), round(y, 5)];

/* ── Fill polygons: fill rule and the artboard ── */

const ringArea = (r: Pt[]) => {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]);
  return a / 2; // > 0: counterclockwise with y up
};
const closeRing = (r: Pt[]): Pt[] => (r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1] ? r : [...r, r[0]]);
const openRing = (r: Pt[]): Pt[] => (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1] ? r.slice(0, -1) : r);

/**
 * The filled area of a shape's subpaths as polygons (outline + holes, in user units), cut to the artboard.
 * Even-odd is exact (xor). Nonzero: subpaths that all wind the same way are a union; mixed windings (Illustrator's
 * holes) are treated as even-odd, which is the same for any shape whose holes don't overlap.
 */
function fillPolygons(subs: Pt[][], rule: "evenodd" | "nonzero", art: { x: number; y: number; w: number; h: number }): { polygons: Pt[][][]; clipped: boolean } {
  const rings = subs.map(openRing).filter((r) => r.length >= 3 && Math.abs(ringArea(r)) > 0);
  if (!rings.length) return { polygons: [], clipped: false };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rings)
    for (const [x, y] of r) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  const eps = art.w * 1e-9;
  const inside = minX >= art.x - eps && maxX <= art.x + art.w + eps && minY >= art.y - eps && maxY <= art.y + art.h + eps;
  if (maxX <= art.x || minX >= art.x + art.w || maxY <= art.y || minY >= art.y + art.h) return { polygons: [], clipped: true };
  // The common case, one simple ring inside the artboard, needs no clipping library.
  if (rings.length === 1 && inside) return { polygons: [[rings[0]]], clipped: false };
  let mp: Clip.MultiPolygon;
  try {
    const geoms: Clip.Polygon[] = rings.map((r) => [closeRing(r)]);
    const same = rings.every((r) => Math.sign(ringArea(r)) === Math.sign(ringArea(rings[0])));
    mp = rings.length === 1 ? [geoms[0]] : rule === "nonzero" && same ? clip.union(geoms[0], ...geoms.slice(1)) : clip.xor(geoms[0], ...geoms.slice(1));
    if (!inside) {
      const box: Clip.Polygon = [[[art.x, art.y], [art.x + art.w, art.y], [art.x + art.w, art.y + art.h], [art.x, art.y + art.h], [art.x, art.y]]];
      mp = clip.intersection(mp, box);
    }
  } catch {
    // The clipping library gave up on a degenerate shape: keep the rings as they are (holes by nesting order).
    return { polygons: rings.map((r) => [r]), clipped: false };
  }
  return { polygons: mp.map((poly) => poly.map((r) => openRing(r as Pt[])).filter((r) => r.length >= 3)).filter((p) => p.length), clipped: !inside };
}

const lonSpan = (r: Pt[]) => {
  let lo = Infinity;
  let hi = -Infinity;
  for (const [x] of r) {
    lo = Math.min(lo, x);
    hi = Math.max(hi, x);
  }
  return hi - lo;
};

/** Most vertices in one drawn piece: bigger areas and lines are cut so a close-up view draws only the pieces on screen. */
export const CHUNK_VERTICES = 3000;

const ringBox = (r: Pt[]) => {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of r) {
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  return [x0, y0, x1, y1] as const;
};

/**
 * Cuts an area (image frame degrees) with more than CHUNK_VERTICES vertices in half across its longer side, again and
 * again, until every piece is small enough (or under half a degree). The pieces tile the area exactly; the viewer hides
 * the hairline where they meet.
 */
export function chunkPolygon(poly: Pt[][], depth = 0): Pt[][][] {
  const n = poly.reduce((a, r) => a + r.length, 0);
  const [x0, y0, x1, y1] = ringBox(poly[0]);
  if (n <= CHUNK_VERTICES || depth > 16 || Math.max(x1 - x0, y1 - y0) < 0.5) return [poly];
  const vertical = x1 - x0 >= y1 - y0;
  const mid = vertical ? (x0 + x1) / 2 : (y0 + y1) / 2;
  const pad = 1;
  const halves: Clip.Polygon[] = vertical
    ? [[[[x0 - pad, y0 - pad], [mid, y0 - pad], [mid, y1 + pad], [x0 - pad, y1 + pad], [x0 - pad, y0 - pad]]], [[[mid, y0 - pad], [x1 + pad, y0 - pad], [x1 + pad, y1 + pad], [mid, y1 + pad], [mid, y0 - pad]]]]
    : [[[[x0 - pad, y0 - pad], [x1 + pad, y0 - pad], [x1 + pad, mid], [x0 - pad, mid], [x0 - pad, y0 - pad]]], [[[x0 - pad, mid], [x1 + pad, mid], [x1 + pad, y1 + pad], [x0 - pad, y1 + pad], [x0 - pad, mid]]]];
  const out: Pt[][][] = [];
  try {
    for (const half of halves)
      for (const p of clip.intersection(poly.map(closeRing) as Clip.Polygon, half)) {
        const rings = p.map((r) => openRing(r as Pt[])).filter((r) => r.length >= 3);
        if (rings.length) out.push(...chunkPolygon(rings, depth + 1));
      }
  } catch {
    return [poly];
  }
  return out.length ? out : [poly];
}

/** Cuts a long line into pieces of at most CHUNK_VERTICES vertices that share their end points. */
function chunkLine(line: Pt[]): Pt[][] {
  if (line.length <= CHUNK_VERTICES) return [line];
  const out: Pt[][] = [];
  for (let i = 0; i < line.length - 1; i += CHUNK_VERTICES - 1) out.push(line.slice(i, i + CHUNK_VERTICES));
  return out;
}

/** Longitude strips an area wider than 180° is cut into (degrees, image frame, a little past the edges). */
const STRIPS: [number, number][] = [[-181, -60], [-60, 60], [60, 181]];

/**
 * Cuts an area wider than 180° of longitude (a whole-map ocean, a polar cap) into strips at most 120° wide. Drawn whole,
 * such a ring meets itself along the map's ±180° edge once on the sphere, a zero-width cut d3-geo's horizon clipping
 * can't follow when that meridian is in view.
 */
function splitWide(poly: Pt[][]): Pt[][][] {
  if (lonSpan(poly[0]) <= 180) return [poly];
  const out: Pt[][][] = [];
  for (const [a, b] of STRIPS) {
    try {
      const strip: Clip.Polygon = [[[a, -91], [b, -91], [b, 91], [a, 91], [a, -91]]];
      for (const p of clip.intersection(poly.map(closeRing) as Clip.Polygon, strip)) {
        const rings = p.map((r) => openRing(r as Pt[])).filter((r) => r.length >= 3);
        if (rings.length) out.push(rings);
      }
    } catch {
      return [poly];
    }
  }
  return out;
}

/** Cuts a polyline to the artboard (Liang–Barsky per segment); returns the pieces inside. */
function clipLine(line: Pt[], art: { x: number; y: number; w: number; h: number }): Pt[][] {
  const out: Pt[][] = [];
  let cur: Pt[] | null = null;
  const [x0, y0, x1, y1] = [art.x, art.y, art.x + art.w, art.y + art.h];
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, ay] = line[i];
    const [bx, by] = line[i + 1];
    const dx = bx - ax;
    const dy = by - ay;
    let t0 = 0;
    let t1 = 1;
    let ok = true;
    for (const [p, q] of [[-dx, ax - x0], [dx, x1 - ax], [-dy, ay - y0], [dy, y1 - ay]] as const) {
      if (p === 0) {
        if (q < 0) ok = false;
      } else {
        const r = q / p;
        if (p < 0) t0 = Math.max(t0, r);
        else t1 = Math.min(t1, r);
      }
    }
    if (!ok || t0 > t1) {
      cur = null;
      continue;
    }
    const a: Pt = [ax + dx * t0, ay + dy * t0];
    const b: Pt = [ax + dx * t1, ay + dy * t1];
    if (!cur || t0 > 0) {
      cur = [a];
      out.push(cur);
    }
    cur.push(b);
    if (t1 < 1) cur = null;
  }
  return out.filter((l) => l.length >= 2);
}

/** Exterior rings clockwise and holes anticlockwise in (lon, lat) with lat up, as d3-geo wants them. */
function orient(r: Pt[], exterior: boolean): Pt[] {
  const ccw = ringArea(r) > 0;
  return ccw === exterior ? [...r].reverse() : r;
}

/* ── Encoding: importance (Visvalingam) and delta integers ── */

/** Effective areas in deg² (monotonic, so filtering by a threshold is a consistent simplification). Kept vertices: Infinity. */
export function importance(pts: Pt[], closed: boolean): number[] {
  const n = pts.length;
  const area = new Array<number>(n).fill(Infinity);
  if (n < (closed ? 4 : 3)) return area;
  const prev = new Int32Array(n);
  const next = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    prev[i] = closed ? (i - 1 + n) % n : i - 1;
    next[i] = closed ? (i + 1) % n : i + 1;
  }
  const tri = (i: number) => {
    const a = pts[prev[i]];
    const b = pts[i];
    const c = pts[next[i]];
    return Math.abs((a[0] - c[0]) * (b[1] - a[1]) - (a[0] - b[0]) * (c[1] - a[1])) / 2;
  };
  // Binary min-heap of vertex indices by current area.
  const cur = new Float64Array(n);
  const heap: number[] = [];
  const pos = new Int32Array(n).fill(-1);
  const less = (a: number, b: number) => cur[heap[a]] < cur[heap[b]];
  const swap = (a: number, b: number) => {
    [heap[a], heap[b]] = [heap[b], heap[a]];
    pos[heap[a]] = a;
    pos[heap[b]] = b;
  };
  const up = (i: number) => {
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!less(i, p)) break;
      swap(i, p);
      i = p;
    }
  };
  const down = (i: number) => {
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < heap.length && less(l, m)) m = l;
      if (r < heap.length && less(r, m)) m = r;
      if (m === i) break;
      swap(i, m);
      i = m;
    }
  };
  const push = (v: number) => {
    heap.push(v);
    pos[v] = heap.length - 1;
    up(heap.length - 1);
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop()!;
    pos[top] = -1;
    if (heap.length) {
      heap[0] = last;
      pos[last] = 0;
      down(0);
    }
    return top;
  };
  const update = (v: number) => {
    if (pos[v] < 0) return;
    up(pos[v]);
    down(pos[v]);
  };
  const first = closed ? 0 : 1;
  const lastI = closed ? n : n - 1;
  for (let i = first; i < lastI; i++) {
    cur[i] = tri(i);
    push(i);
  }
  let alive = n;
  // A ring keeps its last three vertices; a line its two ends.
  const floor = closed ? 3 : 2;
  let maxSoFar = 0;
  while (heap.length && alive > floor) {
    const v = pop();
    maxSoFar = Math.max(maxSoFar, cur[v]);
    area[v] = maxSoFar;
    alive--;
    const p = prev[v];
    const nx = next[v];
    next[p] = nx;
    prev[nx] = p;
    if (pos[p] >= 0) {
      cur[p] = tri(p);
      update(p);
    }
    if (pos[nx] >= 0) {
      cur[nx] = tri(nx);
      update(nx);
    }
  }
  return area;
}

function encodeRing(pts: Pt[], q: number, closed: boolean): VectorRing {
  // Quantise first and drop repeats, so importance is worked out on the points actually stored.
  const qp: Pt[] = [];
  for (const [lon, lat] of pts) {
    const p: Pt = [Math.round(lon * q), Math.round(lat * q)];
    const l = qp[qp.length - 1];
    if (!l || l[0] !== p[0] || l[1] !== p[1]) qp.push(p);
  }
  if (closed && qp.length > 1 && qp[0][0] === qp[qp.length - 1][0] && qp[0][1] === qp[qp.length - 1][1]) qp.pop();
  const imp = importance(
    qp.map(([x, y]) => [x / q, y / q]),
    closed,
  );
  const c: number[] = [];
  const z: number[] = [];
  let px = 0;
  let py = 0;
  qp.forEach(([x, y], i) => {
    c.push(x - px, y - py);
    px = x;
    py = y;
    const a = imp[i];
    z.push(a === Infinity ? Z_KEEP : Math.max(0, Math.min(Z_KEEP - 1, Math.round(Math.log2(Math.max(a, 1e-30)) * Z_SCALE) + Z_OFFSET)));
  });
  return { c, z };
}

/* ── Raster: the vector map drawn as a plain, clean SVG and rendered by sharp ── */

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The vector map as a fresh SVG in artboard units, `width` pixels wide (only what the vector map holds). */
export function vectorToSvg(map: VectorMap, width: number): string {
  const height = Math.max(1, Math.round((width * map.h) / map.w));
  const x = (lon: number) => (((lon + 180) / 360) * map.w).toFixed(3);
  const y = (lat: number) => (((90 - lat) / 180) * map.h).toFixed(3);
  const parts: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${map.w} ${map.h}">`];
  const ringD = (r: VectorRing, closed: boolean) => {
    let lx = 0;
    let ly = 0;
    let d = "";
    for (let i = 0; i < r.z.length; i++) {
      lx += r.c[2 * i];
      ly += r.c[2 * i + 1];
      d += `${i ? "L" : "M"}${x(lx / map.q)} ${y(ly / map.q)}`;
    }
    return closed ? d + "Z" : d;
  };
  for (const l of map.layers)
    for (const it of l.items) {
      const s = map.styles[it.s];
      const d = it.p.map((part) => part.map((r) => ringD(r, it.k === "a")).join("")).join("");
      const a: string[] = [`d="${d}"`];
      a.push(`fill="${it.k === "a" && s.f ? s.f : "none"}"`);
      if (s.fo !== undefined) a.push(`fill-opacity="${s.fo}"`);
      if (it.k === "a") a.push(`fill-rule="nonzero"`);
      if (s.s) {
        a.push(`stroke="${s.s}"`, `stroke-width="${s.sw ?? 1}"`);
        if (s.so !== undefined) a.push(`stroke-opacity="${s.so}"`);
        if (s.d?.length) a.push(`stroke-dasharray="${s.d.join(" ")}"`);
        if (s.lc) a.push(`stroke-linecap="${s.lc}"`);
        if (s.lj) a.push(`stroke-linejoin="${s.lj}"`);
      }
      if (s.o !== undefined) a.push(`opacity="${s.o}"`);
      parts.push(`<path ${a.join(" ")}/>`);
    }
  for (const t of map.labels) {
    const a = [`x="${x(t.at[0])}"`, `y="${y(t.at[1])}"`, `font-size="${t.size}"`, `fill="${t.f ?? "#000000"}"`];
    if (t.ff) a.push(`font-family="${esc(t.ff)}"`);
    if (t.fw) a.push(`font-weight="${t.fw}"`);
    if (t.fs) a.push(`font-style="${t.fs}"`);
    if (t.a) a.push(`text-anchor="${t.a}"`);
    if (t.ls) a.push(`letter-spacing="${t.ls}"`);
    if (t.o !== undefined) a.push(`opacity="${t.o}"`);
    if (t.r) a.push(`transform="rotate(${t.r} ${x(t.at[0])} ${y(t.at[1])})"`);
    parts.push(`<text ${a.join(" ")}>${esc(t.t)}</text>`);
  }
  parts.push("</svg>");
  return parts.join("\n");
}

/** The raster of a vector map (PNG, VECTOR_RASTER_WIDTH wide), for the rest of the pipeline. */
export async function rasterize(map: VectorMap, width = VECTOR_RASTER_WIDTH): Promise<Buffer> {
  const svg = Buffer.from(vectorToSvg(map, width));
  return sharp(svg, { limitInputPixels: false, density: 72 }).png({ compressionLevel: 6 }).toBuffer();
}
