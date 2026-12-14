import type { RegionData, RegionIndexEntry } from "../shared/region.ts";
import type { PreviewMap, TravelSpeed, ViewerConfig } from "../shared/types.ts";
import type { Era } from "../shared/eras.ts";
import type { LegendsByMap } from "../shared/pins.ts";

/** JSON inlined into each slot page as <script type="application/json" id="wge-data">. */
export interface BootData {
  cfg: ViewerConfig;
  /** URL of the 3D viewer module, relative to the slot page. */
  globe: string;
  /** URL of the flat (2D, no Three.js) viewer module, relative to the slot page. */
  flat?: string;
  /**
   * Chunks each module imports, preloaded by the boot script for the view it picks; and the chunks of the optional
   * parts (region UI, pins, routes) with what they import, preloaded only on pages that use them.
   */
  preload?: { globe: string[]; flat: string[]; features?: { region?: string[]; pins?: string[]; routes?: string[]; inset?: string[]; vector?: string[] } };
  /** Path from the page to the site root (for regions/<id>.json). */
  root?: string;
  /** Slot pages: where each of this slot's regions is, so the poster can face it before anything loads. */
  regions?: Record<string, RegionIndexEntry>;
  /** Only on the preview page. */
  maps?: Record<string, PreviewMap>;
}

/** postMessage the admin page sends to its same-origin preview iframe to adjust it live. */
export interface PreviewMessage {
  type: "wge-preview";
  north: number;
  south: number;
  pole: string;
  /** Prime meridian shift in degrees. */
  shift?: number;
  grid?: boolean;
  /** The world's radius in km (0 = none), for the ruler. */
  radius?: number;
  /** Travel speeds for the ruler. */
  travel?: TravelSpeed[];
}

/** postMessage from the admin page's region editor or region preview to the preview iframe. */
export interface RegionMessage {
  type: "wge-region";
  /** Validated with parseRegionData on arrival; never trusted as is. */
  region: RegionData;
  /** Turn the view to face the region again. */
  centre?: boolean;
  /** With centre: face just this part (index into the region's polygons). */
  focus?: number;
  /**
   * The region's underlays (sent when they change, not with every update; an empty list removes them).
   * Validated with parseRegionData on arrival.
   */
  under?: {
    regions: RegionData[];
    clip: boolean;
    /** Ids that start hidden. */
    hidden: string[];
    /** The region has a toggle of its own. */
    own?: boolean;
    /** Toggle names by region id (the edited region's own included); missing or empty: the id. */
    names: Record<string, string>;
    title: string;
    /** The layer groups: name and member region ids, one legend section each. */
    groups?: { n: string; ids: string[] }[];
  };
}

/**
 * postMessage from the admin page to its same-origin preview iframe: the slot's pins (and routes) to show, as the admin
 * page has them before they are deployed. Sent by src/admin/preview-pins.ts; read by pins.ts and route-load.ts, which
 * validate `file`, `routes` and `legends` like a fetched file.
 */
export interface PinsMessage {
  type: "wge-pins";
  /** A pins file (pins/<slot>.json), validated with parsePinsFile on arrival. */
  file: unknown;
  /** What ?pins= would say: `region:<id>` for a map's own pins, comma separated ("" shows none). */
  show: string;
  /** A routes file (routes/<slot>.json), when the slot has routes; validated on arrival. */
  routes?: unknown;
  /** The legend words by map, validated with cleanLegends on arrival. */
  legends?: LegendsByMap;
}

/** postMessage from the preview iframe's viewer to the admin page once it listens for PinsMessage (the page answers with one). */
export interface PinsWantedMessage {
  type: "wge-pins-wanted";
}

/**
 * postMessage from the page around an embed (any origin; docs/wiki-theme.md) with its theme. Each field is checked
 * by parseThemeMessage (src/shared/embed-theme.ts); colours given in the URL win.
 */
export interface ThemeMessage {
  type: "wge-theme";
  theme?: "dark" | "light";
  panel?: string;
  text?: string;
  accent?: string;
}

/** postMessage from an embed to the page around it (to "*"), asking for a ThemeMessage in case the page sent one before it loaded. */
export interface ThemeRequestMessage {
  type: "wge-theme-request";
}

/** A message as it arrives, before it is checked: any field may be missing or of any type. */
export type Unchecked<M> = { [K in keyof M]?: unknown };

export type { ViewMode } from "../shared/types.ts";

/** Everything about ?region=… that the viewer modules need. */
export interface RegionContext {
  id: string;
  /** Resolves with the validated region, or null if it doesn't exist (or isn't on this slot). */
  data: Promise<RegionData | null>;
  /** Preview page only: later live updates from the admin page. */
  subscribe?: (cb: (r: RegionData, centre: boolean, focus: number) => void) => void;
  /**
   * ?region=<id> of a region with eras (shared/eras.ts): the group, the era loaded first, and how to load another
   * (each file once) and show it (the viewers get it through subscribe). The timeline scrubber (timeline.ts) drives it.
   */
  eras?: { list: Era[]; shown: string; load(id: string): Promise<RegionData | null>; show(id: string, r: RegionData): void };
  /** label=0|1, or null to use the region's own setting. */
  label: boolean | null;
  /** Show the region's legend, if it has one (key=0 hides it). */
  key: boolean;
  dim: boolean;
  /** Stacked regions (?regions=): show the legend's show/hide boxes (toggle=0 hides them). */
  toggle: boolean;
  /** Several regions stacked: the legend's toggle names and heading, and the ones that start hidden. */
  layers?: { names: Record<string, string>; title: string; hidden: string[]; /** The region over its underlays has a toggle of its own. */ own?: boolean; /** Layer groups: one legend section (name + switch + colours) each. */ groups?: { n: string; ids: string[] }[]; /** Preview only: counts the underlay settings received, so the viewer rebuilds the toggles when they change. */ rev?: number };
  /** Start locked on the selected position (lock=0 starts unlocked). */
  lock: boolean;
  /** lat/lon/zoom given explicitly in the URL; they override auto-fit. */
  explicit: { lat: boolean; lon: boolean; zoom: boolean };
  /** The inline index already framed the view (cfg.lat/lon/zoom, or the flat bounds below). */
  fitted: boolean;
  /** Flat view: bounds from the inline index, if any. */
  bounds?: [number, number, number, number];
}

/** What boot.ts hands to the 3D viewer module's start(). */
export interface StartContext {
  cfg: ViewerConfig;
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  firstTexture: Promise<Blob>;
  region: RegionContext | null;
  /**
   * pins/<slot>.json, fetched by the boot script alongside the region when the embed shows pins (its JSON, or null when
   * it couldn't be had); absent when it shows none, and then the viewer doesn't load its pin code at all.
   */
  firstPins?: Promise<unknown>;
  /** Vector base maps: the vector map (cfg.vector), fetched by the boot script alongside the first texture; its JSON, or null. */
  firstVector?: Promise<unknown>;
}

/** What boot.ts hands to the flat viewer module's start(). */
export type FlatStartContext = Omit<StartContext, "gl">;
