/**
 * Loads the embed's route layer (./routes.ts) only when the page asks for routes the slot has: ?routes=…, or
 * ?pins=<pin map> (or a region's own pin maps) where those pin maps have routes. Embeds without routes never
 * fetch routes/<slot>.json or the route code, so their cold load is unchanged. Tiny on purpose: the globe and
 * flat viewers import it statically.
 */
import { routeSelection, routesWanted } from "../shared/params.ts";
import type { ViewerConfig } from "../shared/types.ts";
import type { RouteHost, RouteLayer } from "./routes.ts";

export type { RouteHost, RouteLayer };

/** Starts loading the routes if the embed shows any; `ready` gets the layer once it is drawn. */
export function loadRoutes(cfg: ViewerConfig, host: RouteHost, ready: (layer: RouteLayer) => void, search = location.search): void {
  const sel = routeSelection(search, cfg.pins);
  // The admin preview has no routes file of its own.
  if (cfg.slug === "preview" || !routesWanted(sel, cfg.routes)) return;
  void import("./routes.ts")
    .then((m) => m.setupRoutes(cfg, host, sel!))
    .then((layer) => layer && ready(layer))
    .catch(() => {});
}
