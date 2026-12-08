/**
 * Controls that float on the editor's map:
 * - the view switches at the top right (Snap, Coast, Grid, Other maps), which fold into one View button on phones;
 * - the zoom controls at the bottom right (−, the zoom in percent, +, Fit), with Undo and Redo beside them on phones.
 * The hint bar (hint.ts) sits at the bottom centre and the globe minimap (sheet.ts) at the bottom left.
 */
import { h } from "../dom.ts";
import { icon, iconify } from "./icons.ts";

/** Keeps a press, a drag or a wheel on a control from reaching the map under it. */
export function shield(el: HTMLElement): HTMLElement {
  for (const t of ["pointerdown", "mousedown", "wheel", "dblclick"] as const) el.addEventListener(t, (e) => e.stopPropagation());
  return el;
}

/**
 * The view switches. On phones only the View button shows; it opens the four switches below it (Escape or a press
 * elsewhere closes them).
 */
export function viewSwitches(buttons: HTMLButtonElement[]): { el: HTMLElement; close: () => boolean; dispose: () => void } {
  const list = h("div", { className: "ed-view-list", id: "ed-view-list" }, ...buttons);
  const fold = iconify(h("button", { type: "button", className: "ed-hb ed-view-fold", textContent: "View", title: "Snap, Coast, Grid and Other maps", ariaExpanded: "false", dataset: { act: "view-fold" } }), "view", false);
  fold.setAttribute("aria-controls", list.id);
  const el = shield(h("div", { className: "ed-view-tools", role: "toolbar", ariaLabel: "View" }, fold, list));
  const set = (open: boolean): void => {
    el.dataset.open = String(open);
    fold.setAttribute("aria-expanded", String(open));
  };
  fold.addEventListener("click", () => set(el.dataset.open !== "true"));
  const outside = (e: PointerEvent): void => {
    if (el.dataset.open === "true" && !el.contains(e.target as Node) && !(e.target as HTMLElement).closest?.(".ed-ov-panel")) set(false);
  };
  document.addEventListener("pointerdown", outside, true);
  set(false);
  // The top-left column (mode chips, Layer order, the Health spot bar) stops short of the switches instead of running under them.
  const ro = new ResizeObserver(() => el.parentElement?.style.setProperty("--ed-view-w", `${Math.ceil(el.offsetWidth)}px`));
  ro.observe(el);
  return {
    el,
    /** Closes the folded list; true if it was open (so Escape did something). */
    close: () => {
      if (el.dataset.open !== "true" || getComputedStyle(fold).display === "none") return false;
      set(false);
      fold.focus();
      return true;
    },
    dispose: () => {
      document.removeEventListener("pointerdown", outside, true);
      ro.disconnect();
    },
  };
}

export interface ZoomControls {
  el: HTMLElement;
  /** The zoom as a percentage of the whole base map fitting the view. */
  setPercent: (pct: number) => void;
}

export function zoomControls(o: { zoomIn: () => void; zoomOut: () => void; fit: () => void }): ZoomControls {
  const btn = (name: "minus" | "plus", label: string, act: string, fn: () => void) => {
    const b = h("button", { type: "button", className: "ed-hb plain icon-only", title: label, ariaLabel: label, dataset: { act }, onclick: fn });
    b.append(icon(name));
    return b;
  };
  // Not a live region (an <output> is one by default): every zoom step would be read out.
  const pct = h("output", { className: "ed-zoom-pct", ariaLabel: "Zoom", ariaLive: "off" });
  const el = shield(
    h(
      "div",
      { className: "ed-zoom", role: "group", ariaLabel: "Zoom" },
      btn("minus", "Zoom out (−)", "zoom-out", o.zoomOut),
      pct,
      btn("plus", "Zoom in (+)", "zoom-in", o.zoomIn),
      h("button", { type: "button", className: "ed-hb plain ed-fit", textContent: "Fit", title: "Fit the map's parts in view (0)", dataset: { act: "zoom-fit" }, onclick: o.fit }),
    ),
  );
  let shown = -1;
  return {
    el,
    setPercent: (p) => {
      const n = Math.round(p);
      if (n === shown) return;
      shown = n;
      pct.textContent = `${n}%`;
    },
  };
}
