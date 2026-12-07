/**
 * The Maps tab's part of the address: `#regions/<id>` means that map is picked. Picking a map puts it in the address
 * (replacing the entry, so row clicks don't fill the history); opening the page or going Back to `#regions/<id>`
 * picks it and scrolls it into view. `#regions/<id>/edit` belongs to the editor: it counts as "that map is picked",
 * and this file never changes an address that ends in `/edit`.
 */
import { currentRoute, navigate, onRoute, routeHash, type Route } from "./router.ts";

export interface AddressDeps {
  /** Picks map `id` (null: nothing) and, when `reveal`, scrolls its row into view. Returns false if there is no such map (yet). */
  pick: (id: string | null, reveal: boolean) => boolean;
  /** The picked map's id, or null (nothing or a folder picked). */
  picked: () => string | null;
}

let deps: AddressDeps | null = null;
/** A `#regions/<id>` read before the maps had loaded: picked once they have. */
let waiting: string | null = null;

const isMaps = (r: Route): boolean => r.tab === "regions" || r.tab === "pins";
const inEditor = (r: Route): boolean => r.parts[1] === "edit";

function follow(r: Route): void {
  if (!deps || !isMaps(r)) return;
  const id = r.tab === "regions" ? (r.parts[0] ?? null) : null;
  if (id === deps.picked()) return;
  if (id === null) {
    // Back to the plain list: only a map picked by address is let go (a picked folder stays).
    if (deps.picked() !== null) deps.pick(null, false);
    return;
  }
  waiting = deps.pick(id, true) ? null : id;
}

/** Starts following the address. Call once the tab is wired; `loaded()` again after every load of the maps. */
export function followAddress(d: AddressDeps): void {
  deps = d;
  onRoute((r) => follow(r));
}

/** The maps have (re)loaded: a waiting `#regions/<id>` can be picked now. */
export function addressLoaded(): void {
  const r = currentRoute();
  if (!deps || !isMaps(r) || r.tab !== "regions") return;
  const id = r.parts[0];
  if (!id || (waiting === null && deps.picked() === id)) return;
  if (waiting !== null && waiting !== id) waiting = null;
  if (deps.picked() !== id && deps.pick(id, true)) waiting = null;
}

/** The pick changed in the page: the address follows, without a new history entry. Never while the editor owns it. */
export function pickedChanged(id: string | null): void {
  const r = currentRoute();
  if (r.tab !== "regions" && !(r.tab === "" && id)) return;
  if (inEditor(r)) return;
  const want = id ? routeHash("regions", id) : "#regions";
  if (location.hash !== want) navigate(want, { replace: true });
}
