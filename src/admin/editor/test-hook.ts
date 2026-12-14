/** `dlg.wgeEditor`, the editor's hook for the browser tests (scripts/e2e): reads the editor's state, and sets the view. Exposes nothing the page doesn't already have. */
import type { EditorCtx } from "./ctx.ts";

export function editorTestHook(c: EditorCtx) {
  const { hist, cam, tsel, gest, prefs, doc } = c;
  return {
    state: () => hist.state,
    view: () => ({ ...cam.view }),
    setView: (cx: number, cy: number, k: number) => {
      cam.view = { cx, cy, k };
      cam.touched = true;
      c.draw();
    },
    toScreen: (lon: number, lat: number) => [c.sx(lon), c.sy(lat)],
    id: () => doc.id,
    selectedPart: () => tsel.selPart,
    selectedVertices: () => [...tsel.selection.values()],
    clashes: () => c.clashState().clashes,
    snapOn: () => prefs.snapOn,
    coastLines: () => prefs.coast?.data.lines.length ?? 0,
    coastOn: () => c.coastActive(),
    borders: () => c.clashState().spec.borders ?? null,
    lines: () => (hist.state.lines ?? []).map((l) => l.map((q) => [...q])),
    drawing: () => (gest.drawing ? gest.drawing.map((q) => [...q]) : null),
  };
}
