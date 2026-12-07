/**
 * The editor's gap and sliver marker and bar (the maths is in spot.ts): a ring round the spot on the canvas, and a
 * small bar at the map's top left with what the spot is, Snap to neighbour and Hide marker.
 */
import type { HealthSpot } from "../../shared/health.ts";
import { h } from "../dom.ts";
import type { SpotFocus } from "./spot.ts";

/**
 * The marker: a ring round a small spot, a box round a long one, light on dark so it shows on any map colour.
 * Drawn on the editor's canvas, once per copy of the world in view (`offs`).
 */
export function drawSpotRing(g: CanvasRenderingContext2D, spot: Pick<HealthSpot, "at" | "bounds">, sx: (lon: number) => number, sy: (lat: number) => number, offs: readonly number[], k: number, ky: number): void {
  const [w, s, e, n] = spot.bounds;
  const bw = (e - w) * k;
  const bh = (n - s) * k * ky;
  const long = Math.max(bw, bh) > LONG_PX;
  const r = Math.max(22, 0.5 * Math.hypot(bw, bh)) + 14;
  g.save();
  for (const off of offs) {
    const trace = () => {
      g.beginPath();
      if (long) g.roundRect(sx(w + off) - 10, sy(n) - 10, bw + 20, bh + 20, 12);
      else g.arc(sx(spot.at[0] + off), sy(spot.at[1]), r, 0, Math.PI * 2);
    };
    trace();
    g.lineWidth = 5;
    g.strokeStyle = "rgba(0,0,0,.65)";
    g.stroke();
    g.lineWidth = 2.5;
    g.strokeStyle = "#ffd54f";
    g.setLineDash([8, 5]);
    g.stroke();
    g.setLineDash([]);
  }
  g.restore();
}

/** A spot longer than this on screen (px) gets a box instead of a ring round its middle. */
const LONG_PX = 160;

export interface SpotBar {
  el: HTMLElement;
  /** Whether the ring is still shown. */
  shown: () => boolean;
  /** Greys the Snap button out (with the reason) or re-enables it. */
  setSnap: (why: string) => void;
}

/** The bar at the map's top left: what the spot is, Snap to neighbour and Hide marker. */
export function createSpotBar(spot: SpotFocus, o: { snap: () => void; onHide: () => void }): SpotBar {
  let shown = true;
  const snap = h("button", { type: "button", className: "ghost", textContent: "Snap to neighbour", dataset: { act: "spot-snap" }, onclick: o.snap });
  // Its name says what it does next (Hide marker / Show marker), so it isn't also a pressed toggle.
  const hide = h("button", { type: "button", className: "ghost", textContent: "Hide marker", dataset: { act: "spot-hide" } });
  const text = h("span", { className: "ed-spot-text", textContent: spot.text ?? (spot.kind === "gap" ? "A gap between borders." : "A thin overlap of borders.") });
  const el = h("div", { className: "ed-spot-bar", role: "group", ariaLabel: spot.kind === "gap" ? "Gap to fix" : "Sliver to fix", dataset: { spot: spot.kind } }, text, h("span", { className: "ed-spot-act" }, snap, hide));
  for (const t of ["pointerdown", "mousedown", "wheel"] as const) el.addEventListener(t, (e) => e.stopPropagation());
  hide.addEventListener("click", () => {
    shown = !shown;
    hide.textContent = shown ? "Hide marker" : "Show marker";
    o.onHide();
  });
  return {
    el,
    shown: () => shown,
    setSnap: (why) => {
      snap.disabled = !!why;
      snap.title = why || "Moves the vertices near the spot onto the neighbour's border (one undo step)";
    },
  };
}
