/**
 * src/shared/page.ts, directly: escaping, the viewer config, the CSP, the re-check of the inlined region index, and the
 * preview's map data. (The generated pages as a whole, through scripts/lib/pages.ts, are in pages.test.ts.)
 */
import { describe, expect, it } from "vitest";
import { buildViewerConfig, escapeHtml, previewMaps, renderSlotPage, scriptJson, slotPageCsp } from "../src/shared/page.ts";
import type { RegionIndexEntry } from "../src/shared/region.ts";
import type { MapMeta } from "../src/shared/types.ts";

const map: MapMeta = {
  id: "terra",
  name: "Terra",
  uploadedBy: "t",
  date: "2026-01-01T00:00:00.000Z",
  aspect: 2,
  width: 8192,
  height: 4096,
  hash: "abcdef012345",
  sizes: { "2048": "maps/terra/h-2048.webp", "1024": "maps/terra/h-1024.webp" },
  tiles: { "16384": { w: 16384, h: 8192, size: 2048, cols: 8, rows: 4, url: "maps/terra/h-16384" } },
  lqip: "data:image/webp;base64,UklGRg==",
};

function indexOf(html: string): Record<string, RegionIndexEntry> {
  return JSON.parse(/<script type="application\/json" id="wge-data">(.*?)<\/script>/s.exec(html)![1]).regions;
}
const page = (regions: Record<string, RegionIndexEntry>) => renderSlotPage({ cfg: buildViewerConfig("inara", { map: "terra" }, map), lqip: "", bootJs: "", globeUrl: "g.js", regions });
const at = (more: Partial<RegionIndexEntry> = {}): RegionIndexEntry => ({ c: [1, 2], z: 1.5, b: [0, 0, 10, 10], ...more });

describe("escaping", () => {
  it("escapeHtml escapes the five HTML specials", () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe("&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;");
  });

  it("scriptJson can't close its <script> and survives line separators, and parses back to the same value", () => {
    const [ls, ps] = [String.fromCharCode(0x2028), String.fromCharCode(0x2029)];
    const v = { t: "</script><script>alert(1)</script>", s: `a${ls}b${ps}c` };
    const out = scriptJson(v);
    expect(out).not.toMatch(/<\/script/i);
    expect(out.includes(ls) || out.includes(ps)).toBe(false);
    expect(JSON.parse(out)).toEqual(v);
  });
});

describe("buildViewerConfig", () => {
  it("lists the textures smallest first and the tiles, relative to the page", () => {
    const cfg = buildViewerConfig("inara", { map: "terra" }, map, "../");
    expect(cfg.textures).toEqual([
      { w: 1024, url: "../maps/terra/h-1024.webp" },
      { w: 2048, url: "../maps/terra/h-2048.webp" },
    ]);
    expect(cfg.tiles).toEqual([{ ...map.tiles!["16384"], url: "../maps/terra/h-16384" }]);
    expect(cfg).toMatchObject({ slug: "inara", title: "Terra", aspect: 2 });
  });

  it("takes the slot's title and view overrides, but not its map id", () => {
    const cfg = buildViewerConfig("inara", { map: "terra", title: "Inara", grid: true, zoom: 2 }, { ...map, tiles: undefined });
    expect(cfg).toMatchObject({ title: "Inara", grid: true, zoom: 2 });
    expect(cfg).not.toHaveProperty("map");
    expect(cfg).not.toHaveProperty("tiles");
  });
});

describe("slotPageCsp", () => {
  it("allows only the boot script by hash and the site's own scripts, nothing else by default", () => {
    const csp = slotPageCsp("abc=");
    expect(csp.split("; ")).toEqual(expect.arrayContaining(["default-src 'none'", "script-src 'sha256-abc=' 'self'", "object-src 'none'", "base-uri 'none'"]));
    expect(csp).not.toContain("unsafe-eval");
    expect(renderSlotPage({ cfg: buildViewerConfig("inara", { map: "terra" }, map), lqip: "", bootJs: "", globeUrl: "g.js", bootHash: "abc=" })).toContain(`content="${csp}"`);
  });
});

describe("renderSlotPage: the region index is re-checked", () => {
  it("refuses a bad id or bad numbers", () => {
    expect(() => page({ "Bad!": at() })).toThrow(/not a valid id/);
    expect(() => page({ inara: at({ z: Number.NaN }) })).toThrow(/bad index numbers/);
  });

  it("keeps only own pins, legend words of maps whose pins show, layer groups of its underlays", () => {
    const e = page({
      inara: at({
        u: [{ id: "coast", label: "Coast", fill: 5 }, { id: "Bad!" }],
        rp: ["inara", "coast", "elsewhere", "inara"],
        pl: { inara: { title: "Towns" }, elsewhere: { title: "No" } },
        lg: [{ n: "Land", ids: ["coast", "elsewhere"] }, { n: "Empty", ids: ["elsewhere"] }],
        uc: false,
        ot: true,
      }),
    });
    const inara = indexOf(e).inara;
    expect(inara.u).toEqual([{ id: "coast", label: "Coast", fill: 1 }]);
    expect(inara.rp).toEqual(["inara", "coast"]);
    expect(inara.pl).toEqual({ inara: { title: "Towns" } });
    expect(inara.lg).toEqual([{ n: "Land", ids: ["coast"] }]);
    expect(inara).toMatchObject({ uc: false, ot: true });
  });

  it("drops the underlay settings of a region without underlays, and an era's base that isn't in the index", () => {
    const idx = indexOf(page({ base: at({ f: 10 }), era: at({ f: 20, e: "base", uc: false, ul: "x", ot: true }), lost: at({ e: "nowhere", f: 1.5 }) }));
    expect(idx.era).toEqual({ ...at(), f: 20, e: "base" });
    expect(idx.base).toEqual({ ...at(), f: 10 });
    expect(idx.lost.e).toBeUndefined();
  });
});

describe("previewMaps", () => {
  it("gives each map its name, aspect, LQIP, textures and tiles, relative to the preview page", () => {
    const out = previewMaps([map]);
    expect(out.terra).toMatchObject({ name: "Terra", aspect: 2, lqip: map.lqip });
    expect(out.terra.textures.map((t) => t.url)).toEqual(["../maps/terra/h-1024.webp", "../maps/terra/h-2048.webp"]);
    expect(out.terra.tiles?.[0].url).toBe("../maps/terra/h-16384");
  });

  it("refuses an LQIP that isn't a base64 WebP data URI", () => {
    expect(() => previewMaps([{ ...map, lqip: `data:image/webp;base64,AA")` }])).toThrow(/lqip/);
  });
});
