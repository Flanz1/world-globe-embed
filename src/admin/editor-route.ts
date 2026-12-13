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

const editHash = (part: string): string => routeHash("regions", part, "edit");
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
  /** The Maps address to close to when the page opened on another map's editor address (no history entry for it). */
  list: string | null;
  /** Runs the editor's Back (asks about unsaved changes; on yes the editor calls `closed`). Settles once answered. */
  back: () => unknown;
}
let open: Open | null = null;
/** The editor's Back question is open (browser Back pressed again meanwhile must not stack another). */
let asking = false;
/** Left by `handOver` for the editor that opens next. */
let carried: { hash: string; origin: string | null; list: string | null } | null = null;

/** Called by openEditor once the editor is up. `back` is what its Back button does (a promise that settles once answered). */
export function enterEditor(part: string, back: () => unknown): EditorAddress {
  const st: Open = { hash: editHash(part), origin: null, wanted: null, list: null, back };
  open = st;
  const was = carried;
  carried = null;
  const handedOn = !!was && location.hash === was.hash;
  if (was && handedOn) {
    st.origin = was.origin;
    st.list = was.list;
  }
  let handed = false;
  if (location.hash !== st.hash) {
    const r = currentRoute();
    if (isEdit(r)) {
      // Already on an editor address (a link or reload naming a linked map, which opens as `_together`, or a hand-over):
      // take its place. Pushing would leave that address behind, and Back to it would open the editor again.
      if (!handedOn && !r.parts[0].startsWith("_")) st.list = routeHash("regions", r.parts[0]);
      navigate(st.hash, { replace: true });
    } else {
      st.origin = location.hash;
      navigate(st.hash);
    }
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
      // A map with no file of its own (a linked map, maps edited together, a never-saved map) goes back to the Maps
      // address it came from, so the map that was picked there stays picked.
      const fromList = st.list ?? (st.origin !== null && /^#regions(\/[^/]+)?$/.test(st.origin) ? st.origin : null);
      const to = st.wanted ?? (dest === "#regions" && fromList ? fromList : dest);
      // Back to the entry the editor came from, so the history doesn't grow by one entry per edit.
      if (st.origin !== null && st.origin === to) history.back();
      else navigate(to, { replace: true });
    },
    handOver: () => {
      if (open !== st) return;
      open = null;
      handed = true;
      carried = { hash: location.hash, origin: st.origin, list: st.list };
    },
  };
}

/**
 * After the editor closed: the keyboard goes to the map's row. Picking it is maps-address.ts's job: closing leaves the
 * address at `#regions/<id>`, and that file picks the map the address names.
 */
export function focusMapRow(id: string): void {
  window.setTimeout(() => {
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
let openingRef: () => Promise<void> | null = () => null;
let pollTimer = 0;
let pollUntil = 0;

/**
 * Follows the address: a reload, a link, Forward or a typed `#regions/<id>/edit` opens that map in the editor once
 * the maps are loaded (`ready`), through `openById` (regions.ts openRegionById). Leaving the editor's address while
 * it is open (browser Back) closes it the way its Back button does. `opening` is what to wait for when `openById` only
 * started the editor (its code is still being fetched), else null.
 */
export function initEditorRoute(openById: (id: string) => boolean, ready: () => boolean, opening: () => Promise<void> | null = () => null): void {
  openByIdRef = openById;
  readyRef = ready;
  openingRef = opening;
  onRoute((r) => {
    if (open) {
      if (location.hash === open.hash) return;
      // Back (or a link) left the editor. Put its address back while it asks about unsaved changes; once it closes it
      // goes where Back was going.
      const st = open;
      st.wanted = location.hash;
      st.origin = location.hash;
      navigate(st.hash);
      // One question at a time: a second Back while it is open only puts the address back.
      if (asking) return;
      asking = true;
      const answered = (): void => {
        asking = false;
        // Kept editing: Back was cancelled, so the editor's own Back later goes to the list as usual.
        if (open === st) st.wanted = null;
      };
      let asked: unknown;
      try {
        asked = st.back();
      } catch (e) {
        answered();
        throw e;
      }
      void Promise.resolve(asked).then(answered, answered);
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
  else {
    const wait = openingRef();
    if (wait) void wait.finally(() => leaveUnopened(part, wait));
    else leaveUnopened(part);
  }
}

/** No editor opened (this person may not edit the map, or it failed to load): the address leaves /edit for the map in the list. */
function leaveUnopened(part: string, waited?: Promise<void>): void {
  const cur = openingRef();
  if (!open && (!cur || cur === waited) && isEdit(currentRoute()) && currentRoute().parts[0] === part) navigate(routeHash("regions", part), { replace: true });
}
