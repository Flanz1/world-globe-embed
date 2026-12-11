/** Embed snippets for regions. Uses the same escapeHtml as the slot snippet and the page generator. */
import { escapeHtml } from "./page.ts";
import { clamp } from "./params.ts";
import { parseColour, type EmbedTheme } from "./embed-theme.ts";

/* ── Embed code ── */

/**
 * The inline style of every iframe the site hands out to paste (the gallery, the admin page, the atlas, the region and
 * route dialogs), matching the wiki's embed defaults (its .docs/design-guide.md, "Embeds"): no border, a 12 px radius,
 * and the dark map background (#14120f, the admin page's --app-map-bg) behind the globe while it loads and around it
 * after, since the embed page itself is transparent. Only new code changes: iframes already pasted into notes keep the
 * style they were copied with.
 */
export const EMBED_FRAME_STYLE = "border:0;border-radius:12px;background:#14120f";

export interface EmbedOptions {
  view: "globe" | "flat";
  height: number;
  label: boolean;
  dim: boolean;
  lock: boolean;
  /** Show the region's legend (key=0 hides it). */
  key: boolean;
  /** Draw the slot's map pins on top (pins=1). */
  pins?: boolean;
  /** UI colours: follow the page (auto, the default), or always dark / light. */
  theme?: EmbedTheme;
  /** Accent colour (#rrggbb) for buttons and switches; the theme's own when unset. */
  accent?: string;
}

export const defaultEmbedOptions = (region: { label?: boolean }): EmbedOptions => ({
  view: "globe",
  height: 480,
  label: region.label ?? true,
  dim: false,
  lock: true,
  key: true,
});

/** v/<slot>/?region=<id>&view=… with only the params that differ from the defaults. */
export function regionEmbedUrl(site: string | URL, slot: string, region: { id: string; label?: boolean }, o: EmbedOptions): string {
  const q = new URLSearchParams({ region: region.id, view: o.view });
  if (o.label !== (region.label ?? true)) q.set("label", o.label ? "1" : "0");
  if (o.dim) q.set("dim", "1");
  if (!o.lock) q.set("lock", "0");
  if (o.key === false) q.set("key", "0");
  if (o.pins) q.set("pins", "1");
  if (o.theme && o.theme !== "auto") q.set("theme", o.theme);
  const accent = parseColour(o.accent);
  if (accent) q.set("accent", accent.slice(1));
  return new URL(`v/${encodeURIComponent(slot)}/?${q}`, site).href;
}

export function regionEmbedCode(
  site: string | URL,
  slot: string,
  slotTitle: string,
  region: { id: string; name: string; label?: boolean },
  o: EmbedOptions,
): string {
  const height = Math.round(clamp(Number.isFinite(o.height) ? o.height : 480, 100, 2000));
  return (
    `<iframe src="${escapeHtml(regionEmbedUrl(site, slot, region, o))}"\n` +
    `        width="100%" height="${height}" style="${EMBED_FRAME_STYLE}"\n` +
    `        loading="lazy" allow="fullscreen" title="${escapeHtml(`${region.name} (${slotTitle})`)}"></iframe>`
  );
}
