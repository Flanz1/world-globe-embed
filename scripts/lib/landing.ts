/**
 * The landing page (index.html): one card per slot with a small live globe, the title, and three actions (Open, Copy
 * embed code, Browse the atlas), and a quiet link to the admin page. Static, unindexed, in the admin page's look
 * (public-style.ts). The embed code is built here with a placeholder for the site's address, which the page swaps for
 * its own when the button is pressed, so one build works on any domain.
 */
import { createHash } from "node:crypto";
import { escapeHtml } from "../../src/shared/page.ts";
import type { Content } from "./content.ts";
import { BASE_CSS, COPY_JS, publicCsp, themeCss } from "./public-style.ts";

/** Stands in for the site's address in embed codes. */
export const LANDING_SITE_TOKEN = "https://site.invalid/";

const CSS = `${themeCss()}
${BASE_CSS}
main{max-width:72rem;margin:0 auto;padding:32px 16px 16px}
h1{font-size:28px;line-height:1.2;font-weight:600;margin:0 0 6px}
.lede{margin:0 0 24px;max-width:60ch;color:var(--md-sys-color-on-surface-variant)}
.cards{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,400px),1fr));gap:16px}
.card{display:flex;flex-direction:column;gap:12px;min-width:0;background:var(--md-sys-color-surface-container-low);border:1px solid var(--md-sys-color-outline-variant);border-radius:16px;padding:12px}
.view{position:relative;aspect-ratio:16/10;border-radius:8px;overflow:hidden;background:var(--app-map-bg)}
.view iframe{position:absolute;inset:0;width:100%;height:100%;border:0}
.card h2{font-size:16px;line-height:1.3;font-weight:600;margin:0;overflow-wrap:anywhere}
.card p{margin:2px 0 0;font-size:13px}
.row{display:flex;flex-wrap:wrap;gap:8px;margin-top:auto}
.empty{background:var(--md-sys-color-surface-container-low);border:1px solid var(--md-sys-color-outline-variant);border-radius:12px;padding:16px;max-width:36rem}
.empty p{margin:0 0 12px}
footer{max-width:72rem;margin:0 auto;padding:24px 16px 32px;font-size:13px}
footer a{display:inline-flex;align-items:center;min-height:32px;color:var(--md-sys-color-on-surface-variant)}
@media (pointer:coarse){footer a{min-height:44px}}
@media (max-width:420px){main{padding-top:20px}h1{font-size:24px}}`;

/** Runs in the page: the Copy embed code buttons. */
export const LANDING_JS = `(()=>{
const ROOT="./";
${COPY_JS(LANDING_SITE_TOKEN)}
for(const b of document.querySelectorAll("[data-copy]"))b.addEventListener("click",()=>copyCode(b,b.dataset.copy));
})();`;

export function renderLanding({ slots, maps, regions }: Content): string {
  const hash = createHash("sha256").update(LANDING_JS, "utf8").digest("base64");
  // The atlas pages exist exactly when the build has region data (see generateAtlasPages).
  const atlas = regions !== undefined;
  const cards = Object.entries(slots.slots)
    .map(([slug, s]) => {
      const title = s.title ?? maps.get(s.map)?.name ?? slug;
      const n = atlas ? [...regions.values()].filter((r) => r.properties.slot === slug).length : 0;
      const code =
        `<iframe src="${LANDING_SITE_TOKEN}v/${slug}/" width="100%" height="480" ` +
        `style="border:0;border-radius:8px;background:transparent" loading="lazy" allow="fullscreen" ` +
        `title="${escapeHtml(`${title} ${s.view === "flat" ? "map" : "globe"}`)}"></iframe>`;
      return `<li class="card">
<div class="view"><iframe src="v/${slug}/" title="${escapeHtml(`${title} ${s.view === "flat" ? "map" : "globe"}`)}" loading="lazy" allow="fullscreen"></iframe></div>
<div><h2>${escapeHtml(title)}</h2>${atlas ? `<p class="muted">${n} ${n === 1 ? "map" : "maps"}</p>` : ""}</div>
<div class="row"><a class="btn" href="v/${slug}/">Open</a><button type="button" class="btn ghost" data-copy="${escapeHtml(code)}">Copy embed code</button>${atlas ? `<a class="btn ghost" href="v/${slug}/atlas/">Browse the atlas</a>` : ""}</div></li>`;
    })
    .join("\n");
  const body = cards
    ? `<ul class="cards">\n${cards}\n</ul>`
    : `<div class="empty"><p>No embeds yet. Add one in the admin page.</p><a class="btn" href="admin/">Open the admin page</a></div>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${publicCsp(hash)}"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>World globe embeds</title><link rel="icon" href="favicon.svg" type="image/svg+xml"><style>${CSS}</style></head>
<body><main><h1>World globe embeds</h1>
<p class="lede">Live maps to put in your notes. Open one, or copy its embed code and paste it into a note.</p>
${body}
<p class="sr" role="status" id="status"></p></main>
<footer><a href="admin/">Admin page</a></footer>
<script>${LANDING_JS}</script></body></html>
`;
}
