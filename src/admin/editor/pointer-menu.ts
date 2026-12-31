/** The editor's right-click menu on the map (pointer.ts): Delete for a vertex, the selected vertices or a part; while drawing, right-click (and Backspace) takes the last point back. */
import { h } from "../dom.ts";
import { partsAt, vkey } from "./model.ts";
import type { EditorCtx } from "./ctx.ts";

export interface PointerMenu {
  hideMenu: () => void;
  undoDrawPoint: () => void;
}

export function attachPointerMenu(c: EditorCtx): PointerMenu {
  const { gest, tsel, canvas, local, parts, wx, wy, hist } = c;
  const { ctxMenu } = c.ui;
  const { selectPart } = c;
  /* ── Context menu: right-click → Delete ── */
  function hideMenu(): void {
    ctxMenu.hidden = true;
  }
  /** Backspace or right-click while drawing: take back the last point (repeatable, back to nothing). */
  function undoDrawPoint(): void {
    if (!gest.drawing) return;
    if (tsel.tool === "freehand" && gest.strokeAt.length) gest.drawing.length = Math.min(gest.drawing.length, gest.strokeAt.pop()!);
    else gest.drawing.pop();
    gest.drawSnaps.length = gest.drawing.length;
    if (!gest.drawing.length) gest.drawing = null;
    c.draw();
  }
  canvas.addEventListener("contextmenu", (e) => {
    e.preventDefault(); // the browser menu never opens on the map
    if (c.composeTools?.onContextMenu(e)) return;
    if (gest.drawing) {
      hideMenu();
      return undoDrawPoint();
    }
    if (tsel.tool !== "select") return;
    const { x, y } = local(e);
    const v = c.hitVertex(x, y);
    if (!v) {
      // Inside a part: offer to delete the whole part.
      const here = partsAt(parts(), [wx(x), wy(y)], hist.state.contested);
      const badge = c.hitBadge(x, y);
      const p = badge >= 0 ? badge : here.includes(tsel.selPart) ? tsel.selPart : (here[0] ?? -1);
      if (p < 0) return hideMenu();
      selectPart(p);
      ctxMenu.replaceChildren(
        h("button", { type: "button", role: "menuitem", className: "danger-item", textContent: `Delete part ${p + 1}…`, onclick: () => (hideMenu(), void c.askDeletePart(p)) }),
      );
      ctxMenu.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      ctxMenu.hidden = false;
      (ctxMenu.firstElementChild as HTMLElement).focus();
      return;
    }
    const refs = tsel.selection.has(vkey(v)) && tsel.selection.size > 1 ? [...tsel.selection.values()] : [v];
    ctxMenu.replaceChildren(
      h("button", { type: "button", role: "menuitem", textContent: refs.length > 1 ? `Delete ${refs.length} vertices` : "Delete", onclick: () => (hideMenu(), c.deleteRefs(refs)) }),
    );
    ctxMenu.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    ctxMenu.hidden = false;
    (ctxMenu.firstElementChild as HTMLElement).focus();
  });

  return { hideMenu, undoDrawPoint };
}
