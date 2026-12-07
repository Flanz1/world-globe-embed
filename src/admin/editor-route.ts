/**
 * The map editor's address: `#regions/<id>/edit`. Opening the editor puts it in the URL (a history entry), so a reload
 * or a link opens the same map again and Back (the editor's button or the browser's) returns to the Maps list with the
 * map picked (`#regions/<id>`), asking first if there are unsaved changes.
 *
 * Every way into the editor still ends in openEditor (editor/editor.ts), which calls `enterEditor`; a reload or a link is
 * turned into `openRegionById(id)` by `initEditorRoute`. A map with no file to reload from (a new map, maps edited together,
 * a linked map) gets a placeholder address (`#regions/_new/edit`); reloading it lands on the list, and the editor's draft
 * recovery offers the unsaved work the next time that map is opened, as before addresses existed.
 */
import { currentRoute, navigate, onRoute, routeHash, type Route } from "./router.ts";

/** The address part of a map that has no file yet. Never a map id: ids start with a letter or digit. */
export const NO_FILE = { new: "_new", together: "_together" } as const;

export const editHash = (part: string): string => routeHash("regions", part, "edit");
const isEdit = (r: Route): boolean => r.tab === "regions" && r.parts.length === 2 && r.parts[1] === "edit";

export interface EditorAddress {
  /** The map got a file (a new map's first save): its address becomes the real one, in place. */
  rename: (part: string) => void;
  /** The editor closed: leave its address for `dest` (unless Back already left it). */
  closed: (dest: string) => void;
  /** The editor closes only to open again at once (another set of maps): the address stays, and Back still returns where it came from. */
  handOver: () => void;
}

interface Open {
  hash: string;
  /** The address before the editor added its own entry; null when the page opened on the editor's address. */
  origin: string | null;
  /** Where Back was going when it asked the editor to close. */
  wanted: string | null;
  /** Runs the editor's Back (asks about unsaved changes; on yes the editor calls `closed`). Settles once answered. */
  back: () => unknown;
}
let open: Open | null = null;
/** Left by `handOver` for the editor that opens next. */
let carried: { hash: string; origin: string | null } | null = null;

/** Called by openEditor once the editor is up. `back` is what its Back button does (a promise that settles once answered). */
export function enterEditor(part: string, back: () => unknown): EditorAddress {
  const st: Open = { hash: editHash(part), origin: null, wanted: null, back };
  open = st;
  const was = carried;
  carried = null;
  if (was && location.hash === was.hash) st.origin = was.origin;
  let handed = false;
  if (location.hash !== st.hash) {
    st.origin = location.hash;
    navigate(st.hash);
  }
  return {
    rename: (next) => {
      const hash = editHash(next);
      if (open !== st || st.hash === hash) return;
      const here = location.hash === st.hash;
      st.hash = hash;
      if (here) navigate(hash, { replace: true });
    },
    closed: (dest) => {
      if (handed) return;
      if (open === st) open = null;
      if (location.hash !== st.hash) return;
      const to = st.wanted ?? dest;
      // Back to the entry the editor came from, so the history doesn't grow by one entry per edit.
      if (st.origin !== null && st.origin === to) history.back();
      else navigate(to, { replace: true });
    },
    handOver: () => {
      if (open !== st) return;
      open = null;
      handed = true;
      carried = { hash: location.hash, origin: st.origin };
    },
  };
}

/**
 * After the editor closed: the map is picked in the Maps list (its address says so, and a reload may have opened the
 * editor without picking it) and the keyboard goes to its row.
 */
export function focusMapRow(id: string): void {
  const here = (): boolean => location.hash === routeHash("regions", id);
  if (here()) pickRef(id);
  window.setTimeout(() => {
    // Closing by history.back() changes the address only now.
    if (here() && !document.querySelector(`#r-inspector [data-region="${CSS.escape(id)}"]`)) pickRef(id);
    const row = document.querySelector<HTMLElement>(`#tab-regions [data-region="${CSS.escape(id)}"]`);
    if (!row || document.querySelector("dialog[open]")) return;
    const target = row.matches("button, a[href], [tabindex]") ? row : row.querySelector<HTMLElement>("button, a[href], [tabindex]:not([tabindex='-1'])");
    target?.focus({ preventScroll: false });
  }, 120);
}

let pending: string | null = null;
/** initEditorRoute's callbacks, for the retries while the maps load. */
let openByIdRef: (id: string) => boolean = () => false;
let readyRef: () => boolean = () => false;
let pickRef: (id: string) => void = () => {};
let pollTimer = 0;
let pollUntil = 0;

/**
 * Follows the address: a reload, a link, Forward or a typed `#regions/<id>/edit` opens that map in the editor once
 * the maps are loaded (`ready`), through `openById` (regions.ts openRegionById). Leaving the editor's address while
 * it is open (browser Back) closes it the way its Back button does. `pick` picks a map in the Maps list (regions.ts pick).
 */
export function initEditorRoute(openById: (id: string) => boolean, ready: () => boolean, pick: (id: string) => void): void {
  openByIdRef = openById;
  readyRef = ready;
  pickRef = pick;
  onRoute((r) => {
    if (open) {
      if (location.hash === open.hash) return;
      // Back (or a link) left the editor. Put its address back while it asks about unsaved changes; once it closes it
      // goes where Back was going.
      const st = open;
      st.wanted = location.hash;
      st.origin = location.hash;
      navigate(st.hash);
      // Kept editing: Back was cancelled, so the editor's own Back later goes to the list as usual.
      void Promise.resolve(st.back()).then(() => {
        if (open === st) st.wanted = null;
      });
      return;
    }
    if (isEdit(r)) want(r.parts[0]);
  });
  if (isEdit(currentRoute())) want(currentRoute().parts[0]);
}

function want(part: string): void {
  pending = part;
  pollUntil = Date.now() + 5 * 60_000;
  attempt();
}

function attempt(): void {
  window.clearTimeout(pollTimer);
  const part = pending;
  if (!part) return;
  const r = currentRoute();
  if (!isEdit(r) || r.parts[0] !== part || open) {
    pending = null;
    return;
  }
  if (!readyRef()) {
    if (Date.now() < pollUntil) pollTimer = window.setTimeout(attempt, 250);
    return;
  }
  pending = null;
  // No file to reopen (a new map, maps together), or the map is gone: the list. A draft stays for the next open.
  if (part.startsWith("_") || !openByIdRef(part)) navigate("#regions", { replace: true });
}
