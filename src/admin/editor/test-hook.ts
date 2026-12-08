/** `dlg.wgeEditor`, the editor's hook for the browser tests (scripts/e2e): reads the editor's state, and sets the view. Exposes nothing the page doesn't already have. */
import type { Position } from "../../shared/geo.ts";
import type { Clashes, paintSpecOf } from "../../shared/region-paint.ts";
import type { Coast } from "./coast.ts";
import type { History, VRef } from "./model.ts";

export interface TestHookOptions {
  hist: History;
  view: () => { cx: number; cy: number; k: number };
  /** Sets the view and redraws (the editor owns `view`). */
  setView: (cx: number, cy: number, k: number) => void;
  sx: (lon: number) => number;
  sy: (lat: number) => number;
  id: () => string;
  selPart: () => number;
  selection: () => Map<string, VRef>;
  clashState: () => { clashes: Clashes; spec: ReturnType<typeof paintSpecOf> };
  snapOn: () => boolean;
  coast: () => Coast | null;
  coastActive: () => boolean;
  drawing: () => Position[] | null;
}

export function editorTestHook(o: TestHookOptions) {
  return {
    state: () => o.hist.state,
    view: () => ({ ...o.view() }),
    setView: (cx: number, cy: number, k: number) => {
      o.setView(cx, cy, k);
    },
    toScreen: (lon: number, lat: number) => [o.sx(lon), o.sy(lat)],
    id: () => o.id(),
    selectedPart: () => o.selPart(),
    selectedVertices: () => [...o.selection().values()],
    clashes: () => o.clashState().clashes,
    snapOn: () => o.snapOn(),
    coastLines: () => o.coast()?.data.lines.length ?? 0,
    coastOn: () => o.coastActive(),
    borders: () => o.clashState().spec.borders ?? null,
    lines: () => (o.hist.state.lines ?? []).map((l) => l.map((q) => [...q])),
    drawing: () => {
      const drawing = o.drawing();
      return drawing ? drawing.map((q) => [...q]) : null;
    },
  };
}
