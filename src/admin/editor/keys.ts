/** The editor's keyboard (G1 step 9): the shortcuts on the dialog (keydown), Space-to-pan (keyup), and Esc (cancel), which takes back the outline being drawn before it closes the editor. The list the help dialog shows is in shortcuts.ts. */
import { fullyChosenRings } from "./model.ts";
import type { EditorCtx } from "./ctx.ts";

/** One step of the zoom buttons (and the + / − keys). */
export const ZOOM_STEP = 1.25;

export function attachKeys(c: EditorCtx): void {
  const { gest, canvas, tsel, parts, setMsg, toggleGrid, toggleCoast, zoomAt, size, fitNow, showHelp, hist, changed, overlays, clearPicks, selectPart, tryClose } = c;
  const { ctxMenu } = c.ui;
  c.dlg.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && !(t instanceof HTMLInputElement && ["range", "checkbox", "color"].includes(t.type));
    const mod = e.ctrlKey || e.metaKey;
    if (typing) return; // native editing and undo inside text fields
    // Menus, popovers and other dialogs (Help, History, …) own their keys; controls that use the arrows or Home/End
    // themselves (grips, tabs, sliders, toolbars) keep those keys, so they never nudge the map's parts.
    const owner = t.closest('[role="menu"], [popover], dialog');
    if (owner && owner !== c.dlg) return;
    if (/^(Arrow|Home$|End$|PageUp$|PageDown$)/.test(e.key) && t.closest('[role="separator"], [role="tablist"], [role="tab"], [role="toolbar"], [role="slider"], [role="radiogroup"], [role="listbox"], [role="menubar"], input[type="range"], input[type="radio"]')) return;
    if (e.key === "Escape" && (c.pinTool.escape() || c.routeTool.escape() || c.commentTool.escape())) {
      e.preventDefault();
      return e.stopPropagation();
    }
    if (!mod && !e.altKey && c.composeTools?.onKey(e)) {
      e.preventDefault();
      return e.stopPropagation();
    }
    if (!mod && !e.altKey && c.routeTool.key(e)) {
      e.preventDefault();
      return e.stopPropagation();
    }
    if ((e.key === "i" || e.key === "I") && !mod && !e.altKey) {
      e.preventDefault();
      c.palette.run("pin", () => void c.pinTool.toggle());
      return;
    }
    if ((e.key === "r" || e.key === "R") && !mod && !e.altKey) {
      e.preventDefault();
      c.palette.run("route", () => void c.routeTool.toggle());
      return;
    }
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      return e.shiftKey ? c.redo() : c.undo();
    }
    if (mod && e.key.toLowerCase() === "y") {
      e.preventDefault();
      return c.redo();
    }
    if (e.key === " ") {
      if (t.tagName === "BUTTON") return;
      e.preventDefault();
      gest.spaceHeld = true;
      canvas.style.cursor = "grab";
      return;
    }
    // Enter on a focused button (Combine's Cancel, a panel's own buttons) presses that button.
    const pressable = e.key === "Enter" && !!t.closest("button, a[href], summary, [role='button']");
    if (e.key === "Enter" && c.combineTool.state && !gest.drawing && !pressable) {
      e.preventDefault();
      return c.combineTool.apply();
    }
    if (e.key === "Enter" && gest.drawing && !pressable) {
      e.preventDefault();
      return void (c.lineTarget() ? c.finishLine(gest.drawing) : c.finishRing(gest.drawing));
    }
    if (e.key === "Backspace" && gest.drawing) {
      e.preventDefault();
      return c.undoDrawPoint();
    }
    if (e.key === "Tab" && gest.drawing && tsel.tool === "polygon" && !mod) {
      // Trace the other way round the border the next click follows.
      e.preventDefault();
      gest.traceFlip = !gest.traceFlip;
      return c.draw();
    }
    // While a vertex, border point or part is held, its move becomes one undo step when it is let go: an edit in the
    // middle would end up inside that step, and undoing it would take back both.
    if (hist.dragging && !mod && /^(Delete|Backspace|Arrow.*|\[|\]|l)$/i.test(e.key)) return e.preventDefault();
    if ((e.key === "Delete" || e.key === "Backspace") && tsel.tool === "select" && tsel.selection.size) {
      e.preventDefault();
      // A fully selected outline is a whole part: that goes through the same warning as deleting the part.
      const outlines = fullyChosenRings(parts(), [...tsel.selection.values()]).filter((q) => q.r === 0);
      if (outlines.length === 1) return void c.askDeletePart(outlines[0].p);
      if (outlines.length > 1) return setMsg("Select one outline at a time to delete a part.", "error");
      return c.deleteRefs([...tsel.selection.values()]);
    }
    if ((e.key === "Delete" || e.key === "Backspace") && tsel.tool === "select" && tsel.selLine >= 0 && !tsel.selection.size && !gest.drawing) {
      e.preventDefault();
      return c.deleteBorder(tsel.selLine);
    }
    if ((e.key === "Delete" || e.key === "Backspace") && tsel.tool === "select" && tsel.selPart >= 0 && !gest.drawing) {
      e.preventDefault();
      return void c.askDeletePart(tsel.selPart);
    }
    if (e.key.startsWith("Arrow") && tsel.tool === "select" && !mod) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      return c.nudge(e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0, e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0);
    }
    if (mod || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === "v") c.setTool("select");
    else if (k === "p") c.setTool("polygon");
    else if (k === "f") c.setTool("freehand");
    else if (k === "b") c.setTool("fill");
    else if (k === "g") toggleGrid();
    else if (k === "s") c.toggleSnap();
    else if (k === "k" && tsel.tool === "freehand" && !c.lineTarget()) c.toggleKeepOpen();
    else if (k === "l" && tsel.selPart >= 0) c.togglePartLock(tsel.selPart);
    else if ((e.key === "]" || e.key === "[") && tsel.selPart >= 0 && !gest.drawing) c.moveLayer(tsel.selPart, e.key === "]" ? 1 : -1);
    else if (k === "c" && !gest.drawing) c.palette.run("combine", () => c.combineTool.open());
    else if (k === "e" && !gest.drawing) c.palette.run("extend", () => c.startExtend());
    else if (k === "o") toggleCoast();
    else if (e.key === "+" || e.key === "=") zoomAt(ZOOM_STEP, size().vw / 2, size().h / 2);
    else if (e.key === "-") zoomAt(1 / ZOOM_STEP, size().vw / 2, size().h / 2);
    else if (e.key === "0" && !gest.drawing) fitNow();
    else if (e.key === "?") showHelp();
  });
  c.dlg.addEventListener("keyup", (e) => {
    if (e.key === " ") {
      gest.spaceHeld = false;
      canvas.style.cursor = "default";
    }
  });
  // Esc: cancel the outline being drawn first; only then close (asking if there are unsaved changes).
  c.dlg.addEventListener("cancel", (e) => {
    e.preventDefault();
    // Mid-drag (a vertex, border point or part still held): Esc drops the move and puts it back, nothing else.
    if (gest.drag && gest.drag.kind !== "pan" && hist.dragging) {
      hist.cancel();
      if (gest.drag.kind === "shape") canvas.style.cursor = "default";
      gest.drag = null;
      tsel.problem = null;
      gest.snapHint = null;
      gest.edgePick = null;
      setMsg("Move cancelled.");
      return changed();
    }
    if (!ctxMenu.hidden) return c.hideMenu();
    if (!overlays.panel.hidden) return overlays.close();
    if (c.viewSw.close()) return;
    if (c.combineTool.state) return c.combineTool.close();
    if (gest.drawing || gest.drag?.kind === "free") {
      gest.drawing = null;
      gest.drag = null;
      setMsg("Outline cancelled.");
      return c.draw();
    }
    if (tsel.target === "extend" && (tsel.tool === "polygon" || tsel.tool === "freehand")) {
      setMsg("Extend cancelled.");
      return c.endDraw();
    }
    if (tsel.selection.size) {
      tsel.selection.clear();
      return c.draw();
    }
    if (tsel.picked.length) return clearPicks();
    if (tsel.selPart >= 0) return selectPart(-1);

    void tryClose();
  });
}
