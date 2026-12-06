/**
 * Drawing routes (see routes.ts), shared by the embed and the admin page's Pins tab: a canvas stroke in a kind's style
 * with its dark casing and arrowheads, and a small SVG sample of a kind's line for legends and lists. Needs a canvas
 * or a document (never runs in the Worker or the build).
 */
import { arrowMarks, lineStyle, type LineStyle, type RouteKind } from "./routes.ts";

type Pt = { x: number; y: number };
const SVGNS = "http://www.w3.org/2000/svg";
const CASING = "rgba(20,18,14,.55)";

/** Strokes runs of screen points in a kind's style at line width `width`; the dashes scale with `dashWidth` (the coloured line's width). */
export function strokeRuns(g: CanvasRenderingContext2D, runs: readonly Pt[][], style: LineStyle, width: number, color: string, dashWidth = width): void {
  if (!runs.length) return;
  g.lineWidth = width;
  g.strokeStyle = color;
  g.lineCap = style.cap;
  g.lineJoin = "round";
  g.setLineDash(style.dash.map((v) => (v * dashWidth) / style.width));
  g.beginPath();
  for (const run of runs) {
    if (run.length < 2) continue;
    g.moveTo(run[0].x, run[0].y);
    for (let i = 1; i < run.length; i++) g.lineTo(run[i].x, run[i].y);
  }
  g.stroke();
  g.setLineDash([]);
}

/** The dark casing under a route, so it reads on any map colour. */
export const strokeCasing = (g: CanvasRenderingContext2D, runs: readonly Pt[][], style: LineStyle, width: number): void => strokeRuns(g, runs, style, width + 2.4, CASING, width);

/** Arrowheads along the runs, pointing the way the route was drawn (army marches). */
export function drawArrows(g: CanvasRenderingContext2D, runs: readonly Pt[][], width: number, color: string, every = 90): void {
  const size = width * 2.2 + 3;
  for (const run of runs)
    for (const m of arrowMarks(run, every)) {
      g.save();
      g.translate(m.x, m.y);
      g.rotate(m.angle);
      g.beginPath();
      g.moveTo(size * 0.6, 0);
      g.lineTo(-size * 0.5, -size * 0.55);
      g.lineTo(-size * 0.5, size * 0.55);
      g.closePath();
      g.fillStyle = color;
      g.fill();
      g.lineWidth = 1.2;
      g.strokeStyle = "rgba(20,18,14,.7)";
      g.stroke();
      g.restore();
    }
}

/** A short sample of a kind's line (with its casing and, for marches, an arrowhead): legends, lists and the kind picker. */
export function lineSample(kind: RouteKind, color: string, width = 26): SVGSVGElement {
  const s = lineStyle(kind, 2);
  const svg = document.createElementNS(SVGNS, "svg");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", "12");
  svg.setAttribute("viewBox", `0 0 ${width} 12`);
  svg.setAttribute("aria-hidden", "true");
  const end = s.arrows ? width - 7 : width - 2;
  const line = (stroke: string, w: number) => {
    const l = document.createElementNS(SVGNS, "line");
    for (const [k, v] of Object.entries({ x1: "2", y1: "6", x2: String(end), y2: "6", stroke, "stroke-width": String(w), "stroke-linecap": s.cap })) l.setAttribute(k, v);
    if (s.dash.length) l.setAttribute("stroke-dasharray", s.dash.join(" "));
    return l;
  };
  svg.append(line(CASING, s.width + 2.2), line(color, s.width));
  if (s.arrows) {
    const a = document.createElementNS(SVGNS, "path");
    a.setAttribute("d", `M${end - 1} 2.5L${width - 1.5} 6L${end - 1} 9.5Z`);
    a.setAttribute("fill", color);
    a.setAttribute("stroke", CASING);
    svg.append(a);
  }
  return svg;
}
