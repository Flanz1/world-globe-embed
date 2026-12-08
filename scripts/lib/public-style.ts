/**
 * The look of the two static public pages (landing page, atlas): the admin page's Material You colour roles and
 * button kinds, generated at build time so neither page imports the admin stylesheet. The role values come from
 * schemeFromSeed() (the default seed gives the Rosé Pine default scheme) under the same custom property names admin.css declares, light and dark
 * following the system. Map, pin and outline colours are data and never use these roles.
 */
import { DEFAULT_SEED, ROLES, schemeFromSeed } from "../../src/shared/hct.ts";
import { roleProperty } from "../../src/shared/theme-prefs.ts";

/** The role declarations of one scheme, as CSS text. */
const decls = (seed: string, dark: boolean): string => {
  const s = schemeFromSeed(seed, dark);
  return ROLES.map((r) => `${roleProperty(r)}:${s[r]}`).join(";");
};

/** `:root` custom properties for light and dark: every colour role, and the dark map background (in both themes) with the text on it. */
export function themeCss(seed: string = DEFAULT_SEED): string {
  const map = "--app-map-bg:#14120f;--app-map-on:#eae1d6";
  return `:root{color-scheme:light dark;${decls(seed, false)};${map}}
@media (prefers-color-scheme:dark){:root{${decls(seed, true)}}}`;
}

/** Reset, page, links, focus ring, the four button kinds, and the screen-reader-only class. Uses only the role properties. */
export const BASE_CSS = `*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--md-sys-color-surface);color:var(--md-sys-color-on-surface);font:15px/1.45 system-ui,sans-serif;accent-color:var(--md-sys-color-primary)}
a{color:var(--md-sys-color-primary)}
:focus-visible{outline:2px solid var(--md-sys-color-primary);outline-offset:2px}
[hidden]{display:none!important}
.sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
.muted{color:var(--md-sys-color-on-surface-variant)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;flex:none;white-space:nowrap;font:500 13px/18px system-ui,sans-serif;min-height:32px;padding:0 14px;border-radius:999px;border:1px solid transparent;background-color:var(--md-sys-color-primary);color:var(--md-sys-color-on-primary);text-decoration:none;cursor:pointer}
.btn:hover{background-image:linear-gradient(color-mix(in srgb,currentColor 8%,transparent) 0 0)}
.btn:focus-visible,.btn:active{background-image:linear-gradient(color-mix(in srgb,currentColor 10%,transparent) 0 0)}
.btn.tonal{background-color:var(--md-sys-color-primary-container);color:var(--md-sys-color-on-primary-container)}
.btn.ghost{background-color:transparent;color:var(--md-sys-color-primary);border-color:var(--md-sys-color-outline)}
.btn.text{background-color:transparent;color:var(--md-sys-color-primary);padding:0 10px}
.btn.big{min-height:40px;padding:0 20px;font-size:14px}
@media (pointer:coarse){.btn{min-height:44px}}
@media (prefers-reduced-motion:reduce){*{scroll-behavior:auto!important}}`;

/**
 * Runs in the page (which defines `ROOT`, the site's address relative to it): `copyCode(button, code)` puts the embed code on the clipboard (the site's address swapped in for
 * `token`) and says so in words, on the button and in the page's polite status line (#status).
 */
export const COPY_JS = (token: string): string => `const copyCode=async(b,code)=>{
const root=new URL(ROOT,location.href).href,text=code.split(${JSON.stringify(token)}).join(root),was=b.dataset.label||(b.dataset.label=b.textContent),st=document.getElementById("status");
const say=m=>{if(!b.style.minWidth)b.style.minWidth=b.offsetWidth+"px";b.textContent=m;if(st)st.textContent=m==="Copied"?"Embed code copied to the clipboard.":"Copy failed. Your browser did not allow copying; try again or open this page in another browser.";clearTimeout(b._t);b._t=setTimeout(()=>{b.textContent=was;b.style.minWidth="";if(st)st.textContent=""},2200)};
try{await navigator.clipboard.writeText(text);say("Copied")}catch{const a=document.createElement("textarea");a.value=text;document.body.append(a);a.select();let ok=false;try{ok=document.execCommand("copy")}catch{}a.remove();say(ok?"Copied":"Copy failed")}};`;

/** A CSP that allows only the page's own inline script (by hash), inline styles and same-site frames. */
export const publicCsp = (scriptHash: string): string =>
  ["default-src 'none'", `script-src 'sha256-${scriptHash}'`, "style-src 'unsafe-inline'", "img-src 'self'", "frame-src 'self'", "base-uri 'none'", "form-action 'none'", "object-src 'none'"].join("; ");
