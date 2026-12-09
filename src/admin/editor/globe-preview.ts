/**
 * What the editor's globe preview shows: the region as it would be stored (the legend squeezed to what one region may
 * show, province borders within their cap), the pins the embed would show by default and their legend words, and the
 * sync that sends them to the preview page (preview-sync.ts).
 */
import { LEGEND_LABEL_MAX, LEGEND_TITLE_MAX, PART_LABEL_MAX, PROVINCE_BORDER_MAX, REGION_ID, type RegionData, type RegionFeature } from "../../shared/region.ts";
import { round, wrapLon, type Position } from "../../shared/geo.ts";
import { groupRegionIds, type LayerGroup } from "../../shared/groups.ts";
import type { LegendsByMap, PinLegend } from "../../shared/pins.ts";
import type { Slot } from "../../shared/types.ts";
import { keepPinsSent, regionPinShow } from "../preview-pins.ts";
import { previewLegend } from "./live.ts";
import { toStyledGeometry, type History, type Parts } from "./model.ts";
import { createPreviewSync } from "./preview-sync.ts";
import type { DocState } from "./doc-state.ts";
import type { PanelState } from "./panel-state.ts";

export interface GlobePreviewHost {
  slotName: string;
  slot: Slot;
  neighbours: RegionFeature[];
  live: { id: string; sha: string; feature: RegionFeature }[] | null;
  hist: History;
  doc: DocState;
  panel: PanelState;
  frameEl: HTMLIFrameElement;
  parts: () => Parts;
  groupsNow: () => LayerGroup[];
  keptPinLegend: (fid: string) => PinLegend | undefined;
}

export function createGlobePreview(host: GlobePreviewHost) {
  const { slotName, slot, neighbours, live, hist, doc, panel, frameEl, parts, groupsNow, keptPinLegend } = host;
  const previewId = () => (REGION_ID.test(doc.id) ? doc.id : "new-region");
  /** Province borders as stored: wrapped and rounded, within the position cap. */
  const storedLines = (lines: Position[][]): Position[][] => {
    let n = 0;
    return lines
      .filter((l) => l.length >= 2 && (n += l.length) <= PROVINCE_BORDER_MAX)
      .map((l) => l.map(([x, y]) => [round(wrapLon(x)), round(y)] as Position));
  };
  /** The legend and part colours the globe preview gets: editing together, squeezed to what one region may show. */
  const previewStyles = () =>
    live ? previewLegend(hist.state) : { legend: hist.state.props.legend.map((e) => ({ label: e.label.slice(0, LEGEND_LABEL_MAX), color: e.color })), styles: hist.state.styles };
  const regionNow = (): RegionData => ({
    id: previewId(),
    slot: slotName,
    name: "",
    color: hist.state.props.color,
    colorLabel: hist.state.props.colorLabel.trim().slice(0, LEGEND_LABEL_MAX),
    fillOpacity: hist.state.props.fillOpacity,
    ...(typeof hist.state.props.layerFill === "number" ? { layerFill: hist.state.props.layerFill } : {}),
    label: hist.state.props.label,
    legendTitle: hist.state.props.legendTitle.slice(0, LEGEND_TITLE_MAX),
    ...(hist.state.props.nationalBorders ? { nationalBorders: true } : {}),
    legend: previewStyles().legend,
    ...(({ geometry, partLegend, partLabels, partLabelHidden, partOccupied }) => ({
      geometry,
      parts: partLegend,
      labels: partLabels.map((t) => t.slice(0, PART_LABEL_MAX)),
      ...(partLabelHidden.some(Boolean) ? { labelHidden: partLabelHidden } : {}),
      ...(partOccupied.some(Boolean) ? { occupied: partOccupied } : {}),
    }))(
      toStyledGeometry(parts(), previewStyles().styles, hist.state.labels, hist.state.contested, hist.state.locked, hist.state.labelHidden),
    ),
    ...(hist.state.lines?.length ? { provinceBorders: storedLines(hist.state.lines) } : {}),
  });
  /** The pins the embed will show by default, in the preview: this map's own and its layer groups' regions' own (a layer that is switched off hides its pins there). */
  const pinShow = (): string => regionPinShow(slotName, [...doc.ownSet], groupRegionIds(groupsNow()));
  /** The legend words by map id: this map's own (`pinLegend`; each region's own when editing together), then its layers' own. */
  const legendsNow = (): LegendsByMap | undefined => {
    const out: LegendsByMap = {};
    for (const rid of doc.ownSet) {
      const l = live ? keptPinLegend(rid) : hist.state.props.pinLegend;
      if (l) out[rid] = l;
    }
    for (const rid of groupRegionIds(groupsNow())) {
      const l = neighbours.find((n) => n.id === rid)?.properties.pinLegend;
      if (l && !out[rid]) out[rid] = l;
    }
    return Object.keys(out).length ? out : undefined;
  };
  const stopPinsSent = keepPinsSent(frameEl, slotName, pinShow, legendsNow);
  const globeSync = createPreviewSync({
    frame: frameEl,
    slot,
    slotName,
    hist,
    neighbours,
    regionNow,
    previewId,
    groupsNow: () => groupsNow(),
    pinShow,
    legendsNow,
    pinsVersion: () => panel.pinsVersion,
    routesVersion: () => panel.routesVersion,
  });
  function sendPreview(centre = false, focus?: number): void {
    globeSync.sendPreview(centre, focus);
  }
  function sendPinsPreview(): void {
    globeSync.sendPinsPreview();
  }
  return { sendPreview, sendPinsPreview, regionNow, pinShow, legendsNow, storedLines, stopPinsSent, globeSync };
}
