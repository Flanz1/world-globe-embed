/**
 * What the globe and flat viewers both need on every embed: decoding a texture, releasing a bitmap, the phone check,
 * the fullscreen button, the "hires" state, and the start and end of their start(): loading the optional parts and
 * showing the canvas once it's interactive. Kept free of region, pin and ruler code: those load only when used, with
 * import() (see loadParts, region-kit.ts, pins.ts, ruler-lazy.ts).
 */
import { parseInset } from "../shared/params.ts";
import type { FlatStartContext } from "./contract.ts";
import type { Inset, InsetHost } from "./inset.ts";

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

/** Calls `changed` whenever the device pixels per CSS pixel change (browser zoom, another screen), which no resize need tell. */
export function onDensityChange(changed: () => void): void {
  // A query for the density of the moment, so a new one for each change.
  matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`).addEventListener(
    "change",
    () => {
      onDensityChange(changed);
      changed();
    },
    { once: true },
  );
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
 * Starts loading the optional parts this embed shows, alongside the first texture (the boot script has preloaded them):
 * region UI with a region, pin code when it shows pins (or in the admin preview), the inset when it's wanted.
 * A failed pins or inset load is ignored here (the embed works without them); the region UI's is the caller's.
 */
export function loadParts(ctx: FlatStartContext) {
  const { cfg } = ctx;
  const R = ctx.region;
  const kitP = R ? import("./region-kit.ts") : null;
  const pinsP = ctx.firstPins || cfg.slug === "preview" ? import("./pins.ts") : null;
  const insetP = cfg.slug !== "preview" && (parseInset(location.search) ?? !!R) ? import("./inset.ts") : null;
  for (const p of [pinsP, insetP]) p?.catch(() => {});
  return { kitP, pinsP, insetP };
}

/**
 * The end of a viewer's start(), right after its first render: on the next frame, shows the canvas (so the poster
 * crossfade has pixels to reveal) and marks the embed interactive, then mounts the locator inset if it's wanted.
 */
export function showInteractive(o: {
  root: HTMLElement;
  /** The canvas lost its context: its context-restored listener shows it instead. */
  contextLost: () => boolean;
  insetP: Promise<typeof import("./inset.ts")> | null;
  inset: InsetHost;
  /** The inset was made (null when the embed has no use for one). */
  onInset: (inset: Inset | null) => void;
}): void {
  const { root } = o;
  requestAnimationFrame(() => {
    if (!o.contextLost()) root.classList.add("ready"); // otherwise the context-restored listener shows it
    if (root.dataset.state !== "hires") root.dataset.state = "interactive"; // a texture upgrade may already have finished
    performance.mark("wge-interactive");
    void o.insetP
      ?.then((m) => {
        o.onInset(m.setupInset(o.inset));
      })
      .catch(() => {});
  });
}
