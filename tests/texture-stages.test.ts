import { afterEach, describe, expect, it, vi } from "vitest";
import { FEW_TILES, closeUp, nextTier } from "../src/shared/tiers.ts";
import { createFlatTextures, type Img } from "../src/viewer/flat-textures.ts";
import { TILE_BUDGET, type TileLevel } from "../src/shared/tiles.ts";

const textures = [1024, 2048, 4096, 8192].map((w) => ({ w, url: `${w}.webp` }));
const tiles: TileLevel[] = [
  { w: 16384, h: 8192, size: 2048, cols: 8, rows: 4, url: "t16" },
  { w: 32768, h: 16384, size: 2048, cols: 16, rows: 8, url: "t32" },
];
/** What a view that wants `want` px, with `few` tiles of the first level in it, goes through from the first texture on: whole textures, then the tile level it ends with. */
function stages(want: number, levels: TileLevel[], few: number, limit = 8192): (number | string)[] {
  const out: (number | string)[] = [];
  for (let w = 1024; ; ) {
    const close = closeUp(want, levels, w, () => few);
    const t = nextTier(textures, w, close.whole, limit);
    if (!t) return close.tiles ? [...out, close.tiles.url] : out;
    // Tiles are never loaded for a view that is about to get a sharper whole texture.
    if (close.tiles) expect(close.hold, `${want}`).toBe(true);
    out.push((w = t.w));
  }
}
const MANY = FEW_TILES + 1;

describe("closeUp", () => {
  it("stops whole textures at 4096 where the map has tiles for the view, however many it needs", () => {
    for (const n of [1, MANY, 16]) {
      expect(stages(11961, tiles, n)).toEqual([4096, "t16"]);
      expect(stages(15000, tiles, n)).toEqual([4096, "t16"]);
      expect(stages(40000, tiles, n)).toEqual([4096, "t32"]);
    }
  });
  it("shows a few tiles instead of the 8192 from 6000 up to the first tile level", () => {
    for (const want of [6000, 7000, 8191, 8192, 11959]) for (const n of [1, FEW_TILES]) expect(stages(want, tiles, n), `${want}`).toEqual([4096, "t16"]);
  });
  it("loads the 8192 there if the view would need more", () => {
    // Between 6000 and 8191 the exact width used to rule the 8192 out, so the view stayed on the 4096.
    for (const want of [6000, 7000, 8191, 8192, 11959]) expect(stages(want, tiles, MANY), `${want}`).toEqual([4096, 8192]);
  });
  it("loads the 8192 for all of it on a map without tiles", () => {
    for (const want of [6000, 8191, 11959, 12000, 40000]) expect(stages(want, [], 1), `${want}`).toEqual([4096, 8192]);
  });
  it("leaves smaller views, and devices that stop at 4096, as they were", () => {
    expect(stages(2048, tiles, 1)).toEqual([2048]);
    expect(stages(4096, tiles, 1)).toEqual([4096]);
    expect(stages(5999, tiles, 1)).toEqual([4096]);
    for (const want of [6000, 15000]) expect(stages(want, [], 1, 4096)).toEqual([4096]);
  });
  it("never goes back to tiles once the 8192 is in, whatever the view does short of the first tile level", () => {
    for (const want of [6000, 9000, 11959]) for (const n of [1, FEW_TILES, MANY]) expect(closeUp(want, tiles, 8192, () => n)).toEqual({ whole: Math.max(want, 8192) });
    expect(closeUp(11961, tiles, 8192, () => 1).tiles?.url).toBe("t16");
  });
  it("starts no tiles while an 8192 fades in that will replace them, but keeps those that are in", () => {
    for (const want of [6000, 9000, 11959]) for (const n of [1, MANY]) expect(closeUp(want, tiles, 4096, () => n, 8192), `${want}`).toMatchObject({ tiles: tiles[0], hold: true });
    // Closer in, tiles show over the 8192 too: those may load at once. And a 4096 fading in holds nothing up.
    expect(closeUp(15000, tiles, 4096, () => 1, 8192).hold).toBeUndefined();
    expect(closeUp(7000, tiles, 4096, () => 1, 4096)).toEqual({ whole: 4096, tiles: tiles[0] });
  });
  it("counts the tiles only when that decides it", () => {
    const count = vi.fn(() => 1);
    for (const want of [2048, 5999, 11961, 40000]) closeUp(want, tiles, 4096, count);
    closeUp(7000, [], 4096, count);
    closeUp(7000, tiles, 8192, count);
    closeUp(7000, tiles, 1024, count);
    expect(count).not.toHaveBeenCalled();
  });
  it("keeps the few well inside what is cached", () => {
    expect(FEW_TILES * 2).toBeLessThanOrEqual(TILE_BUDGET);
  });
});

describe("the flat viewer's textures", () => {
  afterEach(() => vi.unstubAllGlobals());
  /** What a 1x view `needPx` map pixels wide requests, in order, until nothing more is asked for. */
  async function requested(needPx: number, o: { tiles?: TileLevel[]; mobile?: boolean; size?: { w: number; h: number } } = {}): Promise<string[]> {
    const asked: string[] = [];
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("fetch", async (url: string) => (asked.push(url), { ok: true, blob: async () => ({}) }));
    vi.stubGlobal("createImageBitmap", async () => ({ close() {} }));
    const view = { cx: 0, cy: 0, k: needPx / 360 };
    const size = () => o.size ?? { w: 700, h: 480 };
    const root = { dataset: {} } as unknown as HTMLElement;
    const render = (): void => {
      t.maybeUpgrade();
      t.tiles.update(view, 2, size);
    };
    const t = createFlatTextures({ cfg: { textures, tiles: o.tiles ?? tiles }, root, mobile: !!o.mobile, dpr: () => 1, view, ky: 2, size, schedule: () => render() });
    t.setFirst({} as Img, 1024);
    render();
    for (let seen = -1; seen !== asked.length; ) {
      seen = asked.length;
      await new Promise((r) => setTimeout(r));
    }
    return asked.map((u) => u.replace(/-.*/, "")).filter((u, i, all) => u !== all[i - 1]);
  }

  it("goes from the 4096 to the tiles, without the 8192", async () => {
    expect(await requested(15000)).toEqual(["4096.webp", "t16"]);
    expect(await requested(30000)).toEqual(["4096.webp", "t16", "t32"]);
  });
  it("does with a few tiles below the first tile level, on a small screen", async () => {
    for (const needPx of [8200, 9000]) expect(await requested(needPx, { size: { w: 400, h: 300 } }), `${needPx}`).toEqual(["4096.webp", "t16"]);
  });
  it("loads the 8192 where a tile would be drawn at less than half its size, however few there are", async () => {
    for (const needPx of [5300, 8100]) expect(await requested(needPx, { size: { w: 100, h: 100 } }), `${needPx}`).toEqual(["4096.webp", "8192.webp"]);
  });
  it("loads the 8192 there on a large screen, and on a map without tiles", async () => {
    for (const needPx of [5300, 9000]) expect(await requested(needPx, { size: { w: 1920, h: 1080 } }), `${needPx}`).toEqual(["4096.webp", "8192.webp"]);
    expect(await requested(9000, { tiles: [], size: { w: 400, h: 300 } })).toEqual(["4096.webp", "8192.webp"]);
    expect(await requested(15000, { tiles: [] })).toEqual(["4096.webp", "8192.webp"]);
  });
  it("loads neither on a phone", async () => {
    for (const needPx of [9000, 15000]) expect(await requested(needPx, { mobile: true, size: { w: 400, h: 300 } })).toEqual(["4096.webp"]);
  });
});
