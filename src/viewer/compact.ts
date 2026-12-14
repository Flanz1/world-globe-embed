/**
 * The helpers small embeds share (the thresholds are in shared/compact.ts): asking and watching a media query,
 * closing a popup on a press outside or Escape, and telling a click on the map from a drag.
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

/**
 * Calls `tap` for a click on `el`: the primary button pressed and released in nearly the same place, soon after, with no
 * second pointer in between, so drags (and pinches) still move the view. With `only`, presses and releases on other
 * targets inside `el` don't count. `capture` and `signal` are for the listeners.
 */
export function onTap(el: HTMLElement, tap: (e: PointerEvent) => void, { only, ...listen }: { only?: EventTarget; capture?: boolean; signal?: AbortSignal } = {}): void {
  const down = new Map<number, { x: number; y: number; t: number }>();
  let multi = false;
  /** Forgets this pointer's press; returns it when it was the only one. */
  const release = (e: PointerEvent) => {
    const start = down.get(e.pointerId);
    down.delete(e.pointerId);
    if (down.size) return;
    const wasMulti = multi;
    multi = false;
    return wasMulti ? undefined : start;
  };
  el.addEventListener(
    "pointerdown",
    (e) => {
      // Primary button only: a right-click's context menu eats its pointerup, and the stale entry would swallow the next click.
      if (e.button !== 0 || (only && e.target !== only)) return;
      if (down.size) multi = true;
      down.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now() });
    },
    listen,
  );
  // Capture lost without a pointerup (focus loss, a system gesture): drop the press so the next click isn't swallowed.
  // After a pointerup there is nothing left to drop.
  for (const type of ["pointercancel", "lostpointercapture"] as const) el.addEventListener(type, (e) => void release(e), listen);
  el.addEventListener(
    "pointerup",
    (e) => {
      const s = release(e);
      if (!s || e.button > 0 || (only && e.target !== only)) return;
      if (Math.hypot(e.clientX - s.x, e.clientY - s.y) > 6 || performance.now() - s.t > 700) return;
      tap(e);
    },
    listen,
  );
}
