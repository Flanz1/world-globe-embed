/** What the editor's base map (base-map.ts) has loaded so far. */
export interface BaseMapState {
  /** The best image tier loaded so far (null until the first arrives), and its width. */
  img: HTMLImageElement | null;
  imgW: number;
  /** A sharper tier is loading. */
  upgrading: boolean;
  /** Bumped whenever a tile arrives or goes, so the backdrop is painted again. */
  tileVersion: number;
}

export function createBaseMapState(): BaseMapState {
  return { img: null, imgW: 0, upgrading: false, tileVersion: 0 };
}
