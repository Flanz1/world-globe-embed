/**
 * The Warp dialog's map pane (src/admin/warp.ts): a pannable, zoomable flat map on a canvas, with a layer of marker
 * buttons over it. Drag pans, the wheel or a pinch zooms, a click (not a drag) places a point; + and - zoom from the
 * keyboard and the arrow keys pan. `screenOf` and `mapAt` are its coordinate maths, without the DOM.
 */
import { h } from "./dom.ts";
import { wrapLonHalfOpen, type Position } from "../shared/geo.ts";

export interface PaneOptions {
  label: string;
  /** Draws the shapes over the map, in this pane's coordinates. */
  paint: (ctx: CanvasRenderingContext2D, x: (lon: number) => number, y: (lat: number) => number, scale: number) => void;
  /** A click (not a drag) at a map spot. */
  place: (p: Position) => void;
}

/** What the coordinate maths reads of a pane: the view centre in image units (u, v in 0..1), pixels per image height, the image's width over height and the pane's size in CSS px. */
export interface PaneView {
  readonly cu: number;
  readonly cv: number;
  readonly s: number;
  readonly aspect: number;
  readonly w: number;
  readonly hgt: number;
}

/** Screen px (relative to the pane) of a map spot: the copy of it nearest the view centre (the map repeats east and west). */
export function screenOf(v: PaneView, [lon, lat]: Position): [number, number] {
  const u = (lon + 180) / 360;
  const vv = (90 - lat) / 180;
  let du = u - v.cu;
  du -= Math.round(du);
  return [v.w / 2 + du * v.s * v.aspect, v.hgt / 2 + (vv - v.cv) * v.s];
}

/** The map spot at screen px (relative to the pane): longitude wrapped into [-180, 180), latitude held to ±90. */
export function mapAt(v: PaneView, px: number, py: number): Position {
  const u = v.cu + (px - v.w / 2) / (v.s * v.aspect);
  const vv = v.cv + (py - v.hgt / 2) / v.s;
  const lon = wrapLonHalfOpen(u * 360 - 180);
  return [lon, Math.max(-90, Math.min(90, 90 - vv * 180))];
}

export class Pane implements PaneView {
  readonly el: HTMLDivElement;
  readonly canvas: HTMLCanvasElement;
  readonly marks: HTMLDivElement;
  readonly empty: HTMLParagraphElement;
  img: HTMLImageElement | null = null;
  aspect = 2;
  /** View centre in image units (u, v in 0..1) and pixels per image height. */
  cu = 0.5;
  cv = 0.5;
  s = 0;
  /** The pane's size in CSS px (set on resize; read by screenOf and mapAt). */
  w = 0;
  hgt = 0;
  /** Showing the whole map (kept so on resize). */
  private fitted = true;
  private raf = 0;
  private ro: ResizeObserver;
  constructor(private o: PaneOptions) {
    this.canvas = h("canvas", { className: "wp-canvas" });
    this.canvas.setAttribute("role", "img");
    this.canvas.setAttribute("aria-label", o.label);
    this.marks = h("div", { className: "wp-marks" });
    this.empty = h("p", { className: "wp-pane-note muted small", hidden: true });
    this.el = h("div", { className: "wp-pane", tabIndex: 0, ariaLabel: `${o.label}: drag to pan, scroll or pinch to zoom, click to place a point; + and - zoom` }, this.canvas, this.marks, this.empty);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.el);
    this.wire();
  }
  destroy(): void {
    this.ro.disconnect();
    cancelAnimationFrame(this.raf);
  }
  setImage(img: HTMLImageElement | null, aspect: number): void {
    this.img = img;
    this.aspect = aspect || 2;
    this.fit();
  }
  /** Whole map in view. */
  fit(): void {
    if (!this.w || !this.hgt) return;
    this.s = Math.min(this.hgt, this.w / this.aspect) * 0.96;
    this.cu = 0.5;
    this.cv = 0.5;
    this.fitted = true;
    this.draw();
  }
  /** Same view as another pane (in map terms), for "Match views". */
  follow(p: Pane): void {
    this.cu = p.cu;
    this.cv = p.cv;
    this.s = p.s;
    this.fitted = false;
    this.draw();
  }
  private resize(): void {
    const r = this.el.getBoundingClientRect();
    const first = !this.w;
    this.w = Math.max(1, Math.round(r.width));
    this.hgt = Math.max(1, Math.round(r.height));
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.hgt * dpr);
    if (first || !this.s || this.fitted) this.fit();
    else this.draw();
  }
  /** Screen px (relative to the pane) of a map spot. */
  toScreen(p: Position): [number, number] {
    return screenOf(this, p);
  }
  toMap(px: number, py: number): Position {
    return mapAt(this, px, py);
  }
  zoomAt(px: number, py: number, f: number): void {
    const before = [this.cu + (px - this.w / 2) / (this.s * this.aspect), this.cv + (py - this.hgt / 2) / this.s];
    const min = Math.min(this.hgt, this.w / this.aspect) * 0.5;
    this.s = Math.max(min, Math.min(this.s * f, this.hgt * 400));
    this.cu = before[0] - (px - this.w / 2) / (this.s * this.aspect);
    this.cv = before[1] - (py - this.hgt / 2) / this.s;
    this.fitted = false;
    this.clamp();
    this.draw();
  }
  pan(dx: number, dy: number): void {
    this.cu -= dx / (this.s * this.aspect);
    this.cv -= dy / this.s;
    this.fitted = false;
    this.clamp();
    this.draw();
  }
  private clamp(): void {
    this.cu -= Math.floor(this.cu);
    const half = this.hgt / 2 / this.s;
    this.cv = half >= 0.5 ? 0.5 : Math.max(half, Math.min(1 - half, this.cv));
  }
  draw(): void {
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(() => this.paint());
  }
  private paint(): void {
    const ctx = this.canvas.getContext("2d");
    if (!ctx || !this.s) return;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.hgt);
    const W = this.s * this.aspect;
    const left = this.w / 2 - this.cu * W;
    const top = this.hgt / 2 - this.cv * this.s;
    for (const k of [-1, 0, 1]) {
      const x0 = left + k * W;
      if (x0 > this.w || x0 + W < 0) continue;
      if (this.img) {
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(this.img, x0, top, W, this.s);
      } else {
        ctx.strokeStyle = "rgba(255,255,255,0.25)";
        ctx.strokeRect(x0 + 0.5, top + 0.5, W - 1, this.s - 1);
      }
    }
    // Shapes are traced once per turn east and west too (offsets), like the copies of the image above.
    const x = (lon: number) => left + ((lon + 180) / 360) * W;
    const y = (lat: number) => top + ((90 - lat) / 180) * this.s;
    this.o.paint(ctx, x, y, W / 360);
  }
  private wire(): void {
    const pts = new Map<number, { x: number; y: number }>();
    let moved = 0;
    let pinch = 0;
    const local = (e: PointerEvent | WheelEvent) => {
      const r = this.el.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top] as const;
    };
    this.el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest(".wp-mark")) return;
      this.el.setPointerCapture(e.pointerId);
      const [x, y] = local(e);
      pts.set(e.pointerId, { x, y });
      if (pts.size === 1) moved = 0;
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        pinch = Math.hypot(a.x - b.x, a.y - b.y);
      }
    });
    this.el.addEventListener("pointermove", (e) => {
      const p = pts.get(e.pointerId);
      if (!p) return;
      const [x, y] = local(e);
      if (pts.size === 2) {
        p.x = x;
        p.y = y;
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch) this.zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, d / pinch);
        pinch = d;
        moved = 99;
        return;
      }
      moved += Math.abs(x - p.x) + Math.abs(y - p.y);
      this.pan(x - p.x, y - p.y);
      p.x = x;
      p.y = y;
    });
    const up = (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return;
      const single = pts.size === 1;
      pts.delete(e.pointerId);
      if (single && moved < 5 && e.type === "pointerup") {
        const [x, y] = local(e);
        this.o.place(this.toMap(x, y));
      }
    };
    this.el.addEventListener("pointerup", up);
    this.el.addEventListener("pointercancel", up);
    this.el.addEventListener("lostpointercapture", up);
    this.el.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const [x, y] = local(e);
        this.zoomAt(x, y, Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)));
      },
      { passive: false },
    );
    this.el.addEventListener("keydown", (e) => {
      if (e.target !== this.el) return;
      const step = e.shiftKey ? 120 : 40;
      if (e.key === "+" || e.key === "=") this.zoomAt(this.w / 2, this.hgt / 2, 1.4);
      else if (e.key === "-") this.zoomAt(this.w / 2, this.hgt / 2, 1 / 1.4);
      else if (e.key === "ArrowLeft") this.pan(step, 0);
      else if (e.key === "ArrowRight") this.pan(-step, 0);
      else if (e.key === "ArrowUp") this.pan(0, step);
      else if (e.key === "ArrowDown") this.pan(0, -step);
      else if (e.key === "Enter" || e.key === " ") this.o.place(this.toMap(this.w / 2, this.hgt / 2));
      else return;
      e.preventDefault();
    });
  }
}
