/**
 * A stand-in 2D context for paint tests (no canvas library here): it keeps paths and clips as geometry and
 * notes, for each sample point, every fill and stroke that would colour it. Two paints that give the same
 * log look the same at those points.
 */
import type { Position } from "../src/shared/geo.ts";

type Rule = "nonzero" | "evenodd";
type Sub = { pts: Position[]; closed: boolean };

function inside(path: Sub[], rule: Rule, [px, py]: Position): boolean {
  let winding = 0;
  let crossings = 0;
  for (const { pts } of path)
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [ax, ay] = pts[j];
      const [bx, by] = pts[i];
      if (ay > py !== by > py && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) {
        crossings++;
        winding += by > ay ? 1 : -1;
      }
    }
  return rule === "evenodd" ? crossings % 2 === 1 : winding !== 0;
}

/** Whether a stroke of half width `r` (dashes restarting at each subpath) reaches the point. */
function onStroke(path: Sub[], r: number, dash: number[], phase: number, [px, py]: Position): boolean {
  const period = dash.reduce((a, b) => a + b, 0);
  for (const { pts, closed } of path) {
    let along = 0;
    const n = closed ? pts.length : pts.length - 1;
    for (let i = 0; i < n; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[(i + 1) % pts.length];
      const dx = bx - ax;
      const dy = by - ay;
      const len = Math.hypot(dx, dy);
      const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (len * len))) : 0;
      if (Math.hypot(px - ax - t * dx, py - ay - t * dy) <= r) {
        if (!period) return true;
        let at = (along + t * len + phase) % period;
        let k = 0;
        while (at >= dash[k]) at -= dash[k++];
        if (k % 2 === 0) return true;
      }
      along += len;
    }
  }
  return false;
}

export function samplingCanvas(samples: Position[]) {
  const log: string[][] = samples.map(() => []);
  const stats = { points: 0, clips: 0, patternFills: [] as [number, number, number, number][] };
  let path: Sub[] = [];
  let state = { clips: [] as { path: Sub[]; rule: Rule }[], fillStyle: "" as unknown, strokeStyle: "", lineWidth: 1, globalAlpha: 1, dash: [] as number[], lineDashOffset: 0 };
  const stack: (typeof state)[] = [];
  const paintWhere = (op: string, covers: (p: Position) => boolean) =>
    samples.forEach((p, i) => {
      if (covers(p) && state.clips.every((c) => inside(c.path, c.rule, p))) log[i].push(op);
    });
  const style = (s: unknown) => (typeof s === "string" ? s : `pattern:${(s as { id: string }).id}`);
  const ctx = {
    canvas: {},
    lineJoin: "",
    lineCap: "",
    save: () => void stack.push({ ...state, clips: [...state.clips] }),
    restore: () => void (state = stack.pop()!),
    beginPath: () => void (path = []),
    moveTo: (x: number, y: number) => {
      stats.points++;
      path.push({ pts: [[x, y]], closed: false });
    },
    lineTo: (x: number, y: number) => {
      stats.points++;
      path[path.length - 1].pts.push([x, y]);
    },
    closePath: () => {
      const last = path[path.length - 1];
      if (last) last.closed = true;
    },
    rect: (x: number, y: number, w: number, h: number) => void path.push({ pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], closed: true }),
    clip: (rule: Rule = "nonzero") => {
      stats.clips++;
      state.clips.push({ path: path.map((s) => ({ ...s })), rule });
    },
    fill: (rule: Rule = "nonzero") => paintWhere(`fill ${style(state.fillStyle)} ${state.globalAlpha}`, (p) => inside(path, rule, p)),
    fillRect: (x: number, y: number, w: number, h: number) => {
      if (typeof state.fillStyle !== "string") stats.patternFills.push([x, y, w, h]);
      paintWhere(`fill ${style(state.fillStyle)} ${state.globalAlpha}`, ([px, py]) => px >= x && px <= x + w && py >= y && py <= y + h);
    },
    stroke: () =>
      paintWhere(`stroke ${state.strokeStyle} ${state.lineWidth} [${state.dash}] ${state.lineDashOffset} ${state.globalAlpha}`, (p) =>
        onStroke(path, state.lineWidth / 2, state.dash, state.lineDashOffset, p),
      ),
    setLineDash: (d: number[]) => void (state.dash = [...d]),
    createPattern: (tile: { colors: string[] }) => ({ id: tile.colors.join("+") }),
  };
  for (const key of ["fillStyle", "strokeStyle", "lineWidth", "globalAlpha", "lineDashOffset"] as const)
    Object.defineProperty(ctx, key, { get: () => state[key], set: (v) => void (state[key] = v as never) });

  /** For OffscreenCanvas: a stripe tile that only remembers its colours. */
  class Tile {
    colors: string[] = [];
    getContext() {
      const colors = this.colors;
      return { beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {}, set fillStyle(c: string) { colors.push(c); } };
    }
  }

  return { ctx: ctx as unknown as CanvasRenderingContext2D, log, stats, Tile };
}
