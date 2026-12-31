/**
 * WYSIWYG Compose-mode canvas rendering for the map editor:
 * Strict 3-pass z-order:
 *   Pass 0: Custom flat crop frame & handles
 *   Pass 1: Leader lines & callout anchor dots (strictly BELOW pin icons)
 *   Pass 2: Pin icons (drawn by pinsLayer.draw between Pass 1 and Pass 3)
 *   Pass 3: Part label pills, standalone annotations, always-visible pin captions (strictly ABOVE pin icons)
 */
import { partPlacement } from "../../shared/label-place.ts";
import { legendRows, OWN_COLOUR, type LabelStyleVariant, type LabelTier, type MapAnnotation } from "../../shared/region.ts";
import type { EditorCtx } from "./ctx.ts";
import { asGeometry } from "./render-clashes.ts";

const TIER_PX: Record<LabelTier, number> = { major: 15, medium: 12, minor: 11 };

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
    const active = compose.tool === "frame" || compose.sel?.kind === "frame";
    g.strokeStyle = active ? "#ffd400" : "rgba(232, 220, 200, 0.82)";
    g.lineWidth = active ? 2 : 1.5;
    g.setLineDash([6, 4]);
    g.strokeRect(left, top, right - left, bottom - top);
    g.setLineDash([]);
    // Corner and midpoint drag handles.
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
      g.fillStyle = active ? "#ffd400" : "#f7efe1";
      g.strokeStyle = "#14120f";
      g.lineWidth = 1.5;
      g.beginPath();
      g.rect(hx - 4.5, hy - 4.5, 9, 9);
      g.fill();
      g.stroke();
    }
    // Quiet crop badge top-left of the frame.
    const span = `${(fr[2] - fr[0]).toFixed(1)}° × ${(fr[3] - fr[1]).toFixed(1)}°`;
    g.font = "600 11px system-ui, sans-serif";
    const tw = g.measureText(span).width + 12;
    g.fillStyle = "rgba(20, 18, 14, 0.85)";
    g.beginPath();
    g.roundRect(left + 6, top + 6, tw, 20, 5);
    g.fill();
    g.fillStyle = "#e8dcc8";
    g.textBaseline = "middle";
    g.fillText(span, left + 12, top + 16);
    g.restore();
  }

  function drawLeaders(g: CanvasRenderingContext2D, offs: number[]): void {
    const pills = gatherPills();
    g.save();
    for (const p of pills) {
      if (!p.anchor) continue;
      if (Math.hypot(p.x - p.anchor.x, p.y - p.anchor.y) <= 8) continue;
      g.strokeStyle = p.selected ? "#ffd400" : "rgba(25, 20, 16, 0.88)";
      g.lineWidth = p.selected ? 2.2 : 1.5;
      g.lineCap = "round";
      g.beginPath();
      g.moveTo(p.x, p.y);
      g.lineTo(p.anchor.x, p.anchor.y);
      g.stroke();
      // Grabbable callout / label anchor dot (drawn strictly below pin icons).
      g.beginPath();
      g.arc(p.anchor.x, p.anchor.y, p.selected ? 5.5 : 4, 0, Math.PI * 2);
      g.fillStyle = p.selected ? "#ffd400" : "#faf5eb";
      g.fill();
      g.lineWidth = 1.6;
      g.strokeStyle = "#191410";
      g.stroke();
    }
    // Pin caption leader lines (NO white anchor dot since the pin icon itself is the anchor).
    c.pinsLayer.drawLeaders(g, offs, hist.state.props.pinStyle);
    g.restore();
  }

  function drawLabels(g: CanvasRenderingContext2D, offs: number[]): void {
    const pills = gatherPills();
    compose.labelHits = [];
    g.save();
    g.textAlign = "center";
    g.textBaseline = "middle";
    for (const p of pills) {
      const px = TIER_PX[p.tier];
      const weight = p.tier === "major" ? 700 : p.tier === "minor" ? 500 : 600;
      g.font = `${weight} ${px}px system-ui, sans-serif`;
      const tw = g.measureText(p.text).width;
      const padX = p.style === "plain" ? 4 : 8;
      const padY = p.style === "plain" ? 2 : 4;
      const bw = tw + padX * 2;
      const bh = px * 1.3 + padY * 2;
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
        g.fillStyle = "rgba(25, 23, 36, 0.88)";
        g.beginPath();
        g.roundRect(x0, y0, bw, bh, 5);
        g.fill();
        g.fillStyle = "#ece2d0";
        g.fillText(p.text, p.x, p.y);
      } else if (p.style === "light") {
        g.fillStyle = "rgba(246, 241, 231, 0.94)";
        g.beginPath();
        g.roundRect(x0, y0, bw, bh, 5);
        g.fill();
        g.strokeStyle = "rgba(31, 26, 21, 0.25)";
        g.lineWidth = 1;
        g.stroke();
        g.fillStyle = "#1f1a15";
        g.fillText(p.text, p.x, p.y);
      } else {
        g.lineWidth = 3;
        g.strokeStyle = "rgba(20, 18, 14, 0.85)";
        g.strokeText(p.text, p.x, p.y);
        g.fillStyle = "#faf5eb";
        g.fillText(p.text, p.x, p.y);
      }
      if (p.selected) {
        g.strokeStyle = "#ffd400";
        g.lineWidth = 2;
        g.beginPath();
        g.roundRect(x0 - 2, y0 - 2, bw + 4, bh + 4, 6);
        g.stroke();
      }
    }
    // Always-visible pin captions sit in Pass 3 (on top of pin icons).
    c.pinsLayer.drawCaptions(g, offs, hist.state.props.pinStyle);
    // Subtle WYSIWYG legend card preview when composing.
    if (compose.showGuides) drawLegendPreview(g);
    g.restore();
  }

  function drawLegendPreview(g: CanvasRenderingContext2D): void {
    const p = hist.state.props;
    const rows = legendRows({
      color: p.color,
      colorLabel: p.colorLabel,
      colorStripe: p.colorStripe,
      legend: p.legend,
    });
    if (!rows.length) return;
    const { w, h } = size();
    const pos = p.legendPosition ?? "left";
    const title = p.legendTitle.trim() || "Legend";
    g.save();
    g.font = "600 13px system-ui, sans-serif";
    let cardW = g.measureText(title).width + 28;
    g.font = "500 12px system-ui, sans-serif";
    for (const r of rows.slice(0, 8)) cardW = Math.max(cardW, g.measureText(r.label).width + 46);
    cardW = Math.min(220, Math.max(120, cardW));
    const shown = rows.slice(0, 8);
    const cardH = 30 + shown.length * 22 + (rows.length > 8 ? 16 : 6);
    let lx = 14;
    let ly = Math.max(64, (h - cardH) / 2);
    if (pos === "top-left") {
      lx = 14;
      ly = 56;
    } else if (pos === "top-right") {
      lx = Math.max(14, w - cardW - 14);
      ly = 60;
    } else if (pos === "bottom-left") {
      lx = 14;
      ly = Math.max(64, h - cardH - 172);
    } else if (pos === "bottom-right") {
      lx = Math.max(14, w - cardW - 14);
      ly = Math.max(64, h - cardH - 64);
    }
    g.fillStyle = "rgba(25, 23, 36, 0.82)";
    g.beginPath();
    g.roundRect(lx, ly, cardW, cardH, 10);
    g.fill();
    g.strokeStyle = "rgba(232, 220, 200, 0.22)";
    g.lineWidth = 1;
    g.stroke();
    g.textAlign = "left";
    g.textBaseline = "middle";
    g.fillStyle = "#ece2d0";
    g.font = "600 13px system-ui, sans-serif";
    g.fillText(title, lx + 12, ly + 16, cardW - 24);
    g.font = "500 12px system-ui, sans-serif";
    shown.forEach((r, idx) => {
      const ry = ly + 36 + idx * 22;
      g.save();
      g.beginPath();
      g.roundRect(lx + 12, ry - 7, 14, 14, 3);
      g.clip();
      g.fillStyle = r.color;
      g.fillRect(lx + 12, ry - 7, 14, 14);
      if (r.stripeColor) {
        g.strokeStyle = r.stripeColor;
        g.lineWidth = 3.5;
        for (let d = -14; d <= 28; d += 7) {
          g.beginPath();
          g.moveTo(lx + 12 + d, ry - 7);
          g.lineTo(lx + 12 + d - 14, ry + 7);
          g.stroke();
        }
      }
      g.restore();
      g.fillStyle = "#ece2d0";
      g.fillText(r.label, lx + 34, ry, cardW - 46);
    });
    if (rows.length > 8) {
      g.fillStyle = "rgba(232, 220, 200, 0.7)";
      g.font = "500 11px system-ui, sans-serif";
      g.fillText(`+${rows.length - 8} more`, lx + 12, ly + cardH - 10);
    }
    g.restore();
  }

  // Keep lint happy if OWN_COLOUR is unused elsewhere here.
  void OWN_COLOUR;

  return { drawFrame, drawLeaders, drawLabels, partAutoAt };
}
