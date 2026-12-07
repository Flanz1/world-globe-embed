/**
 * The ruler button without the ruler: shows the button when the slot has a world radius (the admin preview sets it
 * live) and loads ruler.ts only when it can be used. Slots without a radius never fetch the ruler; with one, it loads
 * in the background once the viewer starts, so a press opens it at once. A press before it has arrived switches the
 * tool on straight away (the map stops taking clicks for the region card) and opens the panel when it lands.
 */
import { cleanTravel, validRadius } from "../shared/measure.ts";
import type { TravelSpeed } from "../shared/types.ts";
import type { Ruler, RulerHost } from "./ruler.ts";

export interface LazyRuler {
  redraw(): void;
  /** Starts fetching the ruler if the button is showing (call once the viewer is up). */
  warm(): void;
}

export function lazyRuler(cfg: { radius: number; controls: boolean; travel?: TravelSpeed[] }, host: RulerHost, load: () => Promise<typeof import("./ruler.ts")> = () => import("./ruler.ts")): LazyRuler {
  const btn = document.getElementById("btn-ruler") as HTMLButtonElement | null;
  // What the real ruler starts from: the admin preview may change both before it has loaded.
  const now = { radius: validRadius(cfg.radius) ? cfg.radius : 0, controls: cfg.controls, travel: cleanTravel(cfg.travel) };
  let real: Ruler | null = null;
  let loading: Promise<void> | null = null;
  let openWhenLoaded = false;
  const apply = () => {
    if (btn) btn.hidden = !now.controls || !now.radius;
  };
  const setPending = (on: boolean) => {
    openWhenLoaded = on;
    btn?.setAttribute("aria-pressed", String(on));
    host.canvas.dataset.ruler = on ? "on" : "off";
    host.stage.dataset.ruler = on ? "on" : "off";
  };
  const onClick = () => {
    if (real) return;
    setPending(!openWhenLoaded);
    get();
  };
  const onMessage = (e: MessageEvent) => {
    if (real || e.origin !== location.origin || e.source !== window.parent || e.data?.type !== "wge-preview" || !("radius" in e.data)) return;
    now.radius = validRadius(e.data.radius) ? e.data.radius : 0;
    if ("travel" in e.data) now.travel = cleanTravel(e.data.travel);
    if (!now.radius && openWhenLoaded) setPending(false);
    apply();
  };
  function get(): void {
    loading ??= load()
      .then((m) => {
        btn?.removeEventListener("click", onClick);
        window.removeEventListener("message", onMessage);
        real = m.setupRuler(now, host, openWhenLoaded);
      })
      .catch(() => {
        // Try again on the next press.
        loading = null;
        if (openWhenLoaded) setPending(false);
      });
  }
  btn?.addEventListener("click", onClick);
  window.addEventListener("message", onMessage);
  apply();
  return {
    redraw: () => real?.redraw(),
    warm() {
      if (btn && !btn.hidden) get();
    },
  };
}
