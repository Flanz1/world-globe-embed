/**
 * Renders the static HTML for one slot (/v/<slug>/index.html).
 * Everything needed for first paint is inline: CSS, config, the LQIP poster and the boot script.
 */
import { diameterFraction, distanceForZoom, posterVars } from "./params.ts";
import type { MapMeta, PreviewMap, Slot, ViewerConfig } from "./types.ts";
import type { RegionIndexEntry } from "./region.ts";
import { REGION_ID, underFill } from "./region.ts";
import { isYear } from "./timeline.ts";
import { cleanLegends } from "./pins.ts";
import { cleanName } from "./groups.ts";
import { DEFAULT_VIEW, TEXTURE_WIDTHS } from "./types.ts";
import { COMPACT_QUERY } from "./compact.ts";
import { THEME_CSS } from "./embed-theme.ts";
import { TILE_LEVELS } from "./tiles.ts";

export const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A base64 WebP data: URI and nothing else (no quotes, brackets or spaces). */
export const LQIP = /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/;

/** JSON that is safe inside a <script> element. */
export const scriptJson = (v: unknown): string =>
  JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

/** Builds the viewer config for a slot. `toRoot` is the relative path from the slot page to the site root. */
export function buildViewerConfig(slug: string, slot: Slot, map: MapMeta, toRoot = "../../"): ViewerConfig {
  const textures = TEXTURE_WIDTHS.filter((w) => map.sizes[`${w}`]).map((w) => ({
    w,
    url: toRoot + map.sizes[`${w}`]!,
  }));
  const { map: _map, title, ...overrides } = slot;
  void _map;
  const tiles = TILE_LEVELS.flatMap((w) => {
    const l = map.tiles?.[`${w}`];
    return l ? [{ ...l, url: toRoot + l.url }] : [];
  });
  return { ...DEFAULT_VIEW, ...overrides, slug, title: title ?? map.name, textures, ...(tiles.length ? { tiles } : {}), aspect: map.aspect, ...(map.vector ? { vector: toRoot + map.vector } : {}) };
}

export const CRITICAL_CSS = `
:root{color-scheme:light dark;--bg:transparent;--k:.8;--px:50%;--ph:100%;--py:50%;--pole:#e8dcc8}
html,body{margin:0;height:100%;overflow:hidden;background:var(--bg)}
body{font:12px/1.2 system-ui,sans-serif;-webkit-tap-highlight-color:transparent}
#stage{position:fixed;inset:0}
#poster{position:absolute;left:50%;top:50%;width:calc(var(--k) * min(100vw,100vh));aspect-ratio:1;transform:translate(-50%,-50%);border-radius:50%;
background-image:radial-gradient(circle at 34% 30%,rgba(255,244,224,.22),transparent 48%),radial-gradient(circle,transparent 58%,rgba(0,0,0,.5)),var(--lqip);
background-size:100% 100%,100% 100%,200% var(--ph);background-position:0 0,0 0,var(--px) var(--py);background-color:var(--pole);background-repeat:no-repeat,no-repeat,repeat-x;
transition:opacity .4s ease}
#globe{position:absolute;inset:0;width:100%;height:100%;display:block;opacity:0;transition:opacity .4s ease;touch-action:none;cursor:grab;outline:none}
.ready #globe{opacity:1}.ready #poster{opacity:0}
.vmap{position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none;opacity:0;transition:opacity .4s ease;overflow:hidden}
.ready .vmap{opacity:1}
.flat{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}
.note{position:absolute;inset:auto 16px;top:45%;margin:0;text-align:center;font-size:14px;color:#9d927b}
#ui{position:fixed;right:8px;bottom:8px;z-index:5;display:flex;flex-direction:column;gap:2px;padding:4px;border-radius:10px;background:var(--wge-panel);-webkit-backdrop-filter:var(--wge-blur);backdrop-filter:var(--wge-blur)}
#ui:hover,#ui:focus-within{opacity:1}
#ui button{all:unset;box-sizing:border-box;width:28px;height:28px;display:grid;place-items:center;border-radius:7px;cursor:pointer;color:var(--wge-on)}
#ui button:hover{background:var(--wge-hover)}
#ui button:focus-visible{outline:2px solid var(--wge-accent)}
#ui button[aria-pressed=true]{color:var(--wge-accent);background:var(--wge-pressed)}
#ui button{position:relative}
#ui button::after{content:attr(aria-label);position:absolute;right:calc(100% + 10px);top:50%;transform:translateY(-50%);padding:3px 8px;border-radius:5px;background:var(--wge-solid);color:var(--wge-on);font:600 12px/1.3 system-ui,sans-serif;white-space:nowrap;pointer-events:none;opacity:0;transition:opacity .12s}
@media (hover:hover){#ui button:hover::after{opacity:1;transition-delay:.4s}}
#ui button:focus-visible::after{opacity:1}
#ui.notip button::after{opacity:0!important}
#btn-lock[aria-pressed=false]::before{content:"";position:absolute}
#btn-lock[aria-pressed=false]::before{width:2px;height:20px;right:13px;bottom:4px;border-radius:1px;background:var(--wge-on);box-shadow:0 0 0 1px var(--wge-bg);transform:rotate(45deg)}
@media (pointer:coarse){#ui{gap:4px;border-radius:14px}#ui button{width:44px;height:44px;border-radius:10px}#ui button::after{display:none}}
#hint{position:fixed;left:50%;bottom:max(64px,calc(var(--wge-tl,0px) + 8px));transform:translateX(-50%);padding:6px 12px;border-radius:14px;background:var(--wge-panel);color:var(--wge-on);font:600 13px/1.3 system-ui,sans-serif;white-space:nowrap;pointer-events:none;opacity:0;transition:opacity .4s}
#hint.on{opacity:1}
@media (prefers-reduced-motion:reduce){#hint{transition:none}#ui button::after{transition:none}}
#ui:not(:has(button:not([hidden]))){display:none}
#ui [hidden],#legend[hidden],#ui[hidden]{display:none}
#legend{position:fixed;left:8px;bottom:8px;padding:6px 8px;border-radius:6px;color:var(--wge-on);background:var(--wge-chip);display:grid;gap:4px}
#legend i{display:inline-block;width:16px;height:3px;border-radius:1px;margin-right:6px;vertical-align:middle}
.flatview #poster{left:0;top:0;width:100%;height:100%;aspect-ratio:auto;transform:none;border-radius:0;background-color:transparent;
background-image:var(--lqip);background-size:var(--fw) var(--fh);background-position:var(--fx) var(--fy);background-repeat:repeat-x}
#btn-lock[aria-pressed=true] .i-open,#btn-lock[aria-pressed=false] .i-shut,#btn-view[data-view=flat] .i-flat,#btn-view[data-view=globe] .i-globe{display:none}
.rleaders{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:1;overflow:visible}
.rleader-g{transition:opacity .18s ease}
.rlabel{position:absolute;left:0;top:0;z-index:3;padding:3px 10px;border-radius:999px;background:var(--wge-chip);color:var(--wge-on);border:1px solid var(--wge-line);-webkit-backdrop-filter:var(--wge-blur);backdrop-filter:var(--wge-blur);font:500 12px/1.3 system-ui,-apple-system,sans-serif;letter-spacing:.01em;white-space:nowrap;pointer-events:none;max-width:60vw;overflow:hidden;text-overflow:ellipsis;box-shadow:0 1px 4px rgba(0,0,0,.22);transition:opacity .18s ease}
.rlabel.light{background:color-mix(in srgb,var(--wge-on) 92%,var(--wge-bg));color:var(--wge-bg);border-color:color-mix(in srgb,var(--wge-bg) 16%,transparent);box-shadow:0 2px 6px rgba(0,0,0,.24)}
.rlabel.plain{background:none;border:0;box-shadow:none;-webkit-backdrop-filter:none;backdrop-filter:none;color:var(--wge-on);font-weight:600;letter-spacing:.06em;text-transform:uppercase;text-shadow:0 1px 3px var(--wge-solid),0 0 8px var(--wge-solid);padding:1px 4px}
.rlabel[data-tier=major]{font-weight:600;letter-spacing:.015em}
.rlabel[data-tier=minor]{font-weight:500}
@media (prefers-reduced-motion:reduce){.rlabel,.rleader-g{transition:none}}
.rstack{position:absolute;left:10px;top:50%;transform:translateY(-50%);display:flex;flex-direction:column;align-items:flex-start;gap:8px;width:max-content;max-width:calc(100% - 20px);max-height:min(60%,calc(100% - 64px));z-index:4;pointer-events:none}
.rstack[data-pos=top-left]{left:10px;top:10px;right:auto;bottom:auto;transform:none;align-items:flex-start}
.rstack[data-pos=top-right]{left:auto;right:10px;top:10px;bottom:auto;transform:none;align-items:flex-end}
.rstack[data-pos=bottom-left]{left:10px;top:auto;right:auto;bottom:10px;transform:none;align-items:flex-start}
.rstack[data-pos=bottom-right]{left:auto;right:52px;top:auto;bottom:10px;transform:none;align-items:flex-end}
.rstack>*{pointer-events:auto;min-height:0;max-width:100%}
.rkey{position:relative;max-width:100%;min-width:0;max-height:100%;overflow:auto;border-radius:14px;border:1px solid var(--wge-line);background:var(--wge-panel);color:var(--wge-on);font:14px/1.35 system-ui,-apple-system,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.24);-webkit-backdrop-filter:var(--wge-blur);backdrop-filter:var(--wge-blur)}
.rkey-pins{border-top:1px solid var(--wge-line);padding:6px 12px 8px;display:flex;flex-direction:column;gap:4px}
.rkey-pins[hidden]{display:none}
.rkey-pins .wpl-chip{min-height:24px}
.rkey-pins .wpl-pill{font-size:13px;min-height:24px;padding:0 6px}
.rkey-head{all:unset;box-sizing:border-box;display:block;width:100%;padding:9px 14px;font-weight:600;font-size:14px;letter-spacing:.01em;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left}
.rkey-head:focus-visible{outline:2px solid var(--wge-accent)}
.rkey-head::after{content:"▾";margin-left:8px;opacity:.7}.rkey-head[aria-expanded=false]::after{content:"▸"}
.rkey ul{list-style:none;margin:0;padding:2px 14px 10px;display:grid;grid-template-columns:1fr;gap:6px 18px}
.rkey li{display:flex;align-items:center;gap:8px;min-width:0}
.rkey li span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rkey i{flex:none;width:18px;height:14px;border-radius:5px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--wge-on) 28%,transparent)}
.rkey i.dash{box-shadow:none;border:1px solid var(--wge-on);box-sizing:border-box;background:repeating-linear-gradient(135deg,color-mix(in srgb,var(--wge-on) 35%,transparent) 0 1px,transparent 1px 5px)}
@media (max-width:520px){[data-ruler=on] .rstack{display:none}}
@media ${COMPACT_QUERY}{.rstack,.rstack[data-pos]{top:8px;left:8px;right:auto;bottom:auto;transform:none;align-items:flex-start;max-height:min(35%,calc(100% - 52px))}}
.rkey[hidden],.rkey ul[hidden],.rlayers[hidden]{display:none}
.rlayers{display:grid;gap:3px;padding:2px 8px 6px}.rlayers label{display:flex;align-items:center;gap:6px;cursor:pointer;min-width:0}.rlayers-head{font-weight:600;opacity:.85}.rlayers input{margin:0;flex:none}.rlayers span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rgroup{padding:2px 14px 6px}.rgroup+.rgroup{border-top:1px solid var(--wge-line);padding-top:6px}.rgroup-head,.wpl-group{cursor:pointer}.rgroup-head{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:28px;font-weight:600;min-width:0}.rgroup-head span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.rgroup-keys{padding:2px 0 6px!important}@media (pointer:coarse){.rgroup-head{min-height:44px}}
.rlayers label{justify-content:space-between;gap:10px;min-height:28px}.rlayers input,.wpl-group input{appearance:none;-webkit-appearance:none;position:relative;order:2;box-sizing:border-box;width:40px;height:24px;border-radius:12px;border:2px solid var(--wge-off);background:transparent;cursor:pointer;transition:background-color .15s,border-color .15s}.rlayers input::before,.wpl-group input::before{content:"";position:absolute;top:50%;left:4px;width:10px;height:10px;border-radius:50%;background:var(--wge-off);transform:translateY(-50%);transition:left .15s,width .15s,height .15s,background-color .15s}.rlayers input:checked,.wpl-group input:checked{background:var(--wge-accent);border-color:var(--wge-accent)}.rlayers input:checked::before,.wpl-group input:checked::before{left:16px;width:18px;height:18px;background:var(--wge-on-accent)}.rlayers input:focus-visible,.wpl-group input:focus-visible{outline:2px solid var(--wge-accent);outline-offset:2px}@media (prefers-reduced-motion:reduce){.rlayers input,.wpl-group input,.rlayers input::before,.wpl-group input::before{transition:none}}@media (pointer:coarse){.rlayers label{min-height:44px}}
.rnote{position:fixed;left:8px;top:8px;margin:0;padding:3px 8px;border-radius:6px;background:var(--wge-chip);color:var(--wge-on);font-size:11px;pointer-events:none}
@media (prefers-reduced-motion:reduce){#poster,#globe,.vmap{transition:none}}
`.replace(/\n/g, "") + THEME_CSS;

const ICON_GRID =
  '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><circle cx="8" cy="8" r="6.5"/><ellipse cx="8" cy="8" rx="3" ry="6.5"/><path d="M1.5 8h13M2.7 4.5h10.6M2.7 11.5h10.6"/></svg>';
const ICON_FS =
  '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4"/></svg>';

const ICON_RULER =
  '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><rect x="1.5" y="5" width="13" height="6" rx="1"/><path d="M4.5 5v2.5M7 5v3.5M9.5 5v2.5M12 5v3.5"/></svg>';

const ICON_LOCK =
  '<svg class="i-shut" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5"/><path d="M5 7V5a3 3 0 0 1 6 0v2"/></svg>' +
  '<svg class="i-open" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5"/><path d="M5 7V5a3 3 0 0 1 5.8-1"/></svg>';
const ICON_VIEW =
  '<svg class="i-flat" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><rect x="1.5" y="3.5" width="13" height="9" rx="1"/><path d="M1.5 8h13M6 3.5v9M10 3.5v9"/></svg>' +
  '<svg class="i-globe" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><circle cx="8" cy="8" r="6.5"/><path d="M1.6 7.2c2.6 2 10.2 2 12.8 0"/><path d="M4.6 3.6a5 5 0 0 1 3.4-1.3" stroke-linecap="round"/></svg>';

export interface PageInput {
  cfg: ViewerConfig;
  /** LQIP data URI; empty on the preview page (boot fills it in). */
  lqip: string;
  /** Minified boot script (IIFE). */
  bootJs: string;
  /** URL of the viewer module relative to the page. */
  globeUrl: string;
  /** Chunks the 3D viewer imports (the boot script preloads them only for the globe view). */
  modulePreloads?: string[];
  /** URL of the flat (2D) viewer module and its chunks, relative to the page. */
  flatUrl?: string;
  flatPreloads?: string[];
  /** The optional viewer parts' chunks (region UI, pins, routes, inset), relative to the page: preloaded only where used. */
  featurePreloads?: { region?: string[]; pins?: string[]; routes?: string[]; inset?: string[] };
  /** Path from the page to the site root. */
  toRoot?: string;
  /** This slot's regions (id → where it is), for ?region=. */
  regions?: Record<string, RegionIndexEntry>;
  /** Preview page only: every map, picked with ?map=<id>. */
  maps?: Record<string, PreviewMap>;
  noindex?: boolean;
  /**
   * base64 SHA-256 of `bootJs` (see slotPageCsp). When set, the page carries a Content-Security-Policy
   * that allows only that inline script and this site's own modules.
   */
  bootHash?: string;
}

/**
 * The slot and preview pages' Content-Security-Policy. They share an origin with the admin page, which
 * opens the preview in an iframe, so script that sneaks into an embed could act as the signed-in admin.
 * Only the boot script (by hash) and this site's modules may run. Styles stay inline-able: the page sets
 * its poster through a style attribute. (frame-ancestors can't be set from a <meta>; embeds must be
 * frameable anyway.)
 */
export const slotPageCsp = (bootHash: string): string =>
  [
    "default-src 'none'",
    `script-src 'sha256-${bootHash}' 'self'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join("; ");

const finite = (...v: number[]) => v.every((n) => typeof n === "number" && Number.isFinite(n));

/** Re-checks the region index before it goes into the page, even though the schema already checked the data. */
function checkIndex(regions: Record<string, RegionIndexEntry>): Record<string, RegionIndexEntry> {
  const out: Record<string, RegionIndexEntry> = {};
  for (const [id, e] of Object.entries(regions)) {
    if (!REGION_ID.test(id)) throw new Error(`region id "${id}" is not a valid id`);
    if (!finite(...e.c, e.z, ...e.b) || e.c.length !== 2 || e.b.length !== 4) throw new Error(`region "${id}": bad index numbers`);
    const u = (e.u ?? []).filter((x) => REGION_ID.test(x.id)).map((x) => ({ id: x.id, ...(typeof x.label === "string" ? { label: x.label } : {}), ...(typeof x.on === "boolean" ? { on: x.on } : {}), ...(underFill(x.fill) !== undefined ? { fill: underFill(x.fill) } : {}) }));
    const uids = new Set(u.map((x) => x.id));
    // Own pins: this region's id first (when it has pins), then layer members; nothing else may be named.
    const rp = [...new Set((e.rp ?? []).filter((x) => typeof x === "string" && REGION_ID.test(x) && (x === id || uids.has(x))))];
    // Legend words belong to a map whose pins show here (this region or a layer member).
    const pl = rp.length ? cleanLegends(Object.fromEntries(Object.entries(e.pl ?? {}).filter(([k]) => rp.includes(k)))) : undefined;
    const lg = (e.lg ?? []).map((g) => ({ n: cleanName(g.n), ids: (g.ids ?? []).filter((x) => uids.has(x)) })).filter((g) => g.n && g.ids.length);
    out[id] = {
      c: [e.c[0], e.c[1]],
      z: e.z,
      b: [e.b[0], e.b[1], e.b[2], e.b[3]],
      ...(u.length ? { u } : {}),
      ...(rp.length ? { rp } : {}),
      ...(pl ? { pl } : {}),
      ...(lg.length && u.length ? { lg } : {}),
      ...(u.length && e.uc === false ? { uc: false as const } : {}),
      ...(u.length && typeof e.ut === "string" ? { ut: e.ut } : {}),
      ...(u.length && typeof e.ul === "string" ? { ul: e.ul } : {}),
      ...(u.length && e.ot === true ? { ot: true as const } : {}),
      // Years and the era group (src/shared/timeline.ts, eras.ts): an era's base must be in the index too.
      ...(isYear(e.f) ? { f: e.f } : {}),
      ...(isYear(e.t) ? { t: e.t } : {}),
      ...(typeof e.e === "string" && REGION_ID.test(e.e) && Object.prototype.hasOwnProperty.call(regions, e.e) ? { e: e.e } : {}),
    };
  }
  return out;
}

export function renderSlotPage({
  cfg,
  lqip,
  bootJs,
  globeUrl,
  modulePreloads = [],
  flatUrl,
  flatPreloads = [],
  featurePreloads,
  toRoot,
  regions,
  maps,
  noindex,
  bootHash,
}: PageInput): string {
  const k = diameterFraction(distanceForZoom(cfg.zoom)).toFixed(4);
  const title = escapeHtml(cfg.title);
  const first = cfg.textures[0];
  // The schema already limits these, but check anyway: this attribute is the one place map data meets raw HTML.
  if (lqip && !LQIP.test(lqip)) throw new Error(`map "${cfg.slug}": lqip must be a base64 WebP data: URI`);
  const pv = posterVars(cfg);
  const vars = [
    `--bg:${cfg.bg}`,
    `--k:${k}`,
    `--pole:${cfg.pole}`,
    ...Object.entries(pv).map(([key, v]) => `${key}:${v}`),
    ...(lqip ? [`--lqip:url("${lqip}")`] : []),
  ].join(";");
  const data = scriptJson({
    cfg,
    globe: globeUrl,
    ...(flatUrl ? { flat: flatUrl } : {}),
    preload: { globe: modulePreloads, flat: flatPreloads, ...(featurePreloads && Object.keys(featurePreloads).length ? { features: featurePreloads } : {}) },
    ...(toRoot ? { root: toRoot } : {}),
    ...(regions && Object.keys(regions).length ? { regions: checkIndex(regions) } : {}),
    ...(maps ? { maps } : {}),
  });
  return `<!doctype html>
<html lang="en" style="${escapeHtml(vars)}">
<head>
<meta charset="utf-8">
${bootHash ? `<meta http-equiv="Content-Security-Policy" content="${slotPageCsp(bootHash)}">\n` : ""}<meta name="viewport" content="width=device-width,initial-scale=1">
${noindex ? '<meta name="robots" content="noindex">\n' : ""}<title>${title}</title>
<link rel="icon" href="${escapeHtml(toRoot ?? "../../")}favicon.svg" type="image/svg+xml">
${first ? `<link rel="preload" href="${escapeHtml(first.url)}" as="fetch" type="image/webp" crossorigin>\n` : ""}<style>${CRITICAL_CSS}</style>
</head>
<body>
<div id="stage"><div id="poster" role="img" aria-label="${title}"></div><canvas id="globe" aria-label="${title}, drag to rotate, scroll or pinch to zoom"></canvas></div>
<div id="ui"${cfg.controls ? "" : " hidden"}><button id="btn-lock" type="button" hidden aria-pressed="true" aria-label="Lock view">${ICON_LOCK}</button><button id="btn-ruler" type="button" hidden aria-pressed="false" aria-label="Measure distance">${ICON_RULER}</button><button id="btn-view" type="button" hidden>${ICON_VIEW}</button><button id="btn-grid" type="button" aria-pressed="${cfg.grid}" aria-label="Grid">${ICON_GRID}</button><button id="btn-fs" type="button" aria-label="Fullscreen">${ICON_FS}</button></div>
<div id="legend" hidden><span><i style="background:#e8c44a"></i>Equator</span><span><i style="background:#e85050"></i>Prime meridian</span><span><i style="background:rgba(201,169,78,.6)"></i>30°</span><span><i style="background:rgba(201,169,78,.3)"></i>15°</span></div>
<script type="application/json" id="wge-data">${data}</script>
<script>${bootJs}</script>
</body>
</html>
`;
}

/** Map data for the preview page. `toRoot` is the path from the preview page to the site root. */
export function previewMaps(maps: Iterable<MapMeta>, toRoot = "../"): Record<string, PreviewMap> {
  const out: Record<string, PreviewMap> = {};
  for (const m of maps) {
    if (!LQIP.test(m.lqip)) throw new Error(`map "${m.id}": lqip must be a base64 WebP data: URI`);
    const tiles = TILE_LEVELS.flatMap((w) => {
      const l = m.tiles?.[`${w}`];
      return l ? [{ ...l, url: toRoot + l.url }] : [];
    });
    out[m.id] = {
      name: m.name,
      aspect: m.aspect,
      lqip: m.lqip,
      textures: TEXTURE_WIDTHS.filter((w) => m.sizes[`${w}`]).map((w) => ({ w, url: toRoot + m.sizes[`${w}`]! })),
      ...(tiles.length ? { tiles } : {}),
      ...(m.vector ? { vector: toRoot + m.vector } : {}),
    };
  }
  return out;
}
