import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Group, LinearFilter, PerspectiveCamera, type Mesh, type Texture } from "three";
import { createGlobeTiles } from "../src/viewer/globe-tiles.ts";
import { flatPoints, flatTiles } from "../src/shared/flat-tiles.ts";
import { TILE_BUDGET, TILE_PARALLEL, TILE_RETRY_MS, tileUrl, tilesAt, type TileLevel } from "../src/shared/tiles.ts";

const L16: TileLevel = { w: 16384, h: 8192, size: 2048, cols: 8, rows: 4, url: "t16" };
const L32: TileLevel = { w: 32768, h: 16384, size: 2048, cols: 16, rows: 8, url: "t32" };
const levelOf = (url: string) => (url.startsWith("t16") ? 16384 : 32768);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
/** Lets everything already due run: promises, not the retry timer. */
const flush = () => vi.advanceTimersByTimeAsync(0);

/** Tile requests answered by hand, or at once (`auto`), some of them failing. */
function network(auto: boolean) {
  const asked: string[] = [];
  const waiting = new Map<string, { ok: (d: unknown) => void; fail: (e: Error) => void }>();
  const closed: string[] = [];
  const fail = new Set<string>();
  const image = (url: string) => ({ url, close: () => void closed.push(url) });
  return {
    asked,
    waiting,
    closed,
    /** Urls that fail while they are in here. */
    fail,
    /** What `load` resolves with is made by `wrap` (the globe wants the image in a Decoded). */
    load: <T>(wrap: (img: unknown) => T) => (url: string): Promise<T> => {
      asked.push(url);
      if (fail.has(url)) return Promise.reject(new Error("dropped"));
      if (auto) return Promise.resolve(wrap(image(url)));
      return new Promise((ok, no) => waiting.set(url, { ok: () => ok(wrap(image(url))), fail: no }));
    },
    answer(url: string) {
      waiting.get(url)!.ok(null);
      waiting.delete(url);
    },
  };
}

function globe({ auto = true, distance = 1.12, levels = [L16, L32] } = {}) {
  const net = network(auto);
  const world = new Group();
  const camera = new PerspectiveCamera(50, 1, 0.1, 100);
  const look = (yaw: number) => {
    world.rotation.y = yaw;
    world.updateMatrixWorld();
  };
  camera.position.set(0, 0, distance);
  camera.updateMatrixWorld();
  const uploads: string[] = [];
  const shown: number[] = [];
  let atOnce = 0;
  const gpu = { most: 0, room: Infinity };
  const urlOf = (t: Texture) => (t.image as unknown as { url: string }).url;
  const tiles = createGlobeTiles({
    levels,
    world,
    camera,
    renderer: { initTexture: (t) => void uploads.push(urlOf(t)) },
    // As uploadQueue: one after another, false once the GPU is full.
    upload: (() => {
      let last: Promise<unknown> = Promise.resolve();
      return (run) => {
        const done = last.then(async () => {
          gpu.most = Math.max(gpu.most, ++atOnce);
          const before = uploads.length;
          run();
          await Promise.resolve();
          atOnce--;
          return uploads.length === before || uploads.length <= gpu.room;
        });
        last = done;
        return done;
      };
    })(),
    band: () => ({ t0: 0, t1: Math.PI }),
    shift: () => 0,
    anisotropy: 1,
    load: net.load((src) => ({ src: src as ImageBitmap, preFlipped: true })),
    invalidate: () => {},
    onShown: (w) => shown.push(w),
  });
  const group = world.children[0] as Group;
  /** The tiles on the globe now, by url. */
  const on = () => (group.children as Mesh[]).filter((m) => group.visible && m.visible).map((m) => urlOf((m.material as unknown as { map: Texture }).map));
  return { ...net, tiles, uploads, shown, gpu, on, look, all: () => group.children.length, meshes: () => group.children as Mesh[] };
}

describe("globe tiles", () => {
  it("fetches several at once, uploads one at a time, and shows every tile under the view", async () => {
    const g = globe({ auto: false });
    g.tiles.update(L32);
    await flush();
    expect(g.asked.length).toBe(TILE_PARALLEL);
    let most = g.waiting.size;
    while (g.waiting.size) {
      most = Math.max(most, g.waiting.size);
      for (const url of [...g.waiting.keys()]) g.answer(url);
      await flush();
    }
    expect(most).toBe(TILE_PARALLEL);
    expect(g.gpu.most).toBe(1);
    expect(new Set(g.asked).size).toBe(g.asked.length);
    expect(g.on().sort()).toEqual([...g.asked].sort());
    expect(g.shown.at(-1)).toBe(32768);
    // Every 16384 tile is asked for before the first 32768 one.
    const order = g.asked.map(levelOf);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(new Set(order).size).toBe(2);
  });

  it("starts over with the new view when it moves on, without uploading what it left behind", async () => {
    const g = globe({ auto: false, levels: [L16], distance: 1.4 });
    g.tiles.update(L16);
    await flush();
    const left = [...g.waiting.keys()];
    g.look(Math.PI);
    g.tiles.update(L16);
    for (const url of left) g.answer(url);
    await flush();
    expect(g.uploads.filter((u) => left.includes(u))).toEqual([]);
    expect(g.closed.sort()).toEqual([...left].sort());
    while (g.waiting.size) {
      for (const url of [...g.waiting.keys()]) g.answer(url);
      await flush();
    }
    expect(g.shown.at(-1)).toBe(16384);
    expect(g.on().some((u) => left.includes(u))).toBe(false);
  });

  it("asks once more for a tile that failed, and then skips only that one", async () => {
    const g = globe({ levels: [L16], distance: 1.4 });
    const bad = tileUrl(L16, 0, 1);
    g.fail.add(bad);
    // Look at the date line, where tile (0, 1) is.
    g.look(Math.PI / 2);
    g.tiles.update(L16);
    await flush();
    const tries = () => g.asked.filter((u) => u === bad).length;
    expect(tries()).toBe(1);
    expect(g.on().length).toBe(g.asked.length - 1); // the others came all the same
    await vi.advanceTimersByTimeAsync(TILE_RETRY_MS);
    expect(tries()).toBe(2);
    g.tiles.update(L16);
    await vi.advanceTimersByTimeAsync(10 * TILE_RETRY_MS);
    expect(tries()).toBe(2);
    expect(g.shown.at(-1)).toBe(0); // never claims the level is complete
    // Elsewhere, tiles go on loading.
    const before = g.asked.length;
    g.look(-Math.PI / 2);
    g.tiles.update(L16);
    await flush();
    expect(g.asked.length).toBeGreaterThan(before);
    expect(g.shown.at(-1)).toBe(16384);
  });

  it("shows a tile whose second try works", async () => {
    const g = globe({ levels: [L16], distance: 1.4 });
    g.tiles.update(L16);
    await flush();
    const url = g.asked[0];
    const h = globe({ levels: [L16], distance: 1.4 });
    h.fail.add(url);
    h.tiles.update(L16);
    await flush();
    expect(h.on()).not.toContain(url);
    h.fail.clear();
    await vi.advanceTimersByTimeAsync(TILE_RETRY_MS);
    expect(h.on()).toContain(url);
    expect(h.shown.at(-1)).toBe(16384);
  });

  it("stops for good when the GPU runs out of memory, keeping what is there", async () => {
    const g = globe();
    g.gpu.room = 1;
    g.tiles.update(L32);
    await flush();
    expect(g.uploads.length).toBe(2); // the one that fitted and the one that didn't: none after it
    expect(g.on()).toEqual([g.uploads[0]]);
    const asked = g.asked.length;
    g.look(Math.PI);
    g.tiles.update(L32);
    await vi.advanceTimersByTimeAsync(10 * TILE_RETRY_MS);
    expect(g.asked.length).toBe(asked);
    expect(g.on()).toEqual([g.uploads[0]]);
  });

  it("releases each image once it is uploaded, and fetches the tiles again after a lost context", async () => {
    const g = globe({ levels: [L16], distance: 1.4 });
    g.tiles.update(L16);
    await flush();
    const first = [...g.on()].sort();
    expect(first.length).toBeGreaterThan(0);
    expect([...g.closed].sort()).toEqual(first);
    g.tiles.contextLost(true);
    expect(g.all()).toBe(0); // nothing with a closed image is left to draw
    g.tiles.update(L16);
    await flush();
    expect(g.asked.length).toBe(first.length); // nothing loads while it is gone
    g.tiles.contextLost(false);
    await flush();
    expect([...g.on()].sort()).toEqual(first);
    expect(g.uploads.length).toBe(2 * first.length);
    expect(g.shown.at(-1)).toBe(16384);
  });

  it("drops a tile whose context went while it was on its way", async () => {
    const g = globe({ auto: false, levels: [L16], distance: 1.4 });
    g.tiles.update(L16);
    await flush();
    const url = [...g.waiting.keys()][0];
    g.tiles.contextLost(true);
    g.answer(url);
    await flush();
    expect(g.all()).toBe(0);
    g.tiles.contextLost(false);
    await flush();
    expect(g.asked.filter((u) => u === url).length).toBe(2);
  });

  it("keeps at most the budget, and lets everything go once no tile is wanted for a while", async () => {
    const g = globe();
    for (let i = 0; i < 12; i++) {
      g.look((i / 12) * 2 * Math.PI);
      g.tiles.update(L32);
      await flush();
    }
    expect(new Set(g.asked).size).toBeGreaterThan(TILE_BUDGET);
    expect(g.all()).toBeLessThanOrEqual(TILE_BUDGET);
    g.tiles.update(undefined);
    expect(g.on()).toEqual([]);
    expect(g.all()).toBeGreaterThan(0); // zooming straight back in finds them there
    await vi.advanceTimersByTimeAsync(5000);
    g.tiles.update(L32);
    await vi.advanceTimersByTimeAsync(20000);
    expect(g.all()).toBeGreaterThan(0);
    g.tiles.update(undefined);
    await vi.advanceTimersByTimeAsync(20000);
    expect(g.all()).toBe(0);
  });

  it("resets the idle clear timer after it fires so a tile uploaded later is still cleared", async () => {
    const g = globe({ auto: false, levels: [L16], distance: 1.4 });
    g.tiles.update(L16);
    await flush();
    const firstUrl = [...g.waiting.keys()][0];
    // Zoom out before the in-flight tile answers, wait out the first idle clear.
    g.tiles.update(undefined);
    await vi.advanceTimersByTimeAsync(20000);
    expect(g.all()).toBe(0);
    // Zoom in briefly, start a load, zoom back out and let it finish; a second idle clear must still run.
    g.tiles.update(L16);
    await flush();
    g.answer(firstUrl);
    await flush();
    expect(g.all()).toBeGreaterThan(0);
    g.tiles.update(undefined);
    await vi.advanceTimersByTimeAsync(20000);
    expect(g.all()).toBe(0);
  });
});

describe("globe tiles in place of the 8192", () => {
  it("counts the tiles a view needs without loading any", async () => {
    const g = globe({ levels: [L16], distance: 1.4 });
    const count = g.tiles.inView();
    await flush();
    expect(g.asked).toEqual([]);
    g.tiles.update(L16);
    await flush();
    expect(g.asked.length).toBe(count);
  });

  it("keeps showing what is in while the 8192 is on its way, but loads nothing more", async () => {
    const g = globe({ levels: [L16], distance: 1.4 });
    g.tiles.update(L16);
    await flush();
    const before = [...g.on()].sort();
    const asked = g.asked.length;
    expect(asked).toBeGreaterThan(0);
    g.look(Math.PI);
    g.tiles.update(L16, true);
    await flush();
    expect(g.asked.length).toBe(asked);
    expect([...g.on()].sort()).toEqual(before);
    g.tiles.update(undefined); // the 8192 is in
    expect(g.on()).toEqual([]);
  });

  it("gives only the first level mipmaps: the others are never drawn much smaller than they are", async () => {
    const g = globe();
    g.tiles.update(L32);
    await flush();
    const seen = new Map<number, boolean>();
    for (const m of g.meshes()) {
      const t = (m.material as unknown as { map: Texture }).map;
      seen.set(levelOf((t.image as unknown as { url: string }).url), t.generateMipmaps);
      expect(t.minFilter === LinearFilter).toBe(!t.generateMipmaps);
    }
    expect([...seen].sort()).toEqual([
      [16384, true],
      [32768, false],
    ]);
  });
});

describe("flat tiles", () => {
  function flat(o: { hold?: () => boolean } = {}) {
    const net = network(true);
    const stateEl = { dataset: {} as Record<string, string> };
    const view = { cx: 0, cy: 0, k: 40 };
    let alive = true;
    const update = () => tiles.update(view, 1, () => ({ w: 700, h: 480 }));
    const tiles = flatTiles<ImageBitmap>({
      levels: [L16],
      load: net.load((img) => img as ImageBitmap),
      want: () => L16,
      stateEl: stateEl as unknown as HTMLElement,
      repaint: () => update(),
      alive: () => alive,
      ...o,
    });
    return { ...net, view, update, state: stateEl.dataset, end: () => (alive = false) };
  }

  it("asks once more for a tile that failed, and then skips only that one", async () => {
    const f = flat();
    const bad = tileUrl(L16, 4, 2); // under the centre: the first one asked for
    f.fail.add(bad);
    f.update();
    await flush();
    const tries = () => f.asked.filter((u) => u === bad).length;
    expect(tries()).toBe(1);
    expect(f.asked.length).toBeGreaterThan(1);
    await vi.advanceTimersByTimeAsync(10 * TILE_RETRY_MS);
    expect(tries()).toBe(2);
    expect(f.state.tiles).toBeUndefined();
    f.view.cx = 120;
    f.update();
    await flush();
    expect(f.state.tiles).toBe("16384");
  });

  it("loads nothing while on hold, and what the view needs without it", async () => {
    let hold = true;
    const f = flat({ hold: () => hold });
    f.update();
    await flush();
    expect(f.asked).toEqual([]);
    hold = false;
    f.update();
    await flush();
    expect(f.asked.length).toBe(tilesAt(L16, flatPoints(f.view, 1, { w: 700, h: 480 })).length);
    expect(f.state.tiles).toBe("16384");
  });

  it("shows a tile whose second try works, and doesn't ask for it once the editor is closed", async () => {
    const f = flat();
    f.fail.add(tileUrl(L16, 4, 2));
    f.update();
    await flush();
    f.fail.clear();
    await vi.advanceTimersByTimeAsync(TILE_RETRY_MS);
    expect(f.state.tiles).toBe("16384");

    const g = flat();
    g.fail.add(tileUrl(L16, 4, 2));
    g.update();
    await flush();
    const asked = g.asked.length;
    g.end();
    await vi.advanceTimersByTimeAsync(10 * TILE_RETRY_MS);
    expect(g.asked.length).toBe(asked);
  });
});
