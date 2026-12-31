/**
 * Region labels in the embed, shared by the globe and flat viewers: an HTML label (textContent only) per labelled part,
 * placed from its label point, sized to the part and kept clear of the corner buttons, the legend and each other, with
 * the page's layout read once per frame. Split out of region-ui.ts, which re-exports it.
 */
import type { Position } from "../shared/geo.ts";
import type { LabelPoint, LabelStyleVariant, LabelTier } from "../shared/region.ts";
import { leaderSvg } from "./stack.ts";

/** How a label fits its part on screen: text direction (radians counter-clockwise from east), and the room along and across it, in px. */
export interface LabelFit {
  angle: number;
  len: number;
  wid: number;
}
/** Optional zoom-fade context passed by flat.ts when unlocked. */
export interface SettleOptions {
  unlocked?: boolean;
  /** Current zoom divided by home zoom (< 1 means zoomed out past the authored frame). */
  zoomRatio?: number;
}
/** Label text size bounds, px: scaled to the part's size between these. */
const LABEL_MIN = 12;
const LABEL_MIN_TILT = 12;
const LABEL_MAX = 26;
const LABEL_BASE = 12;
const TIER_PX: Record<LabelTier, number> = { major: 15, medium: 12, minor: 11 };
const TIER_RANK: Record<LabelTier, number> = { major: 1_000_000, medium: 100_000, minor: 10_000 };
const SVG_NS = "http://www.w3.org/2000/svg";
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
export function makeLabel(stage: HTMLElement): {
  setText(t: string): void;
  setMeta(meta?: { style?: LabelStyleVariant; tier?: LabelTier; manual?: boolean }): void;
  setLeader(anchor?: { x: number; y: number } | null): void;
  place(x: number, y: number, visible: boolean, fit?: LabelFit, m?: StageMetrics): void;
  el: HTMLDivElement;
  box: Box | null;
  rank: number;
  tier: LabelTier | undefined;
  manual: boolean;
  shove(dx: number, dy: number): void;
  shrink(): boolean;
  fade(out: boolean, alpha?: number): void;
  flush(): void;
} {
  const el = document.createElement("div");
  el.className = "rlabel";
  el.hidden = true;
  el.setAttribute("aria-hidden", "true");
  stage.append(el);
  let leaderG: SVGGElement | null = null;
  let leaderLine: SVGLineElement | null = null;
  let leaderDot: SVGCircleElement | null = null;
  let anchorPt: { x: number; y: number } | null = null;
  let text = "";
  let styleVar: LabelStyleVariant = "dark";
  let tierVal: LabelTier | undefined;
  let manualVal = false;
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
  const ensureLeader = () => {
    if (leaderG) return;
    const svg = leaderSvg(stage);
    leaderG = document.createElementNS(SVG_NS, "g");
    leaderG.setAttribute("class", "rleader-g");
    leaderLine = document.createElementNS(SVG_NS, "line");
    leaderLine.setAttribute("stroke", "var(--wge-on)");
    leaderLine.setAttribute("stroke-opacity", "0.62");
    leaderLine.setAttribute("stroke-width", "1.25");
    leaderLine.setAttribute("stroke-linecap", "round");
    leaderDot = document.createElementNS(SVG_NS, "circle");
    leaderDot.setAttribute("r", "2.5");
    leaderDot.setAttribute("fill", "var(--wge-solid)");
    leaderDot.setAttribute("stroke", "var(--wge-on)");
    leaderDot.setAttribute("stroke-opacity", "0.75");
    leaderDot.setAttribute("stroke-width", "1.25");
    leaderDot.setAttribute("stroke-width", "1.3");
    leaderG.append(leaderLine, leaderDot);
    svg.append(leaderG);
  };
  const transformOf = (cx: number, cy: number, w: number, h: number, a: number) => `translate(${Math.round(cx - w / 2)}px,${Math.round(cy - h / 2)}px) rotate(${(-a).toFixed(4)}rad)`;
  const self = {
    el,
    box: null as Box | null,
    rank: 0,
    get tier() {
      return tierVal;
    },
    get manual() {
      return manualVal;
    },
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
    /** Faded out (nowhere clear to go) or partially faded by zoom ratio. */
    fade(out: boolean, alpha?: number) {
      if (out) want.opacity = "0";
      else if (alpha !== undefined && alpha < 0.99) want.opacity = alpha <= 0.01 ? "0" : alpha.toFixed(2);
      else want.opacity = "";
    },
    setMeta(meta?: { style?: LabelStyleVariant; tier?: LabelTier; manual?: boolean }) {
      const nextStyle = meta?.style ?? "dark";
      const nextTier = meta?.tier;
      manualVal = !!meta?.manual;
      if (nextStyle !== styleVar) {
        el.classList.toggle("light", nextStyle === "light");
        el.classList.toggle("plain", nextStyle === "plain");
        styleVar = nextStyle;
        dims.clear();
      }
      if (nextTier !== tierVal) {
        tierVal = nextTier;
        if (nextTier) el.dataset.tier = nextTier;
        else delete el.dataset.tier;
        dims.clear();
      }
    },
    setLeader(anchor?: { x: number; y: number } | null) {
      anchorPt = anchor ?? null;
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
      // Size: manual/tiered labels use their authored tier size; auto labels fit the part between the bounds.
      let px = tierVal ? TIER_PX[tierVal] : LABEL_BASE;
      if (!manualVal && fit && fit.len > 0 && fit.wid > 0) {
        if (!natural) {
          size = LABEL_BASE;
          natural = measure(LABEL_BASE);
        }
        const k = Math.min((fit.len * 0.85) / Math.max(1, natural.w), (fit.wid * 0.7) / Math.max(1, natural.h));
        const tilt = Math.abs(fit.angle) > 0.01;
        const min = tilt ? LABEL_MIN_TILT : LABEL_MIN;
        px = Math.min(LABEL_MAX, Math.max(min, Math.round((LABEL_BASE * k) / 2) * 2));
        self.rank = fit.len * fit.wid;
      } else {
        self.rank = tierVal ? TIER_RANK[tierVal] : manualVal ? 500_000 : 0;
      }
      size = px;
      const { w, h } = measure(px);
      const { W, H, ui } = m ?? stageMetrics(stage);
      const a = manualVal ? 0 : (fit?.angle ?? 0);
      // Half the label's box once turned: what has to stay inside the stage.
      const hw = (Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a))) / 2;
      const hh = (Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a))) / 2;
      const cx = manualVal ? x : Math.min(Math.max(4 + hw, x), Math.max(4 + hw, W - hw - 4));
      let cy = manualVal ? y : Math.min(Math.max(4 + hh, y), Math.max(4 + hh, H - hh - 4));
      // Overlapping the button cluster: move just above it (auto labels only).
      if (!manualVal && ui && cx + hw > ui.x && cy + hh > ui.y) cy = ui.y - hh;
      want.transform = transformOf(cx, cy, w, h, a);
      self.box = { x0: cx - hw, y0: cy - hh, x1: cx + hw, y1: cy + hh };
      last = { cx, cy, w, h, a, min: fit && fit.len > 0 && fit.wid > 0 && Math.abs(a) > 0.01 ? LABEL_MIN_TILT : LABEL_MIN, box: self.box };
      want.opacity = "";
    },
    /** Writes where the label goes (and its size, fade, and leader line) to the page: only what changed since the last flush. */
    flush() {
      if (el.hidden !== want.hidden) el.hidden = want.hidden;
      if (want.hidden) {
        if (leaderG) leaderG.style.display = "none";
        return;
      }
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
      if (anchorPt && self.box) {
        const lx = (self.box.x0 + self.box.x1) / 2;
        const ly = (self.box.y0 + self.box.y1) / 2;
        if (Math.hypot(lx - anchorPt.x, ly - anchorPt.y) > 8) {
          ensureLeader();
          leaderG!.style.display = "";
          leaderG!.style.opacity = want.opacity;
          leaderLine!.setAttribute("x1", String(Math.round(lx)));
          leaderLine!.setAttribute("y1", String(Math.round(ly)));
          leaderLine!.setAttribute("x2", String(Math.round(anchorPt.x)));
          leaderLine!.setAttribute("y2", String(Math.round(anchorPt.y)));
          leaderDot!.setAttribute("cx", String(Math.round(anchorPt.x)));
          leaderDot!.setAttribute("cy", String(Math.round(anchorPt.y)));
        } else if (leaderG) {
          leaderG.style.display = "none";
        }
      } else if (leaderG) {
        leaderG.style.display = "none";
      }
    },
  };
  return self;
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

/** Several labels (one per labelled part or annotation), each placed like makeLabel's. */
export function makeLabels(stage: HTMLElement): {
  set(items: (string | LabelPoint)[]): void;
  place(i: number, x: number, y: number, visible: boolean, fit?: LabelFit, anchor?: { x: number; y: number } | null): void;
  settle(stage: HTMLElement, opts?: SettleOptions): void;
} {
  const pool: ReturnType<typeof makeLabel>[] = [];
  /** The stage's size and the buttons' place, read at the first label placed in a frame and kept until settle(). */
  let metrics: StageMetrics | null = null;
  const smoothZoomAlpha = (tier: LabelTier | undefined, ratio: number): number => {
    // Minor fades out first (0.80 -> 0.55), medium next (0.55 -> 0.32), major last (0.32 -> 0.16).
    const [hi, lo] = tier === "minor" ? [0.8, 0.55] : tier === "major" ? [0.32, 0.16] : [0.55, 0.32];
    if (ratio >= hi) return 1;
    if (ratio <= lo) return 0;
    return (ratio - lo) / (hi - lo);
  };
  return {
    set(items) {
      while (pool.length < items.length) pool.push(makeLabel(stage));
      pool.forEach((l, i) => {
        const it = items[i];
        if (typeof it === "string") {
          l.setMeta(undefined);
          l.setText(it);
        } else if (it) {
          l.setMeta({ style: it.style, tier: it.tier, manual: it.manual });
          l.setText(it.text);
        } else {
          l.setMeta(undefined);
          l.setText("");
        }
        l.setLeader(null);
        if (i >= items.length) {
          l.place(0, 0, false);
          l.flush();
        }
      });
    },
    place(i, x, y, visible, fit, anchor) {
      const l = pool[i];
      if (!l) return;
      if (visible) metrics ??= stageMetrics(stage);
      l.setLeader(anchor ?? null);
      l.place(x, y, visible, fit, metrics ?? undefined);
    },
    /**
     * After placing every label: a label under the legend, the corner buttons or a pin marker slides to the nearest
     * clear spot beside it, and fades only when there is none. Where two pills overlap, the one on the larger
     * part stays and the other slides or fades. When unlocked and zoomed out, tiers fade smoothly instead of popping.
     */
    settle(root, opts) {
      const m = metrics;
      metrics = null;
      const shown = pool.filter((l) => l.box);
      // No label on screen: nothing to keep clear, so nothing to read from the page (just hide what was showing).
      if (!shown.length) {
        for (const l of pool) l.flush();
        return;
      }
      const unlocked = !!opts?.unlocked;
      const zoomRatio = opts?.zoomRatio ?? 1;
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
        // Locked manual labels keep their exact authored spot; unlocked they participate in smooth zoom + clash fading.
        if (l.manual && !unlocked) {
          l.fade(false);
          placed.push(l.box!);
          continue;
        }
        const zAlpha = unlocked ? smoothZoomAlpha(l.tier, zoomRatio) : 1;
        if (zAlpha <= 0.02) {
          l.fade(true);
          continue;
        }
        if (l.manual) {
          const b = l.box!;
          const clashes = placed.some((k) => hit(b, k));
          l.fade(clashes, clashes ? 0 : zAlpha);
          if (!clashes) placed.push(b);
          continue;
        }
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
        l.fade(!ok, ok ? zAlpha : 0);
        if (ok) placed.push(b);
      }
      // Then write: every label's place, size and fade in one go.
      for (const l of pool) l.flush();
    },
  };
}
