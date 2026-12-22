/** The Maps tab's data: what a loaded region file is, where it lives, and the parse cache the list loads through. */
import { checkGeometry } from "../shared/geo.ts";
import type { RegionFeature } from "../shared/region.ts";
import type { MapMeta, SlotsFile } from "../shared/types.ts";
import type { Parsed } from "./helpers.ts";
import type { FileCommit, GitHub } from "./github.ts";
import { entries } from "./regions-state.ts";

export interface RegionEntry {
  id: string;
  path: string;
  /** Blob SHA when loaded, to notice concurrent edits. */
  sha: string;
  feature: RegionFeature | null;
  /** Why the file can't be used, if it can't. */
  problem?: string;
  /** The file couldn't be downloaded (see Loaded in helpers.ts). */
  unread?: boolean;
  /** A linked combined region: the linked ids that have no usable region. (`feature` is rebuilt from the linked regions.) */
  linkMissing?: string[];
  commit?: FileCommit | null;
}

export interface RegionsDeps {
  gh: () => GitHub;
  maps: () => MapMeta[];
  slots: () => SlotsFile;
  act: (label: string, fn: () => Promise<string>) => Promise<void>;
  /** After a commit made outside act() (the editor): status, run polling and a reload. */
  afterCommit: (sha: string) => Promise<void>;
  /** "Try again" after a load that failed, or that left files out. */
  reload: () => void;
}

export const regionPath = (id: string) => `content/regions/${id}.json`;


/** The regions as loaded (the Health tab and the warp tool read them). */
export const regionEntries = (): RegionEntry[] => entries;

/** Parsed region files by blob SHA: a blob never changes, so a reload after a save only reads the file that changed. */
export const parsed = new Map<string, Parsed<RegionFeature>>();
/** Regions with no `updated` stamp (saved before it existed) get their last commit looked up, up to this many per load. */
export const MAX_COMMIT_LOOKUPS = 24;

export const parseRegion = (text: string): Parsed<RegionFeature> => {
  const feature = JSON.parse(text) as RegionFeature;
  if (feature?.type !== "Feature" || !feature.geometry || !feature.properties) throw new Error("not a map");
  return { feature, problem: checkGeometry(feature.geometry)[0] };
};
