/**
 * The editor's map painting (G1 step 8): the frame loop (`draw` → `render`), the cached background and its pan
 * snapshot, underlays, parts and their clashes, badges, handles, province borders, the grid, the coastline, the Combine
 * preview, the hint bar and the status line. It reads the editor's state objects; the only state it keeps is its own
 * caches and the frame it has scheduled.
 */
import type { Position, RegionGeometry } from "../../shared/geo.ts";
import { MAX_VERTICES, WARN_VERTICES, areaPercent, closeRing, globeToImage, imageToGlobe, mapGeometry, normalizeWinding, round, wrapLonHalfOpen } from "../../shared/geo.ts";
import { findClashes, prepare, type Prepared } from "../../shared/clash.ts";
import { flatUnder, type LayerGroup } from "../../shared/groups.ts";
import { formatArea, sphereAreaKm2, validRadius } from "../../shared/measure.ts";
import { paintLayerStack, paintSpec, traceGeometry, traceOutline, traceRingOutline, type PaintLayer } from "../../shared/raster.ts";
import { fillUnderLayers, paintSpecOf, partColours, regionPaintLayers, type Clashes, type LayersShown } from "../../shared/region-paint.ts";
import { flatFit, regionData, underFill, type RegionFeature, type UnderEntry } from "../../shared/region.ts";
import type { Slot } from "../../shared/types.ts";
import { h } from "../dom.ts";
import { plural } from "../helpers.ts";
import { wrapsRound } from "./coast.ts";
import type { CombineTool } from "./combine-tool.ts";
import type { CommentTool } from "./comments.ts";
import type { DocState } from "./doc-state.ts";
import type { GestureState } from "./gesture-state.ts";
import { TOOL_HINTS, type Hint, type hintBar } from "./hint.ts";
import type { ZoomControls } from "./map-controls.ts";
import { countVertices, isOccupied, partAnchor, toGeometry, vkey, type History, type Parts } from "./model.ts";
import type { OverlayFilter } from "./overlay-filter.ts";
import type { Palette } from "./palette.ts";
import type { PinTool } from "./pin-tool.ts";
import type { PinsLayer } from "./pins-layer.ts";
import type { RouteTool } from "./route-tool.ts";
import type { sidePanel } from "./sheet.ts";
import type { SnapPrefs } from "./snap-prefs.ts";
import type { Snap, SnapRing } from "./snap.ts";
import type { SpotFocus } from "./spot.ts";
import { drawSpotRing, type SpotBar } from "./spot-ui.ts";
import { activeTool, type ToolFacts } from "./tool-groups.ts";
import type { ToolState } from "./tool-state.ts";
import type { ViewState } from "./view-state.ts";
import type { flatTiles } from "../../shared/flat-tiles.ts";

const HANDLE = 5;
/** Screen-pixel radius around a polygon's first point inside which a click closes the outline (the point lights up). */
export const CLOSE_R = 14;
const SNAP_COLOUR = "#4dd0e1";
/** The map's coastline, drawn while coast snapping is on. */
const COAST_COLOUR = "rgba(255,196,64,.8)";

export interface RenderOptions {
  /* The editor's state. */
  doc: DocState;
  hist: History;
  cam: ViewState;
  tsel: ToolState;
  gest: GestureState;
  prefs: SnapPrefs;
  /** Editing several maps together: their sources, else null. */
  live: { id: string; sha: string; feature: RegionFeature }[] | null;
  neighbours: RegionFeature[];
  slot: Slot;
  /** The base map's width / height. */
  aspect: number;
  /** The latitude scale of the flat map (2 / aspect). */
  ky: number;
  /** The slot's padding and shift. */
  frame: { north: number; south: number; shift: number };
  spot: SpotFocus | null;
  /* The canvas and the view helpers. */
  dlg: HTMLDialogElement;
  canvas: HTMLCanvasElement;
  mainCtx: CanvasRenderingContext2D;
  size: () => { w: number; h: number; vw: number };
  sx: (lon: number) => number;
  sy: (lat: number) => number;
  wx: (x: number) => number;
  nearest: (lon: number, near: number) => number;
  /* The base map: its image (the best tier loaded so far), that image's width, and the tiles. */
  img: () => HTMLImageElement | null;
  imgW: () => number;
  tileVersion: () => number;
  tiles: ReturnType<typeof flatTiles<HTMLImageElement>>;
  /* What the painting shows. */
  parts: () => Parts;
  pickedNow: () => number[];
  /** The Simplify preview, or null. */
  simplifyPreview: () => Parts | null;
  groupsNow: () => LayerGroup[];
  glue: () => { glued: Set<string> };
  lineTarget: () => boolean;
  closesAt: (x: number, y: number) => boolean;
  pendingTail: () => { pts: Position[]; traced: boolean } | null;
  snapName: (sn: Snap, rings: readonly SnapRing[]) => string;
  coastActive: () => boolean;
  /* The other tools and panels it paints or updates. */
  combineTool: CombineTool;
  commentTool: CommentTool;
  pinTool: PinTool;
  routeTool: RouteTool;
  pinsLayer: PinsLayer;
  overlays: OverlayFilter;
  palette: Palette;
  spotBar: SpotBar | null;
  side: ReturnType<typeof sidePanel>;
  hint: ReturnType<typeof hintBar>;
  zoomCtl: ZoomControls;
  toolFacts: ToolFacts;
  syncLayerBar: () => void;
  histTitles: () => void;
  /* Controls whose state follows the editor's. */
  undoBtn: HTMLButtonElement;
  redoBtn: HTMLButtonElement;
  gridBtn: HTMLButtonElement;
  snapBtn: HTMLButtonElement;
  coastBtn: HTMLButtonElement;
  keepOpenBtn: HTMLInputElement;
  optBar: HTMLElement;
  stats: HTMLElement;
  clashChip: HTMLButtonElement;
  clashList: HTMLElement;
  overlapsBox: HTMLElement;
}

export interface Render {
  /** Paints at the next frame (once, however often it is asked). */
  draw: () => void;
  /** The longitude offsets (multiples of 360) the map repeats at on screen. */
  offsets: () => number[];
  clashState: () => ClashState;
  /** A drag of these parts starts: the other parts' clashes are kept while it lasts. */
  beginClashDrag: (moving: Iterable<number>) => void;
  /** The drag ended: clashes are worked out from scratch again. */
  endClashDrag: () => void;
  /** The part whose badge is at (x, y) on screen, or -1. */
  hitBadge: (x: number, y: number) => number;
  partColour: (p: number) => string;
  partName: (p: number) => string;
  updateStatus: () => void;
  /** The editor closed: no frame or pan settle left pending. */
  stop: () => void;
}

/** The overlaps between the parts, for one history version (and the paint spec they were worked out with). */
export type ClashState = { version: number; parts: Parts; preps: Prepared[]; clashes: Clashes; spec: ReturnType<typeof paintSpecOf> };

export function createRender(host: RenderOptions): Render {
  const { doc, hist, cam, tsel, gest, prefs, live, neighbours, slot, aspect, ky, frame, spot, dlg, canvas, mainCtx, size, sx, sy, wx, nearest } = host;
  const { img, imgW, tileVersion, tiles, parts, pickedNow, simplifyPreview, groupsNow, glue, lineTarget, closesAt, pendingTail, snapName, coastActive } = host;
  const { combineTool, commentTool, pinTool, routeTool, pinsLayer, overlays, palette, spotBar, side, hint, zoomCtl, toolFacts, syncLayerBar, histTitles } = host;
  const { undoBtn, redoBtn, gridBtn, snapBtn, coastBtn, keepOpenBtn, optBar, stats, clashChip, clashList, overlapsBox } = host;
  /** The context the draw helpers use: the canvas, or the cached background layer while that is being painted. */
  let g = mainCtx;
  let raf = 0;
  function draw(): void {
    if (!dlg.isConnected) return;
    if (!raf) raf = requestAnimationFrame(render);
  }
  function offsets(): number[] {
    const { w } = size();
    const span = 360 * cam.view.k;
    const first = Math.floor((0 - sx(-180)) / span) - 1;
    const last = Math.floor((w - sx(-180)) / span) + 1;
    const out: number[] = [];
    for (let n = first; n <= last; n++) out.push(n * 360);
    return out;
  }
  const asGeometry = (p: Parts): RegionGeometry => ({ type: "MultiPolygon", coordinates: p.map((rings) => rings.map(closeRing)) });

  /*
   * ── Overlaps (clashes) between this region's own parts ──
   * Neighbours (other regions on the slot) are separate maps: they're drawn as outlines to trace against
   * and snap to, but never compared with this region, so they never cover or mark its parts.
   */
  let clashCache: ClashState | null = null;
  /** During a drag: the clashes where it began, and which parts the drag moves. */
  let dragBase: { cs: ClashState; moving: Set<number> } | null = null;
  /**
   * Clashes and the paint spec for the current parts, recomputed only when they change (not on pan or
   * zoom). While a drag moves some parts, only the pairs involving those parts are tested again.
   */
  const own0 = () => !!hist.state.owners;
  function clashState(): ClashState {
    if (clashCache && clashCache.version === hist.version) return clashCache;
    const ps = parts();
    let preps: Prepared[];
    let clashes: Clashes;
    const base = dragBase && hist.dragging && dragBase.cs.preps.length === ps.length ? dragBase : null;
    if (clashCache && clashCache.parts === ps && !own0()) {
      // Only a property changed (colour, label, opacity…): the geometry is the same objects, so the overlaps are too.
      preps = clashCache.preps;
      clashes = clashCache.clashes;
    } else if (ps.length < 2) {
      // One part can't overlap anything: nothing to prepare (a big ring would cost milliseconds per drag move).
      preps = [];
      clashes = { internal: [] };
    } else if (base && base.moving.size < ps.length) {
      const mv = base.moving;
      preps = ps.map((r, i) => (mv.has(i) ? prepare(r) : base.cs.preps[i]));
      clashes = {
        internal: [...base.cs.clashes.internal.filter(([i, j]) => !mv.has(i) && !mv.has(j)), ...findClashes(preps, mv)],
      };
    } else {
      preps = ps.map((r) => prepare(r));
      clashes = { internal: findClashes(preps) };
    }
    const st = hist.state;
    const occupied = ps.map((_, p) => isOccupied(st, p));
    // Editing several regions together: each region is its own map, so only its own parts overlap (as in the embed).
    const own = st.owners;
    if (own) clashes = { internal: clashes.internal.filter(([i, j]) => own[i] === own[j]) };
    const spec = paintSpecOf({ color: st.props.color, legend: st.props.legend, parts: st.styles, ...(occupied.some(Boolean) ? { occupied } : {}), geometry: asGeometry(ps), ...(st.lines?.length ? { provinceBorders: st.lines } : {}), ...(st.props.nationalBorders ? { nationalBorders: true } : {}) }, clashes);
    clashCache = { version: hist.version, parts: ps, preps, clashes, spec };
    return clashCache;
  }
  /** Call when a drag starts: later clashState() calls only re-test the moving parts. */
  function beginClashDrag(moving: Iterable<number>): void {
    dragBase = { cs: clashState(), moving: new Set(moving) };
  }
  const partName = (p: number): string => {
    const t = hist.state.labels[p]?.trim();
    return t ? `part ${p + 1} (${t})` : `part ${p + 1}`;
  };
  let clashListVersion = -1;
  /** The side panel's list of overlaps (plain text only: labels and names are untrusted). */
  function syncClashList(cs: ClashState): void {
    if (clashListVersion === cs.version || hist.dragging) return;
    clashListVersion = cs.version;
    const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
    const rows: HTMLElement[] = [];
    for (const [i, j] of cs.clashes.internal) {
      const [lo, hi] = i < j ? [i, j] : [j, i];
      const contested = partColour(hi) !== partColour(lo);
      const [oh, ol] = [isOccupied(hist.state, hi), isOccupied(hist.state, lo)];
      rows.push(
        h(
          "li",
          { dataset: { clash: `${i}:${j}` } },
          oh !== ol
            ? `${cap(partName(oh ? hi : lo))} occupies part of ${partName(oh ? lo : hi)}`
            : oh
              ? `${cap(partName(lo))} and ${partName(hi)} overlap (both occupied areas)`
              : !contested
                ? `${cap(partName(lo))} and ${partName(hi)} overlap (same colour)`
                : `${cap(partName(lo))} and ${partName(hi)}: contested, striped in both colours`,
        ),
      );
    }
    // No overlaps: no chip and no list (nothing is shown).
    clashList.replaceChildren(...rows);
    clashChip.textContent = plural(rows.length, "overlap");
    clashChip.title = rows.length ? `Where parts overlap: ${plural(rows.length, "overlap")}` : "";
    clashChip.hidden = !rows.length;
    if (!rows.length) {
      overlapsBox.hidden = true;
      clashChip.setAttribute("aria-expanded", "false");
    }
  }

  /* ── Underlays: the regions shown under this one, cut to its outline, painted under it (its own offscreen layer, repainted only when the view or the underlays change) ── */
  const underLayerCache = new Map<string, PaintLayer>();
  const underOn = (): UnderEntry[] => flatUnder(groupsNow()).filter((e) => e.on);
  const underPaint = (id: string): PaintLayer | null => {
    let l = underLayerCache.get(id);
    if (!l) {
      const n = neighbours.find((x) => x.id === id);
      if (!n) return null;
      l = regionPaintLayers(regionData(n))[0];
      underLayerCache.set(id, l);
    }
    return l;
  };
  let underBg: { key: string; canvas: HTMLCanvasElement } | null = null;
  function drawUnder(p: Parts, offs: number[], viewKey: string): LayersShown {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const layers = underOn().flatMap((e) => {
      const l = underPaint(e.id);
      return l ? [{ ...l, opacity: underFill(e.fill) ?? l.opacity }] : [];
    });
    if (!layers.length || !p.length) return "none";
    const key = `${viewKey}|${underOn().map((e) => `${e.id}:${e.fill ?? ""}`).join(",")}`;
    if (!underBg || underBg.key !== key) {
      const c = underBg?.canvas ?? document.createElement("canvas");
      c.width = canvas.width;
      c.height = canvas.height;
      const u = c.getContext("2d")!;
      u.setTransform(dpr, 0, 0, dpr, 0, 0);
      paintLayerStack(u, layers, sx, sy, offs, { lineWidth: 2 }, { w: canvas.width / dpr, h: canvas.height / dpr });
      underBg = { key, canvas: c };
    }
    g.save();
    if (hist.state.props.underClip !== false) {
      g.beginPath();
      // Nonzero over consistently wound parts, as the viewer's layer stack clips: overlapping (contested) parts add up instead of cancelling.
      if (underClipGeom?.parts !== p) underClipGeom = { parts: p, geometry: { type: "MultiPolygon", coordinates: p.map((rings) => normalizeWinding(rings.map(closeRing))) } };
      traceGeometry(g, underClipGeom.geometry, sx, sy, offs);
      g.clip("nonzero");
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(underBg.canvas, 0, 0);
    g.restore();
    return layers.some((l) => l.spec.parts.length) ? "parts" : "pins";
  }
  /** The under-layer clip, rebuilt only when the parts array changes (it is replaced, never edited in place). */
  let underClipGeom: { parts: Parts; geometry: RegionGeometry } | null = null;
  let bg: { key: string; img: HTMLImageElement | null; canvas: HTMLCanvasElement } | null = null;
  /*
   * Panning: repainting the map, tiles and every part at each pointer move is the slow part (a region with
   * many parts costs ~100 ms a frame). While the map is dragged the last full frame is just slid across
   * the canvas, and the real repaint happens once the pointer rests for a moment and when it is let go.
   */
  let drawnView: { cx: number; cy: number; k: number } | null = null;
  let panSnap: HTMLCanvasElement | null = null;
  let panSettled = false;
  let panTimer = 0;
  function panFrame(dpr: number): void {
    if (!panSnap) {
      panSnap = document.createElement("canvas");
      panSnap.width = canvas.width;
      panSnap.height = canvas.height;
      panSnap.getContext("2d")!.drawImage(canvas, 0, 0);
    }
    const dx = (drawnView!.cx - cam.view.cx) * cam.view.k * dpr;
    const dy = (cam.view.cy - drawnView!.cy) * cam.view.k * ky * dpr;
    mainCtx.setTransform(1, 0, 0, 1, 0, 0);
    mainCtx.fillStyle = "#14120f";
    mainCtx.fillRect(0, 0, canvas.width, canvas.height);
    mainCtx.drawImage(panSnap, Math.round(dx), Math.round(dy));
    tiles.update(cam.view, ky, size); // load what the drag is about to reveal while it is still moving
    pinTool.reposition();
    commentTool.reposition();
    updateStatus();
    window.clearTimeout(panTimer);
    panTimer = window.setTimeout(() => {
      panSettled = true;
      draw();
    }, 140);
  }
  function render(): void {
    raf = 0;
    if (!dlg.isConnected) return;
    syncLayerBar();
    const { w, h: hh } = size();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hh * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(hh * dpr);
      panSnap = null;
      drawnView = null;
    }
    if (gest.drag?.kind === "pan" && !panSettled && drawnView && drawnView.k === cam.view.k) return panFrame(dpr);
    window.clearTimeout(panTimer);
    panSettled = false;
    panSnap = null;
    const offs = offsets();
    // Everything under the region (map, tiles, grid, coast, neighbour outlines) only changes with the view, so it's
    // painted once into an offscreen layer and copied each frame: dragging a vertex repaints just the region.
    const shownNb = neighbours.filter((_, i) => overlays.visible(i));
    const viewKey = `${canvas.width}x${canvas.height}|${cam.view.cx},${cam.view.cy},${cam.view.k}`;
    const bgKey = `${viewKey}|${tileVersion()}|${imgW()}|${prefs.gridOn}|${coastActive()}|${neighbours.map((_, i) => (overlays.visible(i) ? 1 : 0)).join("")}`;
    if (!bg || bg.key !== bgKey || bg.img !== img()) {
      const layer = bg?.canvas ?? document.createElement("canvas");
      if (layer.width !== canvas.width || layer.height !== canvas.height) {
        layer.width = canvas.width;
        layer.height = canvas.height;
      }
      g = layer.getContext("2d")!;
      try {
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.fillStyle = "#14120f";
        g.fillRect(0, 0, w, hh);
        if (img()) {
          g.imageSmoothingQuality = "high";
          for (const off of offs) g.drawImage(img()!, sx(-180 + off), sy(90), 360 * cam.view.k, 180 * cam.view.k * ky);
          tiles.update(cam.view, ky, size);
          tiles.draw(g, sx, w, hh, offs, 360 * cam.view.k, sy(90), 180 * cam.view.k * ky);
        }
        if (prefs.gridOn) drawGrid(offs);
        if (coastActive()) drawCoast(offs);
        // Neighbours on the same slot: thin grey outlines to trace against.
        if (shownNb.length) {
          g.save();
          g.lineWidth = 1;
          g.strokeStyle = "rgba(220,220,220,.75)";
          g.setLineDash([]);
          g.beginPath();
          for (const n of shownNb) traceOutline(g, n.geometry, sx, sy, offs);
          g.stroke();
          g.restore();
        }
      } finally {
        g = mainCtx;
      }
      bg = { key: bgKey, img: img(), canvas: layer };
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(bg.canvas, 0, 0);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const p = simplifyPreview() ?? parts();
    const s = hist.state.props;
    const cs = clashState();
    syncClashList(cs);
    // The layers are shown under the region (as in the embed): it keeps its borders, its fill follows fillUnderLayers.
    // The underlays only change with the view (not with tiles loading or the grid): their layer is keyed on it alone.
    const fillNow = fillUnderLayers(s.fillOpacity, s.layerFill, drawUnder(p, offs, viewKey), s.underClip === false);
    if (p.length) {
      paintSpec(g, cs.spec, sx, sy, offs, { fillOpacity: (fillNow ?? s.fillOpacity) * (simplifyPreview() ? 0.4 : 1), lineWidth: 2, noFill: fillNow === null }, { w, h: hh });
      const sl = (hist.state.lines ?? [])[tsel.selLine];
      if (sl) {
        g.save();
        g.lineWidth = 4;
        g.lineJoin = "round";
        g.strokeStyle = "#ffd400";
        g.globalAlpha = 0.7;
        g.beginPath();
        for (const off of offs) sl.forEach((pt, i) => (i ? g.lineTo(sx(pt[0] + off), sy(pt[1])) : g.moveTo(sx(pt[0] + off), sy(pt[1]))));
        g.stroke();
        g.restore();
      }
      const sp = parts()[tsel.selPart];
      if (sp) {
        g.save();
        g.lineWidth = 3;
        g.lineJoin = "round";
        g.strokeStyle = "#ffd400";
        g.beginPath();
        for (const ring of sp) traceRingOutline(g, ring, sx, sy, offs);
        g.stroke();
        g.restore();
      }
      const pk = pickedNow();
      if (pk.length) {
        g.save();
        g.lineWidth = 3;
        g.lineJoin = "round";
        g.setLineDash([8, 4]);
        g.strokeStyle = "#ffd400";
        g.beginPath();
        for (const q of pk) for (const ring of parts()[q] ?? []) traceRingOutline(g, ring, sx, sy, offs);
        g.stroke();
        g.restore();
      }
      const hp = parts()[tsel.hoverPart];
      if (hp) {
        g.save();
        g.setLineDash([6, 4]);
        g.lineWidth = 2.5;
        g.strokeStyle = "#ffffff";
        g.beginPath();
        for (const ring of hp) traceRingOutline(g, ring, sx, sy, offs);
        g.stroke();
        g.restore();
      }
      if (simplifyPreview()) {
        g.save();
        g.setLineDash([5, 4]);
        g.lineWidth = 1.5;
        g.strokeStyle = "#ffffff";
        g.beginPath();
        traceOutline(g, asGeometry(simplifyPreview()!), sx, sy, offs);
        g.stroke();
        g.restore();
      }
    }
    if (tsel.problem) {
      const ring = parts()[tsel.problem.p]?.[tsel.problem.r];
      if (ring) {
        g.save();
        g.strokeStyle = "#ff2d2d";
        g.lineWidth = 3;
        g.beginPath();
        for (const e of tsel.problem.edges) {
          const a = ring[e];
          const b = ring[(e + 1) % ring.length];
          for (const off of offs) {
            g.moveTo(sx(a[0] + off), sy(a[1]));
            g.lineTo(sx(b[0] + off), sy(b[1]));
          }
        }
        if (!tsel.problem.edges.length) traceRingOutline(g, ring, sx, sy, offs);
        g.stroke();
        g.restore();
      }
    }
    pinsLayer.draw(g, offs);
    routeTool.draw(g);
    if (spot && spotBar?.shown()) drawSpotRing(g, spot, sx, sy, offs, cam.view.k, ky);
    pinTool.reposition();
    routeTool.reposition();
    commentTool.reposition();
    if (combineTool.state) drawCombine(offs);
    if (tsel.tool === "select" && !simplifyPreview() && !combineTool.state) {
      drawHandles(offs);
      drawLineHandles(offs);
    }
    if ((parts().length > 1 || hist.state.locked.some((l) => l !== false)) && !simplifyPreview()) drawBadges(offs);
    else badgeAt = [];
    if (gest.drawing || gest.drag?.kind === "free") {
      const pts = gest.drawing ?? (gest.drag as { pts: Position[] }).pts;
      g.save();
      g.strokeStyle = s.color;
      g.lineWidth = 2;
      g.beginPath();
      // In every copy of the wrapped map, as the parts are.
      for (const off of offs) pts.forEach((pt, i) => (i ? g.lineTo(sx(pt[0] + off), sy(pt[1])) : g.moveTo(sx(pt[0] + off), sy(pt[1]))));
      g.stroke();
      if (gest.drawing && gest.drag?.kind === "free") {
        // The stroke being drawn, joined to the open line's end.
        const last = gest.drawing[gest.drawing.length - 1];
        g.beginPath();
        for (const off of offs) {
          g.moveTo(sx(last[0] + off), sy(last[1]));
          for (const pt of gest.drag.pts) g.lineTo(sx(pt[0] + off), sy(pt[1]));
        }
        g.stroke();
      }
      // From the last point to the pointer, along a border where the next click would trace one.
      const tail = gest.drawing ? pendingTail() : null;
      if (tail && gest.drawing) {
        const last = gest.drawing[gest.drawing.length - 1];
        g.beginPath();
        g.moveTo(sx(last[0]), sy(last[1]));
        for (const q of tail.pts) g.lineTo(sx(q[0]), sy(q[1]));
        if (tail.traced) {
          g.strokeStyle = SNAP_COLOUR;
          g.lineWidth = 3;
        }
        g.stroke();
        g.fillStyle = SNAP_COLOUR;
        for (const q of tail.pts.slice(0, -1)) {
          g.beginPath();
          g.arc(sx(q[0]), sy(q[1]), 2.5, 0, Math.PI * 2);
          g.fill();
        }
      }
      g.fillStyle = "#fff";
      if (gest.drawing && gest.cursor && (tsel.tool === "polygon" || tsel.tool === "freehand") && closesAt(sx(gest.cursor[0]), sy(gest.cursor[1]))) {
        // The next click closes the outline: light the first point up.
        g.save();
        g.strokeStyle = SNAP_COLOUR;
        g.fillStyle = SNAP_COLOUR;
        g.lineWidth = 3;
        g.beginPath();
        g.arc(sx(nearest(pts[0][0], gest.cursor[0])), sy(pts[0][1]), CLOSE_R, 0, Math.PI * 2);
        g.globalAlpha = 0.25;
        g.fill();
        g.globalAlpha = 1;
        g.stroke();
        g.restore();
      }
      for (const [i, pt] of pts.entries()) {
        g.beginPath();
        g.arc(sx(pt[0]), sy(pt[1]), i === 0 ? 6 : 3.5, 0, Math.PI * 2);
        g.fill();
      }
      g.restore();
    }
    if (gest.snapHint && prefs.snapOn && !simplifyPreview()) {
      const q = gest.snapHint.snap.pos;
      g.save();
      g.strokeStyle = SNAP_COLOUR;
      g.lineWidth = 2;
      for (const off of offs) {
        const x = sx(q[0] + off);
        const y = sy(q[1]);
        if (x < -20 || x > w + 20) continue;
        g.beginPath();
        if (gest.snapHint.snap.kind === "vertex") g.arc(x, y, 7, 0, Math.PI * 2);
        else {
          g.moveTo(x - 6, y);
          g.lineTo(x, y - 6);
          g.lineTo(x + 6, y);
          g.lineTo(x, y + 6);
          g.closePath();
        }
        g.stroke();
      }
      g.restore();
    }
    if (gest.drag?.kind === "box") {
      g.save();
      g.strokeStyle = "#fff";
      g.setLineDash([4, 3]);
      g.strokeRect(Math.min(gest.drag.x0, gest.drag.x1), Math.min(gest.drag.y0, gest.drag.y1), Math.abs(gest.drag.x1 - gest.drag.x0), Math.abs(gest.drag.y1 - gest.drag.y0));
      g.restore();
    }
    drawnView = { cx: cam.view.cx, cy: cam.view.cy, k: cam.view.k };
    updateStatus();
  }

  /** Each part's colour, worked out once per change of the colours or the parts (badges ask for it per part per frame). */
  let colours: { color: string; legend: unknown; styles: unknown; n: number; at: string[] } | null = null;
  /** The colour part p is drawn in. */
  const partColour = (p: number): string => {
    const st = hist.state;
    if (!colours || colours.color !== st.props.color || colours.legend !== st.props.legend || colours.styles !== st.styles || colours.n !== st.parts.length) {
      colours = { color: st.props.color, legend: st.props.legend, styles: st.styles, n: st.parts.length, at: partColours({ color: st.props.color, legend: st.props.legend, parts: st.styles }, st.parts.length) };
    }
    return colours.at[p] ?? st.props.color;
  };
  // Badge positions, recomputed only when the parts change (not on every pan or hover).
  let anchors: { version: number; at: (Position | null)[] } = { version: -1, at: [] };
  /** Badge positions as last drawn (none when badges aren't shown), for clicking them. */
  let badgeAt: (Position | null)[] = [];
  function hitBadge(x: number, y: number): number {
    // badgeAt is empty when no badges are drawn; a single part has one when it is locked.
    if (simplifyPreview()) return -1;
    const cl = wx(x);
    for (let p = badgeAt.length - 1; p >= 0; p--) {
      const a = badgeAt[p];
      if (a && Math.hypot(sx(nearest(a[0], cl)) - x, sy(a[1]) - y) <= 12) return p;
    }
    return -1;
  }
  /** A small padlock (locked part) centred at x, y, on the badge's top-right. */
  function drawLock(x: number, y: number): void {
    g.save();
    g.beginPath();
    g.arc(x, y, 7.5, 0, Math.PI * 2);
    g.fillStyle = "#ffd400";
    g.fill();
    g.strokeStyle = "rgba(20,18,14,.9)";
    g.lineWidth = 1.5;
    g.stroke();
    // Shackle and body.
    g.beginPath();
    g.arc(x, y - 1.5, 2.3, Math.PI, 0);
    g.stroke();
    g.fillStyle = "rgba(20,18,14,.9)";
    g.fillRect(x - 3.5, y - 1.5, 7, 5);
    g.restore();
  }
  /** Numbered badges ("1", "2", …) on each part, matching the Parts list in the side panel. */
  function drawBadges(offs: number[]): void {
    if (anchors.version !== hist.version) anchors = { version: hist.version, at: parts().map((rings) => partAnchor(rings)) };
    badgeAt = anchors.at;
    const { w, h: hh } = size();
    g.save();
    g.textAlign = "center";
    g.textBaseline = "middle";
    anchors.at.forEach((a, p) => {
      if (!a) return;
      const hot = p === tsel.hoverPart || p === tsel.selPart;
      const r = hot ? 14 : 11;
      const fill = partColour(p);
      g.font = `600 ${hot ? 13 : 11}px system-ui, sans-serif`;
      for (const off of offs) {
        const x = sx(a[0] + off);
        const y = sy(a[1]);
        if (x < -r || x > w + r || y < -r || y > hh + r) continue;
        // A dark chip with a ring in the part's colour reads on any fill and any map.
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        // The selected part's badge is filled with its colour.
        g.fillStyle = p === tsel.selPart ? fill : "rgba(20,18,14,.85)";
        g.fill();
        g.lineWidth = hot ? 3.5 : 2.5;
        g.strokeStyle = hot ? "#fff" : fill;
        g.stroke();
        g.fillStyle = "#fff";
        if (p === tsel.selPart) {
          g.lineWidth = 3;
          g.strokeStyle = "rgba(0,0,0,.7)";
          g.strokeText(String(p + 1), x, y + 0.5);
        }
        g.fillText(String(p + 1), x, y + 0.5);
        if (hist.state.locked[p] !== false) drawLock(x + r * 0.8, y - r * 0.8);
      }
    });
    g.restore();
  }

  function drawLineHandles(offs: number[]): void {
    g.save();
    g.fillStyle = "#fff";
    g.strokeStyle = "#000";
    (hist.state.lines ?? []).forEach((line, l) => {
      if (l !== tsel.selLine) return;
      for (let k = 0; k + 1 < line.length; k++) {
        g.save();
        g.fillStyle = "rgba(255,255,255,.55)";
        for (const off of offs) {
          g.beginPath();
          g.arc(sx((line[k][0] + line[k + 1][0]) / 2 + off), sy((line[k][1] + line[k + 1][1]) / 2), 3, 0, Math.PI * 2);
          g.fill();
          g.stroke();
        }
        g.restore();
      }
      for (const pt of line)
        for (const off of offs) {
          g.fillRect(sx(pt[0] + off) - HANDLE / 2, sy(pt[1]) - HANDLE / 2, HANDLE, HANDLE);
          g.strokeRect(sx(pt[0] + off) - HANDLE / 2, sy(pt[1]) - HANDLE / 2, HANDLE, HANDLE);
        }
    });
    g.restore();
  }
  /** Rings with more vertices than this get thinned handles (see drawHandles). */
  const DENSE_RING = 1500;
  const MIN_HANDLE_GAP = 5;
  const MIN_MIDPOINT_EDGE = 14;
  /** Bounds of each ring [west, south, east, north], kept for as long as the ring object lives (rings are never mutated). */
  const ringBoxes = new WeakMap<Position[], [number, number, number, number]>();
  function ringBox(ring: Position[]): [number, number, number, number] {
    let b = ringBoxes.get(ring);
    if (!b) {
      b = [Infinity, Infinity, -Infinity, -Infinity];
      for (const [x, y] of ring) {
        if (x < b[0]) b[0] = x;
        if (x > b[2]) b[2] = x;
        if (y < b[1]) b[1] = y;
        if (y > b[3]) b[3] = y;
      }
      ringBoxes.set(ring, b);
    }
    return b;
  }
  function drawHandles(offs: number[]): void {
    const { w, h: hh } = size();
    const glued = glue().glued;
    const vis = (x: number, y: number) => x > -10 && x < w + 10 && y > -10 && y < hh + 10;
    g.save();
    parts().forEach((rings, p) =>
      rings.forEach((ring, r) => {
        const n = ring.length;
        // A ring that's entirely off screen (in every copy of the map) has no handle to draw: skip its whole loop
        // (a part you aren't dragging, a long way off, costs nothing per frame).
        const [bw, bs, be, bn] = ringBox(ring);
        const top = sy(bn) - 10;
        const bottom = sy(bs) + 10;
        if (bottom < 0 || top > hh || !offs.some((off) => sx(be + off) + 10 >= 0 && sx(bw + off) - 10 <= w)) return;
        // Midpoints first (under the vertices).
        g.fillStyle = "rgba(255,255,255,.55)";
        g.strokeStyle = "rgba(0,0,0,.6)";
        g.lineWidth = 1;
        // A big ring (a combined map's coastline) has more handles than pixels when zoomed out: draw
        // one every few pixels, and no midpoints on edges too short to grab. Every vertex is still hit-testable.
        const dense = n > DENSE_RING;
        for (let i = 0; i < n; i++) {
          const a = ring[i];
          const b = ring[(i + 1) % n];
          if (dense && Math.hypot(sx(b[0]) - sx(a[0]), sy(b[1]) - sy(a[1])) < MIN_MIDPOINT_EDGE) continue;
          const mx = (a[0] + b[0]) / 2;
          const my = (a[1] + b[1]) / 2;
          for (const off of offs) {
            const x = sx(mx + off);
            const y = sy(my);
            if (!vis(x, y)) continue;
            g.beginPath();
            g.arc(x, y, 3, 0, Math.PI * 2);
            g.fill();
            g.stroke();
          }
        }
        let lastX = -Infinity;
        let lastY = -Infinity;
        for (let i = 0; i < n; i++) {
          const key = tsel.selection.size > 0 || glued.size > 0 ? vkey({ p, r, i }) : "";
          const sel = tsel.selection.size > 0 && tsel.selection.has(key);
          if (dense && !sel && !(glued.size > 0 && glued.has(key))) {
            const x0 = sx(ring[i][0]);
            const y0 = sy(ring[i][1]);
            if (Math.abs(x0 - lastX) < MIN_HANDLE_GAP && Math.abs(y0 - lastY) < MIN_HANDLE_GAP) continue;
            lastX = x0;
            lastY = y0;
          }
          g.fillStyle = sel ? "#ffd400" : "#ffffff";
          g.strokeStyle = "#000";
          const stuck = glued.size > 0 && glued.has(key);
          for (const off of offs) {
            const x = sx(ring[i][0] + off);
            const y = sy(ring[i][1]);
            if (!vis(x, y)) continue;
            if (stuck) {
              // Attached to another part's vertex: a diamond in the snap colour (moves with it).
              const d = HANDLE / 2 + 1.5 + (sel ? 1 : 0);
              g.save();
              g.fillStyle = sel ? "#ffd400" : SNAP_COLOUR;
              g.beginPath();
              g.moveTo(x, y - d);
              g.lineTo(x + d, y);
              g.lineTo(x, y + d);
              g.lineTo(x - d, y);
              g.closePath();
              g.fill();
              g.stroke();
              g.restore();
              continue;
            }
            g.fillRect(x - HANDLE / 2 - (sel ? 1 : 0), y - HANDLE / 2 - (sel ? 1 : 0), HANDLE + (sel ? 2 : 0), HANDLE + (sel ? 2 : 0));
            g.strokeRect(x - HANDLE / 2 - (sel ? 1 : 0), y - HANDLE / 2 - (sel ? 1 : 0), HANDLE + (sel ? 2 : 0), HANDLE + (sel ? 2 : 0));
          }
        }
      }),
    );
    g.restore();
  }

  function drawGrid(offs: number[]): void {
    const { w } = size();
    g.save();
    g.lineWidth = 1;
    for (let lat = -75; lat <= 75; lat += 15) {
      const il = globeToImage([0, lat], frame)[1];
      if (il < -90 || il > 90) continue;
      g.strokeStyle = lat === 0 ? "rgba(232,196,74,.7)" : "rgba(201,169,78,.3)";
      g.beginPath();
      g.moveTo(0, sy(il));
      g.lineTo(w, sy(il));
      g.stroke();
    }
    for (let lon = -180; lon < 180; lon += 15) {
      const x0 = globeToImage([lon, 0], frame)[0];
      g.strokeStyle = lon === 0 ? "rgba(232,80,80,.65)" : "rgba(201,169,78,.3)";
      for (const off of offs) {
        g.beginPath();
        g.moveTo(sx(x0 + off), sy(90));
        g.lineTo(sx(x0 + off), sy(-90));
        g.stroke();
      }
    }
    g.restore();
  }

  /** The hint bar's words (hint.ts): the tool, then the next step with its keys, then the selected part and its vertices. */
  function hintNow(): Hint {
    if (commentTool.active()) return { tool: "Comment", steps: TOOL_HINTS.comment };
    if (pinTool.active()) return { tool: "Pin", steps: TOOL_HINTS.pin };
    if (routeTool.active()) return { tool: "Route", steps: TOOL_HINTS.route };
    const snapStep = gest.snapHint && prefs.snapOn ? [`snaps to ${snapName(gest.snapHint.snap, gest.snapHint.rings)}`] : [];
    if (tsel.tool === "select") {
      if (tsel.selPart < 0) return { tool: "Select", steps: [...TOOL_HINTS.select, ...snapStep] };
      const nv = countVertices([parts()[tsel.selPart]]);
      return { tool: "Select", steps: [tsel.pickHint || `Part ${tsel.selPart + 1} selected`, `${nv.toLocaleString()} vertices`, "{Delete} removes it", "{[} {]} layer order", ...snapStep] };
    }
    if (tsel.tool === "fill") return { tool: "Fill", steps: TOOL_HINTS.fill };
    const name = tsel.tool === "polygon" ? "Polygon" : "Freehand";
    const what = tsel.target === "cut" ? "Cut" : tsel.target === "split" ? "Split" : tsel.target === "border" ? "Province border" : tsel.target === "extend" ? (gest.extendTarget >= 0 ? `Extend part ${gest.extendTarget + 1}` : "Extend") : "";
    const label = what ? `${name} (${what})` : name;
    if (tsel.tool === "freehand" && gest.drawing && !lineTarget()) return { tool: "Open line", steps: [`${gest.drawing.length} points`, "tap the first point or press {Enter} to close", "{Backspace} takes a stroke back", ...snapStep] };
    if (gest.drawing && tsel.tool === "polygon") {
      const traced = pendingTail()?.traced ? [`follows the border${gest.traceFlip ? " the other way" : ""} ({Tab}: ${gest.traceFlip ? "back" : "other way"})`] : [];
      const close = lineTarget() ? "double-click or {Enter} finishes" : "click the first point or {Enter} closes";
      return { tool: label, steps: [`${gest.drawing.length} points`, close, "{Backspace} takes one back", "{Esc} cancels", ...traced, ...snapStep] };
    }
    const resting = TOOL_HINTS[tsel.target === "part" ? tsel.tool : tsel.target] ?? TOOL_HINTS[tsel.tool];
    return { tool: label, steps: [...resting, ...snapStep] };
  }
  function zoomPercent(): number {
    const { vw, h: hh } = size();
    if (cam.fullFit.w !== vw || cam.fullFit.h !== hh) cam.fullFit = { w: vw, h: hh, k: flatFit([-180, -90, 180, 90], aspect, vw, hh).k };
    return (cam.view.k / cam.fullFit.k) * 100;
  }

  function updateStatus(): void {
    const n = countVertices(parts());
    const parts_ = parts().length;
    hint.set(hintNow());
    hint.at(gest.cursor ? `lon ${round(wrapLonHalfOpen(gest.cursor[0]), 3)}, lat ${round(gest.cursor[1], 3)}` : "");
    zoomCtl.setPercent(zoomPercent());
    undoBtn.disabled = !hist.canUndo;
    redoBtn.disabled = !hist.canRedo;
    histTitles();
    for (const b of dlg.querySelectorAll<HTMLButtonElement>("button.tool")) b.setAttribute("aria-pressed", String(b.dataset.tool === tsel.tool && !pinTool.active() && !routeTool.active() && !commentTool.active()));
    // Dim the tools that need something first, and bring the current tool's group forward on phones (palette.ts).
    toolFacts.parts = parts_;
    toolFacts.selected = tsel.selPart >= 0;
    toolFacts.picked = tsel.pickedVersion === hist.version ? tsel.picked.length : 0;
    toolFacts.saved = !!live || !doc.isNew;
    palette.sync(toolFacts, activeTool({ pin: pinTool.active(), route: routeTool.active(), comment: commentTool.active(), tool: tsel.tool, target: tsel.target }));
    gridBtn.setAttribute("aria-pressed", String(prefs.gridOn));
    snapBtn.setAttribute("aria-pressed", String(prefs.snapOn));
    optBar.hidden = tsel.tool !== "freehand" || lineTarget();
    keepOpenBtn.checked = prefs.keepOpen;
    coastBtn.setAttribute("aria-pressed", String(coastActive()));
    // The spherical area is skipped mid-drag (it costs a few ms at 2,000 vertices) and refreshed on release.
    // Only when the parts changed (not on every pan or pointer move).
    if ((!hist.dragging && cam.areaOf !== parts()) || cam.lastArea < 0) {
      cam.areaOf = parts();
      cam.lastArea = parts_ ? areaPercent(mapGeometry(toGeometry(parts()), (p) => imageToGlobe(p, frame))) : 0;
    }
    const area = cam.lastArea;
    const real = validRadius(slot.radius) ? ` (about ${formatArea((area / 100) * sphereAreaKm2(slot.radius), "km")} · ${formatArea((area / 100) * sphereAreaKm2(slot.radius), "mi")})` : "";
    // One short line in the Parts footer; the full sentence (with the real area) is its tooltip.
    const pct = area < 0.01 ? area.toFixed(4) : area.toFixed(2);
    stats.textContent = `${n.toLocaleString()} vertices · ${pct}% of the globe`;
    stats.title = `${n.toLocaleString()} vertices in ${parts_} part${parts_ === 1 ? "" : "s"} · about ${pct}% of the globe's surface${real}`;
    stats.classList.toggle("error", !live && n >= WARN_VERTICES);
    side.badge("parts", parts_ > 1 ? String(parts_) : "");
    if (!live && n >= WARN_VERTICES) stats.textContent += ` · close to the ${MAX_VERTICES.toLocaleString()}-vertex limit`;
  }
  function drawCombine(offs: number[]): void {
    combineTool.draw(g, offs);
  }
  /** Coast lines on screen, simplified to about a pixel. */
  function drawCoast(offs: number[]): void {
    if (!prefs.coast) return;
    const tol = 1 / cam.view.k;
    const { w, h: hgt } = size();
    g.save();
    g.lineWidth = 1;
    g.strokeStyle = COAST_COLOUR;
    g.setLineDash([]);
    g.beginPath();
    for (const r of prefs.coast.ringsAt(tol)) {
      const [west, south, east, north] = r.box;
      if (sy(north) > hgt || sy(south) < 0) continue;
      for (const off of offs) {
        if (sx(east + off) < 0 || sx(west + off) > w) continue;
        r.pts.forEach(([x, y], i) => (i ? g.lineTo(sx(x + off), sy(y)) : g.moveTo(sx(x + off), sy(y))));
        // An open coast line has no closing edge; one right round the globe closes on its start one turn on.
        if (wrapsRound(r)) {
          const [x0, y0] = r.pts[0];
          g.lineTo(sx(nearest(x0, r.pts[r.pts.length - 1][0]) + off), sy(y0));
        } else if (!r.open) g.closePath();
      }
    }
    g.stroke();
    g.restore();
  }

  function endClashDrag(): void {
    dragBase = null;
  }
  function stop(): void {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    window.clearTimeout(panTimer);
    panTimer = 0;
  }
  return { draw, offsets, clashState, beginClashDrag, endClashDrag, hitBadge, partColour, partName, updateStatus, stop };
}
