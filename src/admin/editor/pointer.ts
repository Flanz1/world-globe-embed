/**
 * The editor's pointer input (G1 step 9): press, move and release on the map (draw, drag vertices, border points and
 * shapes, box-select, pan, pinch), double-click, the wheel zoom, and the right-click menu. Press, move, release and the
 * menu are the `pointer-*.ts` parts, attached in the order their listeners always registered; this file keeps the
 * double-click and the wheel.
 */
import type { EditorCtx } from "./ctx.ts";
import { attachPointerDown } from "./pointer-down.ts";
import { attachPointerMenu, type PointerMenu } from "./pointer-menu.ts";
import { attachPointerMove } from "./pointer-move.ts";
import { attachPointerUp } from "./pointer-up.ts";

export { SNAP_PX } from "./pointer-move.ts";

export type Pointer = PointerMenu;

export function attachPointer(c: EditorCtx): Pointer {
  const { canvas, gest, tsel, sx, sy, local, zoomAt } = c;
  attachPointerDown(c);
  attachPointerMove(c);
  attachPointerUp(c);
  canvas.addEventListener("dblclick", (e) => {
    if (tsel.tool !== "polygon" || !gest.drawing) return;
    e.preventDefault();
    // The double-click's second click added a point on top of the previous one; drop only that trailing duplicate so traced border vertices stay intact.
    const pts = gest.drawing.slice();
    while (pts.length >= 2) {
      const a = pts[pts.length - 2];
      const b = pts[pts.length - 1];
      if (Math.hypot(sx(b[0]) - sx(a[0]), sy(b[1]) - sy(a[1])) > 3) break;
      pts.pop();
    }
    if (c.lineTarget()) {
      if (pts.length >= 2) c.finishLine(pts);
    } else if (pts.length >= 3) c.finishRing(pts);
  });
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const { x, y } = local(e);
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      zoomAt(Math.exp(-dy * 0.002), x, y);
    },
    { passive: false },
  );
  return attachPointerMenu(c);
}
