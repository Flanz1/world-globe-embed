import type { LegendPosition } from "../shared/region.ts";

/**
 * The left-edge stack (top-left on phones, or configured corner via LegendPosition) of "what's shown" panels in the
 * embed: the region legend (with its layer toggles) and the pin kind filter sit in one column so they never overlap.
 * The first caller creates it; styled in shared/page.ts.
 */
export function leftStack(stage: HTMLElement): HTMLElement {
  let s = stage.querySelector<HTMLElement>(":scope > .rstack");
  if (!s) {
    s = document.createElement("div");
    s.className = "rstack";
    stage.append(s);
  }
  return s;
}

/** Moves the embed's legend stack to the requested corner (default: "left"). */
export function setStackPosition(stage: HTMLElement, pos?: LegendPosition): void {
  const s = leftStack(stage);
  if (!pos || pos === "left") delete s.dataset.pos;
  else s.dataset.pos = pos;
}

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Shared SVG overlay for leader lines and callout anchor dots (z-index: 1), strictly below `.wpins` (z-index: 2)
 * and label/callout text pills (z-index: 3), so leader lines emerge cleanly from behind pin icons.
 */
export function leaderSvg(stage: HTMLElement): SVGSVGElement {
  let svg = stage.querySelector<SVGSVGElement>(":scope > svg.rleaders");
  if (!svg) {
    svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "rleaders");
    svg.setAttribute("aria-hidden", "true");
    const canvas = stage.querySelector("#globe");
    if (canvas?.nextSibling) stage.insertBefore(svg, canvas.nextSibling);
    else stage.append(svg);
  }
  return svg;
}
