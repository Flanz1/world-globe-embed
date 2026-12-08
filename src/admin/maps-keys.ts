/**
 * How the Maps list answers the keyboard and touch, apart from plain clicks. DOM only: regions.ts says what editing,
 * ticking and deleting do.
 *
 * Page keys (`pageKeys`, only on the Maps tab, never while typing, with a dialog, menu or popup open, with Ctrl / Alt /
 * Meta held, or on the editor page): `/` focuses the search, `N` is New map, `Delete` asks to delete, `?` shows the keys.
 * List keys (`listKeys`, only while focus is on a row, folder or tile): the arrows move focus (and `→` `←` open, close
 * and climb folders; in Grid view they walk the tiles), Home / End go to the first / last one, Space ticks, Enter opens
 * the editor. Moving never picks: picking changes the address and loads the pane.
 *
 * The list is one Tab stop (a roving tabindex): `holdFocus` brackets a redraw so the focused row keeps the focus and the
 * stop survives. A long press (touch) ticks a row. The checkbox showing on keyboard focus is CSS (maps.css).
 */
import { currentRoute } from "./router.ts";

export interface ListKeys {
  /** Enter on a map: open it in the editor. */
  edit: (id: string) => void;
  /** A long press on a map (touch): tick it. */
  tick: (id: string) => void;
  /** Space on a folder: tick (or, when all are ticked, untick) the maps in it. */
  tickFolder: (folder: string) => void;
}

export interface PageKeys {
  /** Delete: `map` is the focused map's id (null: none), `folder` that a folder has the focus. */
  remove: (target: { map: string | null; folder: boolean }) => void;
  /** `?`: show the list of keys. */
  help: () => void;
}

/** What a row, folder head or tile offers as its one focusable control. */
const ITEM = "[data-pick], [data-pick-folder]";
/** The element that holds one item and its other controls. */
const HOLDER = ".rrow, .r-tile, .rfolder-head";
const STOPS = '[data-pick][tabindex="0"], [data-pick-folder][tabindex="0"]';
const MOVES = new Set(["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"]);

const visible = (el: Element): boolean => el.getClientRects().length > 0;
const items = (root: ParentNode): HTMLElement[] => [...root.querySelectorAll<HTMLElement>(ITEM)].filter(visible);
const keyOf = (el: HTMLElement): string => (el.dataset.pick !== undefined ? `r:${el.dataset.pick}` : `f:${el.dataset.pickFolder}`);
/** The item a control belongs to (the item itself, or a control in its row, head or tile). */
const itemOf = (el: Element | null): HTMLElement | null => el?.closest<HTMLElement>(HOLDER)?.querySelector<HTMLElement>(ITEM) ?? null;

/** Set after a long press, so the click that follows it doesn't also pick the row. */
let pressed = false;
/** True once (and resets): the click being handled ends a long press. */
export function endsLongPress(): boolean {
  const was = pressed;
  pressed = false;
  return was;
}

/** Why a key does nothing now: typing, Ctrl / Alt / Meta, a dialog, menu or popup open, another tab, or the editor page. */
function blocked(ev: KeyboardEvent): boolean {
  if (ev.defaultPrevented || ev.isComposing || ev.ctrlKey || ev.altKey || ev.metaKey) return true;
  const t = ev.target;
  if (t instanceof HTMLElement && (t.isContentEditable || t.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])"))) return true;
  if (document.querySelector("dialog[open], [popover]:popover-open, .sw-menu")) return true;
  const tab = document.getElementById("tab-regions");
  // Signed out or waiting for access, #main (and the tab in it) is hidden as a whole.
  if (!tab || tab.closest("[hidden]")) return true;
  return currentRoute().parts[1] === "edit";
}

/* ── The list as one Tab stop ── */

/** The item that holds the Tab stop (by key), shared by the List and Grid views. */
let stop = "";

/** Gives the Tab stop to the item with `stop` (else the first one on screen); every other control of the list leaves the Tab order. */
function rove(root: HTMLElement): void {
  const all = [...root.querySelectorAll<HTMLElement>(ITEM)];
  const on = all.filter(visible);
  const at = on.find((el) => keyOf(el) === stop) ?? on[0];
  for (const el of all) el.tabIndex = el === at ? 0 : -1;
  // The checkbox (Space ticks), the folder arrow (→ ← open and close) and Edit / More… (Enter, the pane) have keys of their own.
  for (const el of root.querySelectorAll<HTMLElement>("input.bulk-box, .rfolder-toggle")) el.tabIndex = -1;
}

function setStop(root: HTMLElement, el: HTMLElement): void {
  for (const old of root.querySelectorAll<HTMLElement>(STOPS)) if (old !== el) old.tabIndex = -1;
  el.tabIndex = 0;
  stop = keyOf(el);
}

/**
 * Call before the lists are drawn again, and the returned function right after: the focused row, folder or tile keeps
 * the focus when it still exists, and the Tab stop is set on the new rows.
 */
export function holdFocus(roots: HTMLElement[]): () => void {
  const at = document.activeElement;
  const kept = at && roots.some((r) => r.contains(at)) ? itemOf(at) : null;
  const key = kept ? keyOf(kept) : "";
  return () => {
    for (const r of roots) rove(r);
    if (!key || (document.activeElement && document.activeElement !== document.body)) return;
    for (const r of roots) {
      const el = items(r).find((x) => keyOf(x) === key);
      if (el) return el.focus({ preventScroll: true });
    }
  };
}

/* ── Moving ── */

/** The tile above (`dir` -1) or below (1) `cur`: the nearest row, and in it the tile closest across. */
function vertical(all: HTMLElement[], cur: HTMLElement, dir: 1 | -1): HTMLElement | undefined {
  const r = cur.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const beyond = all.filter((el) => (dir > 0 ? el.getBoundingClientRect().top >= r.bottom - 2 : el.getBoundingClientRect().bottom <= r.top + 2));
  if (!beyond.length) return undefined;
  const edge = (el: HTMLElement) => (dir > 0 ? el.getBoundingClientRect().top : -el.getBoundingClientRect().bottom);
  const near = Math.min(...beyond.map(edge));
  const row = beyond.filter((el) => edge(el) - near < 8);
  const gap = (el: HTMLElement) => {
    const b = el.getBoundingClientRect();
    return Math.abs(b.left + b.width / 2 - cx);
  };
  return row.reduce((a, b) => (gap(b) < gap(a) ? b : a));
}

const folderOf = (el: HTMLElement): HTMLElement | null => el.closest<HTMLElement>(".rfolder");
const folderPick = (f: Element | null | undefined): HTMLElement | null => f?.querySelector<HTMLElement>(":scope > .rfolder-head [data-pick-folder]") ?? null;
const parentFolder = (f: HTMLElement): HTMLElement | null => f.parentElement?.closest<HTMLElement>(".rfolder") ?? null;

/** Opens or closes a folder exactly as its arrow does. */
const fold = (f: HTMLElement): void => f.querySelector<HTMLElement>(":scope > .rfolder-head .rfolder-toggle")?.click();

/** Where an arrow, Home or End from `cur` goes in the List view (null: nowhere; `cur` itself: stay). Folds a folder as a side effect. */
function listTarget(key: string, all: HTMLElement[], cur: HTMLElement): HTMLElement | null {
  const i = all.indexOf(cur);
  if (key === "ArrowDown") return all[i + 1] ?? null;
  if (key === "ArrowUp") return all[i - 1] ?? null;
  if (key === "Home") return all[0] ?? null;
  if (key === "End") return all.at(-1) ?? null;
  const f = folderOf(cur);
  if (!f) return null;
  const isFolder = cur.dataset.pickFolder !== undefined;
  const closed = f.classList.contains("closed");
  if (key === "ArrowRight") {
    if (!isFolder) return null;
    if (closed) return fold(f), cur;
    return [...(f.querySelector(":scope > .rfolder-body")?.querySelectorAll<HTMLElement>(ITEM) ?? [])].find(visible) ?? null;
  }
  // ArrowLeft: an open folder closes; a map or a closed folder goes up to its folder.
  if (isFolder && !closed) return fold(f), cur;
  return folderPick(isFolder ? parentFolder(f) : f);
}

export function listKeys(root: HTMLElement, o: ListKeys): void {
  const grid = root.id === "r-grid";
  root.addEventListener("keydown", (ev) => {
    const target = ev.target as HTMLElement;
    const cur = itemOf(target);
    if (cur && ev.key === "Enter" && target === cur && !ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && cur.dataset.pick) {
      ev.preventDefault();
      o.edit(cur.dataset.pick);
      return;
    }
    if (!cur || ev.shiftKey || blocked(ev)) return;
    if (ev.key === " ") {
      // Only the row itself: Space on its Edit or More… button still presses it.
      if (target !== cur) return;
      ev.preventDefault();
      if (cur.dataset.pick !== undefined) cur.closest(".rrow, .r-tile")?.querySelector<HTMLInputElement>("input.bulk-box")?.click();
      else if (cur.dataset.pickFolder) o.tickFolder(cur.dataset.pickFolder);
      return;
    }
    if (!MOVES.has(ev.key)) return;
    const all = items(root);
    let to: HTMLElement | null | undefined;
    if (!grid) to = listTarget(ev.key, all, cur);
    else if (ev.key === "ArrowRight" || ev.key === "ArrowLeft") to = all[all.indexOf(cur) + (ev.key === "ArrowRight" ? 1 : -1)];
    else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") to = vertical(all, cur, ev.key === "ArrowDown" ? 1 : -1);
    else if (ev.key === "Home") to = all[0];
    else to = all.at(-1);
    // Handled even at an edge, so an arrow in the list never scrolls the page.
    ev.preventDefault();
    if (to && to !== cur) to.focus();
  });
  // Space presses a button when the key comes up (Firefox): it ticked on the way down.
  root.addEventListener("keyup", (ev) => {
    if (ev.key === " " && !ev.ctrlKey && !ev.altKey && !ev.metaKey && (ev.target as HTMLElement).matches?.(ITEM)) ev.preventDefault();
  });
  root.addEventListener("focusin", (ev) => {
    const at = itemOf(ev.target as HTMLElement);
    if (at) setStop(root, at);
  });
  // Closing a folder may hide the row that holds the Tab stop.
  root.addEventListener("click", (ev) => {
    if ((ev.target as HTMLElement).closest(".rfolder-toggle")) queueMicrotask(() => rove(root));
  });

  // Long press (touch only): ticks the map, as the checkbox does with a mouse.
  let timer = 0;
  let start: { x: number; y: number } | null = null;
  const cancel = () => {
    clearTimeout(timer);
    start = null;
  };
  root.addEventListener("pointerdown", (ev) => {
    pressed = false; // a long press whose click never came must not swallow this tap
    if (ev.pointerType !== "touch") return;
    const row = (ev.target as HTMLElement).closest<HTMLElement>(".rrow[data-region]:not(.broken), .r-tile[data-region]:not(.broken)");
    if (!row || (ev.target as HTMLElement).closest("input, label, .rrow-acts")) return;
    // A second finger replaces the first press (only one timer is ever pending, so cancel() stops it).
    clearTimeout(timer);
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

/** The keys that work anywhere on the Maps tab (see the head of this file). Wire once. */
export function pageKeys(o: PageKeys): void {
  document.addEventListener("keydown", (ev) => {
    if (blocked(ev)) return;
    const k = ev.key;
    if (k === "/") {
      const search = document.querySelector<HTMLInputElement>("#r-search");
      if (!search || !visible(search)) return;
      ev.preventDefault();
      search.focus();
      search.select();
    } else if (k === "?") {
      ev.preventDefault();
      o.help();
    } else if (k === "n" || k === "N") {
      const btn = document.querySelector<HTMLButtonElement>("#r-new");
      if (!btn || btn.disabled || !visible(btn)) return;
      ev.preventDefault();
      btn.click();
    } else if (k === "Delete" && !ev.shiftKey) {
      const at = document.activeElement?.closest("#r-tree, #r-grid") ? itemOf(document.activeElement) : null;
      ev.preventDefault();
      o.remove({ map: at?.dataset.pick ?? null, folder: at?.dataset.pickFolder !== undefined });
    }
  });
}
