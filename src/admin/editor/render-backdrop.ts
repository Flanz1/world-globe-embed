/** What the editor paints on its cached background layer (render.ts) besides the map: the grid and the coastline. */
import { globeToImage } from "../../shared/geo.ts";
import { wrapsRound } from "./coast.ts";
import type { SnapPrefs } from "./snap-prefs.ts";
import type { ViewState } from "./view-state.ts";

/** The map's coastline, drawn while coast snapping is on. */
const COAST_COLOUR = "rgba(255,196,64,.8)";

export interface RenderBackdropOptions {
  size: () => { w: number; h: number; vw: number };
  /** The slot's padding and shift. */
  frame: { north: number; south: number; shift: number };
  sy: (lat: number) => number;
  sx: (lon: number) => number;
  prefs: SnapPrefs;
  cam: ViewState;
  nearest: (lon: number, near: number) => number;
}

export interface RenderBackdrop {
  drawCoast: (g: CanvasRenderingContext2D, offs: number[]) => void;
  drawGrid: (g: CanvasRenderingContext2D, offs: number[]) => void;
}

export function createRenderBackdrop(host: RenderBackdropOptions): RenderBackdrop {
  const { size, frame, sy, sx, prefs, cam, nearest } = host;
  /** The grid, on the background layer g. */
  function drawGrid(g: CanvasRenderingContext2D, offs: number[]): void {
    const { w } = size();
    g.save();
    g.lineWidth = 1;
    for (let lat = -75; lat <= 75; lat += 15) {
      const il = globeToImage([0, lat], frame)[1];
      if (il < -90 || il > 90) continue;
      g.strokeStyle = lat === 0 ? "rgba(232,196,74,.7)" : "rgba(201,169,78,.3)";
      g.beginPath();
      g.moveTo(0, sy(il));
      g.lineTo(w, sy(il));
      g.stroke();
    }
    for (let lon = -180; lon < 180; lon += 15) {
      const x0 = globeToImage([lon, 0], frame)[0];
      g.strokeStyle = lon === 0 ? "rgba(232,80,80,.65)" : "rgba(201,169,78,.3)";
      for (const off of offs) {
        g.beginPath();
        g.moveTo(sx(x0 + off), sy(90));
        g.lineTo(sx(x0 + off), sy(-90));
        g.stroke();
      }
    }
    g.restore();
  }

  /** Coast lines on screen, simplified to about a pixel, on the background layer g. */
  function drawCoast(g: CanvasRenderingContext2D, offs: number[]): void {
    if (!prefs.coast) return;
    const tol = 1 / cam.view.k;
    const { w, h: hgt } = size();
    g.save();
    g.lineWidth = 1;
    g.strokeStyle = COAST_COLOUR;
    g.setLineDash([]);
    g.beginPath();
    for (const r of prefs.coast.ringsAt(tol)) {
      const [west, south, east, north] = r.box;
      if (sy(north) > hgt || sy(south) < 0) continue;
      for (const off of offs) {
        if (sx(east + off) < 0 || sx(west + off) > w) continue;
        r.pts.forEach(([x, y], i) => (i ? g.lineTo(sx(x + off), sy(y)) : g.moveTo(sx(x + off), sy(y))));
        // An open coast line has no closing edge; one right round the globe closes on its start one turn on.
        if (wrapsRound(r)) {
          const [x0, y0] = r.pts[0];
          g.lineTo(sx(nearest(x0, r.pts[r.pts.length - 1][0]) + off), sy(y0));
        } else if (!r.open) g.closePath();
      }
    }
    g.stroke();
    g.restore();
  }

  return { drawCoast, drawGrid };
}
