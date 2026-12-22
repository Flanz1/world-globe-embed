/**
 * Checking a big texture upload for GPU out-of-memory without stalling the page.
 *
 * gl.getError() right after an upload makes the main thread wait for the GPU to finish everything queued (the whole
 * upload and its mipmaps): 155–800 ms for an 8192 map. Instead a fence goes in after the upload and getError() is only
 * read once the fence has signalled, when there is nothing left to wait for. WebGL updates a fence's status only
 * between tasks, so it is polled with timers rather than checked in a loop.
 */

/** The bits of WebGL2 this needs (so tests can hand in a fake). */
export type FenceGL = Pick<
  WebGL2RenderingContext,
  "fenceSync" | "getSyncParameter" | "deleteSync" | "flush" | "getError" | "isContextLost" | "SYNC_GPU_COMMANDS_COMPLETE" | "SYNC_STATUS" | "SIGNALED" | "NO_ERROR" | "OUT_OF_MEMORY"
>;

export interface GpuWaitOptions {
  /** Schedules the next poll (default: a short timer). */
  later?: (cb: () => void, ms: number) => void;
  /** Give up waiting after this long and carry on (a driver that never signals must not hang the upgrade). */
  timeoutMs?: number;
  now?: () => number;
}

const defaultLater = (cb: () => void, ms: number) => void setTimeout(cb, ms);

/**
 * Resolves once the GPU has finished every command issued so far, without blocking. Resolves at once when fences
 * aren't available or the context is lost (nothing to wait for then), and after `timeoutMs` at the latest.
 */
export function gpuIdle(gl: FenceGL, o: GpuWaitOptions = {}): Promise<void> {
  const later = o.later ?? defaultLater;
  const now = o.now ?? (() => performance.now());
  const timeoutMs = o.timeoutMs ?? 10000;
  let fence: WebGLSync | null = null;
  try {
    if (!gl.isContextLost()) fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (fence) gl.flush();
  } catch {
    try {
      if (fence && !gl.isContextLost()) gl.deleteSync(fence);
    } catch {
      /* the context went with it */
    }
    fence = null;
  }
  if (!fence) return Promise.resolve();
  const f = fence;
  const t0 = now();
  return new Promise((resolve) => {
    let wait = 4;
    const poll = () => {
      let done: boolean;
      try {
        done = gl.isContextLost() || gl.getSyncParameter(f, gl.SYNC_STATUS) === gl.SIGNALED || now() - t0 > timeoutMs;
      } catch {
        done = true;
      }
      if (!done) {
        later(poll, wait);
        wait = Math.min(50, wait * 2);
        return;
      }
      try {
        if (!gl.isContextLost()) gl.deleteSync(f);
      } catch {
        /* the context went with it */
      }
      resolve();
    };
    later(poll, 0);
  });
}

/**
 * Runs `upload` (e.g. renderer.initTexture) and says whether it worked: false when the GPU reported OUT_OF_MEMORY for it.
 * Errors already pending are cleared first, once the GPU has caught up with earlier work (so that read doesn't stall
 * either). A lost context counts as success: the texture uploads again when the context is restored.
 */
export async function uploadChecked(gl: FenceGL, upload: () => void, o?: GpuWaitOptions): Promise<boolean> {
  await gpuIdle(gl, o);
  if (!gl.isContextLost()) for (let i = 0; i < 8 && gl.getError() !== gl.NO_ERROR; i++) continue;
  upload();
  await gpuIdle(gl, o);
  if (gl.isContextLost()) return true;
  let oom = false;
  for (let i = 0; i < 8; i++) {
    const err = gl.getError();
    if (err === gl.NO_ERROR) break;
    if (err === gl.OUT_OF_MEMORY) oom = true;
  }
  return !oom;
}

/**
 * `uploadChecked` for uploads that may overlap: each waits for the one before it. Two under way at once would clear, or
 * be blamed for, each other's errors.
 */
export function uploadQueue(gl: FenceGL, o?: GpuWaitOptions): (upload: () => void) => Promise<boolean> {
  let last: Promise<unknown> = Promise.resolve();
  return (upload) => {
    const done = last.then(() => uploadChecked(gl, upload, o));
    last = done.catch(() => {});
    return done;
  };
}
