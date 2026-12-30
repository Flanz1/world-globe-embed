import { describe, expect, it } from "vitest";
import { ATLAS_JS, NO_FOLDER, SITE_TOKEN, atlasGroups, atlasTree, generateAtlasPages } from "../scripts/lib/atlas.ts";
import type { Content } from "../scripts/lib/content.ts";
import type { CategoriesFile } from "../src/shared/categories.ts";
import type { PinFeature } from "../src/shared/pins.ts";
import type { RegionFeature } from "../src/shared/region.ts";
import { createHash } from "node:crypto";

const region = (id: string, slot = "inara", extra: Record<string, unknown> = {}): RegionFeature =>
  ({
    type: "Feature",
    id,
    properties: { slot, map: "m", color: "#7952e5", fillOpacity: 0.35, label: true, ...extra },
    geometry: { type: "Polygon", coordinates: [[[0, 0], [10, 0], [10, 5], [0, 5], [0, 0]]] },
  }) as unknown as RegionFeature;
/** A map with no parts, only pins. */
const pinsOnly = (id: string): RegionFeature => ({ ...region(id), geometry: { type: "MultiPolygon", coordinates: [] } }) as unknown as RegionFeature;
const pin = (id: string, regionId: string, at: [number, number]): PinFeature =>
  ({ type: "Feature", id, properties: { slot: "inara", map: "m", name: id, kind: "city", region: regionId }, geometry: { type: "Point", coordinates: at } }) as unknown as PinFeature;

const regions = new Map([region("a"), region("b", "inara", { partLabels: ["", "Bee <b>"] }), region("c"), region("z", "other"), pinsOnly("p"), pinsOnly("empty")].map((r) => [r.id, r]));
const cats: CategoriesFile = {
  categories: [
    { id: "land", name: "Land", regions: ["a"] },
    { id: "north", name: "North <i>", parent: "land", regions: ["b"] },
    { id: "unused", name: "Other slot only", regions: ["z"] },
  ],
};
const pins = new Map([pin("p1", "p", [10, 10]), pin("p2", "p", [12, 11])].map((p) => [p.id, p]));
const content = { slots: { slots: { inara: { map: "m", title: "Inara" }, empty: { map: "m" } } }, maps: new Map(), regions, pins } as unknown as Content;

describe("atlas folders", () => {
  it("builds the admin tree for this slot: folders with maps, counts that include subfolders, nothing from other slots", () => {
    const { folders, rest } = atlasTree("inara", regions, cats);
    expect(folders).toEqual([{ id: "land", name: "Land", own: ["a"], total: 2, children: [{ id: "north", name: "North <i>", own: ["b"], total: 1, children: [] }] }]);
    expect(rest).toEqual(["c", "empty", "p"]);
  });
  it("keeps a parent folder that holds no map itself when a subfolder does", () => {
    const nested: CategoriesFile = { categories: [{ id: "top", name: "Top", regions: [] }, { id: "sub", name: "Sub", parent: "top", regions: ["a"] }] };
    const { folders } = atlasTree("inara", regions, nested);
    expect(folders).toMatchObject([{ id: "top", own: [], total: 1, children: [{ id: "sub", own: ["a"] }] }]);
  });
  it("groups by folder with Parent / Child names, uncategorized last, only this slot", () => {
    expect(atlasGroups("inara", regions, cats)).toEqual([
      { id: "land", name: "Land", ids: ["a"], trail: ["land"] },
      { id: "north", name: "Land / North <i>", ids: ["b"], trail: ["land", "north"] },
      { id: NO_FOLDER, name: "Uncategorized", ids: ["c", "empty", "p"], trail: [NO_FOLDER] },
    ]);
  });
  it("puts a slot without folders in one group", () => {
    expect(atlasGroups("inara", regions, undefined).map((g) => g.name)).toEqual(["Maps"]);
  });
});

const ATLAS_JS_CSS = (h: string): string => /<style>([\s\S]*?)<\/style>/.exec(h)![1];

describe("atlas page", () => {
  const pages = generateAtlasPages(content, cats);
  const html = pages[0].html;

  it("renders a static page per slot, with no iframe until asked, and a CSP matching its script", () => {
    expect(pages.map((p) => p.path)).toEqual(["v/inara/atlas/index.html", "v/empty/atlas/index.html"]);
    expect(html).not.toContain("<iframe");
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).toContain(`'sha256-${createHash("sha256").update(ATLAS_JS).digest("base64")}'`);
    expect(html).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(pages[1].html).toContain("No maps on this slot yet.");
    expect(pages[1].html).not.toContain('id="folders"');
  });
  it("is no longer marked experimental and links back to the embed and the landing page", () => {
    expect(html).not.toMatch(/experimental/i);
    expect(html).toContain('<a class="btn ghost" href="../">Open the embed</a>');
    expect(html).toContain('href="../../../">All embeds</a>');
    // Atlas lives at v/<slot>/atlas/index.html: ../ is v/<slot>/, ../../../ is the site root.
    expect(new URL("../", "https://example.test/v/inara/atlas/").pathname).toBe("/v/inara/");
    expect(new URL("../../../", "https://example.test/v/inara/atlas/").pathname).toBe("/");
  });
  it("has a folder list that follows the tree, with counts, collapsible, and a phone menu button", () => {
    expect(html).toContain('<nav class="folders" id="folders" aria-label="Folders">');
    expect(html).toContain('href="#f/land" data-f="land"><span class="t">Land</span><span class="n">2</span>');
    expect(html).toContain('href="#f/north" data-f="north"><span class="t">North &lt;i&gt;</span><span class="n">1</span>');
    expect(html).toContain(`href="#f/${NO_FOLDER}"`);
    expect(html).toContain('aria-label="Land subfolders"');
    expect(html).toContain("Collapse all");
    expect(html).toContain('id="fmenu" aria-expanded="false" aria-controls="folders"');
    expect(html).toContain('<section data-trail="land north" data-n="1">');
  });
  it("uses the two-column layout only when there is a folder list", () => {
    expect(html).toContain('<div class="layout has-nav">');
    expect(ATLAS_JS_CSS(html)).toMatch(/\.layout\.has-nav\{grid-template-columns:240px/);
    expect(ATLAS_JS_CSS(html)).not.toMatch(/\.layout\{[^}]*grid-template-columns/);
    const flat = generateAtlasPages(content)[0].html;
    expect(flat).not.toContain('id="folders"');
    expect(flat).toContain('<div class="layout">');
  });
  it("opens the phone folder menu below the sticky button, inside the viewport", () => {
    expect(html).toMatch(/@media \(max-width:767\.98px\)\{nav\.folders\.open\{position:fixed;[^}]*top:var\(--ftop/);
    expect(ATLAS_JS).toContain("--ftop");
  });
  it("escapes hostile names and ids everywhere they appear", () => {
    expect(html).toContain("Bee &lt;b&gt;");
    expect(html).not.toContain("<i>");
    expect(html).not.toContain("<b>");
    const evil = { ...content, regions: new Map([region("x", "inara", { name: '"><script>alert(1)</script>' })].map((r) => [r.id, r])) } as unknown as Content;
    const evilCats: CategoriesFile = { categories: [{ id: "f", name: '"><img src=x onerror=alert(2)>', regions: ["x"] }] };
    const out = generateAtlasPages(evil, evilCats)[0].html;
    expect(out).not.toContain("<script>alert");
    expect(out).not.toContain("<img");
    expect(out.match(/<script/g)).toHaveLength(1);
  });
  it("tiles load the live view only on request and carry the embed code", () => {
    expect(html).toContain(`data-src="../../../v/inara/?region=b&amp;view=flat"`);
    expect(html).toContain(SITE_TOKEN + "v/inara/?region=a");
    expect(html).toContain("Load live view");
    expect(html).toContain("Copy embed code");
    // The script reads the code from the attribute the tiles carry.
    expect(ATLAS_JS).toContain("copy.dataset.copy");
    expect(html).toContain('data-copy="&lt;iframe src=&quot;' + SITE_TOKEN + 'v/inara/?region=a');
  });
  it("draws a map with no parts as its pins, and says so when nothing is drawn", () => {
    expect(html).toContain('aria-label="Pins of P"');
    expect(html.match(/<circle /g)).toHaveLength(2);
    expect(html).toContain("Nothing drawn yet");
    expect(html).toContain('aria-label="Outline of A"');
  });
  it("takes every colour from the Material You roles, in light and dark, and keeps maps on the dark map background", () => {
    expect(html).toContain("--md-sys-color-primary:");
    expect(html).toContain("--app-ok:");
    expect(html).toContain("@media (prefers-color-scheme:dark)");
    expect(html).toContain("background:var(--app-map-bg)");
    const css = /<style>(.*?)<\/style>/s.exec(html)![1];
    // Past the generated :root blocks, rules never name a colour.
    const rules = css.slice(css.indexOf("*{box-sizing"));
    expect(rules).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(rules).not.toMatch(/\brgba?\(/);
  });
});
