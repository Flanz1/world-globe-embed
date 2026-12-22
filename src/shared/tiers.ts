/**
 * Which texture to load next. Shared by the globe and the flat view so both step up the same way.
 *
 * Up to 4096 the viewer jumps straight to the size the screen needs (1024 → 2048, or 1024 → 4096).
 * 8192 is never the first upgrade: when it's wanted, the 4096 loads and shows first (a few hundred KB),
 * then the 8192 (a few MB) replaces it. So a zoomed-in region gets sharp quickly, then sharper.
 * Closer still, a map with tiles shows those straight over the 4096 (see closeUp).
 */
import { levelFor } from "./tiles.ts";

/** Sizes above this, and tiles, are only loaded once this size is in. */
export const STAGE_BEFORE = 4096;

export interface Tier {
  w: number;
  url: string;
}

/**
 * Most tiles of the first level (16384) shown in place of the 8192 by a view that would do with the 8192. On the GPU, with
 * mipmaps, one takes 21 MB: four take 85, against about 300 for the 8192 with the image kept for it, and stay far below
 * what is cached (TILE_BUDGET) on any screen. They are also about as big a download as the 8192; more would be a bigger one.
 */
export const FEW_TILES = 4;

/**
 * What a view that calls for `want` px gets: the whole texture to ask nextTier for, and the finest tile level over it.
 *
 * Where the map has tiles for that width, whole textures stop at 4096: the tiles in view replace everything the 8192 would
 * show there. From 6000 up to there it is the first level too if a few tiles fill the view, else the 8192, as on maps
 * without tiles. An 8192 that is in is always used, so a view changing a little never goes back and forth between the two.
 *
 * With `hold` the 8192 is still to come (or fading in): tiles already in keep showing until then, but no more are loaded.
 *
 * @param levels the tile levels this device may load (none on phones and small GPUs, see deviceLimit)
 * @param have width of the whole texture on screen
 * @param inView how many tiles of the first level the view shows
 * @param coming width of the whole texture that is fading in over it, if one is
 */
export function closeUp<T extends { w: number }>(want: number, levels: readonly T[], have: number, inView: () => number, coming = have): { whole: number; tiles?: T; hold?: boolean } {
  if (want < 6000 || have < STAGE_BEFORE) return { whole: want };
  const level = levelFor(levels, want);
  if (level) return { whole: STAGE_BEFORE, tiles: level };
  const whole = Math.max(want, 8192);
  if (!levels.length || have >= 8192) return { whole };
  if (coming < 8192 && inView() <= FEW_TILES) return { whole: STAGE_BEFORE, tiles: levels[0] };
  return { whole, tiles: levels[0], hold: true };
}

/**
 * @param textures available sizes, smallest first
 * @param current width on screen now
 * @param want width the screen needs
 * @param limit largest width this device may load (GPU max texture size, memory)
 */
export function nextTier<T extends Tier>(textures: readonly T[], current: number, want: number, limit: number): T | undefined {
  let cap = Math.min(want, limit);
  if (current < STAGE_BEFORE && textures.some((t) => t.w === STAGE_BEFORE)) cap = Math.min(cap, STAGE_BEFORE);
  return textures.filter((t) => t.w > current && t.w <= cap).pop();
}

/**
 * deviceMemory where the browser reports it truthfully (Chromium), in GB. Brave's fingerprinting
 * protection reports a random, often lower, value, which kept a desktop with plenty of memory at
 * 4096 and without tiles, so it's ignored there (`navigator.brave` only exists in Brave).
 */
export function deviceMemory(): number | undefined {
  const nav = navigator as Navigator & { deviceMemory?: number; brave?: unknown };
  return nav.brave ? undefined : nav.deviceMemory;
}

/**
 * Largest texture width this device should hold. An 8192 × 4096 texture is 128 MB decoded and about
 * 170 MB on the GPU with mipmaps, so it's desktop only, needs a GPU that takes 8192 textures, and is
 * skipped where the browser says the device has under 4 GB of memory. (Chrome rounds to a power of
 * two and reports 4 for many "8 GB" laptops whose graphics take part of the RAM, so 8 was too strict.)
 */
export function deviceLimit(mobile: boolean, maxTextureSize = Infinity): number {
  const mem = deviceMemory();
  const big = !mobile && (mem === undefined || mem >= 4);
  return Math.min(big ? 8192 : 4096, maxTextureSize);
}
