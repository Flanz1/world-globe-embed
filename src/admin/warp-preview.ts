/**
 * The Warp dialog's two map panes (src/admin/warp.ts): the old base map with the shapes as drawn, the new base map
 * with the ticked shapes warped by the current fit and the old outlines as an onion-skin overlay, and the numbered
 * point markers over both (drag or arrow keys move one, Delete removes its pair).
 *
 * A factory in the editor's pin-tool.ts style: constants and getters over the dialog's state go in, writes go back
 * through callbacks. The overlay strength, the warped preview shapes and the image loads stay private here.
 */
import { h } from "./dom.ts";
import { loadMapImage } from "./images.ts";
import type { MapMeta } from "../shared/types.ts";
import { unwrapLine } from "../shared/routes.ts";
import { traceGeometry } from "../shared/raster.ts";
import { mapGeometry, type Position, type RegionGeometry } from "../shared/geo.ts";
import { warpPoint, type WarpFit } from "../shared/warp.ts";
import { Pane } from "./warp-pane.ts";
import type { Item, Spot } from "./warp.ts";

const PAIR_COLOURS = ["#e8b04a", "#5ec8e0", "#e07a9a", "#8fd07a", "#b49af0", "#f08a5d", "#6fd6b8", "#d6d06f"];
/** Sets style properties through the CSSOM (the admin page's CSP refuses inline style attributes). */
export function styled<T extends HTMLElement>(el: T, css: Record<string, string>): T {
  for (const [k, v] of Object.entries(css)) el.style.setProperty(k, v);
  return el;
}
/** The colour of point pair `i` (its number in the list and its markers). */
export const colourOf = (i: number) => PAIR_COLOURS[i % PAIR_COLOURS.length];

export interface WarpPreviewOptions {
  /** The slot's base map (the new one) and its metadata. */
  toMap: string;
  toMeta: MapMeta | undefined;
  mapOf: (id: string) => MapMeta | undefined;
  /** The base map the shapes were drawn on (the From select). */
  fromMap: () => string;
  /** A picture to show in the old pane instead of the From base map's own (the review of a re-upload: its previous image). */
  fromImage?: { url: string; label: string };
  /** Where the old pane draws the shapes: their positions mapped back (the review: the content is on the new image already). */
  oldFrame?: (p: Position) => Position;
  /** What the list shows, ticked or not. */
  items: () => Item[];
  /** The current fit, or null while there isn't one. */
  fit: () => WarpFit | null;
  spots: () => Spot[];
  /** The selected pair (-1: none). */
  selected: () => number;
  /** Saving: markers can't be moved. */
  busy: () => boolean;
  /** The narrow screen's Preview view: the new pane shows no markers and takes no clicks. */
  previewOnly: () => boolean;
  /** A click on a pane: fills a side of a pair. */
  place: (side: "from" | "to", p: Position) => void;
  /** A click on a marker: selects its pair (or unselects it). */
  select: (i: number) => void;
  /** Delete on a marker: removes its pair. */
  remove: (i: number) => void;
  /** Moves one side of pair `i` (while a marker is dragged or nudged). */
  setSpot: (i: number, side: "from" | "to", p: Position) => void;
  setSelected: (i: number) => void;
  /** After a marker was dropped or nudged: refit, save the draft and redraw. */
  changed: () => void;
}

export interface WarpPreview {
  oldCol: HTMLElement;
  newCol: HTMLElement;
  /** Redraws both panes (old first). */
  draw: () => void;
  /** Rebuilds the markers over both panes. */
  renderMarks: () => void;
  /** Warps the preview shapes again with the current fit (on the next tick), then redraws the new pane. */
  rewarp: () => void;
  /** Forgets the warped preview shapes (after Apply moved them). */
  resetWarped: () => void;
  /** Loads the From base map's image into the old pane (or says why there is none). */
  loadOld: () => Promise<void>;
  /** Loads the slot's base map image into the new pane. */
  loadNew: () => void;
  /** The pictures now in the panes (null while loading or when there is none), for Auto-match. */
  images: () => { old: HTMLImageElement | null; neu: HTMLImageElement | null };
  destroy: () => void;
}

export function createWarpPreview(o: WarpPreviewOptions): WarpPreview {
  const { toMap, toMeta, mapOf } = o;
  let warped = new Map<string, { geometry?: RegionGeometry; at?: Position; lines?: Position[][] }>();
  let overlay = 0.5;

  // The shapes in the old pane's frame (when it has one), made once per item.
  const framed = new WeakMap<Item, { geometry?: RegionGeometry; at?: Position; lines?: Position[][] }>();
  const inOldFrame = (it: Item) => {
    let r = framed.get(it);
    if (!r) {
      const f = o.oldFrame!;
      r = { geometry: it.geometry && mapGeometry(it.geometry, f), at: it.at && f(it.at), lines: it.lines?.map((l) => l.map(f)) };
      framed.set(it, r);
    }
    return r;
  };
  const paintShapes = (ctx: CanvasRenderingContext2D, x: (lon: number) => number, y: (lat: number) => number, scale: number, which: "old" | "new" | "overlay") => {
    const offsets = [-360, 0, 360];
    for (const it of o.items()) {
      if (!it.on && which !== "old") continue;
      const w = which === "new" ? warped.get(it.path) : undefined;
      const back = which === "old" && o.oldFrame ? inOldFrame(it) : it;
      const geom = which === "new" ? w?.geometry : back.geometry;
      const at = which === "new" ? w?.at : back.at;
      const lines = which === "new" ? w?.lines : back.lines;
      if (it.kind === "region" && geom) {
        ctx.beginPath();
        traceGeometry(ctx, geom, x, y, offsets);
        if (which === "new") {
          ctx.globalAlpha = 0.3;
          ctx.fillStyle = it.color;
          ctx.fill("evenodd");
          ctx.globalAlpha = 1;
        }
        ctx.lineWidth = which === "overlay" ? 1 : 1.5;
        ctx.setLineDash(which === "overlay" ? [4, 3] : []);
        ctx.strokeStyle = which === "overlay" ? "#fff" : it.color;
        ctx.globalAlpha = which === "old" ? (it.on ? 0.9 : 0.35) : 1;
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      } else if (it.kind === "route" && lines) {
        ctx.lineWidth = which === "overlay" ? 1 : 2;
        ctx.setLineDash(which === "overlay" ? [4, 3] : []);
        ctx.strokeStyle = which === "overlay" ? "#fff" : it.color;
        ctx.globalAlpha = which === "old" ? (it.on ? 0.9 : 0.35) : 1;
        for (const off of offsets)
          for (const l of lines) {
            ctx.beginPath();
            // Unwrapped, so a leg over ±180° takes the short way instead of streaking across the map.
            unwrapLine(l).forEach(([lon, lat], i) => (i ? ctx.lineTo(x(lon + off), y(lat)) : ctx.moveTo(x(lon + off), y(lat))));
            ctx.stroke();
          }
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      } else if (it.kind === "pin" && at) {
        for (const off of offsets) {
          ctx.beginPath();
          ctx.arc(x(at[0] + off), y(at[1]), Math.max(3, Math.min(6, scale * 0.6)), 0, Math.PI * 2);
          ctx.fillStyle = which === "overlay" ? "rgba(255,255,255,0.7)" : it.color;
          ctx.fill();
          ctx.strokeStyle = "rgba(0,0,0,0.8)";
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
    }
  };
  const oldPane = new Pane({
    label: "Old base map",
    paint: (ctx, x, y, s) => paintShapes(ctx, x, y, s, "old"),
    place: (p) => o.place("from", p),
  });
  const newPane = new Pane({
    label: "New base map",
    paint: (ctx, x, y, s) => {
      if (o.fit()) paintShapes(ctx, x, y, s, "new");
      if (overlay > 0) {
        ctx.save();
        ctx.globalAlpha = overlay;
        paintShapes(ctx, x, y, s, "overlay");
        ctx.restore();
      }
    },
    place: (p) => {
      if (!o.previewOnly()) o.place("to", p);
    },
  });
  const overlayIn = h("input", { type: "range", min: "0", max: "100", step: "5", value: String(overlay * 100), name: "overlay", id: "wp-overlay" });
  const overlayVal = h("output", { className: "small", textContent: `${Math.round(overlay * 100)}%` });
  overlayIn.addEventListener("input", () => {
    overlay = Number(overlayIn.value) / 100;
    overlayVal.textContent = `${overlayIn.value}%`;
    newPane.draw();
  });
  const fitBtn = (p: Pane) => h("button", { type: "button", className: "ghost tiny", textContent: "Whole base map", onclick: () => p.fit() });
  const matchBtn = h("button", { type: "button", className: "ghost tiny", textContent: "Match old view", title: "Show the same part of the world as the old base map pane", onclick: () => newPane.follow(oldPane) });
  const oldHead = h("div", { className: "wp-pane-head" }, h("h3", { textContent: "Old base map" }), h("span", { className: "small muted wp-old-name" }), fitBtn(oldPane));
  const newHead = h(
    "div",
    { className: "wp-pane-head" },
    h("h3", { textContent: "New base map" }),
    h("label", { className: "wp-overlay" }, h("span", { className: "small", textContent: "Old borders" }), overlayIn, overlayVal),
    matchBtn,
    fitBtn(newPane),
  );
  const oldCol = h("section", { className: "wp-col wp-col-old", ariaLabel: "Old base map" }, oldHead, oldPane.el);
  const newCol = h("section", { className: "wp-col wp-col-new", ariaLabel: "New base map" }, newHead, newPane.el);

  /** Markers as focusable buttons over the canvases. */
  function renderMarks(): void {
    for (const [pane, side] of [[oldPane, "from"], [newPane, "to"]] as const) {
      const show = !(pane === newPane && o.previewOnly());
      pane.marks.replaceChildren(
        ...(!show
          ? []
          : o.spots().flatMap((s, i) => {
              const p = s[side];
              if (!p) return [];
              const [x, y] = pane.toScreen(p);
              const b = styled(
                h("button", {
                  type: "button",
                  className: `wp-mark${i === o.selected() ? " selected" : ""}`,
                  textContent: String(i + 1),
                  ariaLabel: `Point ${i + 1} on the ${side === "from" ? "old" : "new"} base map: arrow keys nudge it (Shift for 10 px), Delete removes the pair`,
                  dataset: { index: String(i), side },
                }),
                { left: `${x}px`, top: `${y}px`, "--wp-c": colourOf(i) },
              );
              b.setAttribute("aria-pressed", String(i === o.selected()));
              wireMark(b, pane, i, side);
              return [b];
            })),
      );
    }
  }

  function wireMark(b: HTMLButtonElement, pane: Pane, i: number, side: "from" | "to"): void {
    let drag: { x: number; y: number; moved: number } | null = null;
    b.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      if (o.busy()) return;
      b.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, moved: 0 };
    });
    b.addEventListener("pointermove", (e) => {
      if (!drag) return;
      drag.moved += Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y);
      drag.x = e.clientX;
      drag.y = e.clientY;
      if (drag.moved < 3) return;
      const r = pane.el.getBoundingClientRect();
      o.setSpot(i, side, pane.toMap(e.clientX - r.left, e.clientY - r.top));
      b.style.left = `${e.clientX - r.left}px`;
      b.style.top = `${e.clientY - r.top}px`;
      pane.draw();
    });
    // A cancelled drag (the browser took the touch over) ends like a drop, where the point already is; it never selects.
    const end = (cancelled: boolean) => () => {
      const was = drag;
      drag = null;
      if (!was) return;
      if (was.moved < 3) {
        if (!cancelled) o.select(i);
      } else {
        o.setSelected(i);
        o.changed();
      }
    };
    b.addEventListener("pointerup", end(false));
    b.addEventListener("pointercancel", end(true));
    b.addEventListener("keydown", (e) => {
      if (o.busy()) return;
      const step = e.shiftKey ? 10 : 1;
      const d = e.key === "ArrowLeft" ? [-step, 0] : e.key === "ArrowRight" ? [step, 0] : e.key === "ArrowUp" ? [0, -step] : e.key === "ArrowDown" ? [0, step] : null;
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        o.remove(i);
        return;
      }
      if (!d) return;
      e.preventDefault();
      const [x, y] = pane.toScreen(o.spots()[i][side]!);
      o.setSpot(i, side, pane.toMap(x + d[0], y + d[1]));
      o.setSelected(i);
      o.changed();
      pane.marks.querySelector<HTMLButtonElement>(`.wp-mark[data-index="${i}"]`)?.focus();
    });
  }

  // Keep markers glued to the map while panning and zooming.
  for (const p of [oldPane, newPane]) {
    const draw = p.draw.bind(p);
    p.draw = () => {
      draw();
      requestAnimationFrame(() => renderMarksOf(p));
    };
  }
  function renderMarksOf(pane: Pane): void {
    for (const b of pane.marks.querySelectorAll<HTMLButtonElement>(".wp-mark")) {
      const s = o.spots()[Number(b.dataset.index)];
      const p = s?.[b.dataset.side as "from" | "to"];
      if (!p) continue;
      const [x, y] = pane.toScreen(p);
      b.style.left = `${x}px`;
      b.style.top = `${y}px`;
    }
  }

  let refitTimer = 0;
  function rewarp(): void {
    clearTimeout(refitTimer);
    // Warp the preview shapes (vertices only, no extra points: that's done on Apply).
    refitTimer = window.setTimeout(() => {
      const fit = o.fit();
      warped = new Map();
      if (fit)
        for (const it of o.items())
          if (it.on)
            warped.set(
              it.path,
              it.kind === "region" ? { geometry: mapGeometry(it.geometry!, (q) => warpPoint(fit, q)) } : it.kind === "route" ? { lines: it.lines!.map((l) => l.map((q) => warpPoint(fit, q))) } : { at: warpPoint(fit, it.at!) },
            );
      newPane.draw();
    }, 0);
  }

  let oldLoadSeq = 0;
  async function loadOld(): Promise<void> {
    const seq = ++oldLoadSeq;
    const curFrom = o.fromMap();
    const meta = mapOf(curFrom);
    const name = oldHead.querySelector(".wp-old-name")!;
    name.textContent = meta ? `${meta.name} (${meta.id})` : curFrom;
    oldPane.empty.hidden = true;
    let img: HTMLImageElement | null = null;
    if (o.fromImage) {
      name.textContent = o.fromImage.label;
      img = await new Promise<HTMLImageElement | null>((ok) => {
        const i = new Image();
        i.onload = () => ok(i);
        i.onerror = () => ok(null);
        i.src = o.fromImage!.url;
      });
      if (seq !== oldLoadSeq) return;
      if (!img) {
        oldPane.empty.hidden = false;
        oldPane.empty.textContent = "The previous image isn't available (a newer upload deleted its copy): match the outlines instead.";
      }
      oldPane.setImage(img, img ? img.naturalWidth / img.naturalHeight : (toMeta?.aspect ?? 2));
      return;
    }
    if (meta && curFrom !== toMap) img = await loadMapImage(meta, 4096).catch(() => null);
    if (seq !== oldLoadSeq) return;
    if (curFrom === toMap || !img) {
      // The old picture is gone (replaced under the same id) or never was: match the old outlines instead.
      oldPane.empty.hidden = false;
      oldPane.empty.textContent =
        curFrom === toMap ? "These maps were drawn on this base map's earlier image, which was replaced: match their outlines to the new picture." : "The old base map's image isn't available: match the outlines instead.";
    }
    oldPane.setImage(img, meta?.aspect ?? toMeta?.aspect ?? 2);
  }

  return {
    oldCol,
    newCol,
    draw: () => {
      oldPane.draw();
      newPane.draw();
    },
    renderMarks,
    rewarp,
    resetWarped: () => void (warped = new Map()),
    loadOld,
    loadNew: () => {
      if (toMeta) void loadMapImage(toMeta, 4096).then((img) => newPane.setImage(img, toMeta.aspect), () => newPane.setImage(null, toMeta.aspect));
    },
    images: () => ({ old: oldPane.img, neu: newPane.img }),
    destroy: () => {
      oldPane.destroy();
      newPane.destroy();
      clearTimeout(refitTimer);
    },
  };
}
