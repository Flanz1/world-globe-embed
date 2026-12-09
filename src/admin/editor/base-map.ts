/**
 * The editor's base map under the parts: the map image (2048, then a sharper tier as the view zooms in) and the
 * close-up tiles past 8192, only those under the view.
 */
import { TEXTURE_WIDTHS, type MapMeta, type TextureWidth } from "../../shared/types.ts";
import { deviceLimit, nextTier } from "../../shared/tiers.ts";
import { loadMapImage } from "../images.ts";
import { SITE } from "../dom.ts";
import { flatTiles } from "../../shared/flat-tiles.ts";
import { TILE_LEVELS, levelFor, type TileLevel } from "../../shared/tiles.ts";
import type { ViewState } from "./view-state.ts";
import type { BaseMapState } from "./base-map-state.ts";

export interface BaseMapHost {
  map: MapMeta | undefined;
  dlg: HTMLDialogElement;
  cam: ViewState;
  baseMap: BaseMapState;
  setMsg: (text: string, kind?: "muted" | "error" | "ok") => void;
  draw: () => void;
}

/** Starts loading the map image and sets up the tiles; maybeUpgrade loads a sharper tier when the view needs one. */
export function createBaseMap(host: BaseMapHost) {
  const { map, dlg, cam, baseMap, setMsg, draw } = host;
  /* ── Map image: 2048, then 4096 when zoomed far in, then 8192 when zoomed in further (then tiles) ── */
  if (map)
    void loadMapImage(map, 2048).then(
      (i) => {
        // A sharper image that came first (zoomed in at open) stays.
        if (!dlg.isConnected || baseMap.imgW > 2048) return;
        baseMap.img = i;
        baseMap.imgW = 2048;
        draw();
      },
      () => {
        if (dlg.isConnected) setMsg("The base map image isn't deployed yet; you can still draw.", "error");
      },
    );
  function maybeUpgrade(): void {
    if (!map || baseMap.upgrading || !dlg.isConnected) return;
    const need = 360 * cam.view.k * (window.devicePixelRatio || 1);
    const want = need >= 6000 ? 8192 : need >= 3000 ? 4096 : 2048;
    const pick = nextTier(TEXTURE_WIDTHS.filter((w) => map.sizes[`${w}`]).map((w) => ({ w, url: "" })), baseMap.imgW, want, deviceLimit(false));
    if (!pick) return;
    const w = pick.w as TextureWidth;
    baseMap.upgrading = true;
    void loadMapImage(map, w).then(
      (i) => {
        baseMap.upgrading = false;
        if (!dlg.isConnected) return;
        baseMap.img = i;
        baseMap.imgW = w;
        draw();
        maybeUpgrade(); // 8192 after 4096, if still zoomed in that far
      },
      () => {}, // keep the current image and stop upgrading
    );
  }

  /* ── Close-up tiles past 8192 (16384, then 32768), only those under the view, as in the flat embed ── */
  const tileLevels: TileLevel[] = map
    ? TILE_LEVELS.flatMap((w) => {
        const l = map.tiles?.[`${w}`];
        return l ? [{ ...l, url: new URL(l.url, SITE).href }] : [];
      })
    : [];
  const tiles = flatTiles<HTMLImageElement>({
    levels: tileLevels,
    // Not through images.ts's cache, which keeps everything: only TILE_BUDGET tiles stay in memory.
    load: (url) => {
      const im = new Image();
      im.src = url;
      return im.decode().then(() => im);
    },
    // Once any tile level is wanted, go all the way to the finest one (16384 shows while 32768 loads),
    // whatever the screen: tracing borders wants the sharpest map, not the one that just fills the pixels.
    want: () => (tileLevels.length && baseMap.imgW >= 8192 && levelFor(tileLevels, 360 * cam.view.k * Math.min(2, window.devicePixelRatio || 1)) ? tileLevels[tileLevels.length - 1] : undefined),
    stateEl: dlg,
    repaint: () => {
      baseMap.tileVersion++;
      draw();
    },
    alive: () => dlg.isConnected,
  });
  return { tiles, maybeUpgrade };
}
