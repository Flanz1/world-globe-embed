/**
 * The locator inset: a small orthographic globe in the top-right corner of a region embed (or of any embed with
 * ?inset=1) that shows where on the planet the region is, so a reader who sees only the zoomed-in view keeps the
 * wider picture. The region is filled in its colour (a dot when it is tiny) and the main view's visible area is
 * outlined on top.
 *
 * Shared by the globe and flat viewers, each handing over a hook: how to read its view (`view`) and the
 * map's padding and shift (`frame`), and a call to `update()` whenever it has drawn a frame. It never loads
 * Three.js and fetches nothing: the globe is drawn on a 2D canvas from the 1024 px map texture the boot script
 * already downloaded. The disc and the region are painted once into a cached canvas; a view change only copies
 * that and draws the outline, so there is no work while the view is still.
 *
 * Purely informative while the view is locked (it ignores the pointer, so the page scrolls through it). Unlocked,
 * it turns into a button that re-locks the view, which glides back to the region (the padlock's own glide).
 * The maths (projection, outlines, sizes) lives in shared/inset.ts.
 */
import { parseColour } from "../shared/embed-theme.ts";
import { angleBetween, capBorder, globeToImage, polygonsOf, type GlobeFrame, type Position } from "../shared/geo.ts";
import { INSET_FLOOR, insetSize, insetWanted, onLimb, orthoInverse, orthoProject, ringOnDisc, viewCentre, viewFootprint, wholeWorldVisible, type FootLine, type InsetView } from "../shared/inset.ts";
import { parseInset } from "../shared/params.ts";
import { regionFit, regionLayers, type RegionData } from "../shared/region.ts";
import { onDensityChange } from "./common.ts";
import type { RegionContext } from "./contract.ts";

export interface Inset {
  /** The viewer drew a frame (or its size changed): redraw the outline if the view moved. */
  update(): void;
}

export interface InsetHost {
  stage: HTMLElement;
  canvas: HTMLCanvasElement;
  cfg: { slug: string; pole: string };
  region: RegionContext | null;
  /** The map's 1024 px texture, already being fetched by the boot script. */
  firstTexture: Promise<Blob>;
  /** The main view as it is now. */
  view(): InsetView;
  /** The map's pole padding and prime meridian shift, as the viewer applies them. */
  frame(): GlobeFrame;
}

/** Width the map texture is read at: about one texel per pixel of the largest disc. */
const TEX_W = 512;
/** Gap between the panel and the stage's edge, px. */
const EDGE = 8;
/** Panel padding around the disc, px. */
const PAD = 4;
/** In follow mode (no region) the disc is re-centred once the view has moved this far (degrees). */
const FOLLOW_DEG = 2;

const CSS = `
.wge-inset{position:absolute;right:${EDGE}px;top:${EDGE}px;z-index:2;padding:${PAD}px;border-radius:10px;background:var(--wge-panel);-webkit-backdrop-filter:var(--wge-blur);backdrop-filter:var(--wge-blur);box-shadow:0 0 0 1px var(--wge-line);pointer-events:none}
.wge-inset[hidden]{display:none}
.wge-inset canvas{display:block}
.wge-inset.act{pointer-events:auto;cursor:pointer}
.wge-inset.act:hover{background:var(--wge-solid)}
.wge-inset:focus-visible{outline:2px solid var(--wge-accent)}
.rstack{max-width:calc(100% - 20px - var(--wge-ins,0px))}
/* .rl.rl: beats ruler.ts's own .rl{top} whichever lazy chunk injects its <style> last. */
.rl.rl{top:var(--wge-ins-h,${EDGE}px)}
`;

const hexRgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

/** Region parts to draw: colour and geometry of each. A region over its underlays draws itself only; stacked regions (?regions=) draw each. */
function layersOf(r: RegionData, stacked: boolean): { color: string; geometry: RegionData["geometry"] }[] {
  const parts = !r.members ? [r] : stacked ? r.members.filter((m) => !m.underOf) : [r.members[r.members.length - 1]];
  return parts.flatMap((m) => regionLayers(m));
}

export function setupInset(host: InsetHost): Inset | null {
  const { stage, canvas, cfg, region: R } = host;
  // The admin page's preview has its own minimap and no built region to point at.
  if (cfg.slug === "preview" || !insetWanted(parseInset(location.search), !!R)) return null;

  const stacked = new URLSearchParams(location.search).has("regions");
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);
  const el = document.createElement("div");
  el.className = "wge-inset";
  el.hidden = true;
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", "Locator map");
  const cv = document.createElement("canvas");
  cv.setAttribute("aria-hidden", "true");
  el.append(cv);
  // While it can be pressed, a click or drag on it is not meant for the map under it.
  for (const t of ["pointerdown", "wheel"] as const) el.addEventListener(t, (e) => e.stopPropagation());
  stage.append(el);
  const g = cv.getContext("2d");
  if (!g) {
    el.remove();
    return null;
  }

  const root = document.documentElement;
  const pole = hexRgb(parseColour(cfg.pole) ?? "#e8dcc8");
  let tex: ImageData | null = null;
  /** Colours and outlines of the region, and the point it is centred on; null while loading, or without a region. */
  let shape: { layers: { color: string; geometry: RegionData["geometry"] }[]; centre: Position; names: string } | null = null;
  let regionPending = !!R;
  let gone = false;
  /** CSS size of the disc (0 = no room), and the device pixels per CSS pixel. */
  let size = 0;
  let dpr = 1;
  let shown = false;
  /** The size the room made for it (--wge-ins) was set for. */
  let shownSize = 0;
  let base: HTMLCanvasElement | null = null;
  let baseKey = "";
  let followed: Position | null = null;
  let lastKey = "";
  /** Footprint repaints so far (a test reads it to see that a still view does no work). */
  let paints = 0;

  /* ── Space: how big, or none ── */
  function layout(): void {
    if (gone) return;
    const ui = document.getElementById("ui");
    let room = Infinity;
    if (ui && !ui.hidden && ui.getClientRects().length) room = ui.getBoundingClientRect().top - stage.getBoundingClientRect().top - (EDGE + 2 * PAD + 6);
    const next = insetSize(stage.clientWidth, stage.clientHeight, room);
    const density = Math.min(window.devicePixelRatio || 1, 2);
    if (next === size && density === dpr) return;
    size = next;
    dpr = density;
    if (size) {
      cv.width = cv.height = Math.round(size * dpr);
      cv.style.width = cv.style.height = `${size}px`;
    }
    lastKey = "";
    draw();
  }

  function setShown(on: boolean): void {
    // Shown at a new size (a resize): the room made for it follows.
    if (on === shown && !(on && shownSize !== size)) return;
    shown = on;
    shownSize = size;
    el.hidden = !on;
    lastKey = "";
    // The legend column and the ruler panel make room for it.
    if (on) {
      root.style.setProperty("--wge-ins", `${size + 2 * PAD + 2 * EDGE}px`);
      root.style.setProperty("--wge-ins-h", `${size + 2 * PAD + EDGE + 6}px`);
    } else {
      root.style.removeProperty("--wge-ins");
      root.style.removeProperty("--wge-ins-h");
    }
  }

  /* ── The disc: the map on a sphere facing `centre`, then the region on it. Cached until the centre or size changes. ── */
  function renderBase(S: number, centre: Position, frame: GlobeFrame): HTMLCanvasElement {
    const c = document.createElement("canvas");
    c.width = c.height = S;
    const cg = c.getContext("2d")!;
    const out = cg.createImageData(S, S);
    const d = out.data;
    const { data: t, width: TW, height: TH } = tex!;
    const half = S / 2;
    for (let py = 0; py < S; py++) {
      for (let px = 0; px < S; px++) {
        const x = (px + 0.5 - half) / half;
        const y = (half - py - 0.5) / half;
        const rho = Math.hypot(x, y);
        if (rho >= 1) continue;
        const o = (py * S + px) * 4;
        const place = orthoInverse(x, y, centre)!;
        const [ilon, ilat] = globeToImage(place, frame);
        let r = pole[0];
        let gr = pole[1];
        let b = pole[2];
        if (ilat <= 90 && ilat >= -90) {
          // Bilinear: u wraps round, v stops at the poles.
          const fx = ((ilon + 180) / 360) * TW - 0.5;
          const fy = ((90 - ilat) / 180) * TH - 0.5;
          const x0 = Math.floor(fx);
          const y0 = Math.floor(fy);
          const tx = fx - x0;
          const ty = fy - y0;
          const xa = ((x0 % TW) + TW) % TW;
          const xb = (xa + 1) % TW;
          const ya = Math.min(TH - 1, Math.max(0, y0));
          const yb = Math.min(TH - 1, Math.max(0, y0 + 1));
          const at = (xx: number, yy: number, ch: number) => t[(yy * TW + xx) * 4 + ch];
          const mix = (ch: number) => (at(xa, ya, ch) * (1 - tx) + at(xb, ya, ch) * tx) * (1 - ty) + (at(xa, yb, ch) * (1 - tx) + at(xb, yb, ch) * tx) * ty;
          r = mix(0);
          gr = mix(1);
          b = mix(2);
        }
        // Darker towards the edge, like the main globe's lighting.
        const shade = 0.5 + 0.5 * Math.sqrt(1 - rho * rho);
        d[o] = r * shade;
        d[o + 1] = gr * shade;
        d[o + 2] = b * shade;
        d[o + 3] = Math.round(255 * Math.min(1, (1 - rho) * half));
      }
    }
    cg.putImageData(out, 0, 0);
    if (shape) paintRegion(cg, S, centre, frame);
    cg.beginPath();
    cg.arc(half, half, half - 0.5 * dpr, 0, Math.PI * 2);
    cg.lineWidth = dpr;
    cg.strokeStyle = "rgba(0,0,0,.4)";
    cg.stroke();
    return c;
  }

  const toPx = (S: number, [x, y]: [number, number]): [number, number] => [S / 2 + (x * S) / 2, S / 2 - (y * S) / 2];

  /** The region filled and outlined in its colour, or a dot when it is smaller than a few pixels. */
  function paintRegion(cg: CanvasRenderingContext2D, S: number, centre: Position, frame: GlobeFrame): void {
    const half = S / 2;
    const minStep = (0.7 * dpr) / half;
    const disc = (ring: Position[]) => ringOnDisc(ring, centre, frame, minStep).map((p) => toPx(S, p));
    const layers = shape!.layers.map((l) => {
      const rings = polygonsOf(l.geometry).flat();
      // A polar cap's seam and pole edge aren't border: its outline is the rest, as open lines.
      const lines = rings.flatMap((ring) => (capBorder(ring) ?? [ring]).map((line) => ({ pts: disc(line), closed: line === ring })));
      return { color: l.color, rings: rings.map(disc), lines };
    });
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const l of layers)
      for (const ring of l.rings)
        for (const [x, y] of ring) {
          x0 = Math.min(x0, x);
          x1 = Math.max(x1, x);
          y0 = Math.min(y0, y);
          y1 = Math.max(y1, y);
        }
    if (!isFinite(x0)) return;
    cg.save();
    cg.beginPath();
    cg.arc(half, half, half, 0, Math.PI * 2);
    cg.clip();
    cg.lineJoin = "round";
    if (Math.max(x1 - x0, y1 - y0) < 4 * dpr) {
      // Too small to outline: a dot with a ring, at the middle of it.
      cg.beginPath();
      cg.arc((x0 + x1) / 2, (y0 + y1) / 2, 3 * dpr, 0, Math.PI * 2);
      cg.fillStyle = layers[0].color;
      cg.fill();
      cg.lineWidth = 1.5 * dpr;
      cg.strokeStyle = "#fff";
      cg.stroke();
    } else {
      for (const l of layers) {
        cg.beginPath();
        for (const ring of l.rings) {
          ring.forEach(([x, y], i) => (i ? cg.lineTo(x, y) : cg.moveTo(x, y)));
          cg.closePath();
        }
        cg.globalAlpha = 0.65;
        cg.fillStyle = l.color;
        cg.fill("evenodd");
        cg.globalAlpha = 1;
        cg.beginPath();
        for (const line of l.lines) {
          line.pts.forEach(([x, y], i) => (i ? cg.lineTo(x, y) : cg.moveTo(x, y)));
          if (line.closed) cg.closePath();
        }
        cg.lineWidth = 3 * dpr;
        cg.strokeStyle = "rgba(0,0,0,.45)";
        cg.stroke();
        cg.lineWidth = 1.4 * dpr;
        cg.strokeStyle = l.color;
        cg.stroke();
      }
    }
    cg.restore();
  }

  /* ── The view's footprint, drawn over the cached disc ── */
  function paintFootprint(S: number, centre: Position, lines: FootLine[]): void {
    const half = S / 2;
    g!.save();
    g!.beginPath();
    g!.arc(half, half, half, 0, Math.PI * 2);
    g!.clip();
    g!.lineJoin = "round";
    const paths = lines.flatMap((l) => {
      const pts = l.pts.map((p) => orthoProject(p, centre));
      if (!pts.some((p) => p.z >= 0)) return []; // entirely on the far side
      return [{ closed: l.closed, pts: pts.map((p) => ({ visible: p.z >= 0, xy: toPx(S, p.z >= 0 ? [p.x, p.y] : onLimb(p.x, p.y)) })) }];
    });
    // A view smaller than a few pixels is still marked, with a small square.
    const all = paths.flatMap((p) => p.pts.map((q) => q.xy));
    if (all.length) {
      const xs = all.map((p) => p[0]);
      const ys = all.map((p) => p[1]);
      const w = Math.max(...xs) - Math.min(...xs);
      const h = Math.max(...ys) - Math.min(...ys);
      const min = 7 * dpr;
      if (w < min && h < min && paths.every((p) => p.closed)) {
        const cx = (Math.max(...xs) + Math.min(...xs)) / 2;
        const cy = (Math.max(...ys) + Math.min(...ys)) / 2;
        paths.length = 0;
        paths.push({ closed: true, pts: [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([dx, dy]) => ({ visible: true, xy: [cx + (dx * min) / 2, cy + (dy * min) / 2] as [number, number] })) });
      }
    }
    g!.beginPath();
    for (const p of paths) {
      let pen = false;
      p.pts.forEach((q, i) => {
        // An open line breaks where it goes round the back; a closed outline follows the edge of the disc there.
        if (!q.visible && !p.closed) {
          pen = false;
          return;
        }
        if (!pen || !i) g!.moveTo(q.xy[0], q.xy[1]);
        else g!.lineTo(q.xy[0], q.xy[1]);
        pen = true;
      });
      if (p.closed) g!.closePath();
    }
    g!.fillStyle = "rgba(255,255,255,.12)";
    g!.fill();
    g!.lineWidth = 3.4 * dpr;
    g!.strokeStyle = "rgba(0,0,0,.6)";
    g!.stroke();
    g!.lineWidth = 1.5 * dpr;
    g!.strokeStyle = "#fff";
    g!.stroke();
    g!.restore();
  }

  function draw(force = false): void {
    if (gone || !tex || regionPending) return;
    const v = host.view();
    const on = size >= INSET_FLOOR && !wholeWorldVisible(v);
    setShown(on);
    if (!on) return;
    const frame = host.frame();
    let centre: Position;
    if (shape) centre = shape.centre;
    else {
      // No region: the disc follows the view, re-centred once the view has moved a little.
      const c = viewCentre(v, frame);
      if (!followed || angleBetween(followed, c) > FOLLOW_DEG) followed = c;
      centre = followed;
    }
    const nums = v.kind === "flat" ? [v.cx, v.cy, v.k, v.ky, v.w, v.h] : [v.yaw, v.pitch, v.distance, v.w, v.h];
    const key = [v.kind, size, dpr, centre[0], centre[1], frame.north, frame.south, frame.shift, ...nums].join();
    if (!force && key === lastKey) return;
    lastKey = key;
    const S = cv.width;
    const bk = [S, centre[0], centre[1], frame.north, frame.south, frame.shift].join();
    if (!base || bk !== baseKey) {
      base = renderBase(S, centre, frame);
      base.addEventListener("contextrestored", repaint);
      baseKey = bk;
    }
    g!.setTransform(1, 0, 0, 1, 0, 0);
    g!.clearRect(0, 0, S, S);
    g!.drawImage(base, 0, 0);
    paintFootprint(S, centre, viewFootprint(v, frame));
    el.dataset.paints = String(++paints);
  }

  /** The browser dropped the picture of the inset or of its cached disc (a GPU reset) and gave a blank one back. */
  function repaint(): void {
    base = null;
    draw(true);
  }
  cv.addEventListener("contextrestored", repaint);

  /* ── Pressable while the view is unlocked: re-lock it, which glides back to the region ── */
  const lockBtn = document.getElementById("btn-lock");
  const label = () => (shape?.names ? `Locator map: ${shape.names} on the world` : "Locator map");
  function interactive(): void {
    const unlocked = !!R && canvas.dataset.locked === "false" && !!lockBtn && !lockBtn.hidden;
    el.classList.toggle("act", unlocked);
    if (unlocked) {
      el.setAttribute("role", "button");
      el.tabIndex = 0;
      el.setAttribute("aria-label", `Back to ${shape?.names || "the map"}`);
    } else {
      el.setAttribute("role", "img");
      el.removeAttribute("tabindex");
      el.setAttribute("aria-label", label());
    }
  }
  const relock = () => {
    if (lockBtn && !lockBtn.hidden && lockBtn.getAttribute("aria-pressed") === "false") lockBtn.click();
  };
  el.addEventListener("click", () => el.classList.contains("act") && relock());
  el.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && el.classList.contains("act")) {
      e.preventDefault();
      relock();
    }
  });
  const mo = new MutationObserver(interactive);
  mo.observe(canvas, { attributes: true, attributeFilter: ["data-locked"] });
  interactive();

  /* ── Start: after the view is up, off the first-paint path ── */
  const ro = new ResizeObserver(layout);
  ro.observe(stage);
  const ui = document.getElementById("ui");
  if (ui) ro.observe(ui);
  onDensityChange(layout);

  const stop = () => {
    gone = true;
    ro.disconnect();
    mo.disconnect();
    setShown(false);
    el.remove();
    style.remove();
  };
  function setShape(r: RegionData): void {
    const layers = layersOf(r, stacked);
    const frame = host.frame();
    const union = { type: "MultiPolygon" as const, coordinates: layers.flatMap((l) => polygonsOf(l.geometry)) };
    const names = (r.members && !stacked ? [r.members[r.members.length - 1]] : r.members?.filter((m) => !m.underOf) ?? [r]).map((m) => m.name).filter(Boolean).join(", ");
    // A map with no parts (only pins) has nowhere to point at: the disc follows the view, as without a region.
    shape = union.coordinates.length ? { layers, centre: regionFit(union, frame).centre, names } : null;
  }
  const init = async (): Promise<void> => {
    try {
      const blob = await host.firstTexture;
      const bmp = await createImageBitmap(blob, { resizeWidth: TEX_W, resizeQuality: "medium" }).catch(() => createImageBitmap(blob));
      const w = Math.min(TEX_W, bmp.width);
      const h = Math.max(1, Math.round((bmp.height * w) / bmp.width));
      const tc = document.createElement("canvas");
      tc.width = w;
      tc.height = h;
      const tg = tc.getContext("2d", { willReadFrequently: true })!;
      tg.drawImage(bmp, 0, 0, w, h);
      bmp.close();
      tex = tg.getImageData(0, 0, w, h);
    } catch {
      return stop();
    }
    if (R) {
      const r = await R.data;
      if (!r) return stop(); // "Region not found": nothing to locate
      setShape(r);
      regionPending = false;
      interactive();
      // Another map of the group (the timeline scrubber) or a live update from the admin page: outline that instead.
      R.subscribe?.((next) => {
        if (gone) return;
        setShape(next);
        interactive();
        repaint();
      });
    }
    layout();
    draw(true);
  };
  // Not before the browser has had its idle moment: the map comes first.
  const later = (fn: () => void) => ("requestIdleCallback" in window ? window.requestIdleCallback(fn, { timeout: 1500 }) : setTimeout(fn, 200));
  later(() => void init());

  return {
    update: () => draw(),
  };
}
