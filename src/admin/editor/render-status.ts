/** The editor's hint bar and status line (render.ts): the hint for the tool and step, the zoom level, the tool and option buttons, and the vertex and area figures. */
import { MAX_VERTICES, WARN_VERTICES, areaPercent, imageToGlobe, mapGeometry, round, wrapLonHalfOpen, type Position } from "../../shared/geo.ts";
import { formatArea, sphereAreaKm2, validRadius } from "../../shared/measure.ts";
import { flatFit, type RegionFeature } from "../../shared/region.ts";
import type { Slot } from "../../shared/types.ts";
import type { CommentTool } from "./comments.ts";
import type { DocState } from "./doc-state.ts";
import type { GestureState } from "./gesture-state.ts";
import { TOOL_HINTS, type Hint, type hintBar } from "./hint.ts";
import type { ZoomControls } from "./map-controls.ts";
import { countVertices, toGeometry, type History, type Parts } from "./model.ts";
import type { Palette } from "./palette.ts";
import type { PinTool } from "./pin-tool.ts";
import type { RouteTool } from "./route-tool.ts";
import type { sidePanel } from "./sheet.ts";
import type { SnapPrefs } from "./snap-prefs.ts";
import type { Snap, SnapRing } from "./snap.ts";
import { activeTool, type ToolFacts } from "./tool-groups.ts";
import type { ToolState } from "./tool-state.ts";
import type { ViewState } from "./view-state.ts";

export interface RenderStatusOptions {
  commentTool: CommentTool;
  pinTool: PinTool;
  routeTool: RouteTool;
  gest: GestureState;
  prefs: SnapPrefs;
  snapName: (sn: Snap, rings: readonly SnapRing[]) => string;
  tsel: ToolState;
  parts: () => Parts;
  lineTarget: () => boolean;
  pendingTail: () => { pts: Position[]; traced: boolean } | null;
  size: () => { w: number; h: number; vw: number };
  cam: ViewState;
  /** The base map's width / height. */
  aspect: number;
  hint: ReturnType<typeof hintBar>;
  zoomCtl: ZoomControls;
  undoBtn: HTMLButtonElement;
  hist: History;
  redoBtn: HTMLButtonElement;
  histTitles: () => void;
  dlg: HTMLDialogElement;
  toolFacts: ToolFacts;
  /** Editing several maps together: their sources, else null. */
  live: { id: string; sha: string; feature: RegionFeature }[] | null;
  doc: DocState;
  palette: Palette;
  gridBtn: HTMLButtonElement;
  snapBtn: HTMLButtonElement;
  optBar: HTMLElement;
  keepOpenBtn: HTMLInputElement;
  coastBtn: HTMLButtonElement;
  coastActive: () => boolean;
  /** The slot's padding and shift. */
  frame: { north: number; south: number; shift: number };
  slot: Slot;
  stats: HTMLElement;
  side: ReturnType<typeof sidePanel>;
}

export interface RenderStatus {
  updateStatus: () => void;
}

export function createRenderStatus(host: RenderStatusOptions): RenderStatus {
  const { commentTool, pinTool, routeTool, gest, prefs, snapName, tsel, parts, lineTarget, pendingTail, size, cam } = host;
  const { aspect, hint, zoomCtl, undoBtn, hist, redoBtn, histTitles, dlg, toolFacts, live, doc, palette } = host;
  const { gridBtn, snapBtn, optBar, keepOpenBtn, coastBtn, coastActive, frame, slot, stats, side } = host;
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

  return { updateStatus };
}
