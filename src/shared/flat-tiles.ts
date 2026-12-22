/**
 * The close-up tile layer of a flat map on a 2D canvas (tile levels above 8192, see tiles.ts), for the flat embed
 * and the admin region editor. It finds the tiles under the view, loads them a few at a time (lower levels first, so
 * the 16384 tiles show while the 32768 ones load), keeps only TILE_BUDGET decoded and draws them over the map image.
 * What differs between the two is passed in: how a tile is loaded, which level the view wants, what to repaint, and
 * the element that gets `data-tiles` once everything under the view is there.
 */
import type { FlatView } from "./region.ts";
import { TILE_BUDGET, TILE_PARALLEL, TileCache, TileFailures, tileRect, tilesAt, tileUrl, type TileLevel } from "./tiles.ts";

/** Where the view is sampled to find its tiles, as fractions of its width and height: a 9×9 grid reaching just past the edges. */
const STEPS = [-0.15, 0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6, 1, 1.15];

export interface FlatTilesOptions<I extends CanvasImageSource> {
  /** The tile levels, smallest first. */
  levels: readonly TileLevel[];
  /** Fetches and decodes one tile. After a rejection it is asked for once more, then left out (see TileFailures). */
  load(url: string): Promise<I>;
  /** The level the view wants right now, or undefined for no tiles. Every level up to it is loaded. */
  want(): TileLevel | undefined;
  /** True: only draw the tiles that are in, load no more. */
  hold?(): boolean;
  /** Gets `data-tiles` = the wanted level's width once all tiles under the view are in. */
  stateEl: HTMLElement;
  /** A tile arrived, or one failed: repaint (the repaint calls `update` again for the next ones). */
  repaint(): void;
  /** False once the owner is gone (the editor dialog closed): nothing loads, and arriving tiles are dropped. */
  alive?(): boolean;
  /** An evicted tile's image is released (an ImageBitmap's close). */
  dispose?(img: I): void;
}

/** A canvas's CSS size, and the width its centre is in when less than the whole of it (`vw`). */
interface Size {
  w: number;
  h: number;
  vw?: number;
}

/** Points all over a view and just past its edges, its centre first, in image fractions (for tilesAt). `ky`: the map's height-to-width factor. */
export function flatPoints(view: FlatView, ky: number, { w, h, vw = w }: Size): [number, number][] {
  const pts: [number, number][] = [];
  for (const [fx, fy] of [[0.5, 0.5], ...STEPS.flatMap((a) => STEPS.map((b) => [a, b]))]) {
    const lon = view.cx + (fx * w - vw / 2) / view.k;
    const lat = view.cy - (fy * h - h / 2) / (view.k * ky);
    if (lat > 90 || lat < -90) continue;
    pts.push([(lon + 180) / 360, (90 - lat) / 180]);
  }
  return pts;
}

export function flatTiles<I extends CanvasImageSource>(o: FlatTilesOptions<I>) {
  type Tile = { img: I; level: number; c: number; r: number };
  const { levels } = o;
  const cache = new TileCache<Tile>(TILE_BUDGET, (t) => o.dispose?.(t.img));
  const keyOf = (l: number, c: number, r: number) => `${l}:${c}:${r}`;
  const flight = new Set<string>();
  const failures = new TileFailures(() => {
    if (!o.alive || o.alive()) o.repaint();
  });
  /** Index of the finest level that is drawn, -1 for none. */
  let topIdx = -1;
  const pick = (): TileLevel | undefined => {
    const t = o.want();
    topIdx = t ? levels.indexOf(t) : -1;
    return t;
  };
  return {
    /** Settles which levels `draw` shows (call before painting the map); `update` does it too. */
    refresh(): void {
      pick();
    },
    /** Draws the loaded tiles over the map image: `sx(lon, w)` is the screen x of a longitude, `y0` and `height` the map's top edge and height. */
    draw(g: CanvasRenderingContext2D, sx: (lon: number, w: number) => number, w: number, h: number, offsets: number[], span: number, y0: number, height: number): void {
      if (topIdx < 0) return;
      const shown = [...cache.entries()].map(([, t]) => t).filter((t) => t.level <= topIdx).sort((a, b) => a.level - b.level);
      for (const t of shown) {
        const [u0, v0, u1, v1] = tileRect(levels[t.level], t.c, t.r);
        const y = y0 + v0 * height;
        const th = (v1 - v0) * height;
        if (y > h || y + th < 0) continue;
        for (const offset of offsets) {
          const x = sx(-180 + offset, w) + u0 * span;
          const tw = (u1 - u0) * span;
          if (x > w || x + tw < 0) continue;
          g.drawImage(t.img, x, y, tw, th);
        }
      }
    },
    /**
     * Loads what the view is missing: `view` is its centre and scale, `ky` the map's height-to-width factor, `size` the
     * canvas's CSS size (`vw`: the width its centre is in, when less than the whole of it; read only if tiles are wanted).
     */
    update(view: FlatView, ky: number, size: () => Size): void {
      if (o.alive && !o.alive()) return;
      const top = pick();
      if (!top || o.hold?.()) return;
      const pts = flatPoints(view, ky, size());
      // Lower levels first.
      const need: [number, number, number][] = [];
      for (let li = 0; li <= topIdx; li++) for (const [c, r] of tilesAt(levels[li], pts)) need.push([li, c, r]);
      const missing: [number, number, number][] = [];
      for (const entry of need) {
        if (cache.get(keyOf(entry[0], entry[1], entry[2])) === undefined) missing.push(entry);
      }
      if (!missing.length && !flight.size) {
        o.stateEl.dataset.tiles = String(top.w);
        return;
      }
      const keep = new Set(need.map(([l, c, r]) => keyOf(l, c, r)));
      for (const [l, c, r] of missing) {
        if (flight.size >= TILE_PARALLEL) break;
        const key = keyOf(l, c, r);
        if (flight.has(key) || failures.blocked(key)) continue;
        flight.add(key);
        void o.load(tileUrl(levels[l], c, r)).then(
          (img) => {
            flight.delete(key);
            if (o.alive && !o.alive()) return o.dispose?.(img);
            failures.loaded(key);
            cache.set(key, { img, level: l, c, r }, keep);
            o.repaint();
          },
          () => {
            flight.delete(key);
            if (o.alive && !o.alive()) return;
            failures.failed(key);
            o.repaint();
          },
        );
      }
    },
  };
}
