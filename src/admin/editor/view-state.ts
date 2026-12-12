/** The editor's view of the flat map: where it looks, how big the canvas is, and what the status line last measured. */
import type { Parts } from "./model.ts";

/** Where the map looks: the centre (lon, lat) and the zoom (screen px per degree of longitude). */
export interface View {
  cx: number;
  cy: number;
  k: number;
}

export interface ViewState {
  view: View;
  /** The user moved or zoomed the map, so a resize no longer refits it. */
  touched: boolean;
  /**
   * The canvas's CSS size, cached: reading clientWidth in sx()/sy() forced a layout per vertex (seconds per frame at
   * 2,000 vertices). vw: the width left visible beside the floating inspector (wide screens); the view centres in that.
   */
  cssSize: { w: number; h: number; vw: number };
  /** The whole-map fit, for the zoom percentage (100% = the whole map fits). */
  fullFit: { w: number; h: number; k: number };
  /** The area last shown in the status line (km²), and the parts it was measured for (measured again only when they change). */
  lastArea: number;
  areaOf: Parts | null;
}

export function createViewState(): ViewState {
  return { view: { cx: 0, cy: 0, k: 1 }, touched: false, cssSize: { w: 1, h: 1, vw: 1 }, fullFit: { w: 0, h: 0, k: 1 }, lastArea: -1, areaOf: null };
}
