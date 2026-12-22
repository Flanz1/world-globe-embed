/**
 * A stand-in for a 2D canvas that writes down what is painted on it instead of painting: `ops` is the picture (one line
 * per fill, stroke, text or image, with the path and the colours it was painted with), so two canvases show the same
 * when their `ops` are the same. A canvas copied onto another brings its own ops along. `calls` counts every call on
 * every canvas made here, by name.
 */
interface State {
  at: number[];
  clip: string;
  [prop: string]: unknown;
}

export interface RecordingCanvas {
  width: number;
  height: number;
  ops: string[];
  getContext: () => CanvasRenderingContext2D;
}

export const calls: Record<string, number> = {};
export const countCalls = (f: () => void): Record<string, number> => {
  for (const k of Object.keys(calls)) delete calls[k];
  f();
  return { ...calls };
};

const START = (): State => ({ at: [1, 0, 0, 1, 0, 0], clip: "", fillStyle: "#000", strokeStyle: "#000", lineWidth: 1, lineJoin: "miter", lineCap: "butt", globalAlpha: 1, dash: "", font: "", textAlign: "", textBaseline: "", imageSmoothingQuality: "", lineDashOffset: 0 });
/** Marks an op that covers the whole canvas: nothing under it shows. */
const COVER = "cover ";
const num = (v: unknown) => (typeof v === "number" ? Math.round(v * 1e6) / 1e6 : v);

export function recordingCanvas(width = 0, height = 0): RecordingCanvas {
  let state = START();
  let stack: State[] = [];
  let path: string[] = [];
  const size = { width, height };
  const canvas: RecordingCanvas = { ops: [], getContext: () => ctx } as unknown as RecordingCanvas;
  for (const side of ["width", "height"] as const)
    Object.defineProperty(canvas, side, {
      get: () => size[side],
      set: (v: number) => {
        size[side] = v;
        canvas.ops = [];
        [state, stack, path] = [START(), [], []];
      },
    });
  const where = () => `@${state.at.map(num).join()}${state.clip}`;
  const fillWith = () => `${typeof state.fillStyle === "string" ? state.fillStyle : "pattern"} a${num(state.globalAlpha)}`;
  const strokeWith = () => `${typeof state.strokeStyle === "string" ? state.strokeStyle : "pattern"} a${num(state.globalAlpha)} w${num(state.lineWidth)} ${state.lineJoin} ${state.lineCap} [${state.dash}]`;
  const add = (op: string, covers = false) => {
    if (covers) canvas.ops = [];
    canvas.ops.push((covers ? COVER : "") + op);
  };
  /** Whether a rectangle in the current transform is the whole canvas, unclipped. */
  const whole = (x: number, y: number, w: number, h: number) => !state.clip && state.globalAlpha === 1 && state.at[4] + x * state.at[0] <= 0 && state.at[5] + y * state.at[3] <= 0 && state.at[4] + (x + w) * state.at[0] >= size.width - 0.5 && state.at[5] + (y + h) * state.at[3] >= size.height - 0.5;
  const does: Record<string, (...a: never[]) => unknown> = {
    save: () => void stack.push({ ...state }),
    restore: () => void (state = stack.pop() ?? state),
    setTransform: (...m: number[]) => void (state.at = m),
    getTransform: () => ({ a: state.at[0], b: state.at[1], c: state.at[2], d: state.at[3], e: state.at[4], f: state.at[5] }),
    translate: (x: number, y: number) => void (state.at = [...state.at.slice(0, 4), state.at[4] + x * state.at[0], state.at[5] + y * state.at[3]]),
    scale: (x: number, y: number) => void (state.at = [state.at[0] * x, 0, 0, state.at[3] * y, state.at[4], state.at[5]]),
    setLineDash: (d: number[]) => void (state.dash = d.join()),
    getLineDash: () => (state.dash ? String(state.dash).split(",").map(Number) : []),
    beginPath: () => void (path = []),
    clip: (rule = "nonzero") => void (state.clip += ` clip:${rule}:${path.join(" ")}`),
    fill: (rule = "nonzero") => add(`fill ${rule} ${fillWith()} ${where()} ${path.join(" ")}`),
    stroke: () => add(`stroke ${strokeWith()} ${where()} ${path.join(" ")}`),
    fillRect: (x: number, y: number, w: number, h: number) => add(`fillRect ${[x, y, w, h].map(num).join()} ${fillWith()} ${where()}`, whole(x, y, w, h) && /^#[0-9a-f]{6}$/.test(String(state.fillStyle))),
    strokeRect: (...r: number[]) => add(`strokeRect ${r.map(num).join()} ${strokeWith()} ${where()}`),
    clearRect: (x: number, y: number, w: number, h: number) => (whole(x, y, w, h) ? void (canvas.ops = []) : add(`clearRect ${[x, y, w, h].join()}`)),
    fillText: (t: string, x: number, y: number) => add(`fillText ${t} ${num(x)},${num(y)} ${fillWith()} ${state.font} ${where()}`),
    strokeText: (t: string, x: number, y: number) => add(`strokeText ${t} ${num(x)},${num(y)} ${strokeWith()} ${state.font} ${where()}`),
    drawImage: (from: RecordingCanvas | object, ...to: number[]) => {
      if (!("ops" in from)) return add(`image ${to.map(num).join()} ${where()}`);
      const plain = to.length === 2 && !to[0] && !to[1] && state.at.join() === "1,0,0,1,0,0" && !state.clip && state.globalAlpha === 1;
      if (!plain) return add(`copy ${to.map(num).join()} ${where()} {${from.ops.join("; ")}}`);
      if (from.ops[0]?.startsWith(COVER)) canvas.ops = [];
      canvas.ops.push(...from.ops);
    },
    createPattern: () => ({ setTransform: () => {} }),
    measureText: (t: string) => ({ width: t.length * 6 }),
  };
  for (const to of ["moveTo", "lineTo", "arc", "rect", "closePath", "arcTo", "quadraticCurveTo", "bezierCurveTo", "ellipse"]) does[to] = (...a: unknown[]) => void path.push(`${to}(${a.map(num).join()})`);
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (_, k: string) => {
      if (k === "canvas") return canvas;
      const f = does[k] as ((...a: unknown[]) => unknown) | undefined;
      if (!f) return state[k];
      return (...a: unknown[]) => {
        calls[k] = (calls[k] ?? 0) + 1;
        return f(...a);
      };
    },
    set: (_, k: string, v) => {
      state[k] = v;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return canvas;
}
