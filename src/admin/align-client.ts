/**
 * The page's side of align-worker.ts: matches an old map image against a new one and scores placements, without
 * freezing the page. Where there is no Worker (or it can't start) the same work runs on this thread, after a
 * timeout so the "Comparing…" text is painted first.
 *
 * Also the image reading both ends need: `grayOf` draws any image source into a canvas at a given width and makes
 * the luminance image shared/align.ts works on.
 */
import { placementScore, registerMaps, toGray, type Gray, type Registration } from "../shared/align.ts";
import type { Placement } from "../shared/types.ts";

export interface Aligner {
  /** Finds where `old` sits inside `neu` (and keeps both for `score`). */
  register: (old: Gray, neu: Gray) => Promise<Registration>;
  /** Score (0..1) of the kept old image against the kept new one at `p`. */
  score: (p: Placement) => Promise<number>;
  destroy: () => void;
}

/** Width (px) the matching reads both images at: the search itself works at 1024 px, so more would only cost time. */
export const MATCH_WIDTH = 1024;

export function createAligner(): Aligner {
  let worker: Worker | null = null;
  try {
    if (typeof Worker !== "undefined") worker = new Worker(new URL("./align-worker.ts", import.meta.url), { type: "module" });
  } catch {
    worker = null;
  }
  let next = 0;
  const waiting = new Map<number, { ok: (v: never) => void; fail: (e: Error) => void }>();
  if (worker) {
    worker.onmessage = (e: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
      const w = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      if (!w) return;
      if (e.data.error !== undefined) w.fail(new Error(e.data.error));
      else w.ok(e.data.result as never);
    };
    worker.onerror = (e) => {
      for (const w of waiting.values()) w.fail(new Error(e.message || "The matching worker failed."));
      waiting.clear();
    };
  }
  const ask = <T>(msg: Record<string, unknown>): Promise<T> =>
    new Promise<T>((ok, fail) => {
      const id = ++next;
      waiting.set(id, { ok: ok as (v: never) => void, fail });
      worker!.postMessage({ ...msg, id });
    });

  let kept: { old: Gray; neu: Gray } | null = null;
  const later = <T>(fn: () => T): Promise<T> => new Promise((ok, fail) => setTimeout(() => { try { ok(fn()); } catch (e) { fail(e as Error); } }, 20));
  return {
    register: (old, neu) => {
      kept = { old, neu };
      return worker ? ask<Registration>({ op: "register", old, neu }) : later(() => registerMaps(old, neu));
    },
    score: (p) => (worker ? ask<number>({ op: "score", placement: p }) : later(() => (kept ? placementScore(kept.old, kept.neu, p) : 0))),
    destroy: () => {
      worker?.terminate();
      for (const w of waiting.values()) w.fail(new Error("closed"));
      waiting.clear();
    },
  };
}

/** What `grayOf` can read: a decoded image, a bitmap or a canvas. */
export type Drawable = HTMLImageElement | ImageBitmap | HTMLCanvasElement;

const sizeOf = (d: Drawable): [number, number] => (d instanceof HTMLImageElement ? [d.naturalWidth, d.naturalHeight] : [d.width, d.height]);

/** The luminance image of `src` at `width` px wide (never enlarged; height keeps the proportions). */
export function grayOf(src: Drawable, width: number = MATCH_WIDTH): Gray {
  const [sw, sh] = sizeOf(src);
  const w = Math.max(8, Math.min(width, sw));
  const hgt = Math.max(8, Math.round((sh * w) / sw));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = hgt;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(src, 0, 0, w, hgt);
  const px = g.getImageData(0, 0, w, hgt);
  c.width = c.height = 0;
  return toGray(px.data, w, hgt, 4);
}
