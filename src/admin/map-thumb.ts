/**
 * A map drawn small for the Maps tab: its outline in its own colour (src/shared/outline.ts), or its pins as dots when
 * it holds only pins. Inline SVG, no image: the rows, the Grid view's tiles and the folder pane all use it. The path
 * is worked out once per saved version of the map (its blob SHA) and pin set, so redrawing the list costs nothing.
 */
import { OUTLINE_H, OUTLINE_W, outlinePath, pinDots } from "../shared/outline.ts";
import { pinColor, type PinFeature } from "../shared/pins.ts";
import type { RegionFeature } from "../shared/region.ts";
import { safeColor } from "./helpers.ts";

const SVGNS = "http://www.w3.org/2000/svg";

/** Outline paths by map id + blob SHA (a saved version never changes). */
const paths = new Map<string, string>();

function pathOf(id: string, sha: string, f: RegionFeature): string {
  const key = `${id}@${sha}`;
  let d = paths.get(key);
  if (d === undefined) {
    try {
      d = outlinePath(f);
    } catch {
      d = "";
    }
    paths.set(key, d);
  }
  return d;
}

const el = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>): SVGElementTagNameMap[K] => {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
};

/**
 * The thumbnail of a map: `cls` sets its size in CSS (the viewBox keeps the 160×100 shape). A map with neither parts
 * nor pins gets an empty dashed box, so the rows still line up.
 */
export function mapThumb(o: { id: string; sha: string; feature: RegionFeature | null; pins: readonly PinFeature[]; cls?: string }): SVGSVGElement {
  const svg = el("svg", { viewBox: `0 0 ${OUTLINE_W} ${OUTLINE_H}`, class: `mthumb ${o.cls ?? ""}`.trim(), "aria-hidden": "true", focusable: "false" });
  const f = o.feature;
  if (!f) {
    svg.classList.add("none");
    return svg;
  }
  const col = safeColor(f.properties.color);
  const d = pathOf(o.id, o.sha, f);
  if (d) {
    const op = typeof f.properties.fillOpacity === "number" ? Math.min(1, Math.max(0.25, f.properties.fillOpacity + 0.25)) : 0.6;
    svg.append(el("path", { d, fill: col, "fill-opacity": String(op), stroke: col, "stroke-width": "1.5", "fill-rule": "evenodd", "stroke-linejoin": "round", "vector-effect": "non-scaling-stroke" }));
    return svg;
  }
  const pins = o.pins.filter((p) => p.geometry.coordinates.every(Number.isFinite));
  const dots = pinDots(pins.map((p) => p.geometry.coordinates as [number, number]));
  if (!dots.length) {
    svg.classList.add("none");
    return svg;
  }
  // Dots grow in a small thumbnail so a row's 5 pins still read as dots.
  const r = o.cls?.includes("big") ? "4" : "11";
  dots.forEach(([x, y], i) => svg.append(el("circle", { cx: String(x), cy: String(y), r, fill: pinColor(pins[i].properties), class: "mthumb-dot" })));
  return svg;
}
