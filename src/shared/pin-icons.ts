/** Pin icons: line drawings in a 24×24 box, built as SVG elements (never from strings of markup). Uses the DOM. */
import { onColour } from "./embed-theme.ts";
import type { PinKind } from "./pins.ts";

/** Path data per kind; each string is one stroked path. */
export const PIN_ICON_PATHS: Record<PinKind, string[]> = {
  city: ["M4 20V9h6v11", "M10 20V4h6v16", "M16 20v-8h4v8", "M3 20h18"],
  town: ["M4 11 12 4l8 7", "M6 10v10h12V10", "M10 20v-5h4v5"],
  fortress: ["M5 20V8h3v2h2V8h4v2h2V8h3v12", "M3 20h18", "M10 20v-4a2 2 0 0 1 4 0v4"],
  port: ["M12 3a2 2 0 1 0 0 4a2 2 0 0 0 0-4Z", "M12 7v14", "M5 13a7 7 0 0 0 14 0", "M8 11h8"],
  temple: ["M3 9 12 4l9 5H3Z", "M5 9v9", "M10 9v9", "M14 9v9", "M19 9v9", "M3 20h18"],
  ruin: ["M7 20h10", "M9 20V8h6v5l-2 2 2 5"],
  battle: ["M5.5 5.5 18.5 18.5", "M18.5 5.5 5.5 18.5", "M4 15.5 8.5 20", "M15.5 20 20 15.5"],
  siege: ["M4 20h16", "M6 20V10h3v2h6v-2h3v10", "M10 20v-4a2 2 0 0 1 4 0v4", "M12 4v4", "M10 6l2-2 2 2"],
  raid: ["M12 3.5c2.2 2.8 5 5.4 5 9a5 5 0 1 1-10 0c0-2 1-3.8 2.4-5.2.3 1.4 1.2 2.2 2.2 2.2 0-2 .6-4 .4-6Z"],
  army: ["M7 4v16", "M7 5h10.5l-2.5 3.5 2.5 3.5H7"],
  landmark: ["M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.5 2.9 1-6.1L3.1 9.5l6.1-.9L12 3Z"],
  mountain: ["M3 20 10 7l4 6 2-3 5 10H3Z"],
  other: ["M12 8a4 4 0 1 0 0 8a4 4 0 0 0 0-8Z"],
};

const NS = "http://www.w3.org/2000/svg";

/** An inline <svg> of the kind's icon, drawn in `currentColor`. */
export function pinIcon(kind: PinKind, size = 14): SVGSVGElement {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.75");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of PIN_ICON_PATHS[kind]) {
    const p = document.createElementNS(NS, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
}

/** Light or dark ink for a marker background colour: whichever has the higher WCAG contrast on it. */
export function inkFor(hex: string): string {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h.slice(0, 6);
  return /^[0-9a-f]{6}$/i.test(full) ? onColour(`#${full}`) : "#ffffff";
}
