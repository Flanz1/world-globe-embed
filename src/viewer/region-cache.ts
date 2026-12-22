/**
 * The flat map's region layer, kept on a canvas of its own. Painting every part, border and hatch is the slow part
 * of a flat frame, and most frames don't change it: a tile arriving, the legend resizing, pins or routes loading,
 * a label moving. Those now copy the cached layer; it is repainted only when the region, the view or the canvas size
 * changes. While a drag or a wheel or pinch zoom is under way the cached layer is moved or scaled into place instead,
 * and painted properly once the view settles.
 */

/** The flat view: centre (map-image lon/lat) and CSS px per degree of longitude. */
export interface LayerView {
  cx: number;
  cy: number;
  k: number;
}

/** What a painted layer depends on. `spec` is compared by identity (a new region, or a layer switch, makes a new one). */
export interface LayerKey extends LayerView {
  spec: unknown;
  dim: boolean;
  /** Canvas size in device px, and device px per CSS px. */
  w: number;
  h: number;
  d: number;
}

export const sameLayer = (a: LayerKey | null, b: LayerKey): boolean =>
  !!a && a.spec === b.spec && a.dim === b.dim && a.cx === b.cx && a.cy === b.cy && a.k === b.k && a.w === b.w && a.h === b.h && a.d === b.d;

/**
 * Where a layer painted for view `from` lands for view `to`, as a scale `s` and an offset in device px: a pixel at
 * (x, y) in the layer goes to (s·x + tx, s·y + ty). `w`, `h` are the canvas's CSS size, `ky` the map's vertical scale.
 */
export function layerBlit(from: LayerView, to: LayerView, w: number, h: number, d: number, ky: number): { s: number; tx: number; ty: number } {
  const s = to.k / from.k;
  return {
    s,
    tx: d * ((w / 2) * (1 - s) + (from.cx - to.cx) * to.k),
    ty: d * ((h / 2) * (1 - s) + (to.cy - from.cy) * to.k * ky),
  };
}

type Ctx2D = Pick<CanvasRenderingContext2D, "setTransform" | "clearRect" | "drawImage">;
type LayerCanvas = { width: number; height: number; getContext(id: "2d"): CanvasRenderingContext2D | null; addEventListener(type: "contextrestored", listener: () => void): void };

/** `restored`: the browser dropped the layer's picture (a GPU reset) and gave a blank one back, so it needs painting again. */
export function makeRegionLayer(restored: () => void = () => {}, create: () => LayerCanvas = () => document.createElement("canvas")) {
  let cv: LayerCanvas | null = null;
  let key: LayerKey | null = null;
  return {
    /**
     * Draws the region onto `g` (which is left with an identity transform): copied from the cache when nothing it
     * depends on changed, else painted again with `paint` (given a context scaled to CSS px). True when it repainted.
     */
    draw(g: Ctx2D, k: LayerKey, paint: (lg: CanvasRenderingContext2D) => void): boolean {
      let painted = false;
      if (!sameLayer(key, k)) {
        if (!cv) {
          cv = create();
          cv.addEventListener("contextrestored", () => {
            key = null;
            restored();
          });
        }
        if (cv.width !== k.w || cv.height !== k.h) {
          cv.width = k.w;
          cv.height = k.h;
        }
        const lg = cv.getContext("2d");
        if (!lg) return false;
        lg.setTransform(1, 0, 0, 1, 0, 0);
        lg.clearRect(0, 0, k.w, k.h);
        lg.setTransform(k.d, 0, 0, k.d, 0, 0);
        paint(lg);
        key = { ...k };
        painted = true;
      }
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.drawImage(cv as CanvasImageSource, 0, 0);
      return painted;
    },
    /**
     * During a drag or a zoom: draws the cached layer scaled and moved to view `to`, without repainting. False (nothing
     * drawn) when there is no layer for this region, canvas size and look, or the view has wrapped round since.
     */
    blit(g: Ctx2D, to: LayerView, spec: unknown, dim: boolean, cw: number, ch: number, d: number, ky: number): boolean {
      if (!cv || !key || key.spec !== spec || key.dim !== dim || key.w !== cw || key.h !== ch || key.d !== d || Math.abs(key.cx - to.cx) > 360) return false;
      const { s, tx, ty } = layerBlit(key, to, cw / d, ch / d, d, ky);
      // Only moved: by whole pixels, so its thin borders stay sharp.
      if (s === 1) g.setTransform(1, 0, 0, 1, Math.round(tx), Math.round(ty));
      else g.setTransform(s, 0, 0, s, tx, ty);
      g.drawImage(cv as CanvasImageSource, 0, 0);
      g.setTransform(1, 0, 0, 1, 0, 0);
      return true;
    },
    /** Forget the layer (the canvas was lost, or the region went). */
    clear(): void {
      key = null;
    },
  };
}
