/**
 * Region embed UI shared by the globe and flat viewers: the view lock, the region label and the
 * "Region not found" note. Region strings are only ever set with textContent.
 */
import type { Position } from "../shared/geo.ts";
import { mergeRegions, type LabelPoint, type LegendEntry, type RegionData } from "../shared/region.ts";
import { legendRowsFor } from "../shared/region-paint.ts";
import { COMPACT_QUERY } from "../shared/compact.ts";
import { dismissable, watchQuery } from "./compact.ts";
import { leftStack } from "./stack.ts";
import { activeAt, hasDates } from "../shared/timeline.ts";
import { currentYear } from "./timeline.ts";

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

/** How a label fits its part on screen: text direction (radians counter-clockwise from east), and the room along and across it, in px. */
export interface LabelFit {
  angle: number;
  len: number;
  wid: number;
}
/** Label text size bounds, px: scaled to the part's size between these. */
const LABEL_MIN = 12;
const LABEL_MIN_TILT = 12;
const LABEL_MAX = 26;
const LABEL_BASE = 12;
/** Farthest a label slides to clear the legend, buttons or a pin, px; past this it fades instead. */
const MAX_SLIDE = 110;
const TILT_MAX = (70 * Math.PI) / 180;

type Box = { x0: number; y0: number; x1: number; y1: number };

/**
 * What placing labels reads from the page, read once per frame (not once per label): the stage's size, and where the
 * corner buttons start (stage px, less a 4 px margin), or null when they are hidden.
 */
export interface StageMetrics {
  W: number;
  H: number;
  ui: { x: number; y: number } | null;
}

export function stageMetrics(stage: HTMLElement): StageMetrics {
  const ui = document.getElementById("ui");
  let at: StageMetrics["ui"] = null;
  if (ui && !ui.hidden) {
    const r = ui.getBoundingClientRect();
    const s = stage.getBoundingClientRect();
    at = { x: r.left - s.left - 4, y: r.top - s.top - 4 };
  }
  return { W: stage.clientWidth, H: stage.clientHeight, ui: at };
}

/**
 * An HTML label (textContent only) that is kept clear of the control buttons. Placing it only works out where it
 * goes; `flush` writes that to the page (and only what changed), so a frame can place every label, read the page's
 * layout once, and then write: no layout forced per label.
 */
export function makeLabel(stage: HTMLElement): { setText(t: string): void; place(x: number, y: number, visible: boolean, fit?: LabelFit, m?: StageMetrics): void; el: HTMLDivElement; box: Box | null; rank: number; shove(dx: number, dy: number): void; shrink(): boolean; fade(out: boolean): void; flush(): void } {
  const el = document.createElement("div");
  el.className = "rlabel";
  el.hidden = true;
  el.setAttribute("aria-hidden", "true");
  stage.append(el);
  let text = "";
  let natural: { w: number; h: number } | null = null;
  let size = 0;
  let last: { cx: number; cy: number; w: number; h: number; a: number; min: number; box: Box } | null = null;
  /** What the label should show, written by flush(); and what was last written, so unchanged styles aren't set again. */
  const want = { hidden: true, transform: "", opacity: "" };
  const wrote = { size: 0, transform: "", opacity: "" };
  // Box size at each font size, measured once (the text and its 60vw cap don't change between frames), so placing a label
  // every frame doesn't force a layout per label. Measuring a new size has to show the label at that size first.
  const dims = new Map<number, { w: number; h: number }>();
  let dimsVw = 0;
  const measure = (px: number): { w: number; h: number } => {
    if (dimsVw !== window.innerWidth) {
      dims.clear();
      dimsVw = window.innerWidth;
    }
    let d = dims.get(px);
    if (!d) {
      if (el.hidden) el.hidden = false;
      if (wrote.size !== px) {
        el.style.fontSize = `${px}px`;
        wrote.size = px;
      }
      d = { w: el.offsetWidth, h: el.offsetHeight };
      // Not laid out yet (a hidden stage): measure again next time.
      if (d.w) dims.set(px, d);
    }
    return d;
  };
  const transformOf = (cx: number, cy: number, w: number, h: number, a: number) => `translate(${Math.round(cx - w / 2)}px,${Math.round(cy - h / 2)}px) rotate(${(-a).toFixed(4)}rad)`;
  const self = {
    el,
    box: null as Box | null,
    rank: 0,
    /** Moves the placed label by (dx, dy) px from where place() put it. */
    shove(dx: number, dy: number) {
      if (!self.box || !last) return;
      want.transform = transformOf(last.cx + dx, last.cy + dy, last.w, last.h, last.a);
      self.box = { x0: last.box.x0 + dx, y0: last.box.y0 + dy, x1: last.box.x1 + dx, y1: last.box.y1 + dy };
    },
    /** One even-pixel step smaller (down to the minimum), about the same centre. False when already at the minimum. */
    shrink() {
      if (!self.box || !last || size - 2 < last.min) return false;
      size -= 2;
      const { w, h } = measure(size);
      const a = last.a;
      const hw = (Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a))) / 2;
      const hh = (Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a))) / 2;
      const cx = (self.box.x0 + self.box.x1) / 2;
      const cy = (self.box.y0 + self.box.y1) / 2;
      want.transform = transformOf(cx, cy, w, h, a);
      self.box = { x0: cx - hw, y0: cy - hh, x1: cx + hw, y1: cy + hh };
      last = { cx, cy, w, h, a, min: last.min, box: self.box };
      return true;
    },
    /** Faded out (nowhere clear to go) or shown. */
    fade(out: boolean) {
      want.opacity = out ? "0" : "";
    },
    setText(t: string) {
      text = t;
      el.textContent = t;
      natural = null;
      size = 0;
      wrote.size = -1; // textContent doesn't reset the font size, but measure() must set it again for the new text
      dims.clear();
    },
    place(x: number, y: number, visible: boolean, fit?: LabelFit, m?: StageMetrics) {
      want.hidden = !visible || !text;
      self.box = null;
      if (want.hidden) return;
      // Size: the largest text that fits the part (with a margin), kept between the bounds. Measured once at the base size.
      let px = LABEL_BASE;
      if (fit && fit.len > 0 && fit.wid > 0) {
        if (!natural) {
          size = LABEL_BASE;
          natural = measure(LABEL_BASE);
        }
        const k = Math.min((fit.len * 0.85) / Math.max(1, natural.w), (fit.wid * 0.7) / Math.max(1, natural.h));
        const tilt = Math.abs(fit.angle) > 0.01;
        // Even-pixel steps: the same view always gives the same size (no history), and a one-pixel wobble while zooming doesn't change it.
        const min = tilt ? LABEL_MIN_TILT : LABEL_MIN;
        px = Math.min(LABEL_MAX, Math.max(min, Math.round((LABEL_BASE * k) / 2) * 2));
        self.rank = fit.len * fit.wid;
      }
      size = px;
      const { w, h } = measure(px);
      const { W, H, ui } = m ?? stageMetrics(stage);
      const a = fit?.angle ?? 0;
      // Half the label's box once turned: what has to stay inside the stage.
      const hw = (Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a))) / 2;
      const hh = (Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a))) / 2;
      const cx = Math.min(Math.max(4 + hw, x), Math.max(4 + hw, W - hw - 4));
      let cy = Math.min(Math.max(4 + hh, y), Math.max(4 + hh, H - hh - 4));
      // Overlapping the button cluster: move just above it.
      if (ui && cx + hw > ui.x && cy + hh > ui.y) cy = ui.y - hh;
      want.transform = transformOf(cx, cy, w, h, a);
      self.box = { x0: cx - hw, y0: cy - hh, x1: cx + hw, y1: cy + hh };
      last = { cx, cy, w, h, a, min: fit && fit.len > 0 && fit.wid > 0 && Math.abs(a) > 0.01 ? LABEL_MIN_TILT : LABEL_MIN, box: self.box };
      want.opacity = "";
    },
    /** Writes where the label goes (and its size and fade) to the page: only what changed since the last flush. */
    flush() {
      if (el.hidden !== want.hidden) el.hidden = want.hidden;
      if (want.hidden) return;
      if (wrote.size !== size) {
        el.style.fontSize = `${size}px`;
        wrote.size = size;
      }
      if (wrote.transform !== want.transform) {
        el.style.transform = want.transform;
        wrote.transform = want.transform;
      }
      if (wrote.opacity !== want.opacity) {
        el.style.opacity = want.opacity;
        wrote.opacity = want.opacity;
      }
    },
  };
  return self;
}


/** One section of the legend's layer switches: the regions it switches (ids), its name and the colours it lists. */
export interface LegendSection {
  ids: string[];
  name: string;
  rows: readonly LegendEntry[];
}

/** Rows of a section: its colours, a name once however many of its regions use it. */
export function mergeRows(rows: readonly LegendEntry[]): LegendEntry[] {
  const seen = new Set<string>();
  return rows.filter((e) => !seen.has(e.label.trim().toLowerCase()) && !!seen.add(e.label.trim().toLowerCase()));
}

/**
 * The legend's chip and panel (the legend's base look is in shared/page.ts). The rows sit in `.rkey-body`: in the flow of
 * the legend at normal sizes, the panel under the chip on a small embed (COMPACT_QUERY), where the header is the chip.
 */
export const LEGEND_CSS = `
.rkey{--ch:36px}.rkey-body{display:contents}.rkey-body[hidden]{display:none}@media (pointer:coarse){.rkey{--ch:44px}}
@media ${COMPACT_QUERY}{.rkey{flex:none;overflow:visible;max-height:none;background:none;-webkit-backdrop-filter:none;backdrop-filter:none;font-size:14px}.rkey-head{display:flex;align-items:center;gap:6px;width:auto;max-width:100%;min-height:var(--ch);padding:0 12px;border-radius:calc(var(--ch) / 2);background:var(--wge-panel);-webkit-backdrop-filter:var(--wge-blur);backdrop-filter:var(--wge-blur);font-size:14px}.rkey-t{min-width:0;overflow:hidden;text-overflow:ellipsis}.rkey-head::before{content:"▾";content:"▾" / "";order:2;flex:none;opacity:.7}.rkey-head[aria-expanded=false]::before{content:"▸";content:"▸" / ""}.rkey-head[aria-expanded]::after{content:"· " attr(data-n);order:1;flex:none;margin-left:0;opacity:1}.rkey-body{display:block;position:absolute;left:0;top:calc(100% + 6px);z-index:1;box-sizing:border-box;width:max-content;min-width:min(200px,calc(100vw - 80px));max-width:calc(100vw - 16px - max(60px,var(--wge-ins,0px)));max-height:calc(70vh - var(--ch) - 14px);max-height:calc(70dvh - var(--ch) - 14px);overflow:auto;overscroll-behavior:contain;padding-top:6px;border-radius:10px;background:var(--wge-panel);-webkit-backdrop-filter:var(--wge-blur);backdrop-filter:var(--wge-blur);box-shadow:0 0 0 1px var(--wge-line)}.rkey-body:focus-visible{outline:2px solid var(--wge-accent);outline-offset:-2px}}
`.replace(/\n/g, "");

let legendStyled = false;
function styleLegend(): void {
  if (legendStyled) return;
  legendStyled = true;
  const style = document.createElement("style");
  style.textContent = LEGEND_CSS;
  document.head.append(style);
}

/**
 * The region's legend: a colour swatch and a label per entry in the left-edge stack (.rstack), folded and
 * unfolded with its header button. Labels are set with textContent; colours are validated #rgb/#rrggbb before they get here.
 * On a small embed (compact.ts) the header is a chip (title and row count) and the rows open as a panel over the map,
 * which a press outside, Escape or the chip closes; focus moves into the panel and back.
 */
export function makeLegend(stage: HTMLElement): {
  set(entries: readonly LegendEntry[], title: string, contested?: boolean): void;
  /**
   * Layer sections (set again to rebuild): a switch per section to show or hide its regions, with its colour keys
   * underneath (folded away while it is off).
   */
  layers(sections: readonly LegendSection[], hidden: ReadonlySet<string>, onToggle: (ids: string[], show: boolean) => void): void;
  /** `cb` runs whenever the open panel's size changes (the viewers lay the map labels out again, clear of it). */
  onLayout(cb: () => void): void;
} {
  styleLegend();
  const box = document.createElement("div");
  box.className = "rkey";
  box.hidden = true;
  const head = document.createElement("button");
  head.type = "button";
  head.className = "rkey-head";
  head.id = "rkey-head";
  head.setAttribute("aria-expanded", "true");
  const titleEl = document.createElement("span");
  titleEl.className = "rkey-t";
  head.append(titleEl);
  // The rows (and layer switches): in the flow of the legend, or the panel under the chip on a small embed.
  const body = document.createElement("div");
  body.className = "rkey-body";
  body.setAttribute("role", "group");
  body.setAttribute("aria-labelledby", head.id);
  body.tabIndex = -1;
  const list = document.createElement("ul");
  body.id = "rkey-body";
  head.setAttribute("aria-controls", body.id);
  const layerBox = document.createElement("div");
  layerBox.className = "rlayers";
  layerBox.hidden = true;
  body.append(list, layerBox);
  box.append(head, body);
  leftStack(stage).append(box);
  let count = 0;
  const compact = watchQuery(COMPACT_QUERY, (c) => {
    // The embed was resized across the threshold: start over the way a fresh page would.
    open = !c;
    apply();
  });
  // Small embeds (the 360x240 Obsidian size, a phone) start folded so the legend doesn't cover the map.
  let open = !compact.matches;
  const apply = () => {
    head.setAttribute("aria-expanded", String(open));
    head.title = open ? "Hide legend" : "Show legend";
    body.hidden = !open;
    list.hidden = !open;
    layerBox.hidden = !open || !layerBox.childElementCount;
  };
  /** The chip's row count: colour rows, layer switches and their colour rows. */
  const refreshCount = () => {
    head.dataset.n = String(list.childElementCount + layerBox.querySelectorAll(".rgroup-head, .rgroup-keys li").length);
  };
  head.addEventListener("click", () => {
    open = !open;
    apply();
    // On a small embed the panel takes the focus; the chip itself is where it goes back to (it has it already).
    if (open && compact.matches) body.focus({ preventScroll: true });
  });
  dismissable(box, () => open && compact.matches, (why) => {
    const inside = box.contains(document.activeElement);
    open = false;
    apply();
    if (why === "escape" || inside) head.focus({ preventScroll: true });
  });
  const layoutWatchers: (() => void)[] = [];
  let seen: ResizeObserver | null = null;
  // Clicks and drags on the legend shouldn't reach the viewer under it.
  for (const t of ["pointerdown", "wheel"] as const) box.addEventListener(t, (e) => e.stopPropagation());
  apply();
  return {
    onLayout(cb) {
      layoutWatchers.push(cb);
      seen ??= new ResizeObserver(() => layoutWatchers.forEach((f) => f()));
      seen.observe(body);
    },
    layers(sections, hidden, onToggle) {
      const blocks = sections.map((sec) => {
        const block = document.createElement("div");
        block.className = "rgroup";
        const label = document.createElement("label");
        label.className = "rgroup-head";
        const t = document.createElement("span");
        t.textContent = sec.name;
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.setAttribute("role", "switch");
        cb.checked = !sec.ids.every((id) => hidden.has(id));
        label.append(t, cb);
        block.append(label);
        const keys = mergeRows(sec.rows).map((e) => {
          const li = document.createElement("li");
          const sw = document.createElement("i");
          sw.style.background = e.color;
          const k = document.createElement("span");
          k.textContent = e.label;
          li.append(sw, k);
          return li;
        });
        if (keys.length) {
          const ul = document.createElement("ul");
          ul.className = "rgroup-keys";
          ul.hidden = !cb.checked;
          ul.append(...keys);
          block.append(ul);
          cb.addEventListener("change", () => (ul.hidden = !cb.checked));
        }
        cb.addEventListener("change", () => onToggle(sec.ids, cb.checked));
        return block;
      });
      layerBox.replaceChildren(...blocks);
      apply();
      refreshCount();
      box.hidden = !count && !blocks.length;
    },
    set(entries, title, contested = false) {
      titleEl.textContent = title || "Legend";
      const rows = entries.map((e) => {
        const li = document.createElement("li");
        const sw = document.createElement("i");
        sw.style.background = e.color;
        const t = document.createElement("span");
        t.textContent = e.label;
        li.append(sw, t);
        return li;
      });
      if (contested) {
        // Hatching: where parts of different colours overlap.
        const li = document.createElement("li");
        li.className = "rkey-contested";
        const sw = document.createElement("i");
        sw.className = "dash";
        const t = document.createElement("span");
        t.textContent = "Contested";
        li.append(sw, t);
        rows.push(li);
      }
      list.replaceChildren(...rows);
      count = rows.length;
      refreshCount();
      box.hidden = !count && !layerBox.childElementCount;
    },
  };
}

/**
 * Where a label goes on screen and how it fits: `project` maps a map-image position to screen px. The text
 * direction and the room along and across it come from projecting one degree along each axis, so this serves
 * the flat map and the globe (where the axis bends with the view). Text that isn't tilted stays level.
 */
export function labelOnScreen<P extends { x: number; y: number }>(pt: LabelPoint, project: (p: Position) => P): P & { fit?: LabelFit } {
  // The label point itself is projected once: what `project` says about it (the globe's facing) comes back with it.
  const p0 = project(pt.at);
  if (!(pt.length > 0 && pt.width > 0)) return p0;
  const c = Math.cos(pt.angle);
  const s = Math.sin(pt.angle);
  const pu = project([pt.at[0] + c, pt.at[1] + s]);
  const pv = project([pt.at[0] - s, pt.at[1] + c]);
  let angle = 0;
  if (pt.tilted) {
    angle = Math.atan2(-(pu.y - p0.y), pu.x - p0.x);
    if (angle > Math.PI / 2) angle -= Math.PI;
    else if (angle <= -Math.PI / 2) angle += Math.PI;
    // Never steeper than 70° from level.
    angle = Math.max(-TILT_MAX, Math.min(TILT_MAX, angle));
  }
  return { ...p0, fit: { angle, len: pt.length * Math.hypot(pu.x - p0.x, pu.y - p0.y), wid: pt.width * Math.hypot(pv.x - p0.x, pv.y - p0.y) } };
}

/** Several labels (one per labelled part), each placed like makeLabel's. */
export function makeLabels(stage: HTMLElement): { set(texts: string[]): void; place(i: number, x: number, y: number, visible: boolean, fit?: LabelFit): void; settle(stage: HTMLElement): void } {
  const pool: ReturnType<typeof makeLabel>[] = [];
  /** The stage's size and the buttons' place, read at the first label placed in a frame and kept until settle(). */
  let metrics: StageMetrics | null = null;
  return {
    set(texts) {
      while (pool.length < texts.length) pool.push(makeLabel(stage));
      pool.forEach((l, i) => {
        l.setText(texts[i] ?? "");
        if (i >= texts.length) {
          l.place(0, 0, false);
          l.flush();
        }
      });
    },
    place(i, x, y, visible, fit) {
      const l = pool[i];
      if (!l) return;
      if (visible) metrics ??= stageMetrics(stage);
      l.place(x, y, visible, fit, metrics ?? undefined);
    },
    /**
     * After placing every label: a label under the legend, the corner buttons or a pin marker slides to the nearest
     * clear spot beside it, and fades only when there is none. Where two pills overlap, the one on the larger
     * part stays and the other slides or fades. Everything it reads from the page is read before any label is written.
     */
    settle(root) {
      const m = metrics;
      metrics = null;
      const shown = pool.filter((l) => l.box);
      // No label on screen: nothing to keep clear, so nothing to read from the page (just hide what was showing).
      if (!shown.length) {
        for (const l of pool) l.flush();
        return;
      }
      const s = root.getBoundingClientRect();
      const fixed: Box[] = [];
      const add = (e: Element | null | undefined) => {
        if (!e || (e as HTMLElement).hidden) return;
        const r = e.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) fixed.push({ x0: r.left - s.left - 2, y0: r.top - s.top - 2, x1: r.right - s.left + 2, y1: r.bottom - s.top + 2 });
      };
      // The left panel stack (legend, pin panels) panel by panel, and the corner buttons.
      root.querySelectorAll(":scope > .rstack > *").forEach(add);
      // The legend's open panel on a small embed hangs under its chip, outside the chip's own box.
      root.querySelectorAll(":scope > .rstack .rkey-body").forEach(add);
      add(root.querySelector("#ui") ?? document.querySelector("#ui"));
      add(root.querySelector(".wge-inset"));
      add(root.querySelector(".wtl"));
      root.querySelectorAll(".wpin").forEach(add);
      const W = m?.W ?? root.clientWidth;
      const H = m?.H ?? root.clientHeight;
      const hit = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
      const placed: Box[] = [];
      for (const l of shown.sort((a, b) => b.rank - a.rank)) {
        const clear = (b: Box) => b.x0 >= 0 && b.y0 >= 0 && b.x1 <= W && b.y1 <= H && ![...fixed, ...placed].some((k) => hit(b, k));
        // At its size, then one step smaller at a time down to the minimum: stay put, else slide clear of the panel/pins, else shrink; fade only when nothing fits.
        let b = l.box!;
        let ok = false;
        for (;;) {
          if (clear(b)) {
            ok = true;
            break;
          }
          // Only the legend, buttons and pins make a label slide; a clash with another label shrinks, then fades the smaller one.
          const obstacles = fixed.filter((k) => hit(b, k));
          if (obstacles.length) {
            const tries: [number, number][] = obstacles.flatMap((k): [number, number][] => [
              [k.x1 - b.x0, 0],
              [k.x0 - b.x1, 0],
              [0, k.y1 - b.y0],
              [0, k.y0 - b.y1],
            ]);
            // Also the sides of the obstacles' joint box, for a spot that clears several at once.
            const joint = {
              x0: Math.min(...obstacles.map((k) => k.x0)),
              y0: Math.min(...obstacles.map((k) => k.y0)),
              x1: Math.max(...obstacles.map((k) => k.x1)),
              y1: Math.max(...obstacles.map((k) => k.y1)),
            };
            tries.push([joint.x1 - b.x0, 0], [joint.x0 - b.x1, 0], [0, joint.y1 - b.y0], [0, joint.y0 - b.y1]);
            const moved = tries
              .map(([dx, dy]) => ({ dx, dy, m: { x0: b.x0 + dx, y0: b.y0 + dy, x1: b.x1 + dx, y1: b.y1 + dy } }))
              .filter((t) => Math.hypot(t.dx, t.dy) <= MAX_SLIDE && clear(t.m))
              .sort((p, q) => Math.hypot(p.dx, p.dy) - Math.hypot(q.dx, q.dy))[0];
            if (moved) {
              l.shove(moved.dx, moved.dy);
              b = moved.m;
              ok = true;
              break;
            }
          }
          if (!l.shrink()) break;
          b = l.box!;
        }
        l.fade(!ok);
        if (ok) placed.push(b);
      }
      // Then write: every label's place, size and fade in one go.
      for (const l of pool) l.flush();
    },
  };
}

/** A region with nothing in it: what an embed paints for a region in a year it doesn't exist. */
export const emptyRegion = (r: RegionData): RegionData => ({
  ...r,
  colorLabel: "",
  legend: [],
  parts: [],
  labels: [],
  geometry: { type: "MultiPolygon", coordinates: [] },
  occupied: undefined,
  labelHidden: undefined,
  provinceBorders: undefined,
  members: undefined,
  clip: undefined,
});

/**
 * Whether a region (or a member of a stack) exists in `year` (shared/timeline.ts): an underlay goes with the region
 * it's under. `byId` finds that region among the stack's members.
 */
export function aliveAt(m: RegionData, year: number | null, byId?: ReadonlyMap<string, RegionData>): boolean {
  if (year === null) return true;
  if (!activeAt(m, year)) return false;
  const host = m.underOf ? byId?.get(m.underOf) : undefined;
  return !host || activeAt(host, year);
}

/** Which of a region's members (or the region itself) exist in `year`, as a short key; "" when dates don't matter. */
export function aliveKey(r: RegionData, year: number | null): string {
  if (year === null) return "";
  const list = r.members ?? [r];
  if (!list.some(hasDates)) return "";
  const byId = new Map(list.map((m) => [m.id, m]));
  return list.map((m) => (aliveAt(m, year, byId) ? "1" : "0")).join("");
}

/**
 * Stacked regions (?regions=a,b,c): which are shown. `of(r)` is the region to paint: r without the hidden
 * ones and without those that don't exist in the embed's year (timeline.ts), the same object for the same
 * state (so painters can cache on it). The last one can't be hidden.
 */
export function makeVisibility(): { hidden: Set<string>; /** Ids of regions with a legend section of their own (layer groups): their colours are not in the main list. */ grouped: Set<string>; of(r: RegionData): RegionData } {
  const hidden = new Set<string>();
  const grouped = new Set<string>();
  let last: { r: RegionData; key: string; out: RegionData } | null = null;
  return {
    hidden,
    grouped,
    of(r) {
      const year = currentYear();
      const alive = aliveKey(r, year);
      if (!alive && (!r.members || !hidden.size)) return r;
      const key = `${[...hidden].sort().join(",")}|${alive}`;
      if (last && last.r === r && last.key === key) return last.out;
      let out: RegionData;
      if (!r.members) out = aliveAt(r, year) ? r : emptyRegion(r);
      else {
        const byId = new Map(r.members.map((m) => [m.id, m]));
        const top = r.members[r.members.length - 1];
        // A region over its underlays takes them with it when it doesn't exist that year.
        const shown = r.clip && !aliveAt(top, year, byId) ? [] : r.members.filter((m) => aliveAt(m, year, byId) && !hidden.has(m.id) && !(m.underOf && hidden.has(m.underOf)));
        const topHidden = !!r.clip && hidden.has(top.id);
        // Still a map over its layers only while the map itself is among those shown.
        out = shown.length ? mergeRegions(shown, r.clip && !topHidden, !!r.layered && shown[shown.length - 1] === top) : alive ? emptyRegion(r) : r;
      }
      last = { r, key, out };
      return out;
    },
  };
}

/** The main legend list: the colours of what is shown, minus the regions that list theirs in a layer section. */
export function mainLegendRows(shown: RegionData, visible: { grouped: ReadonlySet<string> }): LegendEntry[] {
  if (!visible.grouped.size) return legendRowsFor(shown);
  if (!shown.members) return visible.grouped.has(shown.id) ? [] : legendRowsFor(shown);
  return legendRowsFor(shown, (m) => !visible.grouped.has(m.id));
}

/**
 * The legend's layer switches. A layer group (`layers.groups`: name + member ids) is one section with one switch and
 * its members' colours; any other region gets a switch of its own, named by `layers.names` (else its name or id).
 * The last shown region stays on (its switch snaps back).
 */
export function setupLayers(
  legend: { layers: ReturnType<typeof makeLegend>["layers"] },
  r: RegionData,
  visible: ReturnType<typeof makeVisibility>,
  redraw: () => void,
  layers?: { names: Record<string, string>; title: string; hidden: string[]; own?: boolean; groups?: { n: string; ids: string[] }[] },
): () => void {
  const members = r.members;
  visible.grouped.clear();
  if (!members) {
    // No switches: nothing is hidden (an earlier stack's, e.g. another era's, ids no longer apply).
    visible.hidden.clear();
    legend.layers([], visible.hidden, () => {});
    return () => {};
  }
  // A region over its underlays is always shown, with no toggle, unless it is given one of its own (layers.own).
  const top = layers?.own === false || (r.clip && !layers?.own) ? members[members.length - 1] : undefined;
  const byId = new Map(members.map((m) => [m.id, m]));
  const taken = new Set<string>();
  const sections: LegendSection[] = [];
  for (const g of layers?.groups ?? []) {
    const ids = g.ids.filter((id) => byId.has(id) && id !== top?.id && !taken.has(id));
    if (!ids.length || !g.n.trim()) continue;
    ids.forEach((id) => (taken.add(id), visible.grouped.add(id)));
    const set = new Set(ids);
    sections.push({ ids, name: g.n.trim(), rows: legendRowsFor(r, (m) => set.has(m.id)) });
  }
  // Regions outside any group: a switch each, in order.
  for (const m of members) if (m !== top && !taken.has(m.id)) sections.push({ ids: [m.id], name: layers?.names[m.id]?.trim() || m.name || m.id, rows: [] });
  visible.hidden.clear();
  for (const id of layers?.hidden ?? []) if (id !== top?.id) visible.hidden.add(id);
  // Only the sections with a region that exists in the embed's year (rebuilt when the year changes).
  const now = (sec: LegendSection): boolean => sec.ids.some((id) => byId.has(id) && aliveAt(byId.get(id)!, currentYear(), byId));
  const build = (): void =>
    legend.layers(sections.filter(now), visible.hidden, (ids, show) => {
      if (show) ids.forEach((id) => visible.hidden.delete(id));
      else {
        const nextHidden = new Set([...visible.hidden, ...ids]);
        // Shown and existing in the embed's year: hiding the last region of that year leaves nothing either.
        const year = currentYear();
        const left = members.some((m) => !nextHidden.has(m.id) && !(m.underOf && nextHidden.has(m.underOf)) && aliveAt(m, year, byId));
        if (top || left) ids.forEach((id) => visible.hidden.add(id));
        else return build();
      }
      redraw();
    });
  build();
  return build;
}
