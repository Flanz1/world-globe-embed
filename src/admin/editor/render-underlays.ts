/** The regions the editor shows under this one (render.ts): painted once per view and underlay change into their own layer, then cut to the region's outline. */
import { closeRing, normalizeWinding, type RegionGeometry } from "../../shared/geo.ts";
import { flatUnder } from "../../shared/groups.ts";
import { paintLayerStack, traceGeometry, type PaintLayer } from "../../shared/raster.ts";
import { regionPaintLayers, type LayersShown } from "../../shared/region-paint.ts";
import { regionData, underFill, type UnderEntry } from "../../shared/region.ts";
import type { Parts } from "./model.ts";
import type { EditorCtx } from "./ctx.ts";

export interface RenderUnderlays {
  drawUnder: (p: Parts, offs: number[], viewKey: string) => LayersShown;
}

export function createRenderUnderlays(c: EditorCtx): RenderUnderlays {
  const { groupsNow, neighbours, canvas, sx, sy, hist } = c;
  const g = c.mainCtx;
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
      const layer = underBg?.canvas ?? document.createElement("canvas");
      layer.width = canvas.width;
      layer.height = canvas.height;
      const u = layer.getContext("2d")!;
      u.setTransform(dpr, 0, 0, dpr, 0, 0);
      paintLayerStack(u, layers, sx, sy, offs, { lineWidth: 2 }, { w: canvas.width / dpr, h: canvas.height / dpr });
      underBg = { key, canvas: layer };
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

  return { drawUnder };
}
