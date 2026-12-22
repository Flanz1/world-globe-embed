import { describe, expect, it } from "vitest";
import { gpuIdle, uploadChecked, uploadQueue, type FenceGL } from "../src/viewer/gpu-sync.ts";

const C = { SYNC_GPU_COMMANDS_COMPLETE: 0x9117, SYNC_STATUS: 0x9114, SIGNALED: 0x9119, UNSIGNALED: 0x9118, NO_ERROR: 0, OUT_OF_MEMORY: 0x0505 };

/**
 * A fake WebGL2 context: each fence signals after `pollsUntilDone` polls, and getError() reports what the "GPU" did,
 * but only once every fence issued so far has signalled; reading it earlier is what stalled the page, so it is logged.
 */
function fakeGl(o: { pollsUntilDone?: number; uploadError?: number; stale?: number[]; noFence?: boolean } = {}) {
  const log: string[] = [];
  const errors = [...(o.stale ?? [])];
  let lost = false;
  const fences = new Map<object, number>();
  const gl = {
    ...C,
    fenceSync() {
      if (o.noFence) return null;
      const f = {};
      fences.set(f, o.pollsUntilDone ?? 2);
      log.push("fence");
      return f as WebGLSync;
    },
    flush: () => void log.push("flush"),
    getSyncParameter(f: WebGLSync) {
      const left = fences.get(f)!;
      fences.set(f, left - 1);
      return left <= 1 ? C.SIGNALED : C.UNSIGNALED;
    },
    deleteSync: (f: WebGLSync) => void fences.delete(f),
    isContextLost: () => lost,
    getError() {
      const pending = [...fences.values()].some((n) => n > 0);
      log.push(pending ? "getError-while-busy" : "getError");
      return errors.shift() ?? C.NO_ERROR;
    },
  };
  return {
    gl: gl as unknown as FenceGL,
    log,
    upload: () => {
      log.push("upload");
      if (o.uploadError) errors.push(o.uploadError);
    },
    lose: () => (lost = true),
  };
}
// Polls run on the microtask queue, so the tests don't wait on real timers.
const later = (cb: () => void) => void queueMicrotask(cb);

describe("gpuIdle", () => {
  it("resolves once the fence signals, deleting it, without reading errors", async () => {
    const f = fakeGl({ pollsUntilDone: 3 });
    await gpuIdle(f.gl, { later });
    expect(f.log).toEqual(["fence", "flush"]);
  });

  it("resolves at once when fences aren't available", async () => {
    const f = fakeGl({ noFence: true });
    await gpuIdle(f.gl, { later });
    expect(f.log).toEqual([]);
  });

  it("gives up after the timeout when the fence never signals", async () => {
    const f = fakeGl({ pollsUntilDone: Infinity });
    let t = 0;
    await gpuIdle(f.gl, { later, timeoutMs: 100, now: () => (t += 30) });
    expect(t).toBeGreaterThan(100);
  });

  it("stops waiting when the context is lost", async () => {
    const f = fakeGl({ pollsUntilDone: Infinity });
    const p = gpuIdle(f.gl, { later });
    f.lose();
    await p;
  });
});

describe("uploadChecked", () => {
  it("never calls getError while the upload is still on the GPU", async () => {
    const f = fakeGl({ pollsUntilDone: 4 });
    expect(await uploadChecked(f.gl, f.upload, { later })).toBe(true);
    expect(f.log).not.toContain("getError-while-busy");
    // Errors are cleared before the upload and checked after it, both once the GPU has caught up.
    expect(f.log.filter((e) => e !== "flush")).toEqual(["fence", "getError", "upload", "fence", "getError"]);
  });

  it("reports out of GPU memory from the upload", async () => {
    const f = fakeGl({ uploadError: C.OUT_OF_MEMORY });
    expect(await uploadChecked(f.gl, f.upload, { later })).toBe(false);
  });

  it("isn't fooled by an error left over from before the upload", async () => {
    const f = fakeGl({ stale: [C.OUT_OF_MEMORY] });
    expect(await uploadChecked(f.gl, f.upload, { later })).toBe(true);
  });

  it("reports out of GPU memory even when another error is queued ahead of it", async () => {
    const f = fakeGl({ uploadError: 0x0502 });
    const orig = f.gl.getError;
    let afterUpload = false;
    let reads = 0;
    f.gl.getError = () => {
      if (!afterUpload) return orig();
      reads++;
      return reads === 1 ? 0x0502 : reads === 2 ? C.OUT_OF_MEMORY : C.NO_ERROR;
    };
    expect(await uploadChecked(f.gl, () => { f.upload(); afterUpload = true; }, { later })).toBe(false);
  });

  it("counts a lost context as fine (the texture uploads again once it is restored)", async () => {
    const f = fakeGl({ uploadError: C.OUT_OF_MEMORY });
    const p = uploadChecked(f.gl, () => (f.upload(), f.lose()), { later });
    expect(await p).toBe(true);
  });
});

describe("uploadQueue", () => {
  it("runs overlapping uploads one after another, so each is blamed for its own error only", async () => {
    const f = fakeGl();
    const upload = uploadQueue(f.gl, { later });
    const errors: number[] = [];
    const run = (name: string, error?: number) => () => {
      f.log.push(name);
      if (error) errors.push(error);
    };
    const gl = f.gl as unknown as { getError: () => number };
    const read = gl.getError;
    gl.getError = () => (read(), errors.shift() ?? C.NO_ERROR);
    const both = await Promise.all([upload(run("a", C.OUT_OF_MEMORY)), upload(run("b")), upload(run("c", C.OUT_OF_MEMORY)), upload(run("d"))]);
    expect(both).toEqual([false, true, false, true]);
    expect(f.log.filter((l) => l.length === 1)).toEqual(["a", "b", "c", "d"]);
    // Nothing of b's before a's error has been read.
    expect(f.log.slice(f.log.indexOf("a"), f.log.indexOf("b"))).toContain("getError");
  });

  it("goes on after an upload that throws", async () => {
    const f = fakeGl();
    const upload = uploadQueue(f.gl, { later });
    const bad = upload(() => {
      throw new Error("closed image");
    });
    const good = upload(f.upload);
    await expect(bad).rejects.toThrow("closed image");
    expect(await good).toBe(true);
  });
});
