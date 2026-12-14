import type { LegendsByMap } from "./pins.ts";
/** Shapes shared by the viewer, the build scripts and the admin page. */
import type { TileLevel, TileLevelWidth } from "./tiles.ts";
import type { SlotTimeline } from "./timeline.ts";

/** Widths the processing workflow generates, smallest first. */
export const TEXTURE_WIDTHS = [1024, 2048, 4096, 8192] as const;
export type TextureWidth = (typeof TEXTURE_WIDTHS)[number];

export type ViewMode = "globe" | "flat";

/** Per-slot view defaults. Every field can be overridden by a query param. */
export interface ViewDefaults {
  /** Which view the embed opens in: the 3D globe or the flat map. */
  view: ViewMode;
  grid: boolean;
  rotate: boolean;
  legend: boolean;
  controls: boolean;
  /** "transparent" or a #hex colour. */
  bg: string;
  /** Latitude (degrees, -90..90) facing the viewer at load. */
  lat: number;
  /** Longitude (degrees, -180..180) facing the viewer at load. */
  lon: number;
  /** 1 = default framing; larger is closer. */
  zoom: number;
  /** Percent of the globe's height left unmapped at the north pole (0–49), like the desktop app. */
  north: number;
  /** Percent left unmapped at the south pole (0–49). */
  south: number;
  /** Fill colour for the padded polar areas. */
  pole: string;
  /**
   * Prime meridian position: moves the map east (+) or west (-) by this many degrees, like the
   * desktop app's "Horizontal Shift", so the map's own prime meridian lines up with the grid's red line.
   */
  shift: number;
  /**
   * The world's radius in km, set by an admin once per slot. 0 = not set: the embed has no ruler.
   * Not a query param: only the admin can set it.
   */
  radius: number;
  /**
   * Travel speeds for the ruler, set by an admin once per slot (needs a radius). Readers pick one on the
   * ruler and see how long the measured distance takes. Missing or empty: distance only.
   */
  travel?: TravelSpeed[];
}

/** One way of travelling for the ruler: a label ("On foot") and how far it gets in a day. */
export interface TravelSpeed {
  label: string;
  kmPerDay: number;
}

export const DEFAULT_VIEW: ViewDefaults = {
  view: "globe",
  grid: false,
  rotate: true,
  legend: false,
  controls: true,
  bg: "transparent",
  lat: 15,
  lon: 0,
  zoom: 1,
  north: 0,
  south: 0,
  pole: "#e8dcc8",
  shift: 0,
  radius: 0,
};

export interface Slot extends Partial<ViewDefaults> {
  /** Map id: the file stem of content/maps/<id>.json. */
  map: string;
  /** Used for the page <title> and the iframe title in the embed snippet. */
  title?: string;
  /** The timeline readers scroll through and the world's calendar (shared/timeline.ts). Missing: dates are ignored unless ?year= is given. */
  timeline?: SlotTimeline;
}

export interface SlotsFile {
  $schema?: string;
  slots: Record<string, Slot>;
}

export interface MapMeta {
  $schema?: string;
  id: string;
  name: string;
  uploadedBy: string;
  /** ISO 8601 timestamp of processing. */
  date: string;
  /** width / height of the processed source. */
  aspect: number;
  width: number;
  height: number;
  /** Content hash of the source image (first 12 hex chars of sha256). */
  hash: string;
  /** Width → path relative to the site root, e.g. "maps/inara/ab12cd34ef56-1024.webp". */
  sizes: Partial<Record<`${TextureWidth}`, string>>;
  /** Tile levels above 8192 (see shared/tiles.ts); `url` is a path prefix relative to the site root. */
  tiles?: Partial<Record<`${TileLevelWidth}`, TileLevel>>;
  /** Coast lines for snapping in the region editor (see shared/coast.ts), path relative to the site root. */
  coast?: string;
  /**
   * Vector base maps (uploaded as SVG): the vector map (shared/vector.ts), path relative to the site root. The viewers
   * draw it instead of the textures, which are rendered from it for everything else (poster, editor, alignment, fallback).
   */
  vector?: string;
  /** Tiny blurred preview as a data: URI. */
  lqip: string;
  /**
   * Re-uploads of this map id that moved its content (newest first, at most ALIGNMENT_HISTORY). Written by process-maps
   * when a new image replaced an older one; see shared/align.ts.
   */
  alignments?: MapAlignment[];
}

/**
 * Where the previous image of a map sits inside its replacement, axis-aligned, in normalised image coordinates
 * (u = x / width, v = y / height, both 0..1 over the whole image):
 *   new u = u0 + su * old u   (taken mod 1: the map wraps east–west)
 *   new v = v0 + sv * old v
 * Identity is { u0: 0, su: 1, v0: 0, sv: 1 }. Widening a 1.732:1 map to 2:1 by adding land at the east edge, same
 * height, is { u0: 0, su: 0.866, v0: 0, sv: 1 }. In degrees (image frame): lon' = (lon + 180) * su + u0 * 360 - 180,
 * lat' = 90 - ((90 - lat) / 180 * sv + v0) * 180.
 */
export interface Placement {
  u0: number;
  su: number;
  v0: number;
  sv: number;
}

/** How a placement was chosen: found by the upload dialog and confirmed (maybe nudged) by a person, found by process-maps alone, or given by hand (npm run align). */
export type PlacementSource = "confirmed" | "auto" | "manual";

/** Most entries kept in MapMeta.alignments. */
export const ALIGNMENT_HISTORY = 10;

/** One realignment of a map's content after a re-upload (MapMeta.alignments). */
export interface MapAlignment {
  /** Hash of the image the content was on before. */
  from: string;
  /** Hash of the image it was moved onto (MapMeta.hash at the time). */
  to: string;
  /** ISO 8601 timestamp. */
  date: string;
  /** Who uploaded the new image. */
  by: string;
  placement: Placement;
  source: PlacementSource;
  /** Image match of the old map against the new one at the placement, 0 (none) to 1 (identical). */
  score: number;
  /** How many items were moved. */
  moved: { regions: number; pins: number; routes: number; slots: number };
  /**
   * Items to look at by hand (at most 200): `<kind>:<id>` with kind region | pin | route, and why. "seam": the item
   * crossed the old map's ±180° edge, which the new image no longer keeps together; "drift": the image under it
   * doesn't match after the move.
   */
  flagged: { item: string; why: "seam" | "drift" }[];
  /**
   * A copy of the previous image at 4096 px wide (path relative to the site root, `maps/<id>/<hash>-ref.webp`), kept for
   * review and undo until the next re-upload, which deletes the file and drops this field from the entry. `npm run
   * validate` warns when it names a file that is gone.
   */
  reference?: string;
}

/**
 * Sent next to a replacement image as content/incoming/<image file name>.align.json (e.g. `globe-map.png.align.json`),
 * by the upload dialog. Exactly one of:
 * - `placement`: the placement the uploader confirmed; process-maps applies it as given (source "confirmed").
 * - `keep: true`: leave every item where it is (a redrawn map, or one whose items were already moved).
 * Without a sidecar process-maps finds the placement itself, and refuses the upload if it isn't sure.
 */
export interface AlignRequest {
  placement?: Placement;
  keep?: true;
}

/** What an AlignRequest sidecar's file name adds to its image's: `globe-map.png` → `globe-map.png.align.json` (schema/align.schema.json). */
export const ALIGN_SUFFIX = ".align.json";

/** What a generated slot page hands to the viewer (inlined as JSON). */
export interface ViewerConfig extends ViewDefaults {
  /** Default for ?pins= on a region embed: `region:<id>` for the region and each layer member with pins (comma separated). Set by the page, never by the slot. */
  pins?: string;
  /** The legend words of those maps (their RegionProperties.pinLegend), by map id, when any sets them. */
  pinWords?: LegendsByMap;
  /** The slot's routes in brief (kinds `k`, the maps they belong to `m`), set by the page only when it has some: an embed fetches routes/<slot>.json only when it can show some. */
  routes?: { k: string[]; m: string[] };
  slug: string;
  title: string;
  /** Available textures, URLs relative to the slot page, smallest first. */
  textures: { w: number; url: string }[];
  /** Tile levels, smallest first, URLs relative to the slot page. */
  tiles?: TileLevel[];
  /** Map image width / height (the flat view keeps the image's own proportions). Defaults to 2. */
  aspect?: number;
  /** Vector base maps: the vector map's URL, relative to the slot page (MapMeta.vector). */
  vector?: string;
  /** The slot's timeline (Slot.timeline). */
  timeline?: SlotTimeline;
  /** Set by the boot script: the date the embed opens at (?year=, else the timeline's; a date number), or null for no date filtering. */
  year?: number | null;
}

/** One map as the preview page needs it. */
export interface PreviewMap {
  name: string;
  aspect: number;
  lqip: string;
  textures: { w: number; url: string }[];
  /** Tile levels past 8192, as ViewerConfig.tiles (without them the preview stopped at the 8192 texture). */
  tiles?: TileLevel[];
  /** Vector base maps: as ViewerConfig.vector. */
  vector?: string;
}
