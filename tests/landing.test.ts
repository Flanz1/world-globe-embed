import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { LANDING_JS, LANDING_SITE_TOKEN, renderLanding } from "../scripts/lib/landing.ts";
import { themeCss } from "../scripts/lib/public-style.ts";
import type { Content } from "../scripts/lib/content.ts";
import { DEFAULT_SEED, ROLES, schemeFromSeed } from "../src/shared/hct.ts";
import { roleProperty } from "../src/shared/theme-prefs.ts";
import type { RegionFeature } from "../src/shared/region.ts";

const region = (id: string, slot: string) => ({ type: "Feature", id, properties: { slot }, geometry: { type: "MultiPolygon", coordinates: [] } }) as unknown as RegionFeature;
const content = {
  slots: { slots: { inara: { map: "m", title: 'Inara "<b>' }, flat: { map: "m", view: "flat" }, bare: { map: "m" } } },
  maps: new Map([["m", { name: "Base" }]]),
  regions: new Map([region("a", "inara"), region("b", "inara"), region("c", "flat")].map((r) => [r.id, r])),
} as unknown as Content;

describe("landing page", () => {
  const html = renderLanding(content);

  it("has one card per slot with a lazy live globe, the title and the three actions", () => {
    expect(html.match(/<li class="card">/g)).toHaveLength(3);
    expect(html).toContain('<iframe src="v/inara/" title="Inara &quot;&lt;b&gt; globe" loading="lazy" allow="fullscreen"></iframe>');
    expect(html.match(/>Open<\/a>/g)).toHaveLength(3);
    expect(html.match(/>Copy embed code<\/button>/g)).toHaveLength(3);
    expect(html).toContain('<a class="btn ghost" href="v/inara/atlas/">Browse the atlas</a>');
    expect(html).toContain("<h2>Base</h2>"); // a slot without a title uses its base map's name
    expect(html).toContain('<p class="muted">2 maps</p>');
    expect(html).toContain('<p class="muted">1 map</p>');
  });
  it("copies a slot embed code that names the slot's view and swaps in the site's address", () => {
    expect(html).toContain(`data-copy="&lt;iframe src=&quot;${LANDING_SITE_TOKEN}v/inara/&quot; width=&quot;100%&quot; height=&quot;480&quot;`);
    expect(html).toContain("title=&quot;Base map&quot;"); // flat slot: "map", not "globe"
    // The wiki's embed defaults: 12 px radius and the dark map background (src/shared/embed.ts EMBED_FRAME_STYLE).
    expect(html).toContain("style=&quot;border:0;border-radius:12px;background:#14120f&quot;");
    expect(html).not.toContain("background:transparent");
    expect(LANDING_JS).toContain(JSON.stringify(LANDING_SITE_TOKEN));
  });
  it("puts the admin page button in the header's top right and never mentions slots.json", () => {
    expect(html).toContain('<header><h1>World globe embeds</h1><a class="btn ghost" href="admin/">Admin page</a></header>');
    expect(html).not.toContain("<footer>");
    expect(html).not.toContain("slots.json");
  });
  it("stays unindexed, escapes titles, and its CSP allows only its own script (by hash) and same-site frames", () => {
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).not.toContain('Inara "<b>');
    expect(html).toContain(`'sha256-${createHash("sha256").update(LANDING_JS).digest("base64")}'`);
    expect(html).toContain("frame-src 'self'");
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html).toContain('<p class="sr" role="status" id="status"></p>');
  });
  it("leaves out the atlas without region data, and shows an empty state without slots", () => {
    const noAtlas = renderLanding({ ...content, regions: undefined } as Content);
    expect(noAtlas).not.toContain("Browse the atlas");
    const none = renderLanding({ slots: { slots: {} }, maps: new Map() } as unknown as Content);
    expect(none).toContain("No embeds yet.");
    expect(none).toContain('href="admin/"');
  });
});

describe("public pages theme", () => {
  it("declares every role of the admin page's scheme under the same names, light and dark", () => {
    const css = themeCss();
    for (const dark of [false, true]) {
      const scheme = schemeFromSeed(DEFAULT_SEED, dark);
      for (const r of ROLES) expect(css).toContain(`${roleProperty(r)}:${scheme[r]}`);
    }
    expect(css).toContain("@media (prefers-color-scheme:dark)");
    expect(css).toContain("--app-map-bg:");
  });
  it("follows the seed it is given", () => {
    expect(themeCss("#036879")).toContain(`--md-sys-color-primary:${schemeFromSeed("#036879", false).primary}`);
  });
});
