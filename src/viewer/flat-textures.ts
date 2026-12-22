/**
 * The flat viewer's map image: the 1024 the boot script fetched first, then sharper textures as the view asks for them
 * (2048, 4096, 8192 on desktops; see nextTier), and closer still the tiles under the view (see shared/flat-tiles.ts).
 * flat.ts paints the image and tiles this holds; the image, its width and the device's texture limit stay private here.
 */
import { closeUp, deviceLimit, nextTier } from "../shared/tiers.ts";
import { flatPoints, flatTiles } from "../shared/flat-tiles.ts";
import type { FlatView } from "../shared/region.ts";
import { tilesAt } from "../shared/tiles.ts";
import type { ViewerConfig } from "../shared/types.ts";
import { closeImage, decode, markHires } from "./common.ts";

export type Img = ImageBitmap | HTMLImageElement;

export const decodeImg = async (blob: Blob): Promise<Img> => (await decode(blob, false)).src;

export interface FlatTexturesOptions {
  cfg: Pick<ViewerConfig, "textures" | "tiles">;
  /** Where data-tex, data-state=hires and the tile state are recorded. */
  root: HTMLElement;
  mobile: boolean;
  dpr: () => number;
  /** The flat view (flat.ts changes it in place). */
  view: FlatView;
  /** The map's height-to-width factor, and the stage's CSS size. */
  ky: number;
  size: () => { w: number; h: number };
  /** Asks for a frame. */
  schedule: () => void;
}

export interface FlatTextures {
  /** The sharpest map image loaded so far (null until setFirst). */
  img: () => Img | null;
  /** Its width in pixels. */
  imgW: () => number;
  /** Shows the first image (the 1024 px texture the boot script fetched), `w` pixels wide. */
  setFirst: (first: Img, w: number) => void;
  /** Loads the next sharper texture if the view wants one (call after a render). */
  maybeUpgrade: () => void;
  tiles: ReturnType<typeof flatTiles<Img>>;
}

export function createFlatTextures(o: FlatTexturesOptions): FlatTextures {
  const { cfg, root, mobile, dpr, view, ky, size, schedule } = o;

  let img: Img | null = null;
  let imgW = 0;

  /* ── Textures: the 1024 the boot script already fetched, then 2048, or 4096 when the crop is small on a
   * big screen, and 8192 when zoomed in further on a desktop, always after the 4096 has shown (see nextTier); where
   * a few of the map's tiles do for the view, those instead of the 8192 (see closeUp). ── */
  let loading = false;
  const failedTiers = new Set<number>();
  let texLimit = deviceLimit(mobile);
  /** The map's tile levels, on devices that may load them: the same desktops as the 8192. */
  const tileLevels = texLimit >= 8192 ? (cfg.tiles ?? []) : [];
  /** The whole texture and the tiles this view calls for. */
  const wanted = () => {
    const needPx = 360 * view.k * dpr();
    const want = needPx > 5200 ? Math.max(needPx, 8192) : needPx > 2600 && !mobile ? 4096 : 2048;
    // Under 8192 px a 16384 tile is drawn at less than half its size, which breaks up small lettering in Firefox and WebKit
    // whatever imageSmoothingQuality says: there no number of tiles will do.
    return closeUp(want, tileLevels, imgW, () => (needPx < 8192 ? Infinity : tilesAt(tileLevels[0], flatPoints(view, ky, size())).length));
  };
  function maybeUpgrade(): void {
    if (loading || !img) return;
    const pick = nextTier(cfg.textures, imgW, wanted().whole, texLimit);
    if (!pick) return;
    loading = true;
    void fetch(pick.url)
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.blob();
      })
      .then(decodeImg)
      .then((next) => {
        const old = img;
        img = next;
        imgW = pick.w;
        closeImage(old);
        loading = false;
        markHires(root);
        root.dataset.tex = String(pick.w);
        schedule(); // the render calls maybeUpgrade again: the next stage (8192 after 4096), if this view wants it
      })
      .catch((e) => {
        console.warn("[wge] texture upgrade failed", pick.w, e);
        root.dataset.texError = String(pick.w);
        loading = false;
        if (failedTiers.has(pick.w)) {
          texLimit = Math.min(texLimit, pick.w - 1); // failed twice: cap below this size
          markHires(root);
          schedule(); // the render tries a smaller tier between the current image and the cap, if the view wants one
        } else {
          failedTiers.add(pick.w); // a transient failure (network, memory under load) gets one retry
          setTimeout(schedule, 1500);
        }
      });
  }

  /* ── Tiles (16384, then 32768), only those under the view, once the 4096 is in; see shared/tiles.ts ── */
  const tiles = flatTiles<Img>({
    levels: tileLevels,
    load: (url) =>
      fetch(url)
        .then((res) => {
          if (!res.ok) throw new Error(String(res.status));
          return res.blob();
        })
        .then(decodeImg),
    want: () => wanted().tiles,
    hold: () => !!wanted().hold,
    stateEl: root,
    repaint: schedule,
    dispose: closeImage,
  });

  return {
    img: () => img,
    imgW: () => imgW,
    setFirst: (first, w) => {
      img = first;
      imgW = w;
    },
    maybeUpgrade,
    tiles,
  };
}
