/**
 * The globe's tile layers above 8192 (see shared/tiles.ts). Each loaded tile is a small sphere patch
 * just above the globe, textured with one 2048 px tile and laid out with the same pole padding and
 * prime meridian shift as the map texture, so it lines up exactly with what's underneath.
 *
 * Only tiles under the current view load, a few at a time and lower levels first (16384, then 32768), at most
 * TILE_BUDGET kept at once; tiles off screen are dropped first. A tile lives on the GPU only: its decoded image is
 * released once it is uploaded, so after a lost WebGL context the tiles are fetched again.
 */
import {
  ClampToEdgeWrapping,
  Group,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshPhongMaterial,
  SRGBColorSpace,
  SphereGeometry,
  Texture,
  Vector3,
  type PerspectiveCamera,
  type WebGLRenderer,
} from "three";
import { TILE_BUDGET, TILE_PARALLEL, TileCache, TileFailures, tileRect, tilesAt, tileUrl, type TileLevel } from "../shared/tiles.ts";
import { closeImage, type Decoded } from "./common.ts";

/** How long tiles are kept when the view is too far out for any. */
const IDLE_MS = 10_000;

interface TileId {
  key: string;
  level: number;
  c: number;
  r: number;
}
interface Tile extends TileId {
  mesh: Mesh;
  tex: Texture;
}

export interface GlobeTilesOptions {
  levels: TileLevel[];
  world: Group;
  camera: PerspectiveCamera;
  renderer: Pick<WebGLRenderer, "initTexture">;
  /** Runs one upload at a time; false when the GPU ran out of memory for it (gpu-sync.ts uploadQueue). */
  upload: (run: () => void) => Promise<boolean>;
  band: () => { t0: number; t1: number };
  shift: () => number;
  anisotropy: number;
  load: (url: string) => Promise<Decoded>;
  invalidate: () => void;
  /** Called with the finest level whose visible tiles are all on screen (0 when none). */
  onShown?: (w: number) => void;
}

/** Samples across the screen, centre first, in normalised device coordinates. */
const SAMPLES: [number, number][] = (() => {
  const out: [number, number][] = [[0, 0]];
  for (let i = 0; i <= 6; i++) for (let j = 0; j <= 6; j++) out.push([-1 + i / 3, -1 + j / 3]);
  return out;
})();

export function createGlobeTiles(o: GlobeTilesOptions) {
  const group = new Group();
  group.visible = false;
  o.world.add(group);
  const cache = new TileCache<Tile>(TILE_BUDGET, (t) => {
    group.remove(t.mesh);
    t.mesh.geometry.dispose();
    (t.mesh.material as MeshPhongMaterial).dispose();
    t.tex.dispose();
  });
  /** Index of the finest level the view wants, -1 for none. */
  let top = -1;
  /** The tiles the latest view needs, lower levels first, so the 16384 tiles show while the 32768 ones load. */
  let need: TileId[] = [];
  let keep = new Set<string>();
  const flight = new Set<string>();
  const failures = new TileFailures(() => next());
  /** The GPU ran out of memory: keep what's there, load no more. */
  let full = false;
  let lost = false;
  /** Goes up when the WebGL context is lost: what was uploaded before is gone. */
  let epoch = 0;
  let shown = -1;
  let idle: ReturnType<typeof setTimeout> | undefined;

  /** A sphere patch over tile (c, r), in the same UV frame as the globe's band (see globe.ts buildBand). */
  function patch(level: number, c: number, r: number): SphereGeometry {
    const l = o.levels[level];
    const [u0, v0, u1, v1] = tileRect(l, c, r);
    const { t0, t1 } = o.band();
    const phiStart = 2 * Math.PI * (u0 + o.shift() / 360);
    const phiLength = 2 * Math.PI * (u1 - u0);
    const thetaStart = t0 + v0 * (t1 - t0);
    const thetaLength = (v1 - v0) * (t1 - t0);
    // Denser than the globe (128 segments round) so the patch never dips under it; a little above
    // it too, finer levels higher. The region overlay ignores depth, so it still draws over them.
    const segs = (len: number) => Math.max(4, Math.ceil((len / (2 * Math.PI)) * 512));
    return new SphereGeometry(1 + 0.0004 * (level + 1), segs(phiLength), segs(thetaLength), phiStart, phiLength, thetaStart, thetaLength);
  }

  /** Image fractions (u, v) under each screen sample that hits the globe's map band. */
  const ray = new Vector3();
  const hit = new Vector3();
  function visiblePoints(): [number, number][] {
    const pts: [number, number][] = [];
    const cam = o.camera.position;
    const inv = o.world.quaternion.clone().invert();
    const { t0, t1 } = o.band();
    for (const [x, y] of SAMPLES) {
      ray.set(x, y, 0.5).unproject(o.camera).sub(cam).normalize();
      // |cam + s·ray| = 1
      const b = cam.dot(ray);
      const disc = b * b - (cam.lengthSq() - 1);
      if (disc < 0) continue;
      const s = -b - Math.sqrt(disc);
      hit.copy(cam).addScaledVector(ray, s).applyQuaternion(inv);
      const theta = Math.acos(Math.max(-1, Math.min(1, hit.y)));
      const phi = Math.atan2(hit.z, -hit.x);
      const v = (theta - t0) / (t1 - t0);
      if (v < 0 || v > 1) continue; // on a pole cap
      pts.push([phi / (2 * Math.PI) - o.shift() / 360, v]);
    }
    return pts;
  }

  async function add(t: TileId): Promise<void> {
    const at = epoch;
    let d: Decoded;
    try {
      d = await o.load(tileUrl(o.levels[t.level], t.c, t.r));
    } catch {
      return failures.failed(t.key);
    }
    const tex = new Texture(d.src);
    tex.colorSpace = SRGBColorSpace;
    tex.flipY = !d.preFlipped;
    // The first level also stands in for the 8192 (see closeUp), drawn at down to 0.37:1, which shimmers without mipmaps.
    // The finer ones are only shown at about 1:1: going without saves a third of their memory.
    tex.generateMipmaps = t.level === 0;
    tex.minFilter = t.level === 0 ? LinearMipmapLinearFilter : LinearFilter;
    tex.magFilter = LinearFilter;
    tex.wrapS = tex.wrapT = ClampToEdgeWrapping;
    tex.anisotropy = o.anisotropy;
    tex.needsUpdate = true;
    // Checked for running out of GPU memory once the upload has finished on the GPU (a fence), not with a getError()
    // straight after it, which would hold up the page until then.
    let sent = false;
    const ok = await o
      .upload(() => {
        if (full || at !== epoch || !keep.has(t.key)) return; // no longer wanted by the time its turn came
        o.renderer.initTexture(tex);
        sent = true;
      })
      .then(
        (fits) => {
          if (!fits) full = true; // at once, before the next upload's turn
          return fits;
        },
        () => null,
      );
    closeImage(d.src);
    if (ok === null) failures.failed(t.key);
    else failures.loaded(t.key);
    if (!ok || !sent || at !== epoch) return tex.dispose();
    const mesh = new Mesh(patch(t.level, t.c, t.r), new MeshPhongMaterial({ map: tex, specular: 0x333333, shininess: 15 }));
    mesh.renderOrder = 0.5;
    mesh.visible = t.level <= top;
    group.add(mesh);
    cache.set(t.key, { ...t, mesh, tex }, keep);
    o.invalidate();
  }

  /** Fetches the next tiles the view is missing. */
  function next(): void {
    for (const t of need) {
      if (full || lost || flight.size >= TILE_PARALLEL) return;
      if (cache.has(t.key) || flight.has(t.key) || failures.blocked(t.key)) continue;
      flight.add(t.key);
      void add(t).then(() => {
        flight.delete(t.key);
        report();
        next();
      });
    }
  }

  function report(): void {
    let w = 0;
    for (let li = 0; li <= top; li++) {
      const level = need.filter((t) => t.level === li);
      if (!level.length || !level.every((t) => cache.has(t.key))) break;
      w = o.levels[li].w;
    }
    if (w !== shown) o.onShown?.((shown = w));
  }

  /** Shows every level up to `finest` (none without it) and loads what the view needs of them; with `hold`, loads nothing (see closeUp). */
  function update(finest: TileLevel | undefined, hold = false): void {
    top = finest ? o.levels.indexOf(finest) : -1;
    let changed = group.visible !== top >= 0;
    for (const [, t] of cache.entries()) {
      if (t.mesh.visible !== t.level <= top) changed = true;
      t.mesh.visible = t.level <= top;
    }
    group.visible = top >= 0;
    // Only redraw when something changed: a redraw asks for another update once the view settles.
    if (changed) o.invalidate();
    const pts = top >= 0 && !hold ? visiblePoints() : [];
    // The view moved on: what the last one still missed is dropped, bar the few already on their way.
    need = [];
    for (let li = 0; li <= top; li++) for (const [c, r] of tilesAt(o.levels[li], pts)) need.push({ key: `${li}:${c}:${r}`, level: li, c, r });
    keep = new Set(need.map((t) => t.key));
    for (const k of keep) cache.get(k); // the most recently used are the last to go
    if (top >= 0) {
      clearTimeout(idle);
      idle = undefined;
    } else {
      idle ??= setTimeout(() => {
        idle = undefined;
        cache.clear();
      }, IDLE_MS);
    }
    report();
    next();
  }

  /** The WebGL context is lost (or, with false, back): the tiles went with it, and have no image left to upload again. */
  function contextLost(is: boolean): void {
    lost = is;
    epoch++;
    cache.clear();
    report();
    next();
  }

  /** Padding or shift changed (admin preview): rebuild every patch. */
  function relayout(): void {
    for (const [, t] of cache.entries()) {
      t.mesh.geometry.dispose();
      t.mesh.geometry = patch(t.level, t.c, t.r);
    }
  }

  /** How many tiles of the first level the view shows. */
  const inView = (): number => tilesAt(o.levels[0], visiblePoints()).length;

  return { update, inView, relayout, contextLost };
}
