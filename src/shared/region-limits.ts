/**
 * A region's ids, colours and size limits, used by region.ts and region-parse.ts (a leaf module, so the parser can
 * use them without an import cycle). region.ts re-exports all but isFill.
 */
import { ID_PATTERN } from "./ids.ts";

export const REGION_ID = ID_PATTERN;
/** #rgb or #rrggbb, nothing else (so it can never break out of a CSS or style context). */
export const REGION_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
export const DEFAULT_FILL_OPACITY = 0.35;
export const NAME_MAX = 80;
/** Most legend entries per region, and the longest legend label. */
export const LEGEND_MAX = 96;
export const LEGEND_LABEL_MAX = 60;
export const LEGEND_TITLE_MAX = 40;
/** What the region's own colour is called until it's given a label of its own. */
export const DEFAULT_COLOUR_NAME = "Default colour";
export const PART_LABEL_MAX = 80;
/** partLegend value for a part drawn in the region's own colour. */
export const OWN_COLOUR = -1;

/** Most positions in a region's province borders, all lines together. */
export const PROVINCE_BORDER_MAX = 5000;
/** Most standalone map annotations (labels/callouts) per region. */
export const ANNOTATIONS_MAX = 120;
export const ANNOTATION_TEXT_MAX = 140;

/** Whether `v` is a usable fill opacity (a number from 0 to 1). */
export const isFill = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
