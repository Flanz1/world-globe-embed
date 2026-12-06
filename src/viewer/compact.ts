/**
 * The helpers small embeds share (the thresholds are in shared/compact.ts): asking and watching a media query, and
 * closing a popup on a press outside or Escape.
 */

/** A media query that can be asked now and listened to; `cb` hears every change. */
export function watchQuery(query: string, cb?: (matches: boolean) => void): { readonly matches: boolean } {
  const mq = matchMedia(query);
  if (cb) mq.addEventListener("change", (e) => cb(e.matches));
  return mq;
}

/**
 * Calls `close` for a press outside `inside` (and for Escape) while `isOpen()` says something is open; a closed
 * thing costs nothing. `close` gets `"escape"` or `"outside"`. Returns the unsubscribe.
 */
export function dismissable(inside: Element, isOpen: () => boolean, close: (why: "escape" | "outside") => void): () => void {
  const down = (e: Event) => {
    if (isOpen() && !(e.target instanceof Node && inside.contains(e.target))) close("outside");
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape" && isOpen()) close("escape");
  };
  document.addEventListener("pointerdown", down, true);
  document.addEventListener("keydown", key);
  return () => {
    document.removeEventListener("pointerdown", down, true);
    document.removeEventListener("keydown", key);
  };
}
