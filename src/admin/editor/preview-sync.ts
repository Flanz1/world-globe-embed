/** The globe preview beside the editor's map: sends the region, its underlays and its pins to the preview iframe (one update per frame, or when a drag rests), and loads that page. */
import { flatUnder, type LayerGroup } from "../../shared/groups.ts";
import type { LegendsByMap } from "../../shared/pins.ts";
import { regionData, underFill, type RegionData, type RegionFeature } from "../../shared/region.ts";
import type { Slot } from "../../shared/types.ts";
import type { RegionMessage } from "../../viewer/contract.ts";
import { pinEntries } from "../pins.ts";
import { sendPins } from "../preview-pins.ts";
import { previewUrl, sendRegion } from "../region-dialogs.ts";
import type { History } from "./model.ts";

export interface PreviewSyncOptions {
  frame: HTMLIFrameElement;
  slot: Slot;
  slotName: string;
  hist: History;
  neighbours: RegionFeature[];
  regionNow: () => RegionData;
  previewId: () => string;
  groupsNow: () => LayerGroup[];
  pinShow: () => string;
  legendsNow: () => LegendsByMap | undefined;
  /** Bumped by the editor whenever the pins / routes in memory change. */
  pinsVersion: () => number;
  routesVersion: () => number;
}

export interface PreviewSync {
  sendPreview: (centre?: boolean, focus?: number) => void;
  sendPinsPreview: (force?: boolean) => void;
  /** Cancels a pending update (the editor is closing). */
  stop: () => void;
}

export function createPreviewSync(o: PreviewSyncOptions): PreviewSync {
  const { frame: frameEl, slot, slotName, hist, neighbours } = o;
  let previewRaf = 0;
  let previewTimer = 0;
  let lastSent = -1;
  /** While dragging, the globe updates only once the pointer rests this long (and again on drop). */
  const PREVIEW_REST_MS = 300;
  /** The underlays for the globe preview, only when they changed since the last send (the regions can be big). */
  let underSig = "";
  function underFor(force = false): RegionMessage["under"] {
    const p = hist.state.props;
    const groups = o.groupsNow().filter((g) => g.regions.length);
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
      names: { [o.previewId()]: p.layerLabel ?? "" },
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
    if (centre) return sendRegion(frameEl, o.regionNow(), true, focus, underFor());
    if (lastSent === hist.version) return;
    const send = () => {
      previewRaf = 0;
      previewTimer = 0;
      if (lastSent === hist.version) return;
      lastSent = hist.version;
      sendRegion(frameEl, o.regionNow(), false, undefined, underFor());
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
  /** The pins the embed will show by default, in the preview: this map's own and its layer groups' regions' own (a layer that is switched off hides its pins there). */
  let pinsSig = "";
  function sendPinsPreview(force = false): void {
    const show = o.pinShow();
    const sig = `${show}|${pinEntries().length}|${o.pinsVersion()}|${o.routesVersion()}|${JSON.stringify(o.legendsNow() ?? null)}`;
    if (!force && sig === pinsSig) return;
    pinsSig = sig;
    sendPins(frameEl, slotName, show, o.legendsNow());
  }
  frameEl.addEventListener("load", () => {
    lastSent = -1;
    sendRegion(frameEl, o.regionNow(), true, undefined, underFor(true));
    sendPinsPreview(true);
  });
  frameEl.src = previewUrl(slot, { region: o.previewId(), lock: "0" });
  return {
    sendPreview,
    sendPinsPreview,
    stop: () => {
      if (previewRaf) cancelAnimationFrame(previewRaf);
      previewRaf = 0;
      window.clearTimeout(previewTimer);
      previewTimer = 0;
    },
  };
}
