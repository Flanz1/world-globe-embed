/** The editor's hint bar and status line (render.ts): the hint for the tool and step, the zoom level, the tool and option buttons, and the vertex and area figures. */
import { MAX_VERTICES, WARN_VERTICES, areaPercent, imageToGlobe, mapGeometry, round, wrapLonHalfOpen } from "../../shared/geo.ts";
import { formatArea, sphereAreaKm2, validRadius } from "../../shared/measure.ts";
import { flatFit } from "../../shared/region.ts";
import { TOOL_HINTS, type Hint } from "./hint.ts";
import { countVertices, toGeometry } from "./model.ts";
import { activeTool } from "./tool-groups.ts";
import type { SnapTargets } from "./snap-targets.ts";
import type { EditorCtx } from "./ctx.ts";

export interface RenderStatus {
  /** `tail`: what the next click would add, when the caller has worked it out already. */
  updateStatus: (tail?: ReturnType<SnapTargets["pendingTail"]>) => void;
  /** Where the pointer is, at the end of the hint bar (cheap: for pointer moves that change nothing on the map). */
  updateReadout: () => void;
}

export function createRenderStatus(c: EditorCtx): RenderStatus {
  const { gest, prefs, tsel, parts, size, cam, aspect, hint, hist, histTitles, toolFacts, live, doc, coastActive, frame, slot } = c;
  const { undoBtn, redoBtn, gridBtn, snapBtn, optBar, keepOpenBtn, coastBtn, stats } = c.ui;
  /** The hint bar's words (hint.ts): the tool, then the next step with its keys, then the selected part and its vertices. */
  function hintNow(tail: ReturnType<SnapTargets["pendingTail"]>): Hint {
    if (c.commentTool.active()) return { tool: "Comment", steps: TOOL_HINTS.comment };
    if (c.pinTool.active()) return { tool: "Pin", steps: TOOL_HINTS.pin };
    if (c.routeTool.active()) return { tool: "Route", steps: TOOL_HINTS.route };
    if (c.compose?.mode === "compose") {
      if (c.compose.tool === "paint") return { tool: "Paint", steps: ["click a territory to paint with active swatch", "right-click to reset to default", "enable Other maps to paint existing regions"] };
      if (c.compose.tool === "frame") return { tool: "Frame", steps: ["drag on the map to set the flat embed crop", "drag any corner handle to resize"] };
      if (c.compose.tool === "label") return { tool: "Label", steps: ["click anywhere to place a standalone label"] };
      if (c.compose.tool === "callout") return { tool: "Callout", steps: ["click the map spot to anchor a callout with leader line"] };
      return { tool: "Compose", steps: ["drag any label, callout, or anchor dot", "click a territory to style its label", "{Delete} removes selected annotation"] };
    }
    const snapStep = gest.snapHint && prefs.snapOn ? [`snaps to ${c.snapName(gest.snapHint.snap, gest.snapHint.rings)}`] : [];
    if (tsel.tool === "select") {
      if (tsel.selPart < 0) return { tool: "Select", steps: [...TOOL_HINTS.select, ...snapStep] };
      const nv = countVertices([parts()[tsel.selPart]]);
      return { tool: "Select", steps: [tsel.pickHint || `Part ${tsel.selPart + 1} selected`, `${nv.toLocaleString()} vertices`, "{Delete} removes it", "{[} {]} layer order", ...snapStep] };
    }
    if (tsel.tool === "fill") return { tool: "Fill", steps: TOOL_HINTS.fill };
    const name = tsel.tool === "polygon" ? "Polygon" : "Freehand";
    const what = tsel.target === "cut" ? "Cut" : tsel.target === "split" ? "Split" : tsel.target === "border" ? "Province border" : tsel.target === "extend" ? (gest.extendTarget >= 0 ? `Extend part ${gest.extendTarget + 1}` : "Extend") : "";
    const label = what ? `${name} (${what})` : name;
    if (tsel.tool === "freehand" && gest.drawing && !c.lineTarget()) return { tool: "Open line", steps: [`${gest.drawing.length} points`, "tap the first point or press {Enter} to close", "{Backspace} removes a stroke", ...snapStep] };
    if (gest.drawing && tsel.tool === "polygon") {
      const traced = tail?.traced ? [`follows the border${gest.traceFlip ? " the other way" : ""} ({Tab}: ${gest.traceFlip ? "back" : "other way"})`] : [];
      const close = c.lineTarget() ? "double-click or {Enter} finishes" : "click the first point or {Enter} closes";
      return { tool: label, steps: [`${gest.drawing.length} points`, close, "{Backspace} removes one", "{Esc} cancels", ...traced, ...snapStep] };
    }
    const resting = TOOL_HINTS[tsel.target === "part" ? tsel.tool : tsel.target] ?? TOOL_HINTS[tsel.tool];
    return { tool: label, steps: [...resting, ...snapStep] };
  }
  function zoomPercent(): number {
    const { vw, h: hh } = size();
    if (cam.fullFit.w !== vw || cam.fullFit.h !== hh) cam.fullFit = { w: vw, h: hh, k: flatFit([-180, -90, 180, 90], aspect, vw, hh).k };
    return (cam.view.k / cam.fullFit.k) * 100;
  }

  function updateReadout(): void {
    hint.at(gest.cursor ? `lon ${round(wrapLonHalfOpen(gest.cursor[0]), 3)}, lat ${round(gest.cursor[1], 3)}` : "");
  }
  function updateStatus(tail = c.pendingTail()): void {
    const n = countVertices(parts());
    const parts_ = parts().length;
    hint.set(hintNow(tail));
    updateReadout();
    c.zoomCtl.setPercent(zoomPercent());
    undoBtn.disabled = !hist.canUndo;
    redoBtn.disabled = !hist.canRedo;
    histTitles();
    for (const b of c.dlg.querySelectorAll<HTMLButtonElement>("button.tool")) b.setAttribute("aria-pressed", String(b.dataset.tool === tsel.tool && !c.pinTool.active() && !c.routeTool.active() && !c.commentTool.active()));
    // Dim the tools that need something first, and bring the current tool's group forward on phones (palette.ts).
    toolFacts.parts = parts_;
    toolFacts.selected = tsel.selPart >= 0;
    toolFacts.picked = tsel.pickedVersion === hist.version ? tsel.picked.length : 0;
    toolFacts.saved = !!live || !doc.isNew;
    c.palette.sync(toolFacts, activeTool({ pin: c.pinTool.active(), route: c.routeTool.active(), comment: c.commentTool.active(), tool: tsel.tool, target: tsel.target }));
    gridBtn.setAttribute("aria-pressed", String(prefs.gridOn));
    snapBtn.setAttribute("aria-pressed", String(prefs.snapOn));
    optBar.hidden = tsel.tool !== "freehand" || c.lineTarget();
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
    stats.title = `${n.toLocaleString()} vertices in ${parts_} part${parts_ === 1 ? "" : "s"} · about ${pct}% of the globe${real}`;
    stats.classList.toggle("error", !live && n >= WARN_VERTICES);
    c.side.badge("parts", parts_ > 1 ? String(parts_) : "");
    if (!live && n >= WARN_VERTICES) stats.textContent += ` · close to the ${MAX_VERTICES.toLocaleString()}-vertex limit`;
  }

  return { updateReadout, updateStatus };
}
