/**
 * The flat (2D) viewer for view=flat. No Three.js: a canvas that draws the map image in its own
 * frame, cropped to the region with a margin, with the region filled and outlined on top. It wraps
 * horizontally, so regions across the antimeridian are drawn whole.
 *
 * Motion model, same as the globe: no inertia or drift, nothing persists, pageshow.persisted resets.
 * Region embeds start locked on the region; unlocked, drag pans and wheel/pinch zoom.
 *
 * start() wires the parts: the grid (flat-grid.ts), the input (flat-input.ts) and the map image and tiles
 * (flat-textures.ts) are factories it hands its state to as getters and callbacks.
 */
import { clamp } from "../shared/params.ts";
import { geometryBounds, globeToImage, imageToGlobe, polygonsOf, wrapLonHalfOpen, type Position } from "../shared/geo.ts";
import { FLAT_K_MAX, flatFit, flatMinK, type FlatView, type LabelPoint, type RegionData } from "../shared/region.ts";
import type { PaintLayer } from "../shared/raster.ts";
import { RELOCK_MS, isMobileDevice, loadParts, markHires, onDensityChange, setupFullscreen, showInteractive } from "./common.ts";
import type { FlatStartContext, PreviewMessage } from "./contract.ts";
import { createFlatGrid } from "./flat-grid.ts";
import { createFlatInput } from "./flat-input.ts";
import { createFlatTextures, decodeImg } from "./flat-textures.ts";
import type { PinLayer } from "./pins.ts";
import type { Inset } from "./inset.ts";
import type { Lock } from "./region-kit.ts";
import { makeRegionLayer } from "./region-cache.ts";
import { lazyRuler } from "./ruler-lazy.ts";
import { loadRoutes, type RouteLayer } from "./route-load.ts";
import { initTimeline } from "./timeline.ts";

export async function start(ctx: FlatStartContext): Promise<void> {
  const { cfg, canvas } = ctx;
  const R = ctx.region;
  const root = document.documentElement;
  const stage = document.getElementById("stage")!;
  // The optional parts this embed shows load alongside the first texture (see loadParts).
  const { kitP, pinsP, insetP } = loadParts(ctx);
  // Vector base maps: the vector renderer and the vector map load alongside too (the texture shows until they're in).
  const vectorP = cfg.vector ? import("./vector-map.ts") : null;
  vectorP?.catch(() => {});
  /** The vector map's layer, once loaded: drawn under the canvas instead of the map image. */
  let vflat: import("./vector-map.ts").VectorFlat | null = null;
  // Overlays, observers and listeners are mounted only once the first texture has decoded: if it fails, boot.ts swaps
  // in a static image, and nothing of the viewer may be left running on top of it.
  const [firstImg, kit] = await Promise.all([ctx.firstTexture.then(decodeImg), kitP]);
  initTimeline(stage, ctx.cfg, R);
  const g = canvas.getContext("2d", { alpha: true })!;
  const aspect = cfg.aspect ?? 2;
  const ky = 2 / aspect;
  const mobile = isMobileDevice();
  const dpr = () => Math.min(window.devicePixelRatio || 1, mobile ? 1.5 : 2);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const size = () => ({ w: Math.max(1, stage.clientWidth), h: Math.max(1, stage.clientHeight) });

  let reg: RegionData | null = null;
  /** How to paint the region (colours, overlapping layers, borders), worked out once per region rather than per frame. */
  let spec: PaintLayer[] | null = null;
  let labelAt: LabelPoint[] = [];
  /** Map pins (?pins=…). */
  let pinLayer: PinLayer | null = null;
  /** Which stacked regions are shown; the pins of a region that is switched off hide with it. */
  const visible = kit?.makeVisibility() ?? null;
  const regionOff = (id: string) => !!visible?.hidden.has(id);
  let lock: Lock | null = null;
  /** The locator inset (region embeds), made once the view is up. */
  let inset: Inset | null = null;
  /** The reader moved the view this visit (so live updates and resizes don't yank it back). */
  let touched = false;

  /* ── Framing: same flatFit as the boot script's poster, so the crossfade lines up ── */
  const topReg = (): RegionData | null => (reg?.members ? reg.members[reg.members.length - 1] : reg);
  let bounds: [number, number, number, number] = R?.bounds ?? [-180, -90, 180, 90];
  let customFramed = false;
  const home = (): FlatView => {
    const { w, h } = size();
    const v = flatFit(bounds, aspect, w, h, customFramed ? 0 : undefined);
    if (R?.explicit.lon) v.cx = cfg.lon;
    if (R?.explicit.lat) v.cy = cfg.lat;
    if (R?.explicit.zoom) v.k = clamp(v.k * cfg.zoom, flatMinK(aspect, w, h), FLAT_K_MAX);
    return v;
  };
  const view: FlatView = home();
  let ease: { from: FlatView; to: FlatView; t0: number } | null = null;

  const sx = (lon: number, w: number) => (lon - view.cx) * view.k + w / 2;
  const sy = (lat: number, h: number) => (view.cy - lat) * view.k * ky + h / 2;
  const limit = () => {
    const { w, h } = size();
    view.k = clamp(view.k, flatMinK(aspect, w, h), FLAT_K_MAX);
    // Keep some of the map on screen vertically; horizontally it repeats forever.
    view.cy = clamp(view.cy, -90, 90);
    if (view.cx > 540 || view.cx < -540) view.cx = wrapLonHalfOpen(view.cx);
  };

  /* ── Globe positions (the ruler, routes and the region card): the padded, shifted map image maps onto them ── */
  const frame = () => ({ north: cfg.north, south: cfg.south, shift: cfg.shift });
  const pickGlobe = (x: number, y: number): Position | null => {
    const { w, h } = size();
    const lat = view.cy - (y - h / 2) / (view.k * ky);
    if (lat > 90 || lat < -90) return null;
    return imageToGlobe([view.cx + (x - w / 2) / view.k, lat], frame());
  };
  const projectGlobe = (p: Position, nearX?: number) => {
    const { w, h } = size();
    const [lon, lat] = globeToImage(p, frame());
    let x = sx(lon + 360 * Math.round((view.cx - lon) / 360), w);
    const span = 360 * view.k;
    if (nearX !== undefined) x += span * Math.round((nearX - x) / span);
    return { x, y: sy(lat, h), ok: true };
  };
  const ruler = lazyRuler(cfg, { canvas, stage, pick: pickGlobe, project: projectGlobe });
  // Slots with a world radius: fetch the ruler now, in the background, so a press opens it at once.
  ruler.warm();

  /** Routes (?routes=…): lines over the map, under the pins; loaded only when asked. */
  let routeLayer: RouteLayer | null = null;
  loadRoutes(cfg, { canvas, stage, project: projectGlobe, span: () => 360 * view.k, regionOff }, (l) => ((routeLayer = l), schedule()));

  // Region embeds: clicking a part opens a card with its facts (not in the admin preview, whose region isn't built yet).
  const card =
    kit && cfg.slug !== "preview"
      ? kit.setupRegionCard(cfg, {
      project: (p, nearX) => projectGlobe(imageToGlobe(p, frame()), nearX),
      canvas,
      stage,
      region: () => reg,
      pick(x, y) {
        const { w, h } = size();
        const lat = view.cy - (y - h / 2) / (view.k * ky);
        // The map repeats sideways: the same longitude on every copy, as the globe's pick gives.
        return lat > 90 || lat < -90 ? null : [wrapLonHalfOpen(view.cx + (x - w / 2) / view.k), lat];
      },
    })
      : null;

  /* ── Render on demand ── */
  let raf = 0;
  /** The canvas lost its backing store (see the contextlost listener below): nothing renders until it's back. */
  let contextLost = false;
  /** A drag that hasn't ended rests: the region is painted for the view it left. */
  let panSettled = false;
  let panTimer = 0;
  /** The region layer, repainted only when it changes (see region-cache.ts). */
  const regionLayer = makeRegionLayer(() => schedule());
  /** A wheel or pinch zoom is under way: the region layer is scaled rather than repainted until it settles. */
  let zooming = false;
  let zoomTimer = 0;
  const zoomed = () => {
    zooming = true;
    window.clearTimeout(zoomTimer);
    zoomTimer = window.setTimeout(() => {
      zooming = false;
      schedule();
    }, 140);
  };
  function render(): void {
    raf = 0;
    if (ease) {
      const k = Math.min(1, (performance.now() - ease.t0) / RELOCK_MS);
      const e = k * k * (3 - 2 * k);
      view.cx = ease.from.cx + (ease.to.cx - ease.from.cx) * e;
      view.cy = ease.from.cy + (ease.to.cy - ease.from.cy) * e;
      view.k = ease.from.k * Math.pow(ease.to.k / ease.from.k, e);
      if (k >= 1) {
        // Land exactly on the selected position.
        Object.assign(view, ease.to);
        ease = null;
      } else schedule();
    }
    const { w, h } = size();
    const d = dpr();
    if (canvas.width !== Math.round(w * d) || canvas.height !== Math.round(h * d)) {
      canvas.width = Math.round(w * d);
      canvas.height = Math.round(h * d);
    }
    // Dragging a view with a region on it: repainting every part each move is the slow part, so the painted layer is
    // moved along with the map, and painted again when the pointer rests for a moment or is let go.
    const dragging = panning() && pointers.size === 1 && !panSettled && !!reg;
    window.clearTimeout(panTimer);
    if (dragging)
      panTimer = window.setTimeout(() => {
        panSettled = true;
        schedule();
      }, 140);
    else panSettled = false;
    tiles.refresh();
    paintMap(w, h, d, zooming || dragging);
    vflat?.render({ cx: view.cx, cy: view.cy, k: view.k, ky, w, h, offsets: mapOffsets(w) }, panning() || zooming || !!ease);
    paintOverlays(w, h);
    if (!vflat) {
      if (!dragging) maybeUpgrade();
      tiles.update(view, ky, size);
    }
  }
  /** Copies of the map (and the region) left and right of the main one, as many as the view needs, in degrees. */
  function mapOffsets(w: number): number[] {
    const span = 360 * view.k;
    const offsets: number[] = [];
    const first = Math.floor((0 - sx(-180, w)) / span);
    const last = Math.floor((w - sx(-180, w)) / span);
    for (let n = first; n <= last; n++) offsets.push(n * 360);
    return offsets;
  }
  /** `moving`: the view is on its way somewhere, so the region's painted layer will do. */
  function paintMap(w: number, h: number, d: number, moving: boolean): void {
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, w, h);
    const span = 360 * view.k;
    const top = sy(90, h);
    const height = 180 * view.k * ky;
    const offsets = mapOffsets(w);
    const img = textures.img();
    const tr = topReg();
    const blend = tr?.fillBlend;
    // A vector map is drawn by its own layer under the canvas.
    if (img && !vflat) {
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = "high";
      const filt = kit ? kit.basemapFilter(tr?.basemapStyle, tr?.basemapBrightness, blend) : "none";
      if (filt !== "none") g.filter = filt;
      for (const off of offsets) g.drawImage(img, sx(-180 + off, w), top, span, height);
      tiles.draw(g, sx, w, h, offsets, span, top, height);
      if (filt !== "none") g.filter = "none";
    }
    if (grid.on()) grid.draw(w, h, offsets);
    if (reg && spec && kit) {
      const s = spec;
      const dim = !!R?.dim;
      if (blend === "tint" || blend === "multiply") {
        // Direct compositing lets tint/multiply interact with the actual terrain pixels underneath.
        const all = [offsets[0] - 360, ...offsets, offsets[offsets.length - 1] + 360];
        kit.paintLayerStack(g, s, (lon) => sx(lon, w), (lat) => sy(lat, h), all, { lineWidth: 1.2, dim, fillBlend: blend }, { w, h });
      } else if (!moving || !regionLayer.blit(g, view, s, dim, canvas.width, canvas.height, d, ky)) {
        // A region may unwrap up to 180° either side of its first vertex, so draw one copy more each way.
        const all = [offsets[0] - 360, ...offsets, offsets[offsets.length - 1] + 360];
        regionLayer.draw(g, { spec: s, dim, cx: view.cx, cy: view.cy, k: view.k, w: canvas.width, h: canvas.height, d }, (lg) =>
          kit.paintLayerStack(lg, s, (lon) => sx(lon, w), (lat) => sy(lat, h), all, { lineWidth: 1.2, dim }, { w, h }),
        );
      }
      g.setTransform(d, 0, 0, d, 0, 0);
    }
  }
  function paintOverlays(w: number, h: number): void {
    const unlocked = !lock?.locked;
    const zoomRatio = view.k / Math.max(1e-4, home().k);
    if (kit) labelAt.forEach((pt, i) => {
      // The copy of the label point nearest the middle of the view.
      const shift = 360 * Math.round((view.cx - pt.at[0]) / 360);
      const { x, y, fit } = kit.labelOnScreen(pt, ([lon, lat]) => ({ x: sx(lon + shift, w), y: sy(lat, h) }));
      const anchor =
        pt.leader && pt.anchor
          ? { x: sx(pt.anchor[0] + 360 * Math.round((view.cx - pt.anchor[0]) / 360), w), y: sy(pt.anchor[1], h) }
          : null;
      labels?.place(i, x, y, x >= 0 && x <= w && y >= 0 && y <= h, fit, anchor);
    });
    ruler.redraw();
    routeLayer?.redraw();
    card?.redraw();
    pinLayer?.setZoomContext?.({ zoomRatio, unlocked });
    pinLayer?.place(([plon, plat]) => {
      const x = sx(plon + 360 * Math.round((view.cx - plon) / 360), w);
      const y = sy(plat, h);
      return { x, y, visible: x >= -12 && x <= w + 12 && y >= -12 && y <= h + 12 };
    });
    inset?.update();
    labels?.settle(stage, { unlocked, zoomRatio });
  }
  function schedule(): void {
    if (!raf && !contextLost) raf = requestAnimationFrame(render);
  }
  /*
   * The browser can drop a 2D canvas's backing store too (GPU reset, memory pressure): it goes blank, so show the poster
   * until it is restored, then repaint everything. No preventDefault here: on a 2D canvas that would stop the restore.
   */
  canvas.addEventListener("contextlost", () => {
    contextLost = true;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    root.classList.remove("ready");
    root.dataset.context = "lost";
  });
  canvas.addEventListener("contextrestored", () => {
    contextLost = false;
    delete root.dataset.context;
    // The restored canvas is blank: a full repaint.
    if (zoomTimer) clearTimeout(zoomTimer);
    zoomTimer = 0;
    zooming = false;
    regionLayer.clear();
    schedule();
    requestAnimationFrame(() => {
      if (!contextLost) root.classList.add("ready");
    });
  });

  /* ── Textures and tiles: flat-textures.ts ── */
  const textures = createFlatTextures({ cfg, root, mobile, dpr, view, ky, size, schedule });
  const { tiles, maybeUpgrade } = textures;

  /* ── Input: direct manipulation only, while unlocked (flat-input.ts) ── */
  const { pointers, panning } = createFlatInput({
    canvas,
    view,
    ky,
    size,
    limit,
    locked: () => !!lock?.locked,
    takeOver: () => {
      ease = null;
      touched = true;
    },
    zoomed,
    schedule,
  });

  /* ── Controls: the grid button and its drawing in flat-grid.ts ── */
  const grid = createFlatGrid({ g, cfg, sx, sy, schedule });
  const btnFs = document.getElementById("btn-fs") as HTMLButtonElement | null;
  setupFullscreen(btnFs);

  const goHome = (animate: boolean) => {
    const to = home();
    // Pan the short way round.
    to.cx = view.cx + ((((to.cx - view.cx + 180) % 360) + 360) % 360) - 180;
    if (!animate || reduced.matches) {
      Object.assign(view, to);
      ease = null;
    } else ease = { from: { ...view }, to, t0: performance.now() };
    schedule();
  };

  /** A cluster of pins was clicked: zoom in on them (false when the view can't zoom in any further). */
  const zoomToPins = (pts: [number, number][]): boolean => {
    const { w, h } = size();
    const lons = pts.map(([lon]) => lon + 360 * Math.round((view.cx - lon) / 360));
    const lats = pts.map(([, lat]) => lat);
    const dw = Math.max(...lons) - Math.min(...lons);
    const dh = Math.max(...lats) - Math.min(...lats);
    const fit = Math.min((w * 0.6) / Math.max(dw, 1e-3), (h * 0.6) / (Math.max(dh, 1e-3) * ky));
    const k = clamp(Math.max(fit, view.k * 1.8), flatMinK(aspect, w, h), FLAT_K_MAX);
    if (k < view.k * 1.05) return false;
    const to = { ...view, cx: (Math.max(...lons) + Math.min(...lons)) / 2, cy: (Math.max(...lats) + Math.min(...lats)) / 2, k };
    touched = true;
    if (reduced.matches) Object.assign(view, to);
    else ease = { from: { ...view }, to, t0: performance.now() };
    schedule();
    return true;
  };
  void pinsP
    ?.then(async (m) => {
      const syncPinStyle = () => {
        const tr = topReg();
        if (tr) pinLayer?.setStyle?.(tr.pinStyle, !!tr.legendUnified);
      };
      // The admin preview gets its pins from the admin page (only there: a published embed has no one to ask).
      if (cfg.slug === "preview")
        return m.watchPreviewPins(stage, canvas, (l) => {
          pinLayer = l;
          syncPinStyle();
          schedule();
        }, zoomToPins, regionOff);
      const l = await m.setupPins(stage, canvas, cfg.slug, location.search, cfg.pins, zoomToPins, cfg.pinWords, regionOff, ctx.firstPins);
      if (!l) return;
      pinLayer = l;
      syncPinStyle();
      schedule();
    })
    .catch(() => {});
  const labels = kit ? kit.makeLabels(stage) : null;
  const regionKey = kit ? kit.makeLegend(stage) : null;
  regionKey?.onLayout(schedule);
  // The legend opening, collapsing or resizing changes what labels must stay clear of: lay them out again.
  const keyBox = stage.querySelector(".rstack");
  if (keyBox) new ResizeObserver(() => schedule()).observe(keyBox);
  if (R && kit && visible) {
    lock = kit.setupLock(canvas, R.lock, (locked) => {
      if (!locked) return;
      pointers.clear();
      goHome(true);
    });
    let full: RegionData | null = null;
    const setRegion = (whole: RegionData) => {
      full = whole;
      const r = visible.of(whole);
      reg = r;
      const tr = topReg();
      spec = kit.regionPaintLayers(r);
      regionKey?.setPosition(tr?.legendPosition);
      regionKey?.setUnified(!!tr?.legendUnified);
      regionKey?.set(R.key ? kit.mainLegendRows(r, visible) : [], r.legendTitle, R.key && kit.hasContestedLayers(spec));
      pinLayer?.setStyle?.(tr?.pinStyle, !!tr?.legendUnified);
      const pts = (R.label ?? r.label) ? kit.regionLabelPoints(r, R.label === true) : [];
      labelAt = pts;
      labels?.set(pts);
    };
    const fitTo = (r: RegionData, animate: boolean, focus = -1) => {
      // Same bounds the page generator inlines, recomputed (the admin preview has no index).
      const own = r.members ? r.members[r.members.length - 1] : r;
      const part = focus >= 0 ? polygonsOf(own.geometry)[focus] : undefined;
      if (focus < 0 && own.frame) {
        bounds = own.frame;
        customFramed = true;
      } else {
        bounds = geometryBounds(part ? { type: "Polygon", coordinates: part } : r.geometry);
        customFramed = false;
      }
      goHome(animate);
    };
    const layerBar = kit.layerSwitches(R, regionKey, visible, () => (setRegion(full!), schedule()));
    void R.data.then((r) => {
      if (!r) {
        kit.regionNote("Map not found");
        lock?.remove();
        return schedule();
      }
      layerBar.init(r);
      setRegion(r);
      const own = r.members ? r.members[r.members.length - 1] : r;
      if (own.frame && !touched) {
        bounds = own.frame;
        customFramed = true;
        goHome(false);
      } else if (!R.fitted && !touched) {
        fitTo(r, false);
      }
      schedule();
    });
    R.subscribe?.((r, centre, focus) => {
      layerBar.update(r);
      setRegion(r);
      if (centre) fitTo(r, true, focus);
      schedule();
    });
  }

  new ResizeObserver(() => {
    if (lock?.locked || !touched) Object.assign(view, home());
    limit();
    schedule();
  }).observe(stage);
  onDensityChange(schedule);

  // Back/forward cache: a restored page starts fresh, like a new visit.
  window.addEventListener("pageshow", (e) => {
    if (!e.persisted) return;
    if (zoomTimer) clearTimeout(zoomTimer);
    zoomTimer = 0;
    zooming = false;
    lock?.set(R!.lock);
    pointers.clear();
    touched = false;
    grid.set(cfg.grid);
    goHome(false);
  });

  // Admin preview: padding and prime meridian move the grid live (the flat map itself is never padded or shifted).
  window.addEventListener("message", (e: MessageEvent<PreviewMessage>) => {
    if (e.origin !== location.origin || e.source !== window.parent || e.data?.type !== "wge-preview") return;
    const d = e.data;
    const num = (v: unknown, lo: number, hi: number, cur: number) => (typeof v === "number" && Number.isFinite(v) ? clamp(v, lo, hi) : cur);
    cfg.north = num(d.north, 0, 49, cfg.north);
    cfg.south = num(d.south, 0, 49, cfg.south);
    cfg.shift = num(d.shift, -180, 180, cfg.shift);
    if (typeof d.grid === "boolean") {
      grid.set(d.grid);
    }
    schedule();
  });

  textures.setFirst(firstImg, cfg.textures[0].w);
  void vectorP
    ?.then(async (m) => {
      const map = await m.loadVectorMap(ctx.firstVector, cfg.vector!);
      if (!map) return;
      vflat = m.createVectorFlat(stage, canvas, map, dpr);
      root.dataset.vector = "on";
      markHires(root);
      schedule();
    })
    .catch((e) => console.warn("[wge] vector map failed, keeping the image", e));
  root.dataset.tex = String(textures.imgW());
  render();
  showInteractive({
    root,
    contextLost: () => contextLost,
    insetP,
    inset: { stage, canvas, cfg, region: R, firstTexture: ctx.firstTexture, frame, view: () => ({ kind: "flat", cx: view.cx, cy: view.cy, k: view.k, ky, ...size() }) },
    onInset: (i) => {
      inset = i;
      schedule();
    },
  });
}
