/**
 * Which optional parts of the viewer a page uses, worked out by the boot script before either viewer loads: so it
 * can preload just those chunks (no import waterfall on region or pin embeds, nothing extra on plain ones) and start
 * fetching the pins file alongside the region.
 */
import { PIN_ID, parsePinsParam } from "../shared/pins.ts";
import { parseInset, routeSelection, routesWanted } from "../shared/params.ts";
import type { BootData, ViewMode } from "./contract.ts";

/** The optional chunks, each preloaded only when the page shows it. */
export type Feature = "region" | "pins" | "routes" | "inset" | "vector";
const FEATURES: readonly Feature[] = ["region", "pins", "routes", "inset", "vector"];

/**
 * Whether this embed fetches pins/<slot>.json: it shows pins (?pins=…, else the region's own) and is a published
 * slot (the admin preview gets its pins by message). The same test setupPins makes.
 */
export function pinsFileWanted(search: string, regionPins: string | undefined, slug: string): boolean {
  if (slug === "preview" || !PIN_ID.test(slug)) return false;
  return !!parsePinsParam(new URLSearchParams(search).get("pins") ?? regionPins);
}

/** Whether the embed shows routes (route-load.ts then imports routes.ts). The admin preview loads them on message. */
export function routesShown(search: string, cfg: { slug: string; pins?: string; routes?: { k: string[]; m: string[] } }): boolean {
  return cfg.slug !== "preview" && routesWanted(routeSelection(search, cfg.pins), cfg.routes);
}

/** Whether the locator inset shows (?inset=, else on region embeds; see shared/inset.ts insetWanted). Never in the admin preview. */
export function insetShown(search: string, hasRegion: boolean, slug: string): boolean {
  return slug !== "preview" && (parseInset(search) ?? hasRegion);
}

/** Module URLs to preload for `view` and the features in use, the viewer's own first, each once. */
export function preloadList(data: Pick<BootData, "globe" | "flat" | "preload">, view: ViewMode, features: Partial<Record<Feature, boolean>>): string[] {
  const out = [view === "flat" ? data.flat! : data.globe, ...(data.preload?.[view] ?? [])];
  for (const f of FEATURES) if (features[f]) out.push(...(data.preload?.features?.[f] ?? []));
  return [...new Set(out.filter(Boolean))];
}

/** Starts fetching the pins file (relative to the site root); resolves with its JSON, or null when it can't be had. */
export function fetchPins(root: string, slug: string): Promise<unknown> {
  return fetch(`${root}pins/${slug}.json`)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
}
