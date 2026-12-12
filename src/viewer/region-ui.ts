/**
 * Region embed UI shared by the globe and flat viewers: the view lock, the region label and the
 * "Region not found" note. Region strings are only ever set with textContent.
 * The labels, the legend and the layer switches are in region-labels.ts, region-legend.ts and region-layers.ts;
 * they are re-exported here, so importers keep importing region-ui.ts.
 */
export { labelOnScreen, makeLabel, makeLabels, stageMetrics, type LabelFit, type StageMetrics } from "./region-labels.ts";
export { LEGEND_CSS, makeLegend, mergeRows, type LegendSection } from "./region-legend.ts";
export { aliveAt, aliveKey, emptyRegion, mainLegendRows, makeVisibility, setupLayers } from "./region-layers.ts";

export interface Lock {
  readonly locked: boolean;
  set(locked: boolean): void;
  /** The region failed to load: drop the lock and hide its button. */
  remove(): void;
}

/** Most time a re-lock may take to ease back to the selected position. */
export { RELOCK_MS } from "./common.ts";

/**
 * The padlock button. While locked, the viewer ignores drag, wheel and pinch, and the canvas lets
 * gestures through (touch-action: auto, no preventDefault), so the article around the embed scrolls.
 */
export function setupLock(canvas: HTMLCanvasElement, initial: boolean, onChange: (locked: boolean) => void): Lock {
  const btn = document.getElementById("btn-lock") as HTMLButtonElement | null;
  let locked = initial;
  const apply = () => {
    canvas.style.touchAction = locked ? "auto" : "none";
    canvas.style.cursor = locked ? "default" : "";
    canvas.dataset.locked = String(locked);
    if (btn) {
      btn.setAttribute("aria-pressed", String(locked));
    }
  };
  btn?.addEventListener("click", () => {
    locked = !locked;
    apply();
    onChange(locked);
  });
  apply();
  return {
    get locked() {
      return locked;
    },
    set(v: boolean) {
      locked = v;
      apply();
    },
    remove() {
      locked = false;
      apply();
      if (btn) btn.hidden = true;
      const ui = document.getElementById("ui");
      if (ui && [...ui.querySelectorAll("button")].every((b) => b.hidden)) ui.hidden = true;
    },
  };
}

export function regionNote(text: string): void {
  if (document.querySelector(".rnote")) return;
  const p = document.createElement("p");
  p.className = "rnote";
  p.textContent = text;
  document.body.append(p);
}
