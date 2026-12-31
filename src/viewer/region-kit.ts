/**
 * Everything a region embed (?region=, ?regions=, the admin's region preview) adds to the globe and flat viewers:
 * the lock, labels, legend and layer switches, the facts card, and painting the region. Plain embeds never load it;
 * the viewers import it as soon as they start (the boot script has already preloaded it on region pages), in
 * parallel with the first texture, so a region embed doesn't wait for it.
 */
import type { RegionData } from "../shared/region.ts";
import type { RegionContext } from "./contract.ts";
import { aliveKey, setupLayers, type makeLegend, type makeVisibility } from "./region-ui.ts";
import { currentYear, onYear, register } from "./timeline.ts";

export { regionFit, regionLabelPoints } from "../shared/region.ts";
export { basemapFilter, paintLayerStack } from "../shared/raster.ts";
export { paintedBox, paintOverlay, patchArea, patchAround, pictureWidth } from "./overlay-patch.ts";
export { hasContestedLayers, regionPaintLayers } from "../shared/region-paint.ts";
export { labelOnScreen, mainLegendRows, makeLabels, makeLegend, makeVisibility, regionNote, setupLock, type Lock } from "./region-ui.ts";
export { setupRegionCard } from "./region-card.ts";

/**
 * The legend's layer switches of a stacked region embed. `init` builds them for the first region, `update` for a
 * live one: only when the set of underlays (or the preview's underlay settings) changed. It also follows the embed's
 * year (timeline.ts): when which regions exist changes, the switches are rebuilt and `redraw` repaints.
 */
export function layerSwitches(
  R: RegionContext,
  regionKey: ReturnType<typeof makeLegend> | null,
  visible: ReturnType<typeof makeVisibility>,
  redraw: () => void,
): { init(r: RegionData): void; update(r: RegionData): void } {
  let key = "";
  let rev = -1;
  let rebuild: (() => void) | null = null;
  let current: RegionData | null = null;
  let alive = "";
  const idsOf = (r: RegionData) => r.members?.map((m) => m.id).join(",") ?? "";
  const build = (r: RegionData) => {
    rev = R.layers?.rev ?? -1;
    key = idsOf(r);
    rebuild = setupLayers(regionKey!, r, visible, redraw, R.layers);
  };
  const seen = (r: RegionData) => {
    current = r;
    alive = aliveKey(r, currentYear());
    register("regions", r.members ?? [r]);
  };
  onYear((y) => {
    if (!current || aliveKey(current, y) === alive) return;
    alive = aliveKey(current, y);
    rebuild?.();
    redraw();
  });
  return {
    init(r) {
      seen(r);
      if (R.toggle && regionKey) build(r);
    },
    update(r) {
      seen(r);
      if (R.toggle && regionKey && (idsOf(r) !== key || (R.layers?.rev ?? -1) !== rev)) build(r);
    },
  };
}
