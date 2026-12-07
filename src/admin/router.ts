/**
 * Addresses inside the admin page, kept in the URL hash so a reload, a bookmark and Back land in the same place.
 * A hash is `#<tab>` or `#<tab>/<part>/<part>…`: `#regions`, `#regions/<id>`, `#regions/<id>/edit`, `#maps`,
 * `#maps/slot/<slug>`, `#health`, `#users`. Tabs keep the old code names (a map is a `region`, a base map a `map`).
 *
 * The router only parses and announces. main.ts turns the tab into the visible tab; the parts are for the screens
 * that give them meaning. The sign-in fragments (`#session=…`, `#signin-error=…`) are not addresses: they parse as
 * no tab, and main.ts reads and removes them before anything listens.
 */

export interface Route {
  /** The first segment, as written (`regions`, `maps`, `pins`, …); empty when the hash names no place. */
  tab: string;
  /** The segments after the tab, decoded. */
  parts: string[];
}

export type RouteListener = (route: Route, previous: Route) => void;

/** Parses a hash (with or without its `#`) into a route. */
export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#/, "");
  // Sign-in fragments and anything else with a query-like `=` aren't places in the page.
  if (!raw || raw.includes("=")) return { tab: "", parts: [] };
  const [tab, ...parts] = raw.split("/").map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  });
  return { tab, parts: parts.filter((p) => p !== "") };
}

/** The hash for a tab and its parts, each part encoded. */
export function routeHash(tab: string, ...parts: string[]): string {
  return `#${[tab, ...parts].map(encodeURIComponent).join("/")}`;
}

export const currentRoute = (): Route => parseHash(location.hash);

const listeners = new Set<RouteListener>();
let last = "";
let lastRoute: Route = { tab: "", parts: [] };
let wired = false;

/** Starts following the address (once, on first use, so importing this file has no side effects). */
function wire(): void {
  if (wired) return;
  wired = true;
  last = location.hash;
  lastRoute = currentRoute();
  // Back/Forward fire popstate (and hashchange); a link, a typed hash or `location.hash = …` fire hashchange.
  // `announce` drops the second of the pair.
  window.addEventListener("hashchange", announce);
  window.addEventListener("popstate", announce);
}

function announce(): void {
  if (location.hash === last) return;
  const previous = lastRoute;
  last = location.hash;
  const route = (lastRoute = currentRoute());
  // A listener can navigate again (the editor's Back does): that nested pass tells every listener about the newer
  // route, so this pass stops instead of handing the later listeners an outdated route as if it were current.
  for (const l of [...listeners]) {
    l(route, previous);
    if (lastRoute !== route) return;
  }
}

/**
 * Goes to `hash` (`#regions/<id>`, or `""` for the page's own address with no hash). A new history entry, so Back
 * returns, unless `replace`. Listeners hear about it at once; going to the address already shown does nothing.
 */
export function navigate(hash: string, { replace = false }: { replace?: boolean } = {}): void {
  wire();
  const target = hash && !hash.startsWith("#") ? `#${hash}` : hash;
  if (target === location.hash) return;
  const url = target ? target : location.pathname + location.search;
  if (replace) history.replaceState(history.state, "", url);
  else history.pushState(null, "", url);
  announce();
}

/** Calls `listener` whenever the route changes (navigate, Back/Forward, a typed or linked hash). Returns an unsubscribe. */
export function onRoute(listener: RouteListener): () => void {
  wire();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

