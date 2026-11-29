/**
 * The flat (2D) viewer for view=flat. No Three.js: a canvas that draws the map image in its own
 * frame, cropped to the region with a margin, with the region filled and outlined on top. It wraps
 * horizontally, so regions across the antimeridian are drawn whole.
 *
 * Motion model, same as the globe: no inertia or drift, nothing persists, pageshow.persisted resets.
 * Region embeds start locked on the region; unlocked, drag pans and wheel/pinch zoom.
 */
import { clamp, clampPadding } from "../shared/params.ts";
import { geometryBounds, globeToImage, imageToGlobe, polygonsOf } from "../shared/geo.ts";
import { FLAT_K_MAX, flatFit, flatMinK, regionLabelPoints, type FlatView, type LabelPoint, type RegionData } from "../shared/region.ts";
import { paintLayerStack, type PaintLayer } from "../shared/raster.ts";
import { hasContestedLayers, regionPaintLayers } from "../shared/region-paint.ts";
import { deviceLimit, nextTier } from "../shared/tiers.ts";
import { TILE_BUDGET, TileCache, levelFor, tileRect, tilesAt, tileUrl } from "../shared/tiles.ts";
import type { FlatStartContext, PreviewMessage } from "./contract.ts";
import { setupRegionCard } from "./region-card.ts";
import { setupRuler } from "./ruler.ts";
import { RELOCK_MS, labelOnScreen, makeLabels, makeLegend, makeVisibility, regionNote, setupLayers, setupLock, mainLegendRows, type Lock } from "./region-ui.ts";
import { setupPins, watchPreviewPins, type PinLayer } from "./pins.ts";

type Img = ImageBitmap | HTMLImageElement;

async function decode(blob: Blob): Promise<Img> {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(blob);
    } catch {
      /* fall through */
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function start(ctx: FlatStartContext): Promise<void> {
  const { cfg, canvas } = ctx;
  const R = ctx.region;
  const root = document.documentElement;
  const stage = document.getElementById("stage")!;
  const g = canvas.getContext("2d", { alpha: true })!;
  const aspect = cfg.aspect ?? 2;
  const ky = 2 / aspect;
  const mobile = /Android|iPhone|iPad|iPod|webOS/i.test(navigator.userAgent) || (matchMedia("(pointer: coarse)").matches && !matchMedia("(any-pointer: fine)").matches);
  const dpr = () => Math.min(window.devicePixelRatio || 1, mobile ? 1.5 : 2);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const size = () => ({ w: Math.max(1, stage.clientWidth), h: Math.max(1, stage.clientHeight) });

  let img: Img | null = null;
  let imgW = 0;
  let reg: RegionData | null = null;
  /** How to paint the region (colours, overlapping layers, borders), worked out once per region rather than per frame. */
  let spec: PaintLayer[] | null = null;
  let labelAt: LabelPoint[] = [];
  /** Map pins (?pins=…). */
  let pinLayer: PinLayer | null = null;
  let gridOn = cfg.grid;
  let lock: Lock | null = null;
  /** The reader moved the view this visit (so live updates and resizes don't yank it back). */
  let touched = false;

  /* ── Framing: same flatFit as the boot script's poster, so the crossfade lines up ── */
  let bounds: [number, number, number, number] = R?.bounds ?? [-180, -90, 180, 90];
  const home = (): FlatView => {
    const { w, h } = size();
    const v = flatFit(bounds, aspect, w, h);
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
    if (view.cx > 540 || view.cx < -540) view.cx = ((((view.cx + 180) % 360) + 360) % 360) - 180;
  };

  /* ── Ruler: points live on the globe, so the padded, shifted map image maps onto them ── */
  const frame = () => ({ north: cfg.north, south: cfg.south, shift: cfg.shift });
  const ruler = setupRuler(cfg, {
    canvas,
    stage,
    pick(x, y) {
      const { w, h } = size();
      const lat = view.cy - (y - h / 2) / (view.k * ky);
      if (lat > 90 || lat < -90) return null;
      return imageToGlobe([view.cx + (x - w / 2) / view.k, lat], frame());
    },
    project(p, nearX) {
      const { w, h } = size();
      const [lon, lat] = globeToImage(p, frame());
      let x = sx(lon + 360 * Math.round((view.cx - lon) / 360), w);
      const span = 360 * view.k;
      if (nearX !== undefined) x += span * Math.round((nearX - x) / span);
      return { x, y: sy(lat, h), ok: true };
    },
  });

  // Region embeds: clicking a part opens a card with its facts (not in the admin preview, whose region isn't built yet).
  const card =
    R && cfg.slug !== "preview"
      ? setupRegionCard(cfg, {
      project: (p, nearX) => ruler.project(imageToGlobe(p, frame()), nearX),
      canvas,
      stage,
      region: () => reg,
      pick(x, y) {
        const { w, h } = size();
        const lat = view.cy - (y - h / 2) / (view.k * ky);
        return lat > 90 || lat < -90 ? null : [view.cx + (x - w / 2) / view.k, lat];
      },
    })
      : null;

  /* ── Render on demand ── */
  let raf = 0;
  let panning = false;
  let panSettled = false;
  let panTimer = 0;
  let panSnap: HTMLCanvasElement | null = null;
  let drawnView: { cx: number; cy: number; k: number; w: number; h: number } | null = null;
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
    // Dragging a view with a region on it: repainting every part each move is the slow part, so the last frame is
    // slid across the canvas and the real repaint happens when the pointer rests for a moment or is let go.
    const slide = panning && pointers.size === 1 && !panSettled && !ease && drawnView && drawnView.k === view.k && drawnView.w === canvas.width && drawnView.h === canvas.height && !!reg && Math.abs(drawnView.cx - view.cx) <= 360;
    if (slide) {
      if (!panSnap) {
        panSnap = document.createElement("canvas");
        panSnap.width = canvas.width;
        panSnap.height = canvas.height;
        panSnap.getContext("2d")!.drawImage(canvas, 0, 0);
      }
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, canvas.width, canvas.height);
      g.drawImage(panSnap, Math.round((drawnView!.cx - view.cx) * view.k * d), Math.round((view.cy - drawnView!.cy) * view.k * ky * d));
      window.clearTimeout(panTimer);
      panTimer = window.setTimeout(() => {
        panSettled = true;
        schedule();
      }, 140);
    } else {
      window.clearTimeout(panTimer);
      panSettled = false;
      panSnap = null;
      const top = wantTileLevel();
      tileTop = top ? tileLevels.indexOf(top) : -1;
      paintMap(w, h, d);
      drawnView = { cx: view.cx, cy: view.cy, k: view.k, w: canvas.width, h: canvas.height };
    }
    paintOverlays(w, h);
    if (!slide) maybeUpgrade();
    maybeTiles();
  }
  function paintMap(w: number, h: number, d: number): void {
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, w, h);
    const span = 360 * view.k;
    const top = sy(90, h);
    const height = 180 * view.k * ky;
    // Copies of the map (and the region) left and right of the main one, as many as the view needs.
    const offsets: number[] = [];
    const first = Math.floor((0 - sx(-180, w)) / span);
    const last = Math.floor((w - sx(-180, w)) / span);
    for (let n = first; n <= last; n++) offsets.push(n * 360);
    if (img) {
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = "high";
      for (const off of offsets) g.drawImage(img, sx(-180 + off, w), top, span, height);
      drawTiles(w, h, offsets, span, top, height);
    }
    if (gridOn) drawGrid(w, h, offsets);
    if (reg && spec) {
      // A region may unwrap up to 180° either side of its first vertex, so draw one copy more each way.
      const all = [offsets[0] - 360, ...offsets, offsets[offsets.length - 1] + 360];
      paintLayerStack(g, spec, (lon) => sx(lon, w), (lat) => sy(lat, h), all, {
        lineWidth: 1.2,
        dim: !!R?.dim,
      }, { w, h });
    }
  }
  function paintOverlays(w: number, h: number): void {
    labelAt.forEach((pt, i) => {
      // The copy of the label point nearest the middle of the view.
      const shift = 360 * Math.round((view.cx - pt.at[0]) / 360);
      const { x, y, fit } = labelOnScreen(pt, ([lon, lat]) => ({ x: sx(lon + shift, w), y: sy(lat, h) }));
      labels?.place(i, x, y, x >= 0 && x <= w && y >= 0 && y <= h, fit);
    });
    ruler.redraw();
    card?.redraw();
    pinLayer?.place(([plon, plat]) => {
      const x = sx(plon + 360 * Math.round((view.cx - plon) / 360), w);
      const y = sy(plat, h);
      return { x, y, visible: x >= -12 && x <= w + 12 && y >= -12 && y <= h + 12 };
    });
    labels?.settle(stage);
  }
  function schedule(): void {
    if (!raf) raf = requestAnimationFrame(render);
  }

  /** The globe's grid (15°, after padding and shift), drawn where it falls on the map image. */
  function drawGrid(w: number, h: number, offsets: number[]): void {
    const { north, south } = clampPadding(cfg.north, cfg.south);
    const f = { north, south, shift: cfg.shift };
    g.save();
    g.lineWidth = 1;
    for (let lat = -75; lat <= 75; lat += 15) {
      const il = globeToImage([0, lat], f)[1];
      if (il < -90 || il > 90) continue;
      g.strokeStyle = lat === 0 ? "rgba(232,196,74,.7)" : lat % 30 === 0 ? "rgba(201,169,78,.35)" : "rgba(201,169,78,.18)";
      g.beginPath();
      g.moveTo(0, sy(il, h));
      g.lineTo(w, sy(il, h));
      g.stroke();
    }
    for (let lon = -180; lon < 180; lon += 15) {
      const x0 = globeToImage([lon, 0], f)[0];
      g.strokeStyle = lon === 0 ? "rgba(232,80,80,.6)" : lon % 30 === 0 ? "rgba(201,169,78,.35)" : "rgba(201,169,78,.18)";
      for (const off of [...offsets, offsets[offsets.length - 1] + 360]) {
        const x = sx(x0 + off, w);
        g.beginPath();
        g.moveTo(x, sy(90, h));
        g.lineTo(x, sy(-90, h));
        g.stroke();
      }
    }
    g.restore();
  }

  /* ── Textures: the 1024 the boot script already fetched, then 2048, or 4096 when the crop is small on a
   * big screen, and 8192 when zoomed in further on a desktop, always after the 4096 has shown (see nextTier). ── */
  let loading = false;
  const failedTiers = new Set<number>();
  let texLimit = deviceLimit(mobile);
  function maybeUpgrade(): void {
    if (loading || !img) return;
    const needPx = 360 * view.k * dpr();
    const want = needPx > 5200 ? 8192 : needPx > 2600 && !mobile ? 4096 : 2048;
    const pick = nextTier(cfg.textures, imgW, want, texLimit);
    if (!pick) return;
    loading = true;
    void fetch(pick.url)
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.blob();
      })
      .then(decode)
      .then((next) => {
        const old = img;
        img = next;
        imgW = pick.w;
        if (old && "close" in old) old.close();
        loading = false;
        root.dataset.state = "hires";
        root.dataset.tex = String(pick.w);
        schedule(); // the render calls maybeUpgrade again: the next stage (8192 after 4096), if this view wants it
      })
      .catch((e) => {
        console.warn("[wge] texture upgrade failed", pick.w, e);
        root.dataset.texError = String(pick.w);
        loading = false;
        if (failedTiers.has(pick.w)) {
          texLimit = Math.min(texLimit, pick.w - 1); // failed twice: cap below this size
          root.dataset.state = "hires";
        } else {
          failedTiers.add(pick.w); // a transient failure (network, memory under load) gets one retry
          setTimeout(schedule, 1500);
        }
      });
  }

  /* ── Tiles past 8192 (16384, then 32768), only those under the view; see shared/tiles.ts ── */
  const tileLevels = cfg.tiles ?? [];
  type FlatTile = { img: Img; level: number; c: number; r: number };
  const tileCache = new TileCache<FlatTile>(TILE_BUDGET, (t) => "close" in t.img && t.img.close());
  const tileKey = (l: number, c: number, r: number) => `${l}:${c}:${r}`;
  const tileFlight = new Set<string>();
  const TILE_PARALLEL = 4;
  let tilesOff = false;
  let tileTop = -1;
  const wantTileLevel = () => (tileLevels.length && imgW >= 8192 && texLimit >= 8192 ? levelFor(tileLevels, 360 * view.k * dpr()) : undefined);
  function drawTiles(w: number, h: number, offsets: number[], span: number, top: number, height: number): void {
    if (tileTop < 0) return;
    const shown = [...tileCache.entries()].map(([, t]) => t).filter((t) => t.level <= tileTop).sort((a, b) => a.level - b.level);
    for (const t of shown) {
      const [u0, v0, u1, v1] = tileRect(tileLevels[t.level], t.c, t.r);
      const y = top + v0 * height;
      const th = (v1 - v0) * height;
      if (y > h || y + th < 0) continue;
      for (const off of offsets) {
        const x = sx(-180 + off, w) + u0 * span;
        const tw = (u1 - u0) * span;
        if (x > w || x + tw < 0) continue;
        g.drawImage(t.img, x, y, tw, th);
      }
    }
  }
  function maybeTiles(): void {
    const top = wantTileLevel();
    tileTop = top ? tileLevels.indexOf(top) : -1;
    if (!top || tilesOff) return;
    const { w, h } = size();
    const pts: [number, number][] = [];
    const steps = [-0.15, 0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6, 1, 1.15];
    for (const [fx, fy] of [[0.5, 0.5], ...steps.flatMap((a) => steps.map((b) => [a, b]))]) {
      const lon = view.cx + (fx * w - w / 2) / view.k;
      const lat = view.cy - (fy * h - h / 2) / (view.k * ky);
      if (lat > 90 || lat < -90) continue;
      pts.push([(lon + 180) / 360, (90 - lat) / 180]);
    }
    // Lower levels first: the 16384 tiles show while the 32768 ones load.
    const need: [number, number, number][] = [];
    for (let li = 0; li <= tileTop; li++) for (const [c, r] of tilesAt(tileLevels[li], pts)) need.push([li, c, r]);
    const missing: [number, number, number][] = [];
    for (const entry of need) {
      if (tileCache.get(tileKey(entry[0], entry[1], entry[2])) === undefined) missing.push(entry);
    }
    if (!missing.length && !tileFlight.size) {
      root.dataset.tiles = String(top.w);
      return;
    }
    const keep = new Set(need.map(([l, c, r]) => tileKey(l, c, r)));
    // Several tiles at once (the round trip, not the decode, is what makes a new area slow to appear).
    for (const [l, c, r] of missing) {
      if (tileFlight.size >= TILE_PARALLEL) break;
      const key = tileKey(l, c, r);
      if (tileFlight.has(key)) continue;
      tileFlight.add(key);
      void fetch(tileUrl(tileLevels[l], c, r))
        .then((res) => {
          if (!res.ok) throw new Error(String(res.status));
          return res.blob();
        })
        .then(decode)
        .then((im) => {
          tileCache.set(key, { img: im, level: l, c, r }, keep);
          tileFlight.delete(key);
          schedule(); // the render calls maybeTiles again for the next ones
        })
        .catch(() => {
          tileFlight.delete(key);
          tilesOff = true; // a broken tile: keep what's there, load no more
        });
    }
  }

  /* ── Input: direct manipulation only, while unlocked ── */
  const pointers = new Map<number, { x: number; y: number }>();
  let pinchDist = 0;
  const pinchDistance = () => {
    const [a, b] = [...pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  const zoomAt = (factor: number, x: number, y: number) => {
    const { w, h } = size();
    const lon = view.cx + (x - w / 2) / view.k;
    const lat = view.cy - (y - h / 2) / (view.k * ky);
    view.k *= factor;
    limit();
    view.cx = lon - (x - w / 2) / view.k;
    view.cy = lat + (y - h / 2) / (view.k * ky);
    limit();
  };
  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  canvas.addEventListener("pointerdown", (e) => {
    if (lock?.locked) return;
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) pinchDist = pinchDistance();
    canvas.style.cursor = "grabbing";
    ease = null;
    touched = true;
  });
  canvas.addEventListener("pointermove", (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    if (pointers.size === 1) {
      panning = true;
      view.cx -= (e.clientX - p.x) / view.k;
      view.cy += (e.clientY - p.y) / (view.k * ky);
      limit();
    }
    p.x = e.clientX;
    p.y = e.clientY;
    if (pointers.size === 2) {
      const d = pinchDistance();
      if (pinchDist > 0 && d > 0) {
        const [a, b] = [...pointers.values()];
        const m = local({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 });
        zoomAt(d / pinchDist, m.x, m.y);
      }
      pinchDist = d;
    }
    schedule();
  });
  const up = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    pinchDist = pointers.size === 2 ? pinchDistance() : 0;
    if (!pointers.size) {
      canvas.style.cursor = "";
      if (panning) {
        panning = false;
        schedule();
      }
    }
  };
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  canvas.addEventListener(
    "wheel",
    (e) => {
      // Locked: no preventDefault, so the page around the embed scrolls.
      if (lock?.locked) return;
      e.preventDefault();
      ease = null;
      touched = true;
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      const m = local(e);
      zoomAt(Math.exp(-dy * 0.0015), m.x, m.y);
      schedule();
    },
    { passive: false },
  );

  /* ── Controls ── */
  const btnGrid = document.getElementById("btn-grid");
  const btnFs = document.getElementById("btn-fs") as HTMLButtonElement | null;
  const legend = document.getElementById("legend");
  const applyGrid = () => {
    btnGrid?.setAttribute("aria-pressed", String(gridOn));
    if (legend) legend.hidden = !(gridOn && cfg.legend);
  };
  applyGrid();
  btnGrid?.addEventListener("click", () => {
    gridOn = !gridOn;
    applyGrid();
    schedule();
  });
  if (btnFs) {
    if (!document.fullscreenEnabled) btnFs.hidden = true;
    btnFs.addEventListener("click", () => {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void root.requestFullscreen().catch(() => {});
    });
  }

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
  void setupPins(stage, canvas, cfg.slug, location.search, cfg.pins, zoomToPins, cfg.pinLegends, cfg.pinGroups).then((l) => {
    if (!l) return;
    pinLayer = l;
    schedule();
  });
  // The admin preview gets its pins from the admin page.
  watchPreviewPins(stage, canvas, (l) => {
    pinLayer = l;
    schedule();
  }, zoomToPins);
  const labels = R ? makeLabels(stage) : null;
  const regionKey = R ? makeLegend(stage) : null;
  // The legend opening, collapsing or resizing changes what labels must stay clear of: lay them out again.
  const keyBox = stage.querySelector(".rstack");
  if (keyBox) new ResizeObserver(() => schedule()).observe(keyBox);
  if (R) {
    lock = setupLock(canvas, R.lock, (locked) => {
      if (!locked) return;
      pointers.clear();
      goHome(true);
    });
    const visible = makeVisibility();
    let full: RegionData | null = null;
    const setRegion = (whole: RegionData) => {
      full = whole;
      const r = visible.of(whole);
      reg = r;
      spec = regionPaintLayers(r);
      regionKey?.set(R.key ? mainLegendRows(r, visible) : [], r.legendTitle, R.key && hasContestedLayers(spec));
      const pts = (R.label ?? r.label) ? regionLabelPoints(r, R.label === true) : [];
      labelAt = pts;
      labels?.set(pts.map((p) => p.text));
    };
    const fitTo = (r: RegionData, animate: boolean, focus = -1) => {
      // Same bounds the page generator inlines, recomputed (the admin preview has no index).
      const ownGeo = r.members ? r.members[r.members.length - 1].geometry : r.geometry;
      const part = focus >= 0 ? polygonsOf(ownGeo)[focus] : undefined;
      bounds = geometryBounds(part ? { type: "Polygon", coordinates: part } : r.geometry);
      goHome(animate);
    };
    let layerKey = "";
    let layerRev = -1;
    void R.data.then((r) => {
      if (!r) {
        regionNote("Region not found");
        lock?.remove();
        return schedule();
      }
      if (R.toggle && regionKey) {
        layerKey = r.members?.map((m) => m.id).join(",") ?? "";
        layerRev = R.layers?.rev ?? -1;
        setupLayers(regionKey, r, visible, () => (setRegion(full!), schedule()), R.layers);
      }
      setRegion(r);
      if (!R.fitted && !touched) fitTo(r, false);
      schedule();
    });
    R.subscribe?.((r, centre, focus) => {
      const k = r.members?.map((m) => m.id).join(",") ?? "";
      if (R.toggle && regionKey && (k !== layerKey || (R.layers?.rev ?? -1) !== layerRev)) {
        layerRev = R.layers?.rev ?? -1;
        layerKey = k;
        setupLayers(regionKey, r, visible, () => (setRegion(full!), schedule()), R.layers);
      }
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

  // Back/forward cache: a restored page starts fresh, like a new visit.
  window.addEventListener("pageshow", (e) => {
    if (!e.persisted) return;
    lock?.set(R!.lock);
    pointers.clear();
    touched = false;
    gridOn = cfg.grid;
    applyGrid();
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
      gridOn = d.grid;
      applyGrid();
    }
    schedule();
  });

  img = await decode(await ctx.firstTexture);
  imgW = cfg.textures[0].w;
  root.dataset.tex = String(imgW);
  render();
  requestAnimationFrame(() => {
    root.classList.add("ready");
    if (root.dataset.state !== "hires") root.dataset.state = "interactive"; // a texture upgrade may already have finished
    performance.mark("wge-interactive");
  });
}
