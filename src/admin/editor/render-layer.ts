/** A picture kept for as long as what it was painted from stays the same (render.ts), so a frame that changes something else copies it instead of painting it again. */

export interface KeptLayer {
  /** The canvas holding the picture painted for `key`, or null when that one isn't kept. */
  get: (key: readonly unknown[]) => HTMLCanvasElement | null;
  /** Keeps what `paint` puts on an empty canvas of `like`'s size as the picture for `key`. */
  set: (key: readonly unknown[], like: HTMLCanvasElement, paint: (g: CanvasRenderingContext2D) => void) => HTMLCanvasElement;
}

export function keptLayer(): KeptLayer {
  let kept: { key: readonly unknown[]; canvas: HTMLCanvasElement } | null = null;
  return {
    get: (key) => (kept && kept.key.length === key.length && kept.key.every((v, i) => Object.is(v, key[i])) ? kept.canvas : null),
    set: (key, like, paint) => {
      const canvas = kept?.canvas ?? document.createElement("canvas");
      if (canvas.width !== like.width || canvas.height !== like.height) {
        canvas.width = like.width;
        canvas.height = like.height;
      }
      const g = canvas.getContext("2d")!;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, canvas.width, canvas.height);
      paint(g);
      kept = { key, canvas };
      return canvas;
    },
  };
}
