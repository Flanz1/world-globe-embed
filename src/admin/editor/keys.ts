/** The editor's keyboard (G1 step 9): the shortcuts on the dialog (keydown), Space-to-pan (keyup), and Esc (cancel), which takes back the outline being drawn before it closes the editor. The list the help dialog shows is in shortcuts.ts. */
import type { Position } from "../../shared/geo.ts";
import type { CombineTool } from "./combine-tool.ts";
import type { CommentTool } from "./comments.ts";
import type { GestureState } from "./gesture-state.ts";
import { fullyChosenRings, type History, type Parts, type VRef } from "./model.ts";
import type { OverlayFilter } from "./overlay-filter.ts";
import type { Palette } from "./palette.ts";
import type { PinTool } from "./pin-tool.ts";
import type { RouteTool } from "./route-tool.ts";
import type { Tool, ToolState } from "./tool-state.ts";

/** One step of the zoom buttons (and the + / − keys). */
export const ZOOM_STEP = 1.25;

export interface KeysOptions {
  dlg: HTMLDialogElement;
  pinTool: PinTool;
  routeTool: RouteTool;
  commentTool: CommentTool;
  palette: Palette;
  redo: () => void;
  undo: () => void;
  gest: GestureState;
  canvas: HTMLCanvasElement;
  combineTool: CombineTool;
  applyCombine: () => void;
  lineTarget: () => boolean;
  finishLine: (line: Position[]) => boolean;
  finishRing: (ring: Position[]) => boolean;
  undoDrawPoint: () => void;
  tsel: ToolState;
  draw: () => void;
  parts: () => Parts;
  askDeletePart: (p: number) => Promise<void>;
  setMsg: (text: string, kind?: "muted" | "error" | "ok") => void;
  deleteRefs: (refs: VRef[], label?: string) => void;
  deleteBorder: (l: number) => void;
  nudge: (dxPx: number, dyPx: number) => void;
  setTool: (t: Tool) => void;
  toggleGrid: () => void;
  toggleSnap: () => void;
  toggleKeepOpen: () => void;
  togglePartLock: (p: number) => void;
  moveLayer: (p: number, dir: 1 | -1) => void;
  openCombineParts: () => void;
  startExtend: () => void;
  toggleCoast: () => void;
  zoomAt: (f: number, x: number, y: number) => void;
  size: () => { w: number; h: number; vw: number; };
  fitNow: () => void;
  showHelp: () => void;
  hist: History;
  endClashDrag: () => void;
  changed: (only?: "panel") => void;
  ctxMenu: HTMLDivElement;
  hideMenu: () => void;
  overlays: OverlayFilter;
  viewSw: { el: HTMLElement; close: () => boolean; dispose: () => void; };
  closeCombine: (quiet?: boolean) => void;
  endDraw: () => void;
  clearPicks: () => void;
  selectPart: (p: number, hint?: string) => void;
  tryClose: () => Promise<void>;
}

export function attachKeys(host: KeysOptions): void {
  const { dlg, pinTool, routeTool, commentTool, palette, redo, undo, gest, canvas, combineTool, applyCombine, lineTarget } = host;
  const { finishLine, finishRing, undoDrawPoint, tsel, draw, parts, askDeletePart, setMsg, deleteRefs, deleteBorder, nudge, setTool } = host;
  const { toggleGrid, toggleSnap, toggleKeepOpen, togglePartLock, moveLayer, openCombineParts, startExtend, toggleCoast, zoomAt, size, fitNow, showHelp } = host;
  const { hist, endClashDrag, changed, ctxMenu, hideMenu, overlays, viewSw, closeCombine, endDraw, clearPicks, selectPart, tryClose } = host;
  dlg.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && !(t instanceof HTMLInputElement && ["range", "checkbox", "color"].includes(t.type));
    const mod = e.ctrlKey || e.metaKey;
    if (typing) return; // native editing and undo inside text fields
    // Menus, popovers and other dialogs (Help, History, …) own their keys; controls that use the arrows or Home/End
    // themselves (grips, tabs, sliders, toolbars) keep those keys, so they never nudge the map's parts.
    const owner = t.closest('[role="menu"], [popover], dialog');
    if (owner && owner !== dlg) return;
    if (/^(Arrow|Home$|End$|PageUp$|PageDown$)/.test(e.key) && t.closest('[role="separator"], [role="tablist"], [role="tab"], [role="toolbar"], [role="slider"], [role="radiogroup"], [role="listbox"], [role="menubar"], input[type="range"], input[type="radio"]')) return;
    if (e.key === "Escape" && (pinTool.escape() || routeTool.escape() || commentTool.escape())) {
      e.preventDefault();
      return e.stopPropagation();
    }
    if (!mod && !e.altKey && routeTool.key(e)) {
      e.preventDefault();
      return e.stopPropagation();
    }
    if ((e.key === "i" || e.key === "I") && !mod && !e.altKey) {
      e.preventDefault();
      palette.run("pin", () => void pinTool.toggle());
      return;
    }
    if ((e.key === "r" || e.key === "R") && !mod && !e.altKey) {
      e.preventDefault();
      palette.run("route", () => void routeTool.toggle());
      return;
    }
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      return e.shiftKey ? redo() : undo();
    }
    if (mod && e.key.toLowerCase() === "y") {
      e.preventDefault();
      return redo();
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
    if (e.key === "Enter" && combineTool.state && !gest.drawing && !pressable) {
      e.preventDefault();
      return applyCombine();
    }
    if (e.key === "Enter" && gest.drawing && !pressable) {
      e.preventDefault();
      return void (lineTarget() ? finishLine(gest.drawing) : finishRing(gest.drawing));
    }
    if (e.key === "Backspace" && gest.drawing) {
      e.preventDefault();
      return undoDrawPoint();
    }
    if (e.key === "Tab" && gest.drawing && tsel.tool === "polygon" && !mod) {
      // Trace the other way round the border the next click follows.
      e.preventDefault();
      gest.traceFlip = !gest.traceFlip;
      return draw();
    }
    if ((e.key === "Delete" || e.key === "Backspace") && tsel.tool === "select" && tsel.selection.size) {
      e.preventDefault();
      // A fully selected outline is a whole part: that goes through the same warning as deleting the part.
      const outlines = fullyChosenRings(parts(), [...tsel.selection.values()]).filter((q) => q.r === 0);
      if (outlines.length === 1) return void askDeletePart(outlines[0].p);
      if (outlines.length > 1) return setMsg("Several whole outlines are selected. Select one outline at a time to delete a part.", "error");
      return deleteRefs([...tsel.selection.values()]);
    }
    if ((e.key === "Delete" || e.key === "Backspace") && tsel.tool === "select" && tsel.selLine >= 0 && !tsel.selection.size && !gest.drawing) {
      e.preventDefault();
      return deleteBorder(tsel.selLine);
    }
    if ((e.key === "Delete" || e.key === "Backspace") && tsel.tool === "select" && tsel.selPart >= 0 && !gest.drawing) {
      e.preventDefault();
      return void askDeletePart(tsel.selPart);
    }
    if (e.key.startsWith("Arrow") && tsel.tool === "select" && !mod) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      return nudge(e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0, e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0);
    }
    if (mod || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === "v") setTool("select");
    else if (k === "p") setTool("polygon");
    else if (k === "f") setTool("freehand");
    else if (k === "b") setTool("fill");
    else if (k === "g") toggleGrid();
    else if (k === "s") toggleSnap();
    else if (k === "k" && tsel.tool === "freehand" && !lineTarget()) toggleKeepOpen();
    else if (k === "l" && tsel.selPart >= 0) togglePartLock(tsel.selPart);
    else if ((e.key === "]" || e.key === "[") && tsel.selPart >= 0 && !gest.drawing) moveLayer(tsel.selPart, e.key === "]" ? 1 : -1);
    else if (k === "c" && !gest.drawing) palette.run("combine", () => openCombineParts());
    else if (k === "e" && !gest.drawing) palette.run("extend", () => startExtend());
    else if (k === "o") toggleCoast();
    else if (e.key === "+" || e.key === "=") zoomAt(ZOOM_STEP, size().vw / 2, size().h / 2);
    else if (e.key === "-") zoomAt(1 / ZOOM_STEP, size().vw / 2, size().h / 2);
    else if (e.key === "0" && !gest.drawing) fitNow();
    else if (e.key === "?") showHelp();
  });
  dlg.addEventListener("keyup", (e) => {
    if (e.key === " ") {
      gest.spaceHeld = false;
      canvas.style.cursor = "default";
    }
  });
  // Esc: cancel the outline being drawn first; only then close (asking if there are unsaved changes).
  dlg.addEventListener("cancel", (e) => {
    e.preventDefault();
    // Mid-drag (a vertex, border point or part still held): Esc drops the move and puts it back, nothing else.
    if (gest.drag && gest.drag.kind !== "pan" && hist.dragging) {
      hist.cancel();
      if (gest.drag.kind === "shape") canvas.style.cursor = "default";
      gest.drag = null;
      tsel.problem = null;
      endClashDrag();
      gest.snapHint = null;
      gest.edgePick = null;
      setMsg("Move cancelled.");
      return changed();
    }
    if (!ctxMenu.hidden) return hideMenu();
    if (!overlays.panel.hidden) return overlays.close();
    if (viewSw.close()) return;
    if (combineTool.state) return closeCombine();
    if (gest.drawing || gest.drag?.kind === "free") {
      gest.drawing = null;
      gest.drag = null;
      setMsg("Outline cancelled.");
      return draw();
    }
    if (tsel.target === "extend" && (tsel.tool === "polygon" || tsel.tool === "freehand")) {
      setMsg("Extend cancelled.");
      return endDraw();
    }
    if (tsel.selection.size) {
      tsel.selection.clear();
      return draw();
    }
    if (tsel.picked.length) return clearPicks();
    if (tsel.selPart >= 0) return selectPart(-1);

    void tryClose();
  });
}
