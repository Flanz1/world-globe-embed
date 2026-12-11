/**
 * The atlas page (v/<slot>/atlas/index.html): every map of a slot, by folder. A folder list on the left (a menu on
 * phones) follows the admin page's folder tree; each tile starts as a light preview (the map's outline, or its pins
 * as dots, as inline SVG: no image and no iframe) and only loads the real embed when the reader asks. Static: no
 * Worker calls. In the admin page's look (public-style.ts), light and dark.
 */
import { createHash } from "node:crypto";
import { defaultEmbedOptions, regionEmbedCode } from "../../src/shared/embed.ts";
import { escapeHtml } from "../../src/shared/page.ts";
import { childrenOf, type CategoriesFile } from "../../src/shared/categories.ts";
import { OUTLINE_H, OUTLINE_W, displayName, outlinePath, pinDots, tileTitle } from "../../src/shared/outline.ts";
import { pinColor, type PinFeature } from "../../src/shared/pins.ts";
import type { RegionFeature } from "../../src/shared/region.ts";
import type { Content } from "./content.ts";
import type { GeneratedPage } from "./pages.ts";
import { BASE_CSS, COPY_JS, publicCsp, themeCss } from "./public-style.ts";

/** Stands in for the site's address in embed codes; the page swaps in the real one when it runs. */
export const SITE_TOKEN = "https://site.invalid/";

/** Id of the "Uncategorized" entry in the folder list (no folder id can start with "~"). */
export const NO_FOLDER = "~";

/** A folder of the admin page's tree, as far as it holds maps of the slot. */
export interface FolderNode {
  id: string;
  name: string;
  /** Maps directly in this folder (pinned first), without subfolders. */
  own: string[];
  children: FolderNode[];
  /** Maps in this folder and everything inside it. */
  total: number;
}

interface Group {
  id: string;
  name: string;
  ids: string[];
  /** Ids of the folders from the top one down to this one. */
  trail: string[];
}

/** The slot's maps as the admin page's folder tree (same order, folders with no map of the slot left out) and the maps in no folder. */
export function atlasTree(slug: string, regions: ReadonlyMap<string, RegionFeature>, cats: CategoriesFile | undefined): { folders: FolderNode[]; rest: string[] } {
  const ids = [...regions.values()].filter((r) => r.properties.slot === slug).map((r) => r.id).sort();
  const have = new Set(ids);
  const placed = new Set<string>();
  const walk = (parent: string | null): FolderNode[] =>
    childrenOf(cats, parent).flatMap((k) => {
      const own = [...(k.pinned ?? []), ...k.regions.filter((id) => !(k.pinned ?? []).includes(id))].filter((id) => have.has(id) && !placed.has(id));
      own.forEach((id) => placed.add(id));
      const children = walk(k.id);
      const total = own.length + children.reduce((n, c) => n + c.total, 0);
      return total ? [{ id: k.id, name: k.name, own, children, total }] : [];
    });
  const folders = walk(null);
  return { folders, rest: ids.filter((id) => !placed.has(id)) };
}

/** The slot's maps grouped by folder (depth first, "Parent / Child" names); maps in no folder go last. */
export function atlasGroups(slug: string, regions: ReadonlyMap<string, RegionFeature>, cats: CategoriesFile | undefined): Group[] {
  const { folders, rest } = atlasTree(slug, regions, cats);
  const groups: Group[] = [];
  const walk = (list: FolderNode[], names: string[], trail: string[]) => {
    for (const f of list) {
      if (f.own.length) groups.push({ id: f.id, name: [...names, f.name].join(" / "), ids: f.own, trail: [...trail, f.id] });
      walk(f.children, [...names, f.name], [...trail, f.id]);
    }
  };
  walk(folders, [], []);
  if (rest.length) groups.push({ id: NO_FOLDER, name: groups.length ? "Uncategorized" : "Maps", ids: rest, trail: [NO_FOLDER] });
  return groups;
}

const CSS = `${themeCss()}
${BASE_CSS}
header.top{background:var(--md-sys-color-surface-container);padding:16px 0}
.top>div{max-width:72rem;margin:0 auto;padding:0 16px;display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center}
.top .intro{flex:1 1 24rem;min-width:0}
h1{font-size:24px;line-height:1.2;font-weight:600;margin:0}
.top p{margin:4px 0 0;font-size:14px}
.top .links{display:flex;gap:8px;flex-wrap:wrap}
.bar{position:sticky;top:0;z-index:3;padding:8px 16px;background:var(--md-sys-color-surface);border-bottom:1px solid var(--md-sys-color-outline-variant)}
.bar .btn{width:100%;justify-content:space-between}
.bar .btn .cur{overflow:hidden;text-overflow:ellipsis;font-weight:600}
.layout{max-width:72rem;margin:0 auto;padding:16px;display:grid;gap:16px;align-items:start}
.layout>*{min-width:0}
nav.folders{display:none;background:var(--md-sys-color-surface-container-low);border:1px solid var(--md-sys-color-outline-variant);border-radius:12px;padding:8px}
nav.folders.open{display:block;max-height:60vh;overflow:auto}
@media (max-width:767.98px){nav.folders.open{position:fixed;left:16px;right:16px;top:var(--ftop,60px);z-index:4;max-height:calc(100vh - var(--ftop,60px) - 16px);max-height:calc(100dvh - var(--ftop,60px) - 16px);overscroll-behavior:contain;box-shadow:0 4px 16px color-mix(in srgb,var(--md-sys-color-on-surface) 25%,transparent)}}
.fhead{display:flex;align-items:center;justify-content:space-between;padding:0 4px 4px 8px}
.cap{font-size:12px;font-weight:600;color:var(--md-sys-color-on-surface-variant)}
.tree,.tree ul{list-style:none;margin:0;padding:0}
.tree ul{padding-left:18px}
.frow{display:flex;align-items:center;gap:2px}
.arrow{flex:none;width:32px;height:32px;display:grid;place-items:center;padding:0;border:0;border-radius:50%;background:none;color:var(--md-sys-color-on-surface-variant);cursor:pointer}
.arrow:hover{background-image:linear-gradient(color-mix(in srgb,currentColor 8%,transparent) 0 0)}
.arrow .chev{width:7px;height:7px;border:solid currentColor;border-width:0 2px 2px 0;transform:rotate(-45deg);transition:transform .12s}
@media (prefers-reduced-motion:reduce){.arrow .chev{transition:none}}
.arrow[aria-expanded=true] .chev{transform:rotate(45deg)}
.pad{flex:none;width:32px}
a.f{flex:1;min-width:0;display:flex;align-items:center;gap:8px;min-height:32px;padding:0 10px;border-radius:8px;color:var(--md-sys-color-on-surface);text-decoration:none}
a.f .t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
a.f .n{flex:none;font-size:12px;color:var(--md-sys-color-on-surface-variant)}
a.f:hover{background-image:linear-gradient(color-mix(in srgb,currentColor 8%,transparent) 0 0)}
a.f[aria-current=true]{background-color:var(--md-sys-color-secondary-container);color:var(--md-sys-color-on-secondary-container);box-shadow:inset 0 0 0 1px var(--md-sys-color-outline);font-weight:600}
a.f[aria-current=true] .n{color:inherit}
a.f:focus-visible{outline-offset:-2px}
h2{font-size:20px;line-height:1.3;font-weight:600;margin:0 0 4px;scroll-margin-top:64px}
h2 .n{font-size:13px;font-weight:500;color:var(--md-sys-color-on-surface-variant);margin-left:8px}
h3{font-size:16px;font-weight:600;margin:20px 0 8px;display:flex;align-items:baseline;gap:8px;overflow-wrap:anywhere}
h3 small{font-size:12px;font-weight:500;color:var(--md-sys-color-on-surface-variant)}
section{content-visibility:auto;contain-intrinsic-size:auto 400px}
.grid{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,220px),1fr));gap:16px}
.tile{background:var(--md-sys-color-surface-container-low);border:1px solid var(--md-sys-color-outline-variant);border-radius:16px;padding:10px;display:flex;flex-direction:column;gap:6px;min-width:0}
.view{aspect-ratio:16/10;border-radius:8px;overflow:hidden;background:var(--app-map-bg);position:relative}
.view.live{background:var(--md-sys-color-surface-container-high)}
.view svg{width:100%;height:100%;display:block}
.view iframe{position:absolute;inset:0;width:100%;height:100%;border:0}
.view .none{position:absolute;inset:0;display:grid;place-items:center;font-size:13px;color:var(--app-map-on)}
.name{font-weight:600;font-size:16px;line-height:1.3;overflow-wrap:anywhere}
code{font:12px ui-monospace,monospace;color:var(--md-sys-color-on-surface-variant);overflow-wrap:anywhere}
.row{display:flex;gap:8px;flex-wrap:wrap;margin-top:auto;padding-top:4px}
.empty{background:var(--md-sys-color-surface-container-low);border:1px solid var(--md-sys-color-outline-variant);border-radius:12px;padding:16px;max-width:36rem}
@media (min-width:768px){
.bar{display:none}
.layout{gap:24px;padding:24px 16px}
.layout.has-nav{grid-template-columns:240px minmax(0,1fr)}
nav.folders{display:block;position:sticky;top:16px;max-height:calc(100vh - 32px);overflow:auto}
h2{scroll-margin-top:16px}
}
@media (pointer:coarse){.arrow{width:44px;height:44px}.pad{width:44px}a.f{min-height:44px}}`;

/** Runs in the page: the folder list (picking a folder shows its maps, the choice is in the address), the phone menu, Load live view and Copy embed code. */
export const ATLAS_JS = `(()=>{
const ROOT="../../../";
${COPY_JS(SITE_TOKEN)}
const links=[...document.querySelectorAll("a[data-f]")],secs=[...document.querySelectorAll("section[data-trail]")],cur=document.getElementById("cur"),st=document.getElementById("status"),menu=document.getElementById("fmenu"),bar=document.querySelector(".bar"),nav=document.getElementById("folders");
const label=a=>a.querySelector(".t").textContent;
const fold=(li,on)=>{const b=li.querySelector(":scope>.frow>.arrow");if(!b)return;b.setAttribute("aria-expanded",on);li.querySelector(":scope>ul").hidden=!on};
const fromHash=()=>{let h="";try{h=decodeURIComponent(location.hash)}catch{}const m=/^#f\\/(.+)$/.exec(h);return m&&links.some(a=>a.dataset.f===m[1])?m[1]:""};
const show=id=>{let n=0;for(const s of secs){const on=!id||s.dataset.trail.split(" ").includes(id);s.hidden=!on;if(on)n+=+s.dataset.n}
let sel=links[0];for(const a of links){if(a.dataset.f===id){sel=a;a.setAttribute("aria-current","true")}else a.removeAttribute("aria-current")}
const word=n+(n===1?" map":" maps");cur.firstChild.textContent=label(sel);cur.querySelector(".n").textContent=word;if(menu)menu.querySelector(".cur").textContent=label(sel);
if(st)st.textContent="Showing "+word+(id?" in "+label(sel):"")+".";
for(let li=sel.closest("li").parentElement.closest("li");li;li=li.parentElement.closest("li"))fold(li,true)};
if(links.length){
const sync=(scroll)=>{show(fromHash());if(scroll&&cur.getBoundingClientRect().top<0)cur.scrollIntoView()};
addEventListener("hashchange",()=>{sync(true);if(menu)closeMenu()});
for(const b of document.querySelectorAll(".arrow"))b.addEventListener("click",()=>fold(b.closest("li"),b.getAttribute("aria-expanded")!=="true"));
const all=document.querySelector("[data-fold]");
if(all)all.addEventListener("click",()=>{const open=all.dataset.fold==="open";for(const li of document.querySelectorAll(".tree li"))fold(li,!open);all.dataset.fold=open?"closed":"open";all.textContent=open?"Expand all":"Collapse all"});
const closeMenu=()=>{nav.classList.remove("open");menu.setAttribute("aria-expanded","false")};
const place=()=>nav.style.setProperty("--ftop",Math.max(0,bar.getBoundingClientRect().bottom)+4+"px");
if(menu){menu.addEventListener("click",()=>{const o=nav.classList.toggle("open");menu.setAttribute("aria-expanded",o);if(o)place()});
addEventListener("scroll",()=>{if(nav.classList.contains("open"))place()},{passive:true});addEventListener("resize",()=>{if(nav.classList.contains("open"))place()});
addEventListener("keydown",e=>{if(e.key==="Escape"&&nav.classList.contains("open")){closeMenu();menu.focus()}});
for(const a of links)a.addEventListener("click",()=>{if(location.hash===a.getAttribute("href"))closeMenu()})}
sync(false)}
const open=[];
const unload=t=>{const i=open.indexOf(t);if(i>=0)open.splice(i,1);const v=t.querySelector(".view");v.classList.remove("live");v.replaceChildren(t._svg);t.querySelector("[data-live]").hidden=false;t.querySelector("[data-unload]").hidden=true};
for(const t of document.querySelectorAll(".tile")){
const live=t.querySelector("[data-live]"),off=t.querySelector("[data-unload]"),copy=t.querySelector("[data-copy]"),view=t.querySelector(".view");
t._svg=view.firstElementChild;
live.addEventListener("click",()=>{if(open.length>=2)unload(open[0]);const f=document.createElement("iframe");f.src=new URL(t.dataset.src,location.href).href;f.title=t.dataset.title;f.allow="fullscreen";f.loading="lazy";view.classList.add("live");view.replaceChildren(f);open.push(t);live.hidden=true;off.hidden=false;off.focus()});
off.addEventListener("click",()=>{unload(t);live.focus()});
copy.addEventListener("click",()=>copyCode(copy,copy.dataset.copy));
}})();`;

const tile = (r: RegionFeature, slug: string, title: string, pins: readonly PinFeature[]): string => {
  const id = r.id;
  const name = tileTitle(r);
  const o = { ...defaultEmbedOptions(r.properties), view: "flat" as const };
  const code = regionEmbedCode(SITE_TOKEN, slug, title, { id, name: displayName(r), label: r.properties.label }, defaultEmbedOptions(r.properties));
  const src = regionEmbedCode(SITE_TOKEN, slug, title, { id, name: displayName(r) }, o).match(/src="([^"]+)"/)![1].replace(/&amp;/g, "&").replace(SITE_TOKEN, "../../../");
  const col = /^#[0-9a-fA-F]{3,8}$/.test(r.properties.color) ? r.properties.color : "#888";
  const op = typeof r.properties.fillOpacity === "number" ? Math.min(1, Math.max(0.15, r.properties.fillOpacity + 0.2)) : 0.55;
  const d = outlinePath(r);
  const mine = d ? [] : pins.filter((p) => p.properties.region === id && p.geometry.coordinates.every(Number.isFinite));
  const dots = pinDots(mine.map((p) => p.geometry.coordinates));
  const svg = (label: string, inner: string) => `<svg viewBox="0 0 ${OUTLINE_W} ${OUTLINE_H}" role="img" aria-label="${escapeHtml(label)}">${inner}</svg>`;
  const preview = d
    ? svg(`Outline of ${name}`, `<path d="${d}" fill="${col}" fill-opacity="${op}" stroke="${col}" stroke-width="1.2" fill-rule="evenodd" stroke-linejoin="round"/>`)
    : dots.length
      ? svg(`Pins of ${name}`, mine.map((p, i) => `<circle cx="${dots[i][0]}" cy="${dots[i][1]}" r="3.2" fill="${pinColor(p.properties)}" stroke="var(--app-map-on)" stroke-width="1"/>`).join(""))
      : `<span class="none">Nothing drawn yet</span>`;
  return `<li class="tile" data-src="${escapeHtml(src)}" data-title="${escapeHtml(`Live view of ${name}`)}">
<div class="view">${preview}</div>
<div class="name">${escapeHtml(name)}</div>${name !== id ? `<code>${escapeHtml(id)}</code>` : ""}
<div class="row"><button type="button" class="btn tonal" data-live>Load live view</button><button type="button" class="btn tonal" data-unload hidden>Show preview</button><button type="button" class="btn ghost" data-copy="${escapeHtml(code)}">Copy embed code</button></div></li>`;
};

const folderItem = (f: FolderNode): string => {
  const arrow = f.children.length ? `<button type="button" class="arrow" aria-expanded="true" aria-label="${escapeHtml(f.name)} subfolders"><span class="chev"></span></button>` : `<span class="pad"></span>`;
  return `<li><div class="frow">${arrow}<a class="f" href="#f/${escapeHtml(f.id)}" data-f="${escapeHtml(f.id)}"><span class="t">${escapeHtml(f.name)}</span><span class="n">${f.total}</span></a></div>${
    f.children.length ? `<ul>${f.children.map(folderItem).join("")}</ul>` : ""
  }</li>`;
};

/** One atlas page per slot, at v/<slot>/atlas/index.html, for every slot when the build has region data. */
export function generateAtlasPages(content: Content, cats?: CategoriesFile): GeneratedPage[] {
  const regions = content.regions;
  if (!regions) return [];
  const hash = createHash("sha256").update(ATLAS_JS, "utf8").digest("base64");
  const pages: GeneratedPage[] = [];
  for (const [slug, slot] of Object.entries(content.slots.slots)) {
    const { folders, rest } = atlasTree(slug, regions, cats);
    const groups = atlasGroups(slug, regions, cats);
    const total = groups.reduce((n, g) => n + g.ids.length, 0);
    const title = slot.title ?? content.maps.get(slot.map)?.name ?? slug;
    const pins = [...(content.pins?.values() ?? [])].filter((p) => p.properties.slot === slug);
    const sections = groups
      .map(
        (g) =>
          `<section data-trail="${escapeHtml(g.trail.join(" "))}" data-n="${g.ids.length}"><h3>${escapeHtml(g.name)} <small>${g.ids.length}</small></h3><ul class="grid">${g.ids.map((id) => tile(regions.get(id)!, slug, title, pins)).join("\n")}</ul></section>`,
      )
      .join("\n");
    // With no folders there is nothing to choose between: no list, no menu.
    const hasList = folders.length > 0;
    const list = hasList
      ? `<nav class="folders" id="folders" aria-label="Folders"><div class="fhead"><span class="cap">Folders</span><button type="button" class="btn text" data-fold="open">Collapse all</button></div>
<ul class="tree"><li><div class="frow"><span class="pad"></span><a class="f" href="#all" data-f=""><span class="t">All maps</span><span class="n">${total}</span></a></div></li>${folders.map(folderItem).join("")}${
          rest.length ? `<li><div class="frow"><span class="pad"></span><a class="f" href="#f/${NO_FOLDER}" data-f="${NO_FOLDER}"><span class="t">Uncategorized</span><span class="n">${rest.length}</span></a></div></li>` : ""
        }</ul></nav>`
      : "";
    pages.push({
      path: `v/${slug}/atlas/index.html`,
      html: `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${publicCsp(hash)}"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Atlas: ${escapeHtml(title)}</title><link rel="icon" href="../../../favicon.svg" type="image/svg+xml"><style>${CSS}</style></head>
<body><header class="top"><div><div class="intro"><h1>${escapeHtml(title)} atlas</h1>
<p class="muted">Every map on this slot, by folder. Load a live view, or copy a map's embed code for your notes.</p></div>
<div class="links"><a class="btn ghost" href="../../">Open the embed</a><a class="btn ghost" href="../../../">All embeds</a></div></div></header>
${hasList ? `<div class="bar"><button type="button" class="btn ghost" id="fmenu" aria-expanded="false" aria-controls="folders"><span>Folders: <span class="cur">All maps</span></span><span aria-hidden="true">▾</span></button></div>\n` : ""}<div class="layout${hasList ? " has-nav" : ""}">
${list}
<main><h2 id="cur" tabindex="-1"><span>All maps</span><span class="n">${total} ${total === 1 ? "map" : "maps"}</span></h2>
${sections || `<p class="empty">No maps on this slot yet.</p>`}</main></div>
<p class="sr" role="status" id="status"></p>
<script>${ATLAS_JS}</script></body></html>
`,
    });
  }
  return pages;
}
