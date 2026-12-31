/**
 * The editor's globe preview: what it shows (the region as it would be stored, the legend squeezed to what one region
 * may show, province borders within their cap; the pins the embed would show by default and their legend words), and
 * sending them to the preview iframe (one update per frame, or when a drag rests), which it also loads.
 */
import { LEGEND_LABEL_MAX, LEGEND_TITLE_MAX, PART_LABEL_MAX, PROVINCE_BORDER_MAX, REGION_ID, regionData, underFill, type RegionData, type RegionFeature } from "../../shared/region.ts";
import { round, wrapLon, type Position } from "../../shared/geo.ts";
import { flatUnder, groupRegionIds } from "../../shared/groups.ts";
import type { LegendsByMap } from "../../shared/pins.ts";
import type { RegionMessage } from "../../viewer/contract.ts";
import { pinEntries } from "../pins.ts";
import { keepPinsSent, regionPinShow, sendPins } from "../preview-pins.ts";
import { previewUrl, sendRegion } from "../region-dialogs.ts";
import type { EditorCtx } from "./ctx.ts";
import { previewLegend } from "./live.ts";
import { toStyledGeometry } from "./model.ts";

export interface GlobePreview {
  /** Sends the region to the preview (centred on it, or on part `focus`, when `centre`). */
  sendPreview: (centre?: boolean, focus?: number) => void;
  sendPinsPreview: (force?: boolean) => void;
  /** The region as the preview (and the embed) gets it. */
  regionNow: () => RegionData;
  /** The pins the embed shows by default. */
  pinShow: () => string;
  /** The pin legend words by map id. */
  legendsNow: () => LegendsByMap | undefined;
  /** Province borders as stored: wrapped and rounded, within the position cap. */
  storedLines: (lines: Position[][]) => Position[][];
  /** The editor is closing: no update left pending. */
  stopPreview: () => void;
}

export function createGlobePreview(c: EditorCtx): GlobePreview {
  const { slotName, slot, neighbours, live, hist, doc, panel, parts, groupsNow } = c;
  const { frameEl } = c.ui;
  const previewId = () => (REGION_ID.test(doc.id) ? doc.id : "new-region");
  const storedLines = (lines: Position[][]): Position[][] => {
    let n = 0;
    return lines
      .filter((l) => l.length >= 2 && (n += l.length) <= PROVINCE_BORDER_MAX)
      .map((l) => l.map(([x, y]) => [round(wrapLon(x)), round(y)] as Position));
  };
  /** The legend and part colours the globe preview gets: editing together, squeezed to what one region may show. */
  const previewStyles = () =>
    live
      ? previewLegend(hist.state)
      : {
          legend: hist.state.props.legend.map((e) => ({
            label: e.label.slice(0, LEGEND_LABEL_MAX),
            color: e.color,
            ...(e.stripeColor ? { stripeColor: e.stripeColor } : {}),
          })),
          styles: hist.state.styles,
        };
  const regionNow = (): RegionData => {
    const p = hist.state.props;
    const styled = toStyledGeometry(parts(), previewStyles().styles, hist.state.labels, hist.state.contested, hist.state.locked, hist.state.labelHidden, hist.state.labelOffsets);
    return {
      id: previewId(),
      slot: slotName,
      name: p.name ?? "",
      color: p.color,
      colorLabel: p.colorLabel.trim().slice(0, LEGEND_LABEL_MAX),
      ...(p.colorStripe ? { colorStripe: p.colorStripe } : {}),
      fillOpacity: p.fillOpacity,
      ...(typeof p.layerFill === "number" ? { layerFill: p.layerFill } : {}),
      label: p.label,
      legendTitle: p.legendTitle.slice(0, LEGEND_TITLE_MAX),
      ...(p.nationalBorders ? { nationalBorders: true } : {}),
      ...(p.internalBorders ? { internalBorders: true } : {}),
      ...(p.basemapStyle && p.basemapStyle !== "default" ? { basemapStyle: p.basemapStyle } : {}),
      ...(typeof p.basemapBrightness === "number" && p.basemapBrightness !== 1 ? { basemapBrightness: p.basemapBrightness } : {}),
      ...(p.fillBlend && p.fillBlend !== "wash" ? { fillBlend: p.fillBlend } : {}),
      ...(p.frame ? { frame: p.frame } : {}),
      ...(p.legendPosition && p.legendPosition !== "left" ? { legendPosition: p.legendPosition } : {}),
      ...(p.legendUnified ? { legendUnified: true } : {}),
      ...(p.annotations?.length ? { annotations: p.annotations } : {}),
      ...(p.pinStyle ? { pinStyle: p.pinStyle } : {}),
      legend: previewStyles().legend,
      geometry: styled.geometry,
      parts: styled.partLegend,
      labels: styled.partLabels.map((t) => t.slice(0, PART_LABEL_MAX)),
      ...(styled.partLabelHidden.some(Boolean) ? { labelHidden: styled.partLabelHidden } : {}),
      ...(styled.partLabelOffsets?.some(Boolean) ? { partLabelOffsets: styled.partLabelOffsets } : {}),
      ...(styled.partOccupied.some(Boolean) ? { occupied: styled.partOccupied } : {}),
      ...(hist.state.lines?.length ? { provinceBorders: storedLines(hist.state.lines) } : {}),
    };
  };
  /** The pins the embed will show by default, in the preview: this map's own and its layer groups' regions' own (a layer that is switched off hides its pins there). */
  const pinShow = (): string => regionPinShow(slotName, [...doc.ownSet], groupRegionIds(groupsNow()));
  /** The legend words by map id: this map's own (`pinLegend`; each region's own when editing together), then its layers' own. */
  const legendsNow = (): LegendsByMap | undefined => {
    const out: LegendsByMap = {};
    for (const rid of doc.ownSet) {
      const l = live ? c.keptPinLegend(rid) : hist.state.props.pinLegend;
      if (l) out[rid] = l;
    }
    for (const rid of groupRegionIds(groupsNow())) {
      const l = neighbours.find((n) => n.id === rid)?.properties.pinLegend;
      if (l && !out[rid]) out[rid] = l;
    }
    return Object.keys(out).length ? out : undefined;
  };
  const stopPinsSent = keepPinsSent(frameEl, slotName, pinShow, legendsNow);
  let previewRaf = 0;
  let previewTimer = 0;
  let lastSent = -1;
  /** While dragging, the globe updates only once the pointer rests this long (and again on drop). */
  const PREVIEW_REST_MS = 300;
  /** The underlays for the globe preview, only when they changed since the last send (the regions can be big). */
  let underSig = "";
  function underFor(force = false): RegionMessage["under"] {
    const p = hist.state.props;
    const groups = groupsNow().filter((g) => g.regions.length);
    const list = flatUnder(groups);
    const sig = JSON.stringify([groups, p.underClip, p.layerLabel, p.ownToggle]);
    if (!force && sig === underSig) return undefined;
    underSig = sig;
    const regions = list.flatMap((e) => {
      const n = neighbours.find((x) => x.id === e.id);
      if (!n) return [];
      const d = underData(n);
      const fill = underFill(e.fill);
      return [fill === undefined ? d : { ...d, fillOpacity: fill }];
    });
    return {
      regions,
      clip: p.underClip !== false,
      hidden: list.filter((e) => !e.on).map((e) => e.id),
      names: { [previewId()]: p.layerLabel ?? "" },
      title: "",
      groups: groups.filter((g) => g.name.trim()).map((g) => ({ n: g.name.trim(), ids: g.regions.map((e) => e.id) })),
      own: p.ownToggle === true,
    };
  }
  const underData = (() => {
    const cache = new Map<string, RegionData>();
    return (n: RegionFeature): RegionData => cache.get(n.id) ?? (cache.set(n.id, regionData(n)), cache.get(n.id)!);
  })();
  function sendPreview(centre = false, focus?: number): void {
    sendPinsPreview();
    if (centre) return sendRegion(frameEl, regionNow(), true, focus, underFor());
    if (lastSent === hist.version) return;
    const send = () => {
      previewRaf = 0;
      previewTimer = 0;
      if (lastSent === hist.version) return;
      lastSent = hist.version;
      sendRegion(frameEl, regionNow(), false, undefined, underFor());
    };
    if (hist.dragging) {
      // Every globe update repaints the region onto the globe's large overlay texture and uploads it to the GPU.
      // Doing that mid-drag, even a few times a second, is what made dragging stutter (also with one small part),
      // so a drag only updates the globe when the pointer rests, and when it ends.
      window.clearTimeout(previewTimer);
      previewTimer = window.setTimeout(send, PREVIEW_REST_MS);
      return;
    }
    window.clearTimeout(previewTimer);
    previewTimer = 0;
    // At most one update per animation frame.
    if (!previewRaf) previewRaf = requestAnimationFrame(send);
  }
  let pinsSig = "";
  function sendPinsPreview(force = false): void {
    const show = pinShow();
    const sig = `${show}|${pinEntries().length}|${panel.pinsVersion}|${panel.routesVersion}|${JSON.stringify(legendsNow() ?? null)}`;
    if (!force && sig === pinsSig) return;
    pinsSig = sig;
    sendPins(frameEl, slotName, show, legendsNow());
  }
  frameEl.addEventListener("load", () => {
    lastSent = -1;
    sendRegion(frameEl, regionNow(), true, undefined, underFor(true));
    sendPinsPreview(true);
  });
  frameEl.src = previewUrl(slot, { region: previewId(), lock: "0" });
  function stopPreview(): void {
    stopPinsSent();
    if (previewRaf) cancelAnimationFrame(previewRaf);
    previewRaf = 0;
    window.clearTimeout(previewTimer);
    previewTimer = 0;
  }
  return { sendPreview, sendPinsPreview, regionNow, pinShow, legendsNow, storedLines, stopPreview };
}
