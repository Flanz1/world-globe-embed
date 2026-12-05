/**
 * What the globe and flat viewers both need: decoding a texture, releasing a bitmap, the phone check, the
 * fullscreen button and the region legend's layer switches.
 */
import type { RegionData } from "../shared/region.ts";
import type { RegionContext } from "./contract.ts";
import { aliveKey, setupLayers, type makeLegend, type makeVisibility } from "./region-ui.ts";
import { currentYear, onYear, register } from "./timeline.ts";

export type Decoded = { src: ImageBitmap | HTMLImageElement; preFlipped: boolean };

/** Decodes an image off the main thread where possible; `flipY` asks for a bitmap already flipped for a WebGL texture (`preFlipped`). */
export async function decode(blob: Blob, flipY: boolean): Promise<Decoded> {
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await (flipY ? createImageBitmap(blob, { imageOrientation: "flipY", premultiplyAlpha: "none" }) : createImageBitmap(blob));
      return { src: bmp, preFlipped: flipY };
    } catch {
      /* fall through to <img> */
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return { src: img, preFlipped: false };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Frees a decoded image's memory if it is an ImageBitmap (an <img> has nothing to close). */
export function closeImage(img: unknown): void {
  if (img && typeof (img as ImageBitmap).close === "function") (img as ImageBitmap).close();
}

/** A phone or tablet: a mobile browser, or a touch screen with no mouse. */
export function isMobileDevice(): boolean {
  return /Android|iPhone|iPad|iPod|webOS/i.test(navigator.userAgent) || (matchMedia("(pointer: coarse)").matches && !matchMedia("(any-pointer: fine)").matches);
}

/** Wires the fullscreen button (hidden where the browser can't). */
export function setupFullscreen(btn: HTMLButtonElement | null): void {
  if (!btn) return;
  if (!document.fullscreenEnabled) btn.hidden = true;
  btn.addEventListener("click", () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen().catch(() => {});
  });
}

/**
 * The legend's layer switches of a stacked region embed. `init` builds them for the first region, `update` for a
 * live one: only when the set of underlays (or the preview's underlay settings) changed. It also follows the embed's
 * year (timeline.ts): when which regions exist changes, the switches are rebuilt and `redraw` repaints.
 */
export function layerSwitches(
  R: RegionContext,
  regionKey: ReturnType<typeof makeLegend> | null,
  visible: ReturnType<typeof makeVisibility>,
  redraw: () => void,
): { init(r: RegionData): void; update(r: RegionData): void } {
  let key = "";
  let rev = -1;
  let rebuild: (() => void) | null = null;
  let current: RegionData | null = null;
  let alive = "";
  const idsOf = (r: RegionData) => r.members?.map((m) => m.id).join(",") ?? "";
  const build = (r: RegionData) => {
    rev = R.layers?.rev ?? -1;
    key = idsOf(r);
    rebuild = setupLayers(regionKey!, r, visible, redraw, R.layers);
  };
  const seen = (r: RegionData) => {
    current = r;
    alive = aliveKey(r, currentYear());
    register("regions", r.members ?? [r]);
  };
  onYear((y) => {
    if (!current || aliveKey(current, y) === alive) return;
    alive = aliveKey(current, y);
    rebuild?.();
    redraw();
  });
  return {
    init(r) {
      seen(r);
      if (R.toggle && regionKey) build(r);
    },
    update(r) {
      seen(r);
      if (R.toggle && regionKey && (idsOf(r) !== key || (R.layers?.rev ?? -1) !== rev)) build(r);
    },
  };
}
