/**
 * The flat viewer's grid: the globe's 15° lines (after padding and shift) drawn where they fall on the map image, and
 * the grid button that turns them on and off (and the grid's legend with them). flat.ts asks whether it is on when it
 * paints, and sets it when a bfcache restore or the admin preview changes it; the on/off state stays private here.
 */
import { clampPadding } from "../shared/params.ts";
import { globeToImage } from "../shared/geo.ts";
import type { ViewerConfig } from "../shared/types.ts";

export interface FlatGridOptions {
  g: CanvasRenderingContext2D;
  /** The slot's grid and legend settings, and the padding and shift the grid follows (the admin preview changes them live). */
  cfg: Pick<ViewerConfig, "grid" | "legend" | "north" | "south" | "shift">;
  /** Canvas CSS x of a map-image longitude, for a canvas `w` wide (the current view). */
  sx: (lon: number, w: number) => number;
  /** Canvas CSS y of a map-image latitude, for a canvas `h` tall (the current view). */
  sy: (lat: number, h: number) => number;
  /** Asks for a frame. */
  schedule: () => void;
}

export interface FlatGrid {
  on: () => boolean;
  /** Turns the grid on or off (and updates its button and legend); the caller schedules the frame. */
  set: (on: boolean) => void;
  /** Draws the grid over a canvas `w`×`h` CSS pixels, on each copy of the map at `offsets` (degrees). */
  draw: (w: number, h: number, offsets: number[]) => void;
}

export function createFlatGrid(o: FlatGridOptions): FlatGrid {
  const { g, cfg, sx, sy, schedule } = o;

  let gridOn = cfg.grid;
  const btnGrid = document.getElementById("btn-grid");
  const legend = document.getElementById("legend");
  const applyGrid = () => {
    btnGrid?.setAttribute("aria-pressed", String(gridOn));
    if (legend) legend.hidden = !(gridOn && cfg.legend);
  };
  applyGrid();
  btnGrid?.addEventListener("click", () => {
    gridOn = !gridOn;
    applyGrid();
    schedule();
  });

  /** The globe's grid (15°, after padding and shift), drawn where it falls on the map image. */
  function drawGrid(w: number, h: number, offsets: number[]): void {
    const { north, south } = clampPadding(cfg.north, cfg.south);
    const f = { north, south, shift: cfg.shift };
    g.save();
    g.lineWidth = 1;
    for (let lat = -75; lat <= 75; lat += 15) {
      const il = globeToImage([0, lat], f)[1];
      if (il < -90 || il > 90) continue;
      g.strokeStyle = lat === 0 ? "rgba(232,196,74,.7)" : lat % 30 === 0 ? "rgba(201,169,78,.35)" : "rgba(201,169,78,.18)";
      g.beginPath();
      g.moveTo(0, sy(il, h));
      g.lineTo(w, sy(il, h));
      g.stroke();
    }
    for (let lon = -180; lon < 180; lon += 15) {
      const x0 = globeToImage([lon, 0], f)[0];
      g.strokeStyle = lon === 0 ? "rgba(232,80,80,.6)" : lon % 30 === 0 ? "rgba(201,169,78,.35)" : "rgba(201,169,78,.18)";
      for (const off of [...offsets, offsets[offsets.length - 1] + 360]) {
        const x = sx(x0 + off, w);
        g.beginPath();
        g.moveTo(x, sy(90, h));
        g.lineTo(x, sy(-90, h));
        g.stroke();
      }
    }
    g.restore();
  }

  return {
    on: () => gridOn,
    set: (on) => {
      gridOn = on;
      applyGrid();
    },
    draw: drawGrid,
  };
}
