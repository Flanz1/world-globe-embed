/**
 * What the globe and flat viewers both need on every embed: decoding a texture, releasing a bitmap, the phone check,
 * the fullscreen button and the "hires" state. Kept free of region, pin and ruler code: those load only when used
 * (see region-kit.ts, pins.ts, ruler-lazy.ts).
 */

/** Most time a re-lock (or a zoom to pins) may take to ease to its target. */
export const RELOCK_MS = 250;

/**
 * Marks the page as showing its sharp map (data-state=hires, which tests and measure.mjs wait for) and records a
 * `wge-hires` performance mark the first time.
 */
export function markHires(root: HTMLElement = document.documentElement): void {
  if (root.dataset.state === "hires") return;
  root.dataset.state = "hires";
  try {
    performance.mark("wge-hires");
  } catch {
    /* no User Timing */
  }
}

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
