/**
 * Paints the globe's region overlay off the main thread. The overlay (the patch round the region, or the whole world at
 * up to 8192×4096) is rasterised here, so painting every part's fill, hatching and borders never blocks dragging or
 * zooming; the page only uploads the finished bitmap as a texture. The picture is painted upside down: an ImageBitmap
 * upload ignores flipY.
 *
 * Messages in: { id, W, area, layers?, lineWidth, dim } per paint: the `area` to paint of a world picture `W` wide (see
 * overlay-patch.ts; the layers are sent only when they changed). Message out: { id, bitmap } with the finished paint.
 */
import type { PaintLayer } from "../shared/raster.ts";
import type { Area } from "../shared/raster-trace.ts";
import { paintOverlay } from "./overlay-patch.ts";

let off: OffscreenCanvas | null = null;
let layers: PaintLayer[] = [];

type Msg = { id: number; W: number; area: Required<Area>; layers?: PaintLayer[]; lineWidth: number; dim: boolean };

self.onmessage = (e: MessageEvent<Msg>) => {
  const m = e.data;
  if (m.layers) layers = m.layers;
  const { w, h } = m.area;
  if (!off || off.width !== w || off.height !== h) off = new OffscreenCanvas(w, h);
  const g = off.getContext("2d")!;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, w, h);
  g.setTransform(1, 0, 0, -1, 0, h);
  paintOverlay(g, layers, m.W, m.area, m);
  const bitmap = off.transferToImageBitmap();
  (self as unknown as Worker).postMessage({ id: m.id, bitmap }, [bitmap]);
};
