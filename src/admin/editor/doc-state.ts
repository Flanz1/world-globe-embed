/** The editor's identity and save state: which map is open, what was last saved, and the crash-recovery draft's timing. One object, so the save modules (save.ts, live-save.ts) and the editor share it. */
import type { RegionFeature } from "../../shared/region.ts";

/** Who created a region and when. */
export type Creator = Pick<RegionFeature["properties"], "created" | "createdBy">;

export interface DocState {
  /** The map's id. A new map's follows its name until the first save; then it is final. */
  id: string;
  /** The blob SHA of the map's file as last read or written here (null: no file yet). */
  sha: string | null;
  /** No file yet: the map has not been saved. */
  isNew: boolean;
  /** The saved map as last known here: the one the editor opened with, or what the latest save wrote (a new map has none until its first save). */
  lastFeature: RegionFeature | undefined;
  /** The editor state as last saved (JSON), to tell unsaved changes; "" for a new map. */
  saved: string;
  /** Who created the region and when: kept from the saved region; the saver's own for a new one (also a duplicate or a combination). */
  creator: Creator | null;
  /** A commit is in flight. */
  saving: boolean;
  /** No draft is written: true until the stored ones have been looked at, so a new edit can't overwrite one unseen, and again once the editor closes. */
  draftHold: boolean;
  /** The pending draft write (a timeout id), or 0. */
  draftTimer: number;
  /** Live: the region new parts go to (the "New parts go to" menu); a colour folder's + Part uses the folder's region. */
  newOwner: string;
  /** Live: the region of the colour folder whose + Part started the outline being drawn, else null (newOwner). */
  newPartOwner: string | null;
  /** The maps (regions) open here whose pins are this map's own: the region once it's saved, or every region edited together. */
  ownSet: Set<string>;
}

/** A saved region's creator fields (only those it has). */
export const creatorOf = (f: RegionFeature | undefined): Creator => ({
  ...(f?.properties.created ? { created: f.properties.created } : {}),
  ...(f?.properties.createdBy ? { createdBy: f.properties.createdBy } : {}),
});

/** The state as the editor opens: `saved` is read only for a map that has a file. */
export function createDocState(o: { id: string; sha: string | null; isNew: boolean; feature: RegionFeature | undefined; saved: () => string; newOwner: string }): DocState {
  return {
    id: o.id,
    sha: o.sha,
    isNew: o.isNew,
    lastFeature: o.feature,
    saved: o.isNew ? "" : o.saved(),
    creator: o.isNew ? null : creatorOf(o.feature),
    saving: false,
    draftHold: true,
    draftTimer: 0,
    newOwner: o.newOwner,
    newPartOwner: null,
    ownSet: new Set<string>(),
  };
}

/** The maps whose pins are this map's own: every region edited together, else the map once it's saved. */
export const ownIds = (doc: Pick<DocState, "id" | "isNew">, live: readonly { id: string }[] | null): string[] => (live ? live.map((x) => x.id) : doc.isNew ? [] : [doc.id]);
