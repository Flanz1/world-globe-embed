/** Sends this slot's pins to a same-origin preview iframe, so the preview shows what the embed will (the pins aren't deployed yet). */
import { REGION_SEL, pinsJson, type PinFeature, type LegendsByMap } from "../shared/pins.ts";
import { SITE } from "./dom.ts";
import { mapNameOf, pinEntries } from "./pins.ts";
import { routeEntries } from "./routes.ts";
import { routesJson, type RouteFeature } from "../shared/routes.ts";
import type { PinsMessage, PinsWantedMessage, Unchecked } from "../viewer/contract.ts";

/**
 * What a region's embed shows by default, as ?pins= would say it: the own pins and routes of the region (`own`: its id,
 * or the ids of regions edited together) and of its layer groups' regions (`layers`). A region with neither pins nor
 * routes of its own is left out, as the build leaves it out of the region index (`rp`).
 */
export function regionPinShow(slot: string, own: readonly string[], layers: readonly string[]): string {
  const hasPins = new Set(
    [...pinEntries(), ...routeEntries()].flatMap((e) => (e.feature && e.feature.properties.slot === slot && e.feature.properties.region ? [e.feature.properties.region] : [])),
  );
  return [...new Set([...own, ...layers])]
    .filter((id) => hasPins.has(id))
    .map((id) => REGION_SEL + id)
    .join(",");
}

/**
 * `show` is what ?pins= would say: `region:<id>` for a map's own pins, comma separated ("" shows none).
 * The pins (and routes) are the ones in the admin page's memory, saved or still being saved.
 */
export function sendPins(frame: HTMLIFrameElement, slot: string, show: string, legends?: LegendsByMap): void {
  const pins = pinEntries()
    .map((e) => e.feature)
    .filter((f): f is PinFeature => !!f && f.properties.slot === slot);
  const file = JSON.parse(pinsJson(pins, mapNameOf));
  const routeList = routeEntries()
    .map((e) => e.feature)
    .filter((f): f is RouteFeature => !!f && f.properties.slot === slot);
  const routes = routeList.length ? JSON.parse(routesJson(routeList.slice(0, 500), mapNameOf)) : null;
  frame.contentWindow?.postMessage({ type: "wge-pins", file, show, ...(routes ? { routes } : {}), ...(legends ? { legends } : {}) } satisfies PinsMessage, SITE.origin);
}

/** Sends the pins again whenever the preview says its viewer has started listening (it does, once it's up). Returns a cleanup to stop listening. */
export function keepPinsSent(frame: HTMLIFrameElement, slot: string, show: () => string, legends?: () => LegendsByMap | undefined): () => void {
  const onMessage = (e: MessageEvent<Unchecked<PinsWantedMessage> | null>) => {
    if (e.origin === location.origin && e.source === frame.contentWindow && e.data?.type === "wge-pins-wanted") sendPins(frame, slot, show(), legends?.());
  };
  window.addEventListener("message", onMessage);
  return () => window.removeEventListener("message", onMessage);
}
