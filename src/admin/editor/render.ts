/**
 * The editor's map painting (G1 step 8): the frame loop (`draw` → `render`), the cached background and its pan
 * snapshot, the parts, the selection, province borders, the Combine preview and the line being drawn. Its sections are
 * the `render-*.ts` factories, created where their code was: the overlaps (render-clashes), the underlays, the badges,
 * the handles, the grid and coastline (render-backdrop), and the hint bar and status line (render-status). It reads the
 * editor's state objects; the only state it keeps is its own caches and the frame it has scheduled.
 */
import type { Position, RegionGeometry } from "../../shared/geo.ts";
import { closeRing } from "../../shared/geo.ts";
import type { LayerGroup } from "../../shared/groups.ts";
import { paintSpec, traceOutline, traceRingOutline } from "../../shared/raster.ts";
import { fillUnderLayers } from "../../shared/region-paint.ts";
import type { RegionFeature } from "../../shared/region.ts";
import type { Slot } from "../../shared/types.ts";
import type { CombineTool } from "./combine-tool.ts";
import type { CommentTool } from "./comments.ts";
import type { DocState } from "./doc-state.ts";
import type { GestureState } from "./gesture-state.ts";
import type { hintBar } from "./hint.ts";
import type { ZoomControls } from "./map-controls.ts";
import type { History, Parts } from "./model.ts";
import type { OverlayFilter } from "./overlay-filter.ts";
import type { Palette } from "./palette.ts";
import type { PinTool } from "./pin-tool.ts";
import type { PinsLayer } from "./pins-layer.ts";
import { createRenderBackdrop } from "./render-backdrop.ts";
import { createRenderBadges } from "./render-badges.ts";
import { createRenderClashes, type ClashState } from "./render-clashes.ts";
import { SNAP_COLOUR, createRenderHandles } from "./render-handles.ts";
import { createRenderStatus } from "./render-status.ts";
import { createRenderUnderlays } from "./render-underlays.ts";
import type { RouteTool } from "./route-tool.ts";
import type { sidePanel } from "./sheet.ts";
import type { SnapPrefs } from "./snap-prefs.ts";
import type { Snap, SnapRing } from "./snap.ts";
import type { SpotFocus } from "./spot.ts";
import { drawSpotRing, type SpotBar } from "./spot-ui.ts";
import type { ToolFacts } from "./tool-groups.ts";
import type { ToolState } from "./tool-state.ts";
import type { ViewState } from "./view-state.ts";
import type { flatTiles } from "../../shared/flat-tiles.ts";

/** Screen-pixel radius around a polygon's first point inside which a click closes the outline (the point lights up). */
export const CLOSE_R = 14;

export type { ClashState } from "./render-clashes.ts";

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

export function createRender(host: RenderOptions): Render {
  const { doc, hist, cam, tsel, gest, prefs, live, neighbours, slot, aspect, ky, frame, spot, dlg, canvas, mainCtx, size, sx, sy, wx, nearest } = host;
  const { img, imgW, tileVersion, tiles, parts, pickedNow, simplifyPreview, groupsNow, glue, lineTarget, closesAt, pendingTail, snapName, coastActive } = host;
  const { combineTool, commentTool, pinTool, routeTool, pinsLayer, overlays, palette, spotBar, side, hint, zoomCtl, toolFacts, syncLayerBar, histTitles } = host;
  const { undoBtn, redoBtn, gridBtn, snapBtn, coastBtn, keepOpenBtn, optBar, stats, clashChip, clashList, overlapsBox } = host;
  /** The canvas: the draw helpers paint on it (the cached background layer is painted with its own context). */
  const g = mainCtx;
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

  const { beginClashDrag, clashState, endClashDrag, partName, syncClashList } = createRenderClashes({
    hist,
    parts,
    asGeometry,
    partColour: (...a) => partColour(...a),
    clashList,
    clashChip,
    overlapsBox,
  });

  const { drawUnder } = createRenderUnderlays({
    groupsNow,
    neighbours,
    canvas,
    sx,
    sy,
    g,
    hist,
  });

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
      const g = layer.getContext("2d")!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = "#14120f";
      g.fillRect(0, 0, w, hh);
      if (img()) {
        g.imageSmoothingQuality = "high";
        for (const off of offs) g.drawImage(img()!, sx(-180 + off), sy(90), 360 * cam.view.k, 180 * cam.view.k * ky);
        tiles.update(cam.view, ky, size);
        tiles.draw(g, sx, w, hh, offs, 360 * cam.view.k, sy(90), 180 * cam.view.k * ky);
      }
      if (prefs.gridOn) drawGrid(g, offs);
      if (coastActive()) drawCoast(g, offs);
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
    else clearBadges();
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

  const { clearBadges, drawBadges, hitBadge, partColour } = createRenderBadges({
    hist,
    simplifyPreview,
    wx,
    sx,
    nearest,
    sy,
    g,
    parts,
    size,
    tsel,
  });

  const { drawHandles, drawLineHandles } = createRenderHandles({
    g,
    hist,
    tsel,
    sx,
    sy,
    size,
    glue,
    parts,
  });

  const { drawCoast, drawGrid } = createRenderBackdrop({
    size,
    frame,
    sy,
    sx,
    prefs,
    cam,
    nearest,
  });

  const { updateStatus } = createRenderStatus({
    commentTool,
    pinTool,
    routeTool,
    gest,
    prefs,
    snapName,
    tsel,
    parts,
    lineTarget,
    pendingTail,
    size,
    cam,
    aspect,
    hint,
    zoomCtl,
    undoBtn,
    hist,
    redoBtn,
    histTitles,
    dlg,
    toolFacts,
    live,
    doc,
    palette,
    gridBtn,
    snapBtn,
    optBar,
    keepOpenBtn,
    coastBtn,
    coastActive,
    frame,
    slot,
    stats,
    side,
  });
  function drawCombine(offs: number[]): void {
    combineTool.draw(g, offs);
  }

  function stop(): void {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    window.clearTimeout(panTimer);
    panTimer = 0;
  }
  return { draw, offsets, clashState, beginClashDrag, endClashDrag, hitBadge, partColour, partName, updateStatus, stop };
}
