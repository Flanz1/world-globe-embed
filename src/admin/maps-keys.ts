/**
 * How the Maps list answers the keyboard and touch, apart from plain clicks: Enter on a map's row or tile opens it in
 * the editor (a plain click only picks it), and a long press on a row (touch) ticks it, which starts a selection. The
 * row's checkbox showing on keyboard focus is CSS (maps.css, `:focus-within`). Other shortcuts are not here on purpose.
 * DOM only: regions.ts says what editing and ticking do.
 */

export interface ListKeys {
  /** Enter on a map: open it in the editor. */
  edit: (id: string) => void;
  /** A long press on a map (touch): tick it. */
  tick: (id: string) => void;
}

/** Set after a long press, so the click that follows it doesn't also pick the row. */
let pressed = false;
/** True once (and resets): the click being handled ends a long press. */
export function endsLongPress(): boolean {
  const was = pressed;
  pressed = false;
  return was;
}

export function listKeys(root: HTMLElement, o: ListKeys): void {
  root.addEventListener("keydown", (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-pick]");
    if (!b?.dataset.pick || ev.key !== "Enter" || ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
    ev.preventDefault();
    o.edit(b.dataset.pick);
  });

  // Long press (touch only): ticks the map, as the checkbox does with a mouse.
  let timer = 0;
  let start: { x: number; y: number } | null = null;
  const cancel = () => {
    clearTimeout(timer);
    start = null;
  };
  root.addEventListener("pointerdown", (ev) => {
    if (ev.pointerType !== "touch") return;
    const row = (ev.target as HTMLElement).closest<HTMLElement>(".rrow[data-region]:not(.broken), .r-tile[data-region]:not(.broken)");
    if (!row || (ev.target as HTMLElement).closest("input, label, .rrow-acts")) return;
    start = { x: ev.clientX, y: ev.clientY };
    timer = window.setTimeout(() => {
      start = null;
      pressed = true;
      o.tick(row.dataset.region!);
    }, 500);
  });
  root.addEventListener("pointermove", (ev) => {
    if (start && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 10) cancel();
  });
  for (const t of ["pointerup", "pointercancel", "scroll"]) root.addEventListener(t, cancel, { passive: true });
  // The browser's own long-press menu would cover the tick.
  root.addEventListener("contextmenu", (ev) => {
    if (pressed) ev.preventDefault();
  });
}
