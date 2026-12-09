/** The editor's panel bookkeeping: the timers that wait for edits to pause, and the counters the globe preview watches. */
export interface PanelState {
  /** The Saved / Unsaved changes check waits for edits to pause (chipSoon). */
  chipTimer: number;
  /** After an edit made by typing, the map, the side panel and the globe catch up once typing pauses (typed). */
  typingTimer: number;
  /** Bumped whenever the pins in memory change, so the preview sends them again. */
  pinsVersion: number;
  /** Bumped whenever the routes in memory change, so the preview sends them again. */
  routesVersion: number;
}

export function createPanelState(): PanelState {
  return { chipTimer: 0, typingTimer: 0, pinsVersion: 0, routesVersion: 0 };
}
