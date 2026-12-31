/**
 * The 3D globe, ported from GlobePanel in Fantasy-World-Visualizer (src/App.jsx)
 * as plain TypeScript with no React. Loaded with a dynamic import() by boot.ts
 * after first paint.
 *
 * Motion model:
 *  - starts in the slot's default view, auto-spinning (unless rotate=0 or reduced motion);
 *  - the first pan/zoom stops the spin for the rest of the visit;
 *  - after that the globe moves only under direct input: no inertia, no damping, no idle restart;
 *  - nothing persists; a bfcache restore (pageshow.persisted) resets to the default spinning state.
 *
 * Region embeds (?region=<id>) add an overlay sphere with the region drawn on it, a label, auto-framing,
 * and a view lock: they start locked on the region's position, where drag, wheel and pinch do nothing
 * (and pass through to the page around the iframe) until the reader presses the padlock.
 */
import {
  AmbientLight,
  BufferGeometry,
  DirectionalLight,
  Euler,
  Float32BufferAttribute,
  Group,
  LessEqualDepth,
  Line,
  LineBasicMaterial,
  LinearFilter,
  LinearMipmapLinearFilter,
  Material,
  Mesh,
  MeshBasicMaterial,
  MeshPhongMaterial,
  PerspectiveCamera,
  RepeatWrapping,
  Scene,
  SphereGeometry,
  SRGBColorSpace,
  Texture,
  Vector3,
  WebGLRenderer,
} from "three";
import { BASE_DISTANCE, FOV_DEG, MAX_DISTANCE, MIN_DISTANCE, clamp, clampPadding, distanceForZoom, dragRadPerPx, parseHex, spinFrameMs } from "../shared/params.ts";
import { globeToImage, imageToGlobe, polygonsOf, type Position } from "../shared/geo.ts";
import type { RegionData } from "../shared/region.ts";
import { STAGE_BEFORE, closeUp, deviceLimit, deviceMemory, nextTier } from "../shared/tiers.ts";
import { RELOCK_MS, closeImage, decode, isMobileDevice, loadParts, markHires, onDensityChange, setupFullscreen, showInteractive, type Decoded } from "./common.ts";
import { createGlobeOverlay, globeSegments, OVERLAY_R, spawnOverlayWorker } from "./globe-overlay.ts";
import { createGlobeTiles } from "./globe-tiles.ts";
import type { PreviewMessage, StartContext } from "./contract.ts";
import { uploadQueue } from "./gpu-sync.ts";
import type { PinLayer } from "./pins.ts";
import type { Inset } from "./inset.ts";
import type { Lock } from "./region-kit.ts";
import { lazyRuler } from "./ruler-lazy.ts";
import { loadRoutes, type RouteLayer } from "./route-load.ts";
import { initTimeline } from "./timeline.ts";

const DEG = Math.PI / 180;
/** Auto-spin speed in radians per second (about 2 minutes per turn, like the desktop app). */
const SPIN_RAD_PER_S = 0.055;
const FADE_MS = 450;

/* ── Device capability, adapted from IS_MOBILE in the visualizer ──
 * The original also treated innerWidth < 768 as mobile. Inside an iframe that is
 * the iframe's width, so desktop embeds would be downgraded; viewport size is
 * handled separately below instead. */
function detectDevice() {
  const mem = deviceMemory();
  const lowMem = mem !== undefined && mem < 4; // see deviceLimit: many 8 GB laptops report 4
  return { mobile: isMobileDevice() || lowMem };
}

async function fetchBlob(url: string): Promise<Blob> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`texture ${r.status}`);
  return r.blob();
}

/* ── Grid overlay: 15° lines, gold equator, red prime meridian ── */
function buildGrid(segs: number): Group {
  const group = new Group();
  const mk = (color: number, opacity: number) =>
    new LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false });
  const minor = mk(0xc9a94e, 0.18);
  const major = mk(0xc9a94e, 0.35);
  const equator = mk(0xe8c44a, 0.7);
  const prime = mk(0xe85050, 0.6);
  // Slightly above the atmosphere shell (1.03) so lines never z-fight with it,
  // while depthTest stays on so the opaque globe hides the far side.
  const r = 1.04;
  // Direction of (lat, lon) in the sphere's local frame, matching Three's SphereGeometry UVs
  // (lon 0 = texture centre on +X, east towards -Z).
  const p = (lat: number, lon: number, out: number[]) => {
    const c = Math.cos(lat);
    out.push(r * c * Math.cos(lon), r * Math.sin(lat), -r * c * Math.sin(lon));
  };
  const line = (pts: number[], mat: LineBasicMaterial) => {
    const g = new BufferGeometry();
    g.setAttribute("position", new Float32BufferAttribute(pts, 3));
    group.add(new Line(g, mat));
  };
  for (let lat = -75; lat <= 75; lat += 15) {
    const pts: number[] = [];
    for (let i = 0; i <= segs; i++) p(lat * DEG, (i / segs) * Math.PI * 2, pts);
    line(pts, lat === 0 ? equator : lat % 30 === 0 ? major : minor);
  }
  for (let lon = 0; lon < 360; lon += 15) {
    const pts: number[] = [];
    for (let i = 0; i <= segs; i++) p(-Math.PI / 2 + (i / segs) * Math.PI, lon * DEG, pts);
    line(pts, lon === 0 ? prime : lon % 30 === 0 ? major : minor);
  }
  group.renderOrder = 3;
  group.traverse((o) => (o.renderOrder = 3));
  return group;
}


export async function start(ctx: StartContext): Promise<void> {
  const { cfg, canvas, gl } = ctx;
  const R = ctx.region;
  const root = document.documentElement;
  const stage = document.getElementById("stage")!;
  // Decodes while the scene is built below; nothing is put on the page until it has worked (see the await further down).
  const firstDecoded = ctx.firstTexture.then((b) => decode(b, true));
  // The optional parts this embed shows load alongside the first texture (see loadParts), and the overlay worker with a region.
  const { kitP, pinsP, insetP } = loadParts(ctx);
  let earlyWorker = R ? spawnOverlayWorker() : null;
  // Vector base maps: the vector renderer and the vector map load alongside too (the texture shows until they're in).
  const vectorP = cfg.vector ? import("./vector-map.ts") : null;
  vectorP?.catch(() => {});
  const device = detectDevice();
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

  const renderer = new WebGLRenderer({ canvas, context: gl, antialias: true, alpha: true });
  renderer.setClearColor(0x000000, 0);
  const dpr = () => Math.min(window.devicePixelRatio || 1, device.mobile ? 1.5 : 2);
  renderer.setPixelRatio(dpr());
  const maxTex = renderer.capabilities.maxTextureSize;
  /** Largest map texture this device loads: 8192 on desktops whose GPU takes it, otherwise 4096. */
  let texLimit = deviceLimit(device.mobile, maxTex);
  /** The map's tile levels above 8192, on devices that may load them: the same desktops. */
  const tileLevels = texLimit >= 8192 ? (cfg.tiles ?? []) : [];
  // The sharper texture the first view needs is known already, unless its region still has to be framed (or the map is
  // drawn from vectors): its download starts now, not after the first frame.
  const soon = cfg.vector || (R && !R.fitted) ? undefined : nextTier(cfg.textures, cfg.textures[0].w, textureWant(distanceForZoom(cfg.zoom)), texLimit);
  let early = soon ? { w: soon.w, blob: fetchBlob(soon.url) } : null;
  early?.blob.catch(() => {}); // handled where it is used (upgradeTexture)
  const maxAniso = renderer.capabilities.getMaxAnisotropy();

  const scene = new Scene();
  const camera = new PerspectiveCamera(FOV_DEG, 1, 0.1, 100);

  scene.add(new AmbientLight(0xffffff, 0.5 * Math.PI));
  const sun = new DirectionalLight(0xfff4e0, 1.0 * Math.PI);
  sun.position.set(5, 3, 5);
  scene.add(sun);
  const fill = new DirectionalLight(0x8ab4f8, 0.25 * Math.PI);
  fill.position.set(-3, -1, -2);
  scene.add(fill);

  const [wSegs, hSegs] = globeSegments(device.mobile);

  /* ── Pole padding, as in the desktop app: the map covers only the band between the
   * padded areas, and the caps are filled with a solid pole colour. Instead of redrawing the
   * texture on a canvas (slow at 4096px), the textured sphere is built as a band and the caps
   * are separate meshes, so changing padding never touches the texture. */
  let geo = new SphereGeometry(1, wSegs, hSegs);
  const poleMat = new MeshPhongMaterial({ color: cfg.pole, specular: 0x333333, shininess: 15 });
  const caps = new Group();
  /** Current padding (percent), so region overlays follow the same band as the texture. */
  const pad = { north: 0, south: 0 };
  let band = { t0: 0, t1: Math.PI };
  const rows = (frac: number) => Math.max(2, Math.round(hSegs * frac));
  /** Fills `group` with the pole caps above `t0` and below `t1` (polar angles) on a sphere of the given radius, replacing what it had. */
  function setCaps(group: Group, radius: number, mat: Material, t0: number, t1: number, on: boolean): void {
    for (const c of [...group.children] as Mesh[]) {
      c.geometry.dispose();
      group.remove(c);
    }
    if (!on) return;
    if (t0 > 0) group.add(new Mesh(new SphereGeometry(radius, wSegs, rows(t0 / Math.PI), 0, Math.PI * 2, 0, t0), mat));
    if (t1 < Math.PI) group.add(new Mesh(new SphereGeometry(radius, wSegs, rows(1 - t1 / Math.PI), 0, Math.PI * 2, t1, Math.PI - t1), mat));
  }
  function buildBand(north: number, south: number): void {
    const { north: n, south: s } = clampPadding(north, south);
    pad.north = n;
    pad.south = s;
    const t0 = (n / 100) * Math.PI;
    const t1 = (1 - s / 100) * Math.PI;
    band = { t0, t1 };
    const next = new SphereGeometry(1, wSegs, rows((t1 - t0) / Math.PI), 0, Math.PI * 2, t0, t1 - t0);
    for (const m of [globe, fade?.mesh]) if (m) m.geometry = next;
    tiles?.relayout();
    geo.dispose();
    geo = next;
    setCaps(caps, 1, poleMat, t0, t1, true);
    overlay.buildOverlayGeometry();
  }

  let shift = clamp(cfg.shift, -180, 180);
  /** The map's padding and shift, for converting between the map image's frame and the globe's. */
  const mapFrame = () => ({ north: pad.north, south: pad.south, shift });
  /** The tiles shown from tileLevels (created below). */
  let tiles: ReturnType<typeof createGlobeTiles> | null = null;
  const makeTexture = (d: Decoded) => {
    const t = new Texture(d.src);
    t.colorSpace = SRGBColorSpace;
    t.flipY = !d.preFlipped;
    t.anisotropy = Math.min(8, maxAniso);
    t.minFilter = LinearMipmapLinearFilter;
    t.magFilter = LinearFilter;
    // Horizontal shift: wrap around in longitude and offset the lookup (positive = east).
    t.wrapS = RepeatWrapping;
    t.offset.x = -shift / 360;
    t.needsUpdate = true;
    return t;
  };
  const releaseTexture = (t: Texture | null) => {
    if (!t) return;
    const img = t.image;
    t.dispose();
    closeImage(img);
  };

  const globeMat = new MeshPhongMaterial({ specular: 0x333333, shininess: 15 });
  const globe = new Mesh(geo, globeMat);
  const atmosphere = new Mesh(
    new SphereGeometry(1.03, 64, 48),
    new MeshBasicMaterial({ color: 0x6699cc, transparent: true, opacity: 0.08, depthWrite: false }),
  );
  atmosphere.renderOrder = 2;
  const grid = buildGrid(wSegs);

  const world = new Group();
  world.add(globe, caps, atmosphere, grid);
  scene.add(world);

  /*
   * Everything above is GPU-side only. The overlays, observers and listeners below are mounted once the first texture
   * has decoded: if it fails, boot.ts swaps in a static image, and nothing of the viewer may be left running on top of it.
   */
  let firstImg: Decoded;
  let kit: Awaited<typeof kitP>;
  try {
    [firstImg, kit] = await Promise.all([firstDecoded, kitP]);
  } catch (e) {
    renderer.dispose();
    earlyWorker?.wk.terminate();
    throw e;
  }
  initTimeline(stage, ctx.cfg, R);

  /* ── Region overlay: the region rasterised into the same equirectangular UV space as the map,
   * on a band with the same padding and the same shift offset, so the two line up exactly (see globe-overlay.ts). ── */
  let reg: RegionData | null = null;
  /**
   * Texture width that matches the screen: 2π × the pixels per radian at the point under the camera,
   * so a region embed zoomed in close asks for the 4096 map, and closer still for the 8192 one or the tiles.
   * Phones get 4096 only when zoomed in, and never 8192 (see deviceLimit).
   */
  function textureWant(distance = view.distance): number {
    // The field of view spans the shorter side (see resize).
    const f = (Math.min(stage.clientWidth, stage.clientHeight) * dpr()) / 2 / Math.tan((FOV_DEG * DEG) / 2);
    const want = (2 * Math.PI * f) / Math.max(0.05, distance - 1);
    if (want >= 6000 && !device.mobile) return Math.round(want); // 8192, or a tile level (see closeUp)
    return want >= 3000 && (!device.mobile || want >= 4500) ? 4096 : 2048;
  }
  let onZoom = (): void => {};
  const overlay = createGlobeOverlay({
    stage,
    camera,
    gl,
    world,
    kit,
    R,
    device,
    dpr,
    maxTex,
    maxAniso,
    wSegs,
    rows,
    setCaps,
    band: () => band,
    shift: () => shift,
    texLimit: () => texLimit,
    distance: () => view.distance,
    reg: () => reg,
    textureWant,
    earlyWorker: { get: () => earlyWorker, set: (w) => void (earlyWorker = w) },
    invalidate,
  });
  const { visible, labels, regionKey, drawRegion, repaintSoon } = overlay;
  const regionOff = (id: string) => !!visible?.hidden.has(id);
  const tmpV = new Vector3();
  /** The stage's CSS size, read once per frame (and on resize) rather than for every point projected. */
  let stageW = stage.clientWidth;
  let stageH = stage.clientHeight;
  /**
   * Projects a globe position (same lat/lon → xyz convention as buildGrid): leaves its CSS pixel position in `v` (x, y)
   * and says whether it is on the camera's side of the horizon (cos θ > 1/d for a unit sphere, plus `margin`).
   */
  function screenOf(lon: number, lat: number, v: Vector3, margin: number): boolean {
    const c = Math.cos(lat * DEG);
    v.set(OVERLAY_R * c * Math.cos(lon * DEG), OVERLAY_R * Math.sin(lat * DEG), -OVERLAY_R * c * Math.sin(lon * DEG));
    v.applyQuaternion(world.quaternion);
    const facing = v.z / OVERLAY_R > 1 / view.distance + margin;
    v.project(camera);
    v.x = ((v.x + 1) / 2) * stageW;
    v.y = ((1 - v.y) / 2) * stageH;
    return facing;
  }
  const toScreen = (at: Position): { x: number; y: number; facing: boolean } => {
    const [lon, lat] = imageToGlobe(at, mapFrame());
    const facing = screenOf(lon, lat, tmpV, 0.04);
    return { x: tmpV.x, y: tmpV.y, facing };
  };
  function placeLabel(): void {
    if (!labels || !kit) return;
    overlay.labelAt().forEach((pt, i) => {
      // One projection of the label point gives both where it goes and whether it faces the camera.
      const { x, y, facing, fit } = kit.labelOnScreen(pt, toScreen);
      let anchor: { x: number; y: number } | null = null;
      if (pt.leader && pt.anchor && facing) {
        const a = toScreen(pt.anchor);
        if (a.facing) anchor = { x: a.x, y: a.y };
      }
      labels.place(i, x, y, facing, fit, anchor);
    });
  }

  /* ── Globe positions for the ruler, routes and the region card: the same lat/lon → xyz convention as buildGrid ── */
  const rulerV = new Vector3();
  const rulerQ = world.quaternion.clone();
  const pickGlobe = (x: number, y: number): Position | null => {
    const w = stageW;
    const h = stageH;
    const t = Math.tan((camera.fov * DEG) / 2);
    // Ray from the camera (0, 0, distance) through the pixel, against the unit sphere.
    const dx = ((2 * x) / w - 1) * t * camera.aspect;
    const dy = (1 - (2 * y) / h) * t;
    const len = Math.hypot(dx, dy, 1);
    const d = view.distance;
    const b = (-d) / len; // origin · direction (direction = (dx, dy, -1) / len)
    const disc = b * b - (d * d - 1);
    if (disc < 0) return null;
    const k = -b - Math.sqrt(disc);
    rulerV.set((k * dx) / len, (k * dy) / len, d - k / len);
    rulerV.applyQuaternion(rulerQ.copy(world.quaternion).invert());
    return [Math.atan2(-rulerV.z, rulerV.x) / DEG, Math.asin(clamp(rulerV.y, -1, 1)) / DEG];
  };
  const projectGlobe = ([lon, lat]: Position) => {
    const ok = screenOf(lon, lat, rulerV, 0.01);
    return { x: rulerV.x, y: rulerV.y, ok };
  };
  const ruler = lazyRuler(cfg, { canvas, stage, pick: pickGlobe, project: projectGlobe });
  // Slots with a world radius: fetch the ruler now, in the background, so a press opens it at once.
  ruler.warm();

  /** Routes (?routes=…): lines over the map, under the pins; loaded only when asked. */
  let routeLayer: RouteLayer | null = null;
  loadRoutes(cfg, { canvas, stage, project: projectGlobe, regionOff }, (l) => ((routeLayer = l), invalidate()));

  // Region embeds: clicking a part opens a card with its facts (not in the admin preview, whose region isn't built yet).
  const card =
    kit && visible && cfg.slug !== "preview"
      ? kit.setupRegionCard(cfg, {
      project: (p) => projectGlobe(imageToGlobe(p, mapFrame())),
      canvas,
      stage,
      region: () => (reg ? visible.of(reg) : null),
      pick(x, y) {
        const g = pickGlobe(x, y);
        return g && globeToImage(g, mapFrame());
      },
    })
      : null;

  /** Map pins (?pins=…): markers placed like the labels, on the far side of the globe hidden. */
  let pinLayer: PinLayer | null = null;
  function placePins(): void {
    pinLayer?.place((at) => {
      const [lon, lat] = imageToGlobe(at, mapFrame());
      const visible = screenOf(lon, lat, tmpV, 0.04);
      return { x: tmpV.x, y: tmpV.y, visible };
    });
  }
  /** A cluster of pins was clicked: turn to them and move closer (false when the view can't zoom in any further). */
  const zoomToPins = (pts: [number, number][]): boolean => {
    if (view.distance <= MIN_DISTANCE * 1.05) return false;
    const gs = pts.map((at) => imageToGlobe(at, mapFrame()));
    // Mean of the pins' longitudes (taken round the first so a cluster over the date line stays together) and latitudes.
    const lon0 = gs[0][0];
    const lon = lon0 + gs.reduce((a, [l]) => a + ((((l - lon0 + 180) % 360) + 360) % 360) - 180, 0) / gs.length;
    const lat = gs.reduce((a, [, l]) => a + l, 0) / gs.length;
    const to = { yaw: -Math.PI / 2 - lon * DEG, pitch: lat * DEG, distance: Math.max(MIN_DISTANCE, 1 + (view.distance - 1) * 0.45) };
    to.yaw = view.yaw + Math.atan2(Math.sin(to.yaw - view.yaw), Math.cos(to.yaw - view.yaw));
    spinning = false;
    if (reducedMotion.matches) Object.assign(view, to);
    else ease = { from: { ...view }, to, t0: performance.now() };
    invalidate();
    return true;
  };
  const syncGlobePinStyle = () => {
    const tr = reg?.members ? reg.members[reg.members.length - 1] : reg;
    if (tr) pinLayer?.setStyle?.(tr.pinStyle, !!tr.legendUnified);
  };
  void pinsP
    ?.then(async (m) => {
      // The admin preview gets its pins from the admin page (only there: a published embed has no one to ask).
      if (cfg.slug === "preview")
        return m.watchPreviewPins(stage, canvas, (l) => {
          pinLayer = l;
          syncGlobePinStyle();
          invalidate();
        }, zoomToPins, regionOff);
      const l = await m.setupPins(stage, canvas, cfg.slug, location.search, cfg.pins, zoomToPins, cfg.pinWords, regionOff, ctx.firstPins);
      if (!l) return;
      pinLayer = l;
      syncGlobePinStyle();
      invalidate();
    })
    .catch(() => {});

  /* ── View state ── */
  const view = { yaw: 0, pitch: 0, distance: BASE_DISTANCE };
  /** The vector map's layer (vector base maps), once loaded. */
  let vector: import("./vector-map.ts").VectorGlobe | null = null;
  /** Short ease back to the selected position when the view is re-locked. */
  let ease: { from: typeof view; to: typeof view; t0: number } | null = null;
  let lock: Lock | null = null;
  /** The locator inset (region embeds), made once the view is up. */
  let inset: Inset | null = null;
  let touched = false;
  let fade: { mesh: Mesh; mat: MeshPhongMaterial; t0: number; done: () => void } | null = null;
  buildBand(cfg.north, cfg.south);
  let spinning = false;
  let gridOn = cfg.grid;

  const btnGrid = document.getElementById("btn-grid") as HTMLButtonElement | null;
  const btnFs = document.getElementById("btn-fs") as HTMLButtonElement | null;
  const legend = document.getElementById("legend");

  function applyGrid(): void {
    grid.visible = gridOn;
    btnGrid?.setAttribute("aria-pressed", String(gridOn));
    if (legend) legend.hidden = !(gridOn && cfg.legend);
  }

  /** The selected position: the slot's view, or the region's auto-fit (explicit lat/lon/zoom win). */
  const home = () => ({ yaw: -Math.PI / 2 - cfg.lon * DEG, pitch: cfg.lat * DEG, distance: distanceForZoom(cfg.zoom) });
  function resetView(): void {
    // Face (lat, lon) towards the camera. See buildGrid for the axis convention.
    Object.assign(view, home());
    ease = null;
    spinning = cfg.rotate && !reducedMotion.matches && !lock?.locked;
    gridOn = cfg.grid;
    applyGrid();
  }
  /** Back to the selected position: instantly, or with a short ease (never under reduced motion). */
  function goHome(animate: boolean): void {
    const to = home();
    // Turn the short way round.
    to.yaw = view.yaw + Math.atan2(Math.sin(to.yaw - view.yaw), Math.cos(to.yaw - view.yaw));
    if (!animate || reducedMotion.matches) {
      Object.assign(view, to);
      ease = null;
    } else ease = { from: { ...view }, to, t0: performance.now() };
    invalidate();
  }
  resetView();

  /* ── Render on demand ── */
  let raf = 0;
  let dirty = true;
  let lastT = 0;
  let onScreen = true;
  /** The stage or the screen's pixel density changed: the canvas is resized by the next frame. */
  let resized = false;
  /** The GPU dropped the WebGL context (a reset, or the tab backgrounded on a phone): nothing renders until it's back. */
  let contextLost = gl.isContextLost(); // (it can go while the first texture loads, before the listeners below)
  if (contextLost) root.dataset.context = "lost";
  /** Set when the context comes back: the canvas shows again on the frame after the next real render. */
  let revealAfterRender = false;
  const active = () => onScreen && document.visibilityState === "visible" && !contextLost;
  const euler = new Euler(0, 0, 0, "XYZ");

  function resize(): void {
    stageW = stage.clientWidth;
    stageH = stage.clientHeight;
    const w = Math.max(1, stageW);
    const h = Math.max(1, stageH);
    renderer.setPixelRatio(dpr());
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // Keep the 50° field of view across the shorter side, so the globe fits portrait iframes too
    // (and matches the poster, which is sized from min(width, height)).
    const half = Math.tan((FOV_DEG / 2) * DEG);
    camera.fov = w >= h ? FOV_DEG : (2 * Math.atan(half / camera.aspect)) / DEG;
    camera.updateProjectionMatrix();
    dirty = true;
  }

  function frame(t: number): void {
    raf = 0;
    if (!active()) {
      lastT = 0;
      return;
    }
    if (resized) {
      resized = false;
      resize();
    }
    // Only the spin asks for this frame: skip it if the globe has hardly turned. (A vector map takes its pace from the
    // time between spin frames, so it gets them all.)
    if (spinning && !dirty && !ease && !fade && !vector && lastT && t - lastT < spinFrameMs(SPIN_RAD_PER_S, dragRadPerPx(view.distance, stageH, camera.fov))) return schedule();
    const dt = lastT ? Math.min(0.1, (t - lastT) / 1000) : 0;
    lastT = t;
    if (spinning) {
      view.yaw += SPIN_RAD_PER_S * dt;
      dirty = true;
    }
    if (ease) {
      const k = Math.min(1, Math.max(0, (t - ease.t0) / RELOCK_MS));
      const e = k * k * (3 - 2 * k);
      view.yaw = ease.from.yaw + (ease.to.yaw - ease.from.yaw) * e;
      view.pitch = ease.from.pitch + (ease.to.pitch - ease.from.pitch) * e;
      view.distance = ease.from.distance + (ease.to.distance - ease.from.distance) * e;
      dirty = true;
      if (k >= 1) {
        // Land exactly on the selected position.
        Object.assign(view, ease.to);
        ease = null;
      }
    }
    if (fade) {
      const k = reducedMotion.matches ? 1 : Math.min(1, (t - fade.t0) / FADE_MS);
      fade.mat.opacity = k;
      dirty = true;
      if (k >= 1) fade.done();
    }
    if (dirty) {
      euler.set(view.pitch, view.yaw, 0);
      world.quaternion.setFromEuler(euler);
      camera.position.set(0, 0, view.distance);
      renderer.render(scene, camera);
      if (revealAfterRender) {
        revealAfterRender = false;
        requestAnimationFrame(() => {
          if (!contextLost) root.classList.add("ready");
        });
      }
      overlay.fenceUpload();
      stageW = stage.clientWidth;
      stageH = stage.clientHeight;
      placeLabel();
      vector?.render({ yaw: view.yaw, pitch: view.pitch, distance: view.distance, fov: camera.fov, w: stageW, h: stageH }, mapFrame(), spinning ? "spin" : pointers.size > 0 || !!ease ? "drag" : false);
      ruler.redraw();
      routeLayer?.redraw();
      card?.redraw();
      placePins();
      inset?.update();
      labels?.settle(stage);
      dirty = false;
      // The view moved: once it settles, see whether it needs a sharper texture or other tiles.
      if (!spinning && !fade) onZoom();
    }
    if (spinning || fade || ease) schedule();
    else lastT = 0;
  }
  function schedule(): void {
    if (!raf && active()) raf = requestAnimationFrame(frame);
  }
  function invalidate(): void {
    dirty = true;
    schedule();
  }

  // Resizing clears the canvas, and these run after the frame's drawing is done: left to the next frame, which draws again.
  const resizeSoon = () => {
    resized = true;
    invalidate();
  };
  new ResizeObserver(resizeSoon).observe(stage);
  onDensityChange(resizeSoon);
  new IntersectionObserver((entries) => {
    onScreen = entries[entries.length - 1].isIntersecting;
    if (onScreen) invalidate();
  }).observe(canvas);
  document.addEventListener("visibilitychange", () => {
    if (active()) invalidate();
  });
  reducedMotion.addEventListener("change", () => {
    if (reducedMotion.matches) {
      spinning = false;
      // A vector map drawn coarser while it spun: back to full detail now it rests.
      vector?.settle?.();
    }
  });
  // A lost context leaves the canvas blank: stop the loop and show the poster again until it is restored.
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault(); // ask the browser to restore it (three.js does this too)
    contextLost = true;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    lastT = 0;
    overlay.dropFence(); // belonged to the lost context
    root.classList.remove("ready");
    root.dataset.context = "lost";
  });
  canvas.addEventListener("webglcontextrestored", () => {
    // three.js rebuilt its GL state; meshes and textures upload again from the images they keep on the next render.
    contextLost = false;
    overlay.dropFence();
    delete root.dataset.context;
    resize();
    // Shown once a frame has actually rendered (an embed scrolled off-screen renders only when it's back).
    revealAfterRender = true;
    invalidate();
  });

  /* ── Input: direct manipulation only, no inertia ── */
  const pointers = new Map<number, { x: number; y: number }>();
  let pinchDist = 0;
  const takeOver = () => {
    spinning = false; // permanent for this visit
    touched = true;
    ease = null;
  };
  const pinchDistance = () => {
    const [a, b] = [...pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  canvas.addEventListener("pointerdown", (e) => {
    // Primary button only: a right-click's context menu eats its pointerup, which would leave the drag stuck.
    if (e.button !== 0) return;
    // Locked: leave the gesture to the page (no capture, no preventDefault).
    if (lock?.locked) return;
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) pinchDist = pinchDistance();
    canvas.style.cursor = "grabbing";
    takeOver();
  });
  canvas.addEventListener("pointermove", (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    if (pointers.size === 1) {
      const k = dragRadPerPx(view.distance, stageH, camera.fov);
      // Yaw turns about the polar axis, which moves the centre less at higher latitudes (capped near the poles).
      view.yaw += ((e.clientX - p.x) * k) / Math.max(0.2, Math.cos(view.pitch));
      view.pitch = clamp(view.pitch + (e.clientY - p.y) * k, -Math.PI / 2, Math.PI / 2);
    }
    p.x = e.clientX;
    p.y = e.clientY;
    if (pointers.size === 2) {
      const d = pinchDistance();
      if (pinchDist > 0 && d > 0) view.distance = clamp((view.distance * pinchDist) / d, MIN_DISTANCE, MAX_DISTANCE);
      onZoom();
      pinchDist = d;
    }
    invalidate();
  });
  const up = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    pinchDist = pointers.size === 2 ? pinchDistance() : 0;
    if (!pointers.size) {
      canvas.style.cursor = "";
      vector?.settle?.();
    }
  };
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  // Capture lost without a pointerup (e.g. a system gesture or the window losing focus): end that pointer's drag too.
  canvas.addEventListener("lostpointercapture", up);
  canvas.addEventListener(
    "wheel",
    (e) => {
      // Locked: don't preventDefault, so the wheel scrolls the page around the embed.
      if (lock?.locked) return;
      e.preventDefault();
      takeOver();
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      view.distance = clamp(view.distance * Math.exp(dy * 0.0015), MIN_DISTANCE, MAX_DISTANCE);
      onZoom();
      invalidate();
    },
    { passive: false },
  );

  /* ── Controls ── */
  btnGrid?.addEventListener("click", () => {
    gridOn = !gridOn;
    applyGrid();
    invalidate();
  });
  setupFullscreen(btnFs);

  // Live padding updates from the admin page's preview (same origin only, so an embedding site can't drive it).
  window.addEventListener("message", (e: MessageEvent<PreviewMessage>) => {
    if (e.origin !== location.origin || e.source !== window.parent || e.data?.type !== "wge-preview") return;
    const d = e.data;
    buildBand(Number(d.north) || 0, Number(d.south) || 0);
    if (typeof d.shift === "number" && Number.isFinite(d.shift)) {
      shift = clamp(d.shift, -180, 180);
      for (const t of [globeMat.map, fade?.mat.map]) if (t) t.offset.x = -shift / 360;
      overlay.buildOverlayGeometry();
      tiles?.relayout();
    }
    const pole = parseHex(d.pole);
    if (pole) {
      poleMat.color.set(pole);
      vector?.setPole(pole);
    }
    if (typeof d.grid === "boolean") {
      gridOn = d.grid;
      applyGrid();
    }
    invalidate();
  });

  // Back/forward cache: a restored page starts fresh, like a new visit.
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) {
      lock?.set(R!.lock);
      pointers.clear();
      touched = false;
      resetView();
      invalidate();
    }
  });

  /* ── Region: overlay, label, framing and the view lock ── */
  if (R && kit && visible) {
    lock = kit.setupLock(canvas, R.lock, (locked) => {
      if (!locked) return invalidate();
      pointers.clear();
      spinning = false;
      goHome(true);
    });
    if (lock.locked) spinning = false;
    const fit = (focus = -1) => {
      if (!reg) return;
      const ownGeo = reg.members ? reg.members[reg.members.length - 1].geometry : reg.geometry;
      const part = focus >= 0 ? polygonsOf(ownGeo)[focus] : undefined;
      const f = kit.regionFit(part ? { type: "Polygon", coordinates: part } : reg.geometry, mapFrame());
      if (!R.explicit.lon) cfg.lon = f.lon;
      if (!R.explicit.lat) cfg.lat = f.lat;
      if (!R.explicit.zoom) cfg.zoom = f.zoom;
    };
    const layerBar = kit.layerSwitches(R, regionKey, visible, () => (drawRegion(), invalidate()));
    void R.data.then((r) => {
      if (!r) {
        kit.regionNote("Map not found");
        earlyWorker?.wk.terminate();
        earlyWorker = null;
        lock?.remove();
        return invalidate();
      }
      reg = r;
      layerBar.init(r);
      drawRegion();
      syncGlobePinStyle();
      // No inline index (the admin preview): frame it now, unless the reader already moved the view.
      if (!R.fitted) {
        fit();
        if (!touched) goHome(false);
      }
      invalidate();
    });
    R.subscribe?.((r, centre, focus) => {
      reg = r;
      // The preview's underlays changed: new toggles.
      layerBar.update(r);
      syncGlobePinStyle();
      repaintSoon();
      if (centre) {
        fit(focus);
        goHome(true);
        onZoom();
      }
      invalidate();
    });
  }

  /* ── Textures: 1024 first, then upgrade with a crossfade ── */
  const first = makeTexture(firstImg);
  globeMat.map = first;
  globeMat.needsUpdate = true;
  resize();
  renderer.initTexture(first);
  root.dataset.tex = String(cfg.textures[0].w);
  dirty = true;
  frame(performance.now());
  // Show the canvas on the frame after the first real render, so the poster crossfade has pixels to reveal.
  showInteractive({
    root,
    contextLost: () => contextLost,
    insetP,
    inset: { stage, canvas, cfg, region: R, firstTexture: ctx.firstTexture, frame: mapFrame, view: () => ({ kind: "globe", yaw: view.yaw, pitch: view.pitch, distance: view.distance, w: stageW, h: stageH }) },
    onInset: (i) => {
      inset = i;
      invalidate();
    },
  });

  /* Then a sharper texture to match what's on screen: 2048, or 4096 when zoomed in or on a large, dense
   * screen, and when zoomed in further 8192 or the tiles under the view, always after the 4096 (see nextTier, closeUp). */
  /** Width of the sharpest texture so far, on screen or fading in. */
  let texW = cfg.textures[0].w;
  let upgrading = false;
  /** Settles when the crossfade under way ends. */
  let faded = Promise.resolve();
  const failedTiers = new Set<number>();
  const upload = uploadQueue(gl);
  if (tileLevels.length)
    tiles = createGlobeTiles({
      levels: tileLevels,
      world,
      camera,
      renderer,
      upload,
      band: () => band,
      shift: () => shift,
      anisotropy: Math.min(8, maxAniso),
      load: async (url) => decode(await fetchBlob(url), true),
      invalidate,
      onShown: (w) => (root.dataset.tiles = String(w)),
    });
  /** Shows the tiles the view calls for (see closeUp); returns the whole texture it calls for. */
  function updateTiles(): number {
    // An 8192 fading in doesn't count yet: the tiles it takes over from show until it is there.
    const have = fade ? Math.min(texW, STAGE_BEFORE) : texW;
    const close = closeUp(textureWant(), tileLevels, have, () => tiles!.inView(), texW);
    tiles?.update(close.tiles, close.hold);
    return close.whole;
  }
  async function upgradeTexture(): Promise<void> {
    // A vector map is drawn at full detail already: no sharper textures or tiles.
    if (vector) return markHires(root);
    const whole = updateTiles();
    if (upgrading) return;
    const pick = nextTier(cfg.textures, texW, whole, texLimit);
    if (!pick) {
      if (!fade) markHires(root); // else when it ends
      return;
    }
    upgrading = true;
    try {
      const blob = early?.w === pick.w ? early.blob : fetchBlob(pick.url);
      early = null;
      const next = makeTexture(await decode(await blob, true));
      await faded; // the stage before may still be fading in
      // The vector map arrived meanwhile: it replaces the texture, so no crossfade to a sharper one.
      if (vector) {
        releaseTexture(next);
        upgrading = false;
        return markHires(root);
      }
      // An 8192 texture can be too big for the GPU's free memory even when its size limit allows it. The check waits
      // for the upload on a fence instead of a getError() straight after it, which froze the page until the GPU was done.
      if (!(await upload(() => renderer.initTexture(next)))) {
        releaseTexture(next);
        throw new Error("out of GPU memory");
      }
      const mat = new MeshPhongMaterial({
        map: next,
        specular: 0x333333,
        shininess: 15,
        transparent: true,
        opacity: 0,
        depthFunc: LessEqualDepth,
        depthWrite: false,
      });
      const layer = new Mesh(geo, mat);
      layer.renderOrder = 1;
      world.add(layer);
      let ended = () => {};
      faded = new Promise((r) => (ended = r));
      fade = {
        mesh: layer,
        mat,
        t0: performance.now(),
        done: () => {
          const old = globeMat.map;
          globeMat.map = next;
          globeMat.needsUpdate = true;
          world.remove(layer);
          mat.dispose();
          releaseTexture(old);
          fade = null;
          markHires(root);
          root.dataset.tex = String(pick.w);
          ended();
          void upgradeTexture(); // the next stage if it hasn't started below, or zoomed in further meanwhile?
        },
      };
      texW = pick.w;
      upgrading = false;
      invalidate();
      // The next stage (the 8192, or the tiles) loads during the crossfade, but not for an embed nobody is looking at.
      if (active()) void upgradeTexture();
    } catch (e) {
      console.warn("[wge] texture upgrade failed", pick.w, e);
      root.dataset.texError = String(pick.w);
      upgrading = false;
      if (failedTiers.has(pick.w)) {
        texLimit = Math.min(texLimit, pick.w - 1); // failed twice: cap below this size; keep the current texture
        markHires(root);
        void upgradeTexture(); // a smaller tier between the current texture and the cap, if the view wants one
      } else {
        failedTiers.add(pick.w); // a transient failure (network, memory under load) gets one retry
        setTimeout(() => void upgradeTexture(), 1500);
      }
    }
  }
  /*
   * Vector base maps: once the vector map is in, it is drawn under the canvas instead of the texture. The globe mesh
   * stays for depth only, so the grid's far side is still hidden behind it.
   */
  void vectorP
    ?.then(async (m) => {
      const map = await m.loadVectorMap(ctx.firstVector, cfg.vector!);
      if (!map) return;
      // The pole colour as shown now (an admin preview may have changed it while the map loaded).
      vector = m.createVectorGlobe(stage, canvas, map, `#${poleMat.color.getHexString()}`, dpr);
      // A texture crossfade under way ends now (its texture is only kept for depth).
      fade?.done();
      globeMat.colorWrite = false;
      root.dataset.vector = "on";
      markHires(root);
      invalidate();
    })
    .catch((e) => console.warn("[wge] vector map failed, keeping the texture", e));
  void upgradeTexture();
  canvas.addEventListener("webglcontextlost", () => tiles?.contextLost(true));
  canvas.addEventListener("webglcontextrestored", () => {
    tiles?.contextLost(false);
    void upgradeTexture();
  });
  // Zooming in can call for a sharper texture: look again once a zoom settles.
  let zoomTimer = 0;
  let tilesT = 0;
  onZoom = () => {
    // A long drag never settles: load the tiles it uncovers along the way.
    const now = performance.now();
    if (!vector && now - tilesT >= 250) {
      tilesT = now;
      updateTiles();
    }
    clearTimeout(zoomTimer);
    zoomTimer = window.setTimeout(() => {
      void upgradeTexture();
      // A region overlay re-rasterised to match the zoom.
      overlay.zoomed(!!lock?.locked);
    }, 250);
  };
}
