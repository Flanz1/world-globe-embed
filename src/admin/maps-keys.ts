/**
 * How the Maps list answers the keyboard and touch, apart from plain clicks: arrow keys move through the rows and folders
 * (← → close and open a folder), Enter edits a map, and a long press on a row (touch) ticks it, which starts a selection.
 * DOM only: regions.ts says what editing, ticking and folding do.
 */

export interface ListKeys {
  /** Enter on a map: open it in the editor. */
  edit: (id: string) => void;
  /** Opens (true) or closes a folder section. */
  fold: (section: HTMLElement, open: boolean) => void;
  /** A long press on a map (touch): tick it. */
  tick: (id: string) => void;
}

/** The focusable "pick" buttons of the rows and folders that can be seen, top to bottom. */
const stops = (root: HTMLElement): HTMLElement[] =>
  [...root.querySelectorAll<HTMLElement>("[data-pick], [data-pick-folder]")].filter((b) => b.offsetParent !== null);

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
    const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-pick], [data-pick-folder]");
    if (!b || ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const all = stops(root);
    const at = all.indexOf(b);
    const go = (i: number) => {
      ev.preventDefault();
      all[Math.max(0, Math.min(all.length - 1, i))]?.focus();
    };
    const section = b.dataset.pickFolder ? b.closest<HTMLElement>(".rfolder") : null;
    if (ev.key === "ArrowDown") go(at + 1);
    else if (ev.key === "ArrowUp") go(at - 1);
    else if (ev.key === "Home") go(0);
    else if (ev.key === "End") go(all.length - 1);
    else if (ev.key === "Enter" && b.dataset.pick) {
      ev.preventDefault();
      o.edit(b.dataset.pick);
    } else if (ev.key === "ArrowRight" && section) {
      ev.preventDefault();
      if (section.classList.contains("closed")) o.fold(section, true);
      else go(at + 1);
    } else if (ev.key === "ArrowLeft") {
      ev.preventDefault();
      if (section && !section.classList.contains("closed")) return o.fold(section, false);
      // From a row or a closed folder: to the folder it sits in.
      const parent = (section ?? b).parentElement?.closest<HTMLElement>(".rfolder")?.querySelector<HTMLElement>(":scope > .rfolder-head [data-pick-folder]");
      parent?.focus();
    }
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
