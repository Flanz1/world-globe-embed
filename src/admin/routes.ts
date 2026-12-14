/**
 * Routes on the admin page: lines (roads, trade routes, rivers, sea lanes, army marches, pilgrim paths) that belong to a
 * map (a region file), like its pins. Each route is one file, content/routes/<id>.json, and every save is one commit
 * (same permissions as pins). This holds the routes in memory and saves, moves and deletes them (feature-store.ts) for
 * the screens that show them (the region editor's Route tool and Routes list, the Regions tab, Health). Embeds draw them
 * (viewer/routes.ts).
 */
import { ROUTE_ID, checkRoute, isRouteKind, routePath, type RouteFeature } from "../shared/routes.ts";
import type { GitHub } from "./github.ts";
import { featureStore, type FeatureEntry } from "./feature-store.ts";
import { mapNameOf } from "./pins.ts";

export interface RoutesDeps {
  gh: () => GitHub;
}

export type RouteEntry = FeatureEntry<RouteFeature>;

let deps: RoutesDeps;

const store = featureStore<RouteFeature>({
  noun: "route",
  createVerb: "Draw",
  gh: () => deps.gh(),
  isShape: (f) => f?.type === "Feature" && !!f.properties && !!f.geometry && isRouteKind(f.properties.kind) && /^(Multi)?LineString$/.test(f.geometry.type),
  check: checkRoute,
  idPattern: ROUTE_ID,
  path: routePath,
  mapTitle: (id) => mapNameOf(id) || id,
});

export const routeEntries = store.entries;
/** The saved routes that belong to the map (region) `regionId`: its own routes. */
export const ownRoutes = store.own;
export const onRoutesChange = store.onChange;
export const loadRoutes = store.load;
/** Saves a route (the region editor's Route tool); `saved` gets it, with its id, once the commit succeeded. */
export const saveRouteFrom = store.save;
export const deleteRouteById = store.deleteById;
/* Several routes at once (the region editor's Routes list). */
export const routesWhy = store.why;
export const moveRoutesToRegion = store.moveToRegion;
export const deleteRoutes = store.deleteMany;

export function initRoutes(d: RoutesDeps): void {
  deps = d;
}
