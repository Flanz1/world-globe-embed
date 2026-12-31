/**
 * The editor's map painting (G1 step 8): the frame loop (`draw` → `render`), the cached background and its pan
 * snapshot, the parts, the selection, province borders, the Combine preview and the line being drawn. Its sections are
 * the `render-*.ts` factories, created where their code was: the overlaps (render-clashes), the underlays, the badges,
 * the handles, the grid and coastline (render-backdrop), and the hint bar and status line (render-status). It reads the
 * editor's state objects; the only state it keeps is its own caches and the frame it has scheduled.
 */
import type { Position } from "../../shared/geo.ts";
import { basemapFilter, paintSpec, traceOutline, traceRingOutline } from "../../shared/raster.ts";
import { fillUnderLayers } from "../../shared/region-paint.ts";
import { createRenderBackdrop } from "./render-backdrop.ts";
import { createRenderBadges } from "./render-badges.ts";
import { asGeometry, createRenderClashes, type ClashState } from "./render-clashes.ts";
import { SNAP_COLOUR, createRenderHandles } from "./render-handles.ts";
import { keptLayer } from "./render-layer.ts";
import { createRenderStatus, type RenderStatus } from "./render-status.ts";
import { createRenderUnderlays } from "./render-underlays.ts";
import { drawSpotRing } from "./spot-ui.ts";
import type { EditorCtx } from "./ctx.ts";

/** Screen-pixel radius around a polygon's first point inside which a click closes the outline (the point lights up). */
export const CLOSE_R = 14;

export type { ClashState } from "./render-clashes.ts";

export interface Render {
  /** Paints at the next frame (once, however often it is asked). */
  draw: () => void;
  /** Like draw, when nothing but the view's centre moved (a tool's own pan): slides the last frame along until it rests. */
  slide: () => void;
  /** The longitude offsets (multiples of 360) the map repeats at on screen. */
  offsets: () => number[];
  clashState: () => ClashState;
  /** The part whose badge is at (x, y) on screen, or -1. */
  hitBadge: (x: number, y: number) => number;
  partColour: (p: number) => string;
  partName: (p: number) => string;
  updateStatus: RenderStatus["updateStatus"];
  updateReadout: () => void;
  /** The editor closed: no frame or pan settle left pending. */
  stopRender: () => void;
}

export function createRender(c: EditorCtx): Render {
  const { hist, cam, tsel, gest, prefs, neighbours, ky, spot, canvas, mainCtx, size, sx, sy, nearest } = c;
  const { baseMap, simp, parts, pickedNow, coastActive, pinsLayer, overlays, spotBar, syncLayerBar } = c;
  /** The canvas: the draw helpers paint on it (the cached background layer is painted with its own context). */
  const g = mainCtx;
  let raf = 0;
  /** Something asked for a real repaint since the last frame. */
  let whole = false;
  function draw(): void {
    whole = true;
    slide();
  }
  function slide(): void {
    if (!c.dlg.isConnected) return;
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
  const { clashState, partName, syncClashList } = createRenderClashes(c);

  const { drawUnder } = createRenderUnderlays(c);

  let bg: { key: string; img: HTMLImageElement | null; canvas: HTMLCanvasElement } | null = null;
  /** Counts the times bg was painted. */
  let bgPaints = 0;
  /** The background with the underlays and the parts on it, and the vertex handles: a hover or the line being drawn changes neither. */
  const scene = keptLayer();
  const handles = keptLayer();
  /** The selected vertices' keys as the handles were last painted: the same array for as long as the selection (edited in place) is the same. */
  let selected: string[] = [];
  function selectedNow(): string[] {
    const keys = tsel.selection.keys();
    if (tsel.selection.size !== selected.length || !selected.every((k) => k === keys.next().value)) selected = [...tsel.selection.keys()];
    return selected;
  }
  /*
   * Panning: repainting the map, tiles and every part at each pointer move is the slow part (a region with
   * many parts costs ~100 ms a frame). While the map is dragged the last full frame is just slid across
   * the canvas, and the real repaint happens once the pointer rests for a moment and when it is let go.
   */
  let drawnView: { cx: number; cy: number; k: number } | null = null;
  let panSnap: HTMLCanvasElement | null = null;
  let panSettled = false;
  let panTimer = 0;
  /** How far panFrame has slid the last frame, in CSS pixels. */
  let slid = { x: 0, y: 0 };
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
    c.tiles.update(cam.view, ky, size); // load what the drag is about to reveal while it is still moving
    const at = { x: dx / dpr, y: dy / dpr };
    c.routeTool.slide(at.x - slid.x, at.y - slid.y);
    slid = at;
    c.pinTool.reposition();
    c.routeTool.reposition();
    c.commentTool.reposition();
    updateStatus();
    window.clearTimeout(panTimer);
    panTimer = window.setTimeout(() => {
      panSettled = true;
      draw();
    }, 140);
  }
  function render(): void {
    raf = 0;
    if (!c.dlg.isConnected) return;
    syncLayerBar();
    const { w, h: hh } = size();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hh * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(hh * dpr);
      panSnap = null;
      drawnView = null;
    }
    const sliding = gest.drag?.kind === "pan" || !whole;
    whole = false;
    if (sliding && !panSettled && drawnView && drawnView.k === cam.view.k) return panFrame(dpr);
    window.clearTimeout(panTimer);
    panSettled = false;
    slid = { x: 0, y: 0 };
    panSnap = null;
    const offs = offsets();
    // Everything under the region (map, tiles, grid, coast, neighbour outlines) only changes with the view, so it's
    // painted once into an offscreen layer and copied each frame: dragging a vertex repaints just the region.
    const shownNb = neighbours.filter((_, i) => overlays.visible(i));
    const s = hist.state.props;
    const bmFilter = basemapFilter(s.basemapStyle, s.basemapBrightness, s.fillBlend);
    const viewKey = `${canvas.width}x${canvas.height}|${cam.view.cx},${cam.view.cy},${cam.view.k}`;
    const bgKey = `${viewKey}|${baseMap.tileVersion}|${baseMap.imgW}|${prefs.gridOn}|${coastActive()}|${bmFilter}|${neighbours.map((_, i) => (overlays.visible(i) ? 1 : 0)).join("")}`;
    if (!bg || bg.key !== bgKey || bg.img !== baseMap.img) {
      const layer = bg?.canvas ?? document.createElement("canvas");
      if (layer.width !== canvas.width || layer.height !== canvas.height) {
        layer.width = canvas.width;
        layer.height = canvas.height;
      }
      const g = layer.getContext("2d")!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = "#14120f";
      g.fillRect(0, 0, w, hh);
      if (baseMap.img) {
        g.imageSmoothingQuality = "high";
        if (bmFilter !== "none") g.filter = bmFilter;
        for (const off of offs) g.drawImage(baseMap.img!, sx(-180 + off), sy(90), 360 * cam.view.k, 180 * cam.view.k * ky);
        c.tiles.update(cam.view, ky, size);
        c.tiles.draw(g, sx, w, hh, offs, 360 * cam.view.k, sy(90), 180 * cam.view.k * ky);
        if (bmFilter !== "none") g.filter = "none";
      }
      if (prefs.gridOn) drawGrid(g, offs);
      if (coastActive())
        drawCoast(g, offs, () => {
          if (bg) bg.key = "";
          draw();
        });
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
      bg = { key: bgKey, img: baseMap.img, canvas: layer };
      bgPaints++;
    }
    const p = simp.preview ?? parts();
    const cs = clashState();
    syncClashList(cs);
    const blit = (from: HTMLCanvasElement) => {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.drawImage(from, 0, 0);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    // The parts, their colours and the underlays follow the history's version (and Simplify's preview); the view is in bgKey.
    const sceneKey = [bgPaints, hist.version, simp.preview];
    const painted = scene.get(sceneKey);
    if (painted) blit(painted);
    else {
      blit(bg.canvas);
      // The layers are shown under the region (as in the embed): it keeps its borders, its fill follows fillUnderLayers.
      // The underlays only change with the view (not with tiles loading or the grid): their layer is keyed on it alone.
      const fillNow = fillUnderLayers(s.fillOpacity, s.layerFill, drawUnder(p, offs, viewKey), s.underClip === false);
      if (p.length)
        paintSpec(
          g,
          cs.spec,
          sx,
          sy,
          offs,
          { fillOpacity: (fillNow ?? s.fillOpacity) * (simp.preview ? 0.4 : 1), lineWidth: 2, noFill: fillNow === null, fillBlend: s.fillBlend },
          { w, h: hh },
        );
      // (Not while a drag changes the parts at every frame: nothing would be copied from it.)
      if (!hist.dragging) scene.set(sceneKey, canvas, (l) => l.drawImage(canvas, 0, 0));
    }
    if (p.length) {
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
      if (simp.preview) {
        g.save();
        g.setLineDash([5, 4]);
        g.lineWidth = 1.5;
        g.strokeStyle = "#ffffff";
        g.beginPath();
        traceOutline(g, asGeometry(simp.preview!), sx, sy, offs);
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
    const isComp = c.compose?.mode === "compose";
    c.routeTool.draw(g);
    if (isComp) {
      // Strict 3-pass WYSIWYG z-order: frame + leader lines & anchor dots → pin icons → label/callout pills & pin captions.
      c.composeRender?.drawFrame(g);
      c.composeRender?.drawLeaders(g, offs);
      pinsLayer.draw(g, offs, s.pinStyle);
      c.composeRender?.drawLabels(g, offs);
    } else {
      pinsLayer.drawLeaders?.(g, offs, s.pinStyle);
      pinsLayer.draw(g, offs, s.pinStyle);
      pinsLayer.drawCaptions?.(g, offs, s.pinStyle);
    }
    if (spot && spotBar?.shown()) drawSpotRing(g, spot, sx, sy, offs, cam.view.k, ky);
    c.pinTool.reposition();
    c.routeTool.reposition();
    c.commentTool.reposition();
    if (c.combineTool.state) c.combineTool.draw(g, offs);
    if (!isComp && tsel.tool === "select" && !simp.preview && !c.combineTool.state) {
      if (hist.dragging) drawHandles(g, offs);
      else {
        const key = [viewKey, parts(), c.glue().glued, selectedNow()];
        const paint = (l: CanvasRenderingContext2D) => {
          l.setTransform(dpr, 0, 0, dpr, 0, 0);
          drawHandles(l, offs);
        };
        blit(handles.get(key) ?? handles.set(key, canvas, paint));
      }
      drawLineHandles(offs);
    }
    if (!isComp && (parts().length > 1 || hist.state.locked.some((l) => l !== false)) && !simp.preview) drawBadges(offs);
    else clearBadges();
    // What the next click would add: from the last point to the pointer, along a border where it would trace one.
    const tail = c.pendingTail();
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
      if (gest.drawing && gest.cursor && (tsel.tool === "polygon" || tsel.tool === "freehand") && c.closesAt(sx(gest.cursor[0]), sy(gest.cursor[1]))) {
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
    if (gest.snapHint && prefs.snapOn && !simp.preview) {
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
    updateStatus(tail);
  }

  const { clearBadges, drawBadges, hitBadge, partColour } = createRenderBadges(c);

  const { drawHandles, drawLineHandles } = createRenderHandles(c);

  const { drawCoast, drawGrid } = createRenderBackdrop(c);

  const { updateReadout, updateStatus } = createRenderStatus(c);

  function stopRender(): void {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    window.clearTimeout(panTimer);
    panTimer = 0;
  }
  return { draw, slide, offsets, clashState, hitBadge, partColour, partName, updateReadout, updateStatus, stopRender };
}
