import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchPins, insetShown, pinsFileWanted, preloadList, routesShown } from "../src/viewer/features.ts";
import { FEATURE_MODULES, viewerModules, type ManifestChunk } from "../scripts/lib/pages.ts";
import { generateSlotPages } from "../scripts/lib/pages.ts";
import type { Content } from "../scripts/lib/content.ts";
import type { MapMeta } from "../src/shared/types.ts";

afterEach(() => vi.unstubAllGlobals());

describe("pinsFileWanted (the boot script fetches pins/<slot>.json alongside the region)", () => {
  it("follows ?pins=, else the region's own pins", () => {
    expect(pinsFileWanted("?pins=city", undefined, "inara")).toBe(true);
    expect(pinsFileWanted("", "region:north", "inara")).toBe(true);
    expect(pinsFileWanted("?region=north", undefined, "inara")).toBe(false);
  });
  it("?pins=0 turns the region's pins off, so nothing is fetched", () => {
    expect(pinsFileWanted("?pins=0", "region:north", "inara")).toBe(false);
  });
  it("never for the admin preview (pins come by message) or a bad slug", () => {
    expect(pinsFileWanted("?pins=1", undefined, "preview")).toBe(false);
    expect(pinsFileWanted("?pins=1", undefined, "../x")).toBe(false);
  });
});

describe("routesShown / insetShown", () => {
  const routes = { k: ["road"], m: ["north"] };
  it("routes only when the selection names some the slot has", () => {
    expect(routesShown("?routes=road", { slug: "inara", routes })).toBe(true);
    expect(routesShown("?routes=river", { slug: "inara", routes })).toBe(false);
    expect(routesShown("", { slug: "inara", pins: "region:north", routes })).toBe(true);
    expect(routesShown("?routes=all", { slug: "inara" })).toBe(false);
    expect(routesShown("?routes=all", { slug: "preview", routes })).toBe(false);
  });
  it("the inset on region embeds unless ?inset=0, and with ?inset=1 on any; never in the preview", () => {
    expect(insetShown("", true, "inara")).toBe(true);
    expect(insetShown("?inset=0", true, "inara")).toBe(false);
    expect(insetShown("", false, "inara")).toBe(false);
    expect(insetShown("?inset=1", false, "inara")).toBe(true);
    expect(insetShown("?inset=1", true, "preview")).toBe(false);
  });
});

describe("preloadList", () => {
  const data = {
    globe: "g.js",
    flat: "f.js",
    preload: { globe: ["three.js", "shared.js"], flat: ["shared.js"], features: { region: ["region.js", "shared.js", "paint.js"], pins: ["pins.js", "shared.js"], routes: ["routes.js"], inset: ["inset.js"] } },
  };
  it("a plain embed preloads only its viewer's own chunks", () => {
    expect(preloadList(data, "globe", {})).toEqual(["g.js", "three.js", "shared.js"]);
    expect(preloadList(data, "flat", { region: false, pins: false })).toEqual(["f.js", "shared.js"]);
  });
  it("adds the chunks of the parts in use, each once, so a region or pin embed has no import waterfall", () => {
    expect(preloadList(data, "flat", { region: true, pins: true, inset: true })).toEqual(["f.js", "shared.js", "region.js", "paint.js", "pins.js", "inset.js"]);
  });
  it("copes with pages built before the feature lists existed", () => {
    expect(preloadList({ globe: "g.js", preload: { globe: [], flat: [] } }, "globe", { region: true })).toEqual(["g.js"]);
  });
});

describe("fetchPins", () => {
  it("fetches from the site root and resolves with the JSON", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ pins: [] })));
    vi.stubGlobal("fetch", fetch);
    expect(await fetchPins("../../", "inara")).toEqual({ pins: [] });
    expect(fetch).toHaveBeenCalledWith("../../pins/inara.json");
  });
  it("resolves with null (never rejects) when the file is missing or the network fails", async () => {
    vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
    expect(await fetchPins("../../", "inara")).toBeNull();
    vi.stubGlobal("fetch", async () => Promise.reject(new Error("offline")));
    expect(await fetchPins("../../", "inara")).toBeNull();
  });
});

describe("viewerModules (from the Vite manifest)", () => {
  const manifest: Record<string, ManifestChunk> = {
    "src/viewer/globe.ts": { file: "assets/globe.js", isEntry: true, imports: ["_shared.js"], dynamicImports: Object.values(FEATURE_MODULES) },
    "src/viewer/flat.ts": { file: "assets/flat.js", isEntry: true, imports: ["_shared.js", "_tiles.js"] },
    "_shared.js": { file: "assets/shared.js" },
    "_tiles.js": { file: "assets/tiles.js", imports: ["_shared.js"] },
    "_paint.js": { file: "assets/paint.js", imports: ["_shared.js"] },
    "src/viewer/region-kit.ts": { file: "assets/region-kit.js", isDynamicEntry: true, imports: ["_shared.js", "_paint.js"] },
    "src/viewer/pins.ts": { file: "assets/pins.js", isDynamicEntry: true, imports: ["_shared.js"] },
    "src/viewer/routes.ts": { file: "assets/routes.js", isDynamicEntry: true },
    "src/viewer/inset.ts": { file: "assets/inset.js", isDynamicEntry: true },
  };
  it("lists each viewer's up-front chunks and each optional part's own chunk first, then what it imports", () => {
    const m = viewerModules(manifest);
    expect(m.globe).toBe("assets/globe.js");
    expect(m.globePreloads).toEqual(["assets/shared.js"]);
    expect(m.flatPreloads).toEqual(["assets/shared.js", "assets/tiles.js"]);
    expect(m.features).toEqual({
      region: ["assets/region-kit.js", "assets/shared.js", "assets/paint.js"],
      pins: ["assets/pins.js", "assets/shared.js"],
      routes: ["assets/routes.js"],
      inset: ["assets/inset.js"],
    });
  });
  it("goes into the slot page's boot data, relative to the page", () => {
    const map: MapMeta = { id: "terra", name: "Terra", uploadedBy: "t", date: "2026-01-01T00:00:00.000Z", aspect: 2, width: 2048, height: 1024, hash: "abcdef012345", sizes: { "1024": "maps/terra/abcdef012345-1024.webp" }, lqip: "data:image/webp;base64,AAAA" };
    const content: Content = { maps: new Map([["terra", map]]), slots: { slots: { inara: { map: "terra" } } } };
    const [page] = generateSlotPages(content, "/*boot*/", viewerModules(manifest));
    const data = JSON.parse(/<script type="application\/json" id="wge-data">(.*?)<\/script>/s.exec(page.html)![1]);
    expect(data.preload.features.region).toEqual(["../../assets/region-kit.js", "../../assets/shared.js", "../../assets/paint.js"]);
    expect(data.preload.globe).toEqual(["../../assets/shared.js"]);
  });
});
