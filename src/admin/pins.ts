/**
 * Map pins on the admin page: places (cities, ruins, battle sites…) that belong to a map (a region file). Each pin is
 * one file, content/pins/<id>.json, and every save is one commit. This holds the pins in memory and saves, moves and
 * deletes them (feature-store.ts) for the screens that show them (the region editor's Pin tool and Pins list, the
 * Regions tab, Health). Embeds draw them (see viewer/pins.ts).
 */
import { PIN_ID, checkPin, isPinKind, pinPath, type PinFeature } from "../shared/pins.ts";
import type { RegionFeature } from "../shared/region.ts";
import type { GitHub } from "./github.ts";
import { featureStore, type FeatureEntry } from "./feature-store.ts";

export interface PinsDeps {
  gh: () => GitHub;
  /** The saved regions (maps), for their names. */
  regions?: () => RegionFeature[];
}

export type PinEntry = FeatureEntry<PinFeature>;

let deps: PinsDeps;

/** A map's (region's) name as typed, or undefined when it has none or isn't loaded. */
export const mapNameOf = (id: string): string | undefined => deps?.regions?.().find((r) => r.id === id)?.properties.name?.trim() || undefined;

const store = featureStore<PinFeature>({
  noun: "pin",
  createVerb: "Place",
  gh: () => deps.gh(),
  isShape: (f) => f?.type === "Feature" && f.geometry?.type === "Point" && !!f.properties && isPinKind(f.properties.kind),
  check: checkPin,
  idPattern: PIN_ID,
  path: pinPath,
  mapTitle: (id) => mapNameOf(id) || id,
});

export const pinEntries = store.entries;
/** The saved pins that belong to the map (region) `regionId`: its own pins. */
export const ownPins = store.own;
/** Other screens (the region editor) that show pins and want to know when the list changed. */
export const onPinsChange = store.onChange;
export const loadPins = store.load;
/** Saves a pin (the region editor's Pin tool): resolves with why it wasn't saved, or null when it was. */
export const savePinFrom = (draft: PinFeature, isNew: boolean, onApplied?: (f: PinFeature) => void): Promise<string | null> => store.save(draft, isNew, undefined, onApplied);
export const deletePinById = store.deleteById;
/* Several pins at once (the region editor's Pins list). */
export const pinsWhy = store.why;
export const movePinsToRegion = store.moveToRegion;
export const deletePins = store.deleteMany;

export function initPins(d: PinsDeps): void {
  deps = d;
}
