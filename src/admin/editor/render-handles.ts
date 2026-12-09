/** The editor's vertex handles (render.ts): the selected border's points and midpoints, and every ring's (thinned on dense rings, diamonds where glued). */
import type { Position } from "../../shared/geo.ts";
import { vkey, type History, type Parts } from "./model.ts";
import type { ToolState } from "./tool-state.ts";

const HANDLE = 5;
export const SNAP_COLOUR = "#4dd0e1";

export interface RenderHandlesOptions {
  /** The canvas's context. */
  g: CanvasRenderingContext2D;
  hist: History;
  tsel: ToolState;
  sx: (lon: number) => number;
  sy: (lat: number) => number;
  size: () => { w: number; h: number; vw: number };
  glue: () => { glued: Set<string> };
  parts: () => Parts;
}

export interface RenderHandles {
  drawHandles: (offs: number[]) => void;
  drawLineHandles: (offs: number[]) => void;
}

export function createRenderHandles(host: RenderHandlesOptions): RenderHandles {
  const { g, hist, tsel, sx, sy, size, glue, parts } = host;
  function drawLineHandles(offs: number[]): void {
    g.save();
    g.fillStyle = "#fff";
    g.strokeStyle = "#000";
    (hist.state.lines ?? []).forEach((line, l) => {
      if (l !== tsel.selLine) return;
      for (let k = 0; k + 1 < line.length; k++) {
        g.save();
        g.fillStyle = "rgba(255,255,255,.55)";
        for (const off of offs) {
          g.beginPath();
          g.arc(sx((line[k][0] + line[k + 1][0]) / 2 + off), sy((line[k][1] + line[k + 1][1]) / 2), 3, 0, Math.PI * 2);
          g.fill();
          g.stroke();
        }
        g.restore();
      }
      for (const pt of line)
        for (const off of offs) {
          g.fillRect(sx(pt[0] + off) - HANDLE / 2, sy(pt[1]) - HANDLE / 2, HANDLE, HANDLE);
          g.strokeRect(sx(pt[0] + off) - HANDLE / 2, sy(pt[1]) - HANDLE / 2, HANDLE, HANDLE);
        }
    });
    g.restore();
  }
  /** Rings with more vertices than this get thinned handles (see drawHandles). */
  const DENSE_RING = 1500;
  const MIN_HANDLE_GAP = 5;
  const MIN_MIDPOINT_EDGE = 14;
  /** Bounds of each ring [west, south, east, north], kept for as long as the ring object lives (rings are never mutated). */
  const ringBoxes = new WeakMap<Position[], [number, number, number, number]>();
  function ringBox(ring: Position[]): [number, number, number, number] {
    let b = ringBoxes.get(ring);
    if (!b) {
      b = [Infinity, Infinity, -Infinity, -Infinity];
      for (const [x, y] of ring) {
        if (x < b[0]) b[0] = x;
        if (x > b[2]) b[2] = x;
        if (y < b[1]) b[1] = y;
        if (y > b[3]) b[3] = y;
      }
      ringBoxes.set(ring, b);
    }
    return b;
  }
  function drawHandles(offs: number[]): void {
    const { w, h: hh } = size();
    const glued = glue().glued;
    const vis = (x: number, y: number) => x > -10 && x < w + 10 && y > -10 && y < hh + 10;
    g.save();
    parts().forEach((rings, p) =>
      rings.forEach((ring, r) => {
        const n = ring.length;
        // A ring that's entirely off screen (in every copy of the map) has no handle to draw: skip its whole loop
        // (a part you aren't dragging, a long way off, costs nothing per frame).
        const [bw, bs, be, bn] = ringBox(ring);
        const top = sy(bn) - 10;
        const bottom = sy(bs) + 10;
        if (bottom < 0 || top > hh || !offs.some((off) => sx(be + off) + 10 >= 0 && sx(bw + off) - 10 <= w)) return;
        // Midpoints first (under the vertices).
        g.fillStyle = "rgba(255,255,255,.55)";
        g.strokeStyle = "rgba(0,0,0,.6)";
        g.lineWidth = 1;
        // A big ring (a combined map's coastline) has more handles than pixels when zoomed out: draw
        // one every few pixels, and no midpoints on edges too short to grab. Every vertex is still hit-testable.
        const dense = n > DENSE_RING;
        for (let i = 0; i < n; i++) {
          const a = ring[i];
          const b = ring[(i + 1) % n];
          if (dense && Math.hypot(sx(b[0]) - sx(a[0]), sy(b[1]) - sy(a[1])) < MIN_MIDPOINT_EDGE) continue;
          const mx = (a[0] + b[0]) / 2;
          const my = (a[1] + b[1]) / 2;
          for (const off of offs) {
            const x = sx(mx + off);
            const y = sy(my);
            if (!vis(x, y)) continue;
            g.beginPath();
            g.arc(x, y, 3, 0, Math.PI * 2);
            g.fill();
            g.stroke();
          }
        }
        let lastX = -Infinity;
        let lastY = -Infinity;
        for (let i = 0; i < n; i++) {
          const key = tsel.selection.size > 0 || glued.size > 0 ? vkey({ p, r, i }) : "";
          const sel = tsel.selection.size > 0 && tsel.selection.has(key);
          if (dense && !sel && !(glued.size > 0 && glued.has(key))) {
            const x0 = sx(ring[i][0]);
            const y0 = sy(ring[i][1]);
            if (Math.abs(x0 - lastX) < MIN_HANDLE_GAP && Math.abs(y0 - lastY) < MIN_HANDLE_GAP) continue;
            lastX = x0;
            lastY = y0;
          }
          g.fillStyle = sel ? "#ffd400" : "#ffffff";
          g.strokeStyle = "#000";
          const stuck = glued.size > 0 && glued.has(key);
          for (const off of offs) {
            const x = sx(ring[i][0] + off);
            const y = sy(ring[i][1]);
            if (!vis(x, y)) continue;
            if (stuck) {
              // Attached to another part's vertex: a diamond in the snap colour (moves with it).
              const d = HANDLE / 2 + 1.5 + (sel ? 1 : 0);
              g.save();
              g.fillStyle = sel ? "#ffd400" : SNAP_COLOUR;
              g.beginPath();
              g.moveTo(x, y - d);
              g.lineTo(x + d, y);
              g.lineTo(x, y + d);
              g.lineTo(x - d, y);
              g.closePath();
              g.fill();
              g.stroke();
              g.restore();
              continue;
            }
            g.fillRect(x - HANDLE / 2 - (sel ? 1 : 0), y - HANDLE / 2 - (sel ? 1 : 0), HANDLE + (sel ? 2 : 0), HANDLE + (sel ? 2 : 0));
            g.strokeRect(x - HANDLE / 2 - (sel ? 1 : 0), y - HANDLE / 2 - (sel ? 1 : 0), HANDLE + (sel ? 2 : 0), HANDLE + (sel ? 2 : 0));
          }
        }
      }),
    );
    g.restore();
  }

  return { drawHandles, drawLineHandles };
}
