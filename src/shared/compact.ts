/**
 * What "a small embed" means, in one place. The embed is its own page (an iframe), so the viewport is the embed:
 * under 480 px wide or under 360 px tall, the legend starts folded into a chip at the top left and opens as a panel over
 * the map (viewer/region-ui.ts); at 480 px wide or less, the part card comes up from the bottom edge as a sheet
 * (viewer/region-card.ts). Media queries and scripts both read these.
 */
export const COMPACT_QUERY = "(max-width:479.98px),(max-height:359.98px)";
export const SHEET_QUERY = "(max-width:480px)";
