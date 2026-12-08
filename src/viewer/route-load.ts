/**
 * Loads the embed's route layer (./routes.ts) only when the page shows routes the slot has: a map's own and its
 * layers' (on its embed), ?pins=<map id>, or ?routes=…. Embeds without routes never
 * fetch routes/<slot>.json or the route code, so their cold load is unchanged. Tiny on purpose: the globe and
 * flat viewers import it statically.
 */
import { routeSelection, routesWanted } from "../shared/params.ts";
import type { ViewerConfig } from "../shared/types.ts";
import type { RouteHost, RouteLayer } from "./routes.ts";
import type { PinsMessage, Unchecked } from "./contract.ts";

export type { RouteHost, RouteLayer };

/** Starts loading the routes if the embed shows any; `ready` gets the layer once it is drawn. */
export function loadRoutes(cfg: ViewerConfig, host: RouteHost, ready: (layer: RouteLayer | null) => void, search = location.search): void {
  // The admin preview has no routes file of its own: the admin page sends its routes with the pins.
  if (cfg.slug === "preview") return watchPreviewRoutes(cfg, host, ready);
  const sel = routeSelection(search, cfg.pins);
  if (!routesWanted(sel, cfg.routes)) return;
  void import("./routes.ts")
    .then((m) => m.setupRoutes(cfg, host, sel!))
    .then((layer) => layer && ready(layer))
    .catch(() => {});
}

/**
 * Admin preview: the routes the admin page sends along with the pins ({ type: "wge-pins", routes, show }), shown as the
 * map's embed would show them (`show` is what ?pins= would say). Each message replaces the layer.
 */
function watchPreviewRoutes(cfg: ViewerConfig, host: RouteHost, ready: (layer: RouteLayer | null) => void): void {
  let layer: RouteLayer | null = null;
  let seq = 0;
  window.addEventListener("message", (e: MessageEvent<Unchecked<PinsMessage> | null>) => {
    if (e.origin !== location.origin || e.source !== window.parent || e.data?.type !== "wge-pins") return;
    const n = ++seq;
    const sel = routeSelection(`?pins=${encodeURIComponent(typeof e.data.show === "string" ? e.data.show : "")}`);
    const data = e.data.routes;
    const want = !!sel && !!data && Array.isArray((data as { routes?: unknown }).routes) && (data as { routes: unknown[] }).routes.length > 0;
    if (!want) {
      layer?.destroy();
      layer = null;
      ready(null);
      return;
    }
    void import("./routes.ts")
      .then((m) => {
        if (n !== seq) return;
        layer?.destroy();
        layer = m.previewRoutes(cfg, host, sel!, data);
        ready(layer);
      })
      .catch(() => {});
  });
}
