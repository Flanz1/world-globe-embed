/**
 * The globe's region overlay: the region rasterised into the same equirectangular UV space as the map, on a patch of
 * the map's sphere band round the region (see overlay-patch.ts) or, where a patch won't do, on all of it, with the same
 * padding and shift, painted off the main thread by overlay-worker.ts (or on this thread when workers can't), plus the
 * region's visibility switches, labels and legend. globe.ts creates it once the first texture has decoded and passes the
 * state it owns (band, shift, zoom, the region) as getters; the overlay mesh, its texture and the paint and GPU-upload
 * queues stay private here.
 */
import { ClampToEdgeWrapping, Group, Mesh, MeshBasicMaterial, MeshPhongMaterial, RepeatWrapping, SphereGeometry, SRGBColorSpace, Texture, type Material, type PerspectiveCamera } from "three";
import type { LabelPoint, RegionData } from "../shared/region.ts";
import type { PaintLayer } from "../shared/raster.ts";
import { closeImage } from "./common.ts";
import type { StartContext } from "./contract.ts";
import type { Patch } from "./overlay-patch.ts";

type Kit = typeof import("./region-kit.ts");

const DEG = Math.PI / 180;
/**
 * Region overlay sphere: on the globe's surface, not above it. Any height shows as parallax once zoomed in
 * (at 1.005 the outline sat ~15 px off the map near the screen edges), so the overlay sits at radius 1 and
 * skips the depth test instead; front-face culling still hides the far side of the (convex) sphere.
 */
export const OVERLAY_R = 1;

/**
 * Segments of the globe's sphere, round and down. The map tiles of a close view lie on a denser sphere just above it (see
 * globe-tiles.ts) and the region's outline on its flat facets: too few, and the two part by several pixels towards the
 * edges of the view, however small the embed. Phones get no tiles.
 */
export const globeSegments = (mobile: boolean): [number, number] => (mobile ? [64, 48] : [128, 96]);

/** Border width on screen in CSS pixels (same as the flat map). */
const FLAT_LINE_PX = 1.2;

/** The overlay's paint worker, started early (see spawnOverlayWorker); `failed` if its script didn't load. */
export type EarlyWorker = { wk: Worker; failed: boolean };

/**
 * Starts the region overlay's paint worker (see overlay-worker.ts) without wiring it up yet, so its script loads
 * while the first texture and the region are still on their way. A load error before it is adopted is remembered.
 */
export function spawnOverlayWorker(): { wk: Worker; failed: boolean } | null {
  if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") return null;
  try {
    const early = { wk: new Worker(new URL("./overlay-worker.ts", import.meta.url), { type: "module" }), failed: false };
    early.wk.onerror = () => void (early.failed = true);
    return early;
  } catch {
    return null;
  }
}

/** The overlay's mesh: the sphere band, or the cells of it that `patch` covers (vertex for vertex the band's own). */
export function overlayGeometry(patch: Patch | null, { t0, t1 }: { t0: number; t1: number }, shift: number, wSegs: number, rows: number): SphereGeometry {
  if (!patch) return new SphereGeometry(OVERLAY_R, wSegs, rows, 0, Math.PI * 2, t0, t1 - t0);
  const turn = (deg: number) => (deg / 360) * Math.PI * 2;
  const down = (deg: number) => (deg / 180) * (t1 - t0);
  return new SphereGeometry(OVERLAY_R, patch.cols, patch.rows, turn(patch.west + 180 + shift), turn(patch.east - patch.west), t0 + down(90 - patch.north), down(patch.north - patch.south));
}

export interface GlobeOverlayOptions {
  stage: HTMLElement;
  camera: PerspectiveCamera;
  gl: StartContext["gl"];
  /** The group that turns with the globe: the overlay mesh and its dimmed caps are added to it. */
  world: Group;
  /** The region UI module (null without ?region=). */
  kit: Kit | null;
  R: StartContext["region"];
  device: { mobile: boolean };
  /** Device pixels per CSS pixel the globe is drawn at. */
  dpr: () => number;
  maxTex: number;
  maxAniso: number;
  wSegs: number;
  /** Rows of sphere segments for a band covering `frac` of the sphere's height. */
  rows: (frac: number) => number;
  /** Fills a group with the pole caps outside the band (globe.ts). */
  setCaps: (group: Group, radius: number, mat: Material, t0: number, t1: number, on: boolean) => void;
  /** The map's band (polar angles), after padding. */
  band: () => { t0: number; t1: number };
  /** The map's shift in degrees. */
  shift: () => number;
  /** Largest map texture this device loads (lowered after failed uploads). */
  texLimit: () => number;
  /** The camera's distance from the globe's centre. */
  distance: () => number;
  /** The region as loaded or last streamed from the admin editor. */
  reg: () => RegionData | null;
  /** Texture width that matches the screen (globe.ts). */
  textureWant: () => number;
  /** The paint worker started before the first texture decoded, until the overlay adopts it. */
  earlyWorker: { get: () => EarlyWorker | null; set: (w: EarlyWorker | null) => void };
  /** Asks for a frame. */
  invalidate: () => void;
}

export interface GlobeOverlay {
  /** Which stacked regions are shown (region embeds). */
  visible: ReturnType<Kit["makeVisibility"]> | null;
  labels: ReturnType<Kit["makeLabels"]> | null;
  regionKey: ReturnType<Kit["makeLegend"]> | null;
  /** Where the region's labels go (one per label the labels element shows). */
  labelAt: () => LabelPoint[];
  /** Rebuilds the overlay sphere and its dimmed caps for the current band and shift (no-op before the overlay exists). */
  buildOverlayGeometry: () => void;
  /** Paints the region (and lays out its labels and legend). */
  drawRegion: () => void;
  /** Repaints the overlay with the latest region as soon as the GPU is done with the last upload. */
  repaintSoon: () => void;
  /** After a render: fence the overlay upload, if that render made one. */
  fenceUpload: () => void;
  /** The WebGL context was lost or restored: the upload fence belonged to the old one. */
  dropFence: () => void;
  /** A zoom settled: repaint the overlay if it needs more pixels or thicker or thinner borders (`atRest`: at all; the view is locked). */
  zoomed: (atRest?: boolean) => void;
}

export function createGlobeOverlay(host: GlobeOverlayOptions): GlobeOverlay {
  const { stage, camera, gl, world, kit, R, device, maxTex, maxAniso, wSegs, rows, setCaps, textureWant, invalidate } = host;
  let labelAt: LabelPoint[] = [];
  /** `patch`: what the texture shown covers (null: the whole world), `fill`: see patchArea. `w`, `fine`: see plan(). */
  let overlay: { mesh: Mesh; canvas: HTMLCanvasElement | null; tex: Texture; mat: MeshPhongMaterial; dimCaps: Group; w: number; fine: number; patch: Patch | null; fill: number; worker: Worker | null } | null = null;
  const dimMat = new MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.5, depthWrite: false, depthTest: false });
  const dimOn = () => !!R?.dim;
  const bandRows = () => rows((host.band().t1 - host.band().t0) / Math.PI);
  /** Puts the overlay's mesh and texture where its patch goes for the current band and shift. */
  function place(o: NonNullable<typeof overlay>): void {
    const { t0, t1 } = host.band();
    o.mesh.geometry.dispose();
    o.mesh.geometry = overlayGeometry(o.patch, { t0, t1 }, host.shift(), wSegs, bandRows());
    // The whole world's texture wraps round to follow the shift; a patch's mesh is shifted itself.
    o.tex.wrapS = o.patch ? ClampToEdgeWrapping : RepeatWrapping;
    o.tex.offset.x = o.patch ? 0 : -host.shift() / 360;
    o.tex.repeat.y = o.fill;
    setCaps(o.dimCaps, OVERLAY_R, dimMat, t0, t1, dimOn());
    if (dimOn()) o.dimCaps.traverse((c) => (c.renderOrder = 1.5));
  }
  function buildOverlayGeometry(): void {
    if (!overlay) return;
    place(overlay);
    // A patch lies on the cells of the globe's mesh, which are others now: cut it again.
    if (overlay.patch || painting?.patch) requestPaint();
  }
  /** Shows what was just painted: a paint of another patch moves the mesh along with the texture. */
  function show(o: NonNullable<typeof overlay>, { patch, fill }: { patch: Patch | null; fill: number }): void {
    const moved = !!(patch || o.patch);
    o.patch = patch;
    o.fill = fill;
    if (moved) place(o);
    o.tex.needsUpdate = true;
    o.mesh.visible = true;
    uploadQueued = true;
  }
  /**
   * Width of the world picture when all of it is painted, and the least a patch is cut from. Desktop starts at 4096
   * (borders were visibly soft at 2048 on a normal screen) and goes to 8192 once zoomed in close, matching the 8192
   * map tier. Phones stay at 2048, 4096 when zoomed in.
   */
  function overlayWidth(): number {
    const want = textureWant();
    if (device.mobile) return want >= 4096 && maxTex >= 4096 ? 4096 : 2048;
    if (want >= 6000 && host.texLimit() >= 8192) return 8192;
    return maxTex >= 4096 ? 4096 : 2048;
  }
  function ensureOverlay(): NonNullable<typeof overlay> {
    if (overlay) return overlay;
    const tex = new Texture();
    tex.colorSpace = SRGBColorSpace;
    tex.anisotropy = Math.min(8, maxAniso);
    tex.premultiplyAlpha = true;
    const mat = new MeshPhongMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false, premultipliedAlpha: true, specular: 0x333333, shininess: 15 });
    const mesh = new Mesh(new SphereGeometry(OVERLAY_R, 8, 4), mat);
    mesh.renderOrder = 1.5;
    mesh.visible = false;
    const dimCaps = new Group();
    overlay = { mesh, canvas: null, tex, mat, dimCaps, w: overlayWidth(), fine: screenWidth(), patch: null, fill: 1, worker: adoptOverlayWorker() };
    place(overlay);
    world.add(mesh, dimCaps);
    return overlay;
  }
  /** Allocates or resizes the main-thread fallback canvas only when worker painting is unavailable or fails. */
  function ensureOverlayCanvas(o: NonNullable<typeof overlay>, w: number, h: number): HTMLCanvasElement {
    if (!o.canvas) {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      o.canvas = c;
      o.tex.image = c;
      o.tex.flipY = true;
      o.tex.premultiplyAlpha = true;
      o.tex.dispose();
      uploadedW = uploadedH = 0;
    } else if (o.canvas.width !== w || o.canvas.height !== h) {
      o.canvas.width = w;
      o.canvas.height = h;
      o.tex.dispose();
      uploadedW = uploadedH = 0;
    }
    return o.canvas;
  }
  /** CSS pixels per radian of the globe's surface, at the point under the camera. */
  function screenPxPerRad(): number {
    // At least one pixel tall: a hidden (0-height) embed would make the border width Infinity.
    const fCss = Math.max(1, stage.clientHeight) / 2 / Math.tan((camera.fov * DEG) / 2);
    return fCss / Math.max(0.05, host.distance() - 1);
  }
  /** Width of a world picture with one pixel per device pixel there. */
  const screenWidth = () => 2 * Math.PI * screenPxPerRad() * host.dpr();
  let drawnW = 0;
  let drawnLineW = 0;
  /** Border width in texture pixels, for the whole world at `W` wide, that shows as FLAT_LINE_PX on screen at the current zoom. */
  function overlayLineWidth(W: number): number {
    // Never below one texel: a thinner stroke fades out instead of getting thinner once the texture is magnified.
    return Math.max(1, (FLAT_LINE_PX * (W / (2 * Math.PI))) / screenPxPerRad());
  }
  /** A patch's canvas: no more pixels than the smallest whole-world one, however large the region. */
  const PATCH_LIMITS = { side: Math.min(4096, maxTex), area: device.mobile ? 2048 * 1024 : 4096 * 2048 };
  /**
   * What the next paint covers, the width of the world picture it is cut from, and the border width: as sharp as the
   * screen (`fine`) for a patch and never less than `w`, which is what the whole world is painted at. Dimming covers the
   * whole world.
   */
  function plan(o: NonNullable<typeof overlay>): { patch: Patch | null; W: number; lineWidth: number } {
    const grid = { cols: wSegs, rows: bandRows(), shift: host.shift() };
    const line = overlayLineWidth(o.w);
    // Room for the widest border (its casing and round ends) and its blur in the coarser mip levels.
    const margin = ((4 * line + 8) * 360) / o.w;
    const patch = dimOn() ? null : kit!.patchAround(kit!.paintedBox(spec!), grid, margin);
    const W = patch ? kit!.pictureWidth(patch, grid, o.fine, o.w, PATCH_LIMITS) : o.w;
    // A patch has more pixels for the same border: it and the hatching it scales are as wide on screen either way.
    return { patch, W, lineWidth: (line * W) / o.w };
  }
  /*
   * The overlay is painted by a worker (see overlay-worker.ts), so a repaint (new zoom detail, a layer switch,
   * a live edit) never freezes the page. Without OffscreenCanvas or workers it is painted right here instead.
   */
  function adoptOverlayWorker(): Worker | null {
    const early = host.earlyWorker.get() ?? spawnOverlayWorker();
    host.earlyWorker.set(null);
    if (!early) return null;
    // It failed to load before it was needed: paint on this thread.
    if (early.failed) {
      early.wk.terminate();
      return null;
    }
    try {
      const wk = early.wk;
      wk.onmessage = (e: MessageEvent<{ id: number; bitmap: ImageBitmap }>) => {
        if (!overlay || !painting || e.data.id !== paintSeq) return e.data.bitmap.close();
        const old = overlay.tex.image;
        const { width, height } = e.data.bitmap;
        if (uploadedW && (width !== uploadedW || height !== uploadedH)) overlay.tex.dispose();
        // An ImageBitmap upload ignores flipY / premultiplyAlpha: the worker paints it upside down, and it is premultiplied already.
        overlay.tex.image = e.data.bitmap;
        overlay.tex.flipY = false;
        overlay.tex.premultiplyAlpha = false;
        uploadedW = width;
        uploadedH = height;
        closeImage(old);
        show(overlay, painting);
        painting = null;
        invalidate();
        if (paintWanted) requestPaint();
      };
      wk.onerror = () => {
        // The worker failed to start: fall back to a canvas on this thread.
        if (!overlay || overlay.worker !== wk) return;
        wk.terminate();
        overlay.worker = null;
        const old = overlay.tex.image;
        closeImage(old);
        overlay.tex.image = null;
        overlay.tex.dispose();
        uploadedW = uploadedH = 0;
        overlay.mesh.visible = false;
        painting = null;
        requestPaint();
        invalidate();
      };
      return wk;
    } catch {
      return null;
    }
  }
  let uploadedW = 0;
  let uploadedH = 0;
  let paintSeq = 0;
  /** What the worker is painting now. */
  let painting: { patch: Patch | null; fill: number } | null = null;
  let paintWanted = false;
  let sentLayers: PaintLayer[] | null = null;
  function requestPaint(): void {
    const o = overlay;
    if (!o || !host.reg() || !spec) return;
    const { patch, W, lineWidth } = plan(o);
    const { fill, ...area } = kit!.patchArea(patch, W);
    const dim = dimOn();
    drawnW = W;
    drawnLineW = lineWidth;
    if (!o.worker) {
      const c = ensureOverlayCanvas(o, area.w, area.h);
      const g = c.getContext("2d")!;
      g.clearRect(0, 0, area.w, area.h);
      kit!.paintOverlay(g, spec, W, area, { lineWidth, dim });
      show(o, { patch, fill });
      return;
    }
    // One paint at a time: while one runs, the latest request waits and the ones before it are dropped.
    if (painting) {
      paintWanted = true;
      return;
    }
    painting = { patch, fill };
    paintWanted = false;
    const layers = sentLayers !== spec ? spec : undefined;
    sentLayers = spec;
    o.worker.postMessage({ id: ++paintSeq, W, area, layers, lineWidth, dim });
  }
  function drawRegion(): void {
    const reg = host.reg();
    if (!reg || !kit || !visible) return;
    ensureOverlay();
    // Clashes are worked out once per region (or live update), not per redraw.
    const vis = visible.of(reg);
    if (specFor !== vis) {
      spec = kit.regionPaintLayers(vis);
      specFor = vis;
    }
    requestPaint();
    const top = vis.members ? vis.members[vis.members.length - 1] : vis;
    const pts = (R?.label ?? vis.label) ? kit.regionLabelPoints(vis, R?.label === true) : [];
    labelAt = pts;
    labels?.set(pts);
    regionKey?.setPosition?.(top.legendPosition);
    regionKey?.setUnified?.(!!top.legendUnified);
    regionKey?.set(R?.key ? kit.mainLegendRows(vis, visible) : [], vis.legendTitle, !!R?.key && kit.hasContestedLayers(spec!));
  }
  /*
   * Live repaints (the admin editor streams every edit, undo and redo here) wait until the GPU has finished the
   * previous overlay upload. A whole-world one is up to 8192×4096, so each repaint uploads 128 MB; with software GL a
   * burst of edits queued uploads faster than they were consumed and the GPU process grew to many GB, stalling
   * the page (screenshots and clicks waited minutes). A real GPU finishes within a frame, so this rarely waits.
   */
  let uploadQueued = false;
  let uploadFence: WebGLSync | null = null;
  let repaintWanted = false;
  let repaintTimer = 0;
  const gpuBusy = (): boolean => {
    if (!uploadFence || !(gl instanceof WebGL2RenderingContext)) return false;
    if (gl.isContextLost() || gl.getSyncParameter(uploadFence, gl.SYNC_STATUS) === gl.SIGNALED) {
      gl.deleteSync(uploadFence);
      uploadFence = null;
      return false;
    }
    return true;
  };
  /** After a render that uploaded the overlay: a fence the next live repaint waits for. */
  function fenceUpload(): void {
    if (!uploadQueued) return;
    uploadQueued = false;
    if (!(gl instanceof WebGL2RenderingContext) || uploadFence) return;
    uploadFence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
  }
  /** Repaints the overlay with the latest region as soon as the GPU is done with the last upload. */
  function repaintSoon(): void {
    repaintWanted = true;
    if (repaintTimer) return;
    if (gpuBusy()) {
      repaintTimer = window.setTimeout(() => {
        repaintTimer = 0;
        if (repaintWanted) repaintSoon();
      }, 50);
      return;
    }
    repaintWanted = false;
    drawRegion();
    invalidate();
  }
  /** Which stacked regions are shown (region embeds); the pins and routes of a region that is switched off hide with it. */
  const visible = kit?.makeVisibility() ?? null;
  let spec: PaintLayer[] | null = null;
  let specFor: RegionData | null = null;
  const labels = kit ? kit.makeLabels(stage) : null;
  const regionKey = kit ? kit.makeLegend(stage) : null;
  regionKey?.onLayout(invalidate);
  // The legend opening, collapsing or resizing changes what labels must stay clear of: lay them out again.
  const keyBox = stage.querySelector(".rstack");
  if (keyBox) new ResizeObserver(() => invalidate()).observe(keyBox);

  /** A region overlay re-rasterised to match the zoom (never coarser than it already is, to avoid flapping). */
  function zoomed(atRest = false): void {
    if (!overlay || !host.reg() || !spec) return;
    overlay.w = Math.max(overlay.w, overlayWidth());
    // A repaint waits for a clear change rather than following every zoom step.
    if (screenWidth() > overlay.fine * 1.25) overlay.fine = screenWidth();
    const { W, lineWidth } = plan(overlay);
    // More pixels, or borders that keep about the same on-screen thickness as the flat map. The labels and the legend
    // don't change with the zoom. Back at the locked position the width is exact: left over from the zoom before, it would
    // stay a third too thick or thin for good.
    if (W <= drawnW && Math.abs(lineWidth / drawnLineW - 1) <= (atRest ? 0.001 : 0.3)) return;
    requestPaint();
    if (!overlay.worker) invalidate();
  }

  return {
    visible,
    labels,
    regionKey,
    labelAt: () => labelAt,
    buildOverlayGeometry,
    drawRegion,
    repaintSoon,
    fenceUpload,
    dropFence: () => void (uploadFence = null),
    zoomed,
  };
}
