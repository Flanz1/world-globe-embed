/**
 * WYSIWYG Compose-mode canvas rendering for the map editor:
 * Strict 3-pass z-order:
 *   Pass 0: Custom flat crop frame & handles
 *   Pass 1: Leader lines & callout anchor dots (strictly BELOW pin icons)
 *   Pass 2: Pin icons (drawn by pinsLayer.draw between Pass 1 and Pass 3)
 *   Pass 3: Part label pills, standalone annotations, always-visible pin captions (strictly ABOVE pin icons)
 */
import { partPlacement } from "../../shared/label-place.ts";
import type { LabelStyleVariant, LabelTier, MapAnnotation } from "../../shared/region.ts";
import type { EditorCtx } from "./ctx.ts";
import { asGeometry } from "./render-clashes.ts";

const TIER_PX: Record<LabelTier, number> = { major: 14, medium: 12, minor: 11 };

function m3Tokens() {
  const cs = typeof getComputedStyle === "function" && typeof document !== "undefined" ? getComputedStyle(document.documentElement) : null;
  const get = (k: string, fb: string) => cs?.getPropertyValue(k).trim() || fb;
  return {
    surf: get("--md-sys-color-surface-container-high", "#2a2738"),
    onSurf: get("--md-sys-color-on-surface", "#e9e0e5"),
    outline: get("--md-sys-color-outline-variant", "rgba(255,255,255,0.2)"),
    invSurf: get("--md-sys-color-inverse-surface", "#ece2e8"),
    invOnSurf: get("--md-sys-color-inverse-on-surface", "#221e28"),
    primary: get("--md-sys-color-primary", "#ffb3ae"),
  };
}

export interface ComposeRender {
  drawFrame: (g: CanvasRenderingContext2D) => void;
  drawLeaders: (g: CanvasRenderingContext2D, offs: number[]) => void;
  drawLabels: (g: CanvasRenderingContext2D, offs: number[]) => void;
  /** Returns the automatic interior placement for part `p`, cached per history version. */
  partAutoAt: (p: number) => [number, number] | null;
}

interface PillSpec {
  kind: "part-label" | "annotation";
  part?: number;
  id?: string;
  text: string;
  x: number;
  y: number;
  anchor?: { x: number; y: number };
  style: LabelStyleVariant;
  tier: LabelTier;
  selected: boolean;
}

export function createComposeRender(c: EditorCtx): ComposeRender {
  const { hist, compose, sx, sy, size, nearest, cam } = c;

  let autoVer = -1;
  let autoCache: ([number, number] | null)[] = [];

  function partAutoAt(p: number): [number, number] | null {
    if (autoVer !== hist.version) {
      autoVer = hist.version;
      const geo = asGeometry(hist.state.parts);
      autoCache = hist.state.parts.map((_, i) => partPlacement(geo, i)?.at ?? null);
    }
    return autoCache[p] ?? null;
  }

  function gatherPills(): PillSpec[] {
    const s = hist.state;
    const cx = cam.view.cx;
    const out: PillSpec[] = [];
    if (s.props.label) {
      s.parts.forEach((_, i) => {
        const text = (s.labels[i] ?? "").trim();
        if (!text || s.labelHidden[i] === true) return;
        const ov = s.labelOffsets?.[i] ?? null;
        const auto = partAutoAt(i);
        const at = ov?.at ?? auto;
        if (!at) return;
        const x = sx(nearest(at[0], cx));
        const y = sy(at[1]);
        let anchor: { x: number; y: number } | undefined;
        if (ov?.leader) {
          const ap = ov.anchor ?? auto;
          if (ap) anchor = { x: sx(nearest(ap[0], cx)), y: sy(ap[1]) };
        }
        out.push({
          kind: "part-label",
          part: i,
          text,
          x,
          y,
          anchor,
          style: ov?.style ?? "dark",
          tier: ov?.tier ?? "medium",
          selected: compose.sel?.kind === "part-label" && compose.sel.part === i,
        });
      });
    }
    for (const a of (s.props.annotations ?? []) as MapAnnotation[]) {
      if (!a.text.trim()) continue;
      const x = sx(nearest(a.at[0], cx));
      const y = sy(a.at[1]);
      const anchor = a.leader && a.anchor ? { x: sx(nearest(a.anchor[0], cx)), y: sy(a.anchor[1]) } : undefined;
      out.push({
        kind: "annotation",
        id: a.id,
        text: a.text,
        x,
        y,
        anchor,
        style: a.style ?? "dark",
        tier: a.tier ?? "medium",
        selected: compose.sel?.kind === "annotation" && compose.sel.id === a.id,
      });
    }
    return out;
  }

  function drawFrame(g: CanvasRenderingContext2D): void {
    compose.frameHandles = [];
    const fr = hist.state.props.frame;
    if (!fr || !compose.showGuides) return;
    const { w, h } = size();
    const x0 = sx(fr[0]);
    const y0 = sy(fr[3]);
    const x1 = sx(fr[2]);
    const y1 = sy(fr[1]);
    const left = Math.min(x0, x1);
    const right = Math.max(x0, x1);
    const top = Math.min(y0, y1);
    const bottom = Math.max(y0, y1);
    g.save();
    // Subtle dark veil outside the authored embed crop frame.
    g.fillStyle = "rgba(10, 9, 8, 0.42)";
    g.beginPath();
    g.rect(0, 0, w, h);
    g.rect(left, top, right - left, bottom - top);
    g.fill("evenodd");
    const t = m3Tokens();
    const active = compose.tool === "frame" || compose.sel?.kind === "frame";
    g.strokeStyle = active ? t.primary : t.onSurf;
    g.globalAlpha = active ? 0.95 : 0.72;
    g.lineWidth = active ? 2 : 1.5;
    g.setLineDash([6, 4]);
    g.strokeRect(left, top, right - left, bottom - top);
    g.setLineDash([]);
    g.globalAlpha = 1;
    // Corner and midpoint drag handles (M3 circles).
    const mx = (left + right) / 2;
    const my = (top + bottom) / 2;
    const pts: [typeof compose.frameHandles[number]["handle"], number, number][] = [
      ["nw", left, top],
      ["ne", right, top],
      ["sw", left, bottom],
      ["se", right, bottom],
      ["n", mx, top],
      ["s", mx, bottom],
      ["w", left, my],
      ["e", right, my],
    ];
    for (const [handle, hx, hy] of pts) {
      compose.frameHandles.push({ handle, x: hx, y: hy });
      g.fillStyle = active ? t.primary : t.surf;
      g.strokeStyle = t.onSurf;
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(hx, hy, 4.5, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    }
    // Quiet M3 pill crop badge top-left of the frame.
    const span = `${(fr[2] - fr[0]).toFixed(1)}° × ${(fr[3] - fr[1]).toFixed(1)}°`;
    g.font = "500 11px system-ui, -apple-system, sans-serif";
    const tw = g.measureText(span).width + 16;
    g.fillStyle = t.surf;
    g.beginPath();
    g.roundRect(left + 8, top + 8, tw, 22, 11);
    g.fill();
    g.strokeStyle = t.outline;
    g.lineWidth = 1;
    g.stroke();
    g.fillStyle = t.onSurf;
    g.textBaseline = "middle";
    g.fillText(span, left + 16, top + 19);
    g.restore();
  }

  function drawLeaders(g: CanvasRenderingContext2D, offs: number[]): void {
    const pills = gatherPills();
    const t = m3Tokens();
    g.save();
    for (const p of pills) {
      if (!p.anchor) continue;
      if (Math.hypot(p.x - p.anchor.x, p.y - p.anchor.y) <= 8) continue;
      g.strokeStyle = p.selected ? t.primary : t.onSurf;
      g.globalAlpha = p.selected ? 0.95 : 0.68;
      g.lineWidth = p.selected ? 2 : 1.25;
      g.lineCap = "round";
      g.beginPath();
      g.moveTo(p.x, p.y);
      g.lineTo(p.anchor.x, p.anchor.y);
      g.stroke();
      g.globalAlpha = 1;
      // Refined M3 grabbable callout anchor dot (drawn strictly below pin icons).
      g.beginPath();
      g.arc(p.anchor.x, p.anchor.y, p.selected ? 5 : 3.5, 0, Math.PI * 2);
      g.fillStyle = p.selected ? t.primary : t.surf;
      g.fill();
      g.lineWidth = 1.5;
      g.strokeStyle = p.selected ? t.surf : t.onSurf;
      g.stroke();
    }
    // Pin caption leader lines (NO anchor dot since the pin icon itself is the anchor).
    c.pinsLayer.drawLeaders(g, offs, hist.state.props.pinStyle);
    g.restore();
  }

  function drawLabels(g: CanvasRenderingContext2D, offs: number[]): void {
    const pills = gatherPills();
    const t = m3Tokens();
    compose.labelHits = [];
    g.save();
    g.textAlign = "center";
    g.textBaseline = "middle";
    for (const p of pills) {
      const px = TIER_PX[p.tier];
      const weight = p.tier === "major" ? 600 : 500;
      const text = p.style === "plain" ? p.text.toUpperCase() : p.text;
      g.font = `${weight} ${px}px system-ui, -apple-system, sans-serif`;
      const tw = g.measureText(text).width;
      const padX = p.style === "plain" ? 5 : 10;
      const padY = p.style === "plain" ? 2 : 4;
      const bw = tw + padX * 2;
      const bh = Math.round(px * 1.3 + padY * 2);
      const r = bh / 2;
      const x0 = p.x - bw / 2;
      const y0 = p.y - bh / 2;
      compose.labelHits.push({
        kind: p.kind,
        part: p.part,
        id: p.id,
        x0,
        y0,
        x1: x0 + bw,
        y1: y0 + bh,
        anchor: p.anchor,
      });
      if (p.style === "dark") {
        g.save();
        g.shadowColor = "rgba(0, 0, 0, 0.28)";
        g.shadowBlur = 6;
        g.shadowOffsetY = 1;
        g.fillStyle = t.surf;
        g.globalAlpha = 0.92;
        g.beginPath();
        g.roundRect(x0, y0, bw, bh, r);
        g.fill();
        g.restore();
        g.strokeStyle = t.outline;
        g.lineWidth = 1;
        g.beginPath();
        g.roundRect(x0, y0, bw, bh, r);
        g.stroke();
        g.fillStyle = t.onSurf;
        g.fillText(text, p.x, p.y);
      } else if (p.style === "light") {
        g.save();
        g.shadowColor = "rgba(0, 0, 0, 0.26)";
        g.shadowBlur = 6;
        g.shadowOffsetY = 1;
        g.fillStyle = t.invSurf;
        g.globalAlpha = 0.94;
        g.beginPath();
        g.roundRect(x0, y0, bw, bh, r);
        g.fill();
        g.restore();
        g.fillStyle = t.invOnSurf;
        g.fillText(text, p.x, p.y);
      } else {
        g.save();
        g.lineWidth = 3.2;
        g.lineJoin = "round";
        g.strokeStyle = t.surf;
        g.globalAlpha = 0.88;
        g.strokeText(text, p.x, p.y);
        g.restore();
        g.fillStyle = t.onSurf;
        g.fillText(text, p.x, p.y);
      }
      if (p.selected) {
        g.strokeStyle = t.primary;
        g.lineWidth = 2;
        g.beginPath();
        g.roundRect(x0 - 2.5, y0 - 2.5, bw + 5, bh + 5, r + 2.5);
        g.stroke();
      }
    }
    // Always-visible pin captions sit in Pass 3 (on top of pin icons).
    c.pinsLayer.drawCaptions(g, offs, hist.state.props.pinStyle, compose.sel?.kind === "pin-label" ? compose.sel.pinId : null);
    g.restore();
  }

  return { drawFrame, drawLeaders, drawLabels, partAutoAt };
}
