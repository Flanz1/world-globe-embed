/**
 * Preview of a base map (a Base maps card's *Preview*): the real viewer (preview/?map=<id>) in a same-origin iframe, as a
 * globe or a flat map, with the padding that keeps the picture in proportion. It only looks; slot settings, which change
 * what embeds show, live on their own page (slot-settings.ts).
 */
import type { MapMeta, ViewMode } from "../shared/types.ts";
import { DEFAULT_VIEW } from "../shared/types.ts";
import { h } from "./dom.ts";
import { modal } from "./region-dialogs.ts";
import { fitPadding } from "./slot-settings.ts";

const SITE = new URL("../", location.href);

export function openPreview(map: MapMeta): void {
  const m = modal(`Preview: ${map.name}`, "bm-preview");
  const frame = h("iframe", { title: `Preview of ${map.name}`, className: "bm-frame" });
  let view: ViewMode = "globe";
  const grid = h("input", { type: "checkbox", className: "md-switch", role: "switch", name: "bm-grid" });
  const btns = (["globe", "flat"] as const).map((v) => h("button", { type: "button", textContent: v === "globe" ? "Globe" : "Flat map", dataset: { view: v }, onclick: () => ((view = v), show(), load()) }));
  const show = (): void => {
    for (const b of btns) {
      const on = b.dataset.view === view;
      b.className = on ? "" : "ghost";
      b.setAttribute("aria-pressed", String(on));
    }
  };
  const load = (): void => {
    const pad = String(fitPadding(map.aspect));
    const q = new URLSearchParams({ map: map.id, view, north: pad, south: pad, pole: DEFAULT_VIEW.pole, shift: "0", radius: "0", grid: grid.checked ? "1" : "0", rotate: "0" });
    frame.src = new URL(`preview/?${q}`, SITE).href;
  };
  grid.addEventListener("change", load);
  show();
  m.body.append(
    frame,
    h(
      "div",
      { className: "bm-controls" },
      h("div", { className: "seg", role: "group", ariaLabel: "View" }, ...btns),
      h("label", { className: "sw-row" }, h("span", { className: "sw-text" }, h("span", { textContent: "Show grid" })), h("span", { className: "sw-ctl word" }, grid, h("span", { className: "sw-state", ariaHidden: "true" }))),
    ),
    h("p", { className: "muted small", textContent: "A look at the base map by itself. Base maps show up here once they're deployed." }),
  );
  m.dlg.addEventListener("close", () => (frame.src = "about:blank"));
  load();
}
