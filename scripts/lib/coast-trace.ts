/**
 * Traces the boundary of a land/sea mask (coast-mask.ts) into simplified coast lines.
 */
import type { RawLine } from "../../src/shared/coast.ts";

/**
 * Traces the land/sea boundary (marching squares through pixel centres, land kept on the left)
 * into lines of half-pixel image coordinates, simplified by Douglas–Peucker. Lines are continuous
 * across the east–west seam (x may run past the width); lines that reach the top or bottom row stay open.
 */
export function traceCoast(land: Uint8Array, w: number, h: number, simplify = 0.6): RawLine[] {
  // Edge ids: horizontal edge between pixel (x,y) and (x+1,y) → 2(yw+x); vertical between (x,y) and (x,y+1) → 2(yw+x)+1.
  const next = new Map<number, number>();
  const hasIn = new Set<number>();
  const Hd = (x: number, y: number) => 2 * (y * w + (x % w));
  const Vd = (x: number, y: number) => 2 * (y * w + (x % w)) + 1;
  const link = (a: number, b: number) => {
    next.set(a, b);
    hasIn.add(b);
  };
  for (let y = 0; y < h - 1; y++)
    for (let x = 0; x < w; x++) {
      const x1 = (x + 1) % w;
      const a = land[y * w + x];
      const b = land[y * w + x1];
      const c = land[(y + 1) * w + x1];
      const d = land[(y + 1) * w + x];
      const idx = (a << 3) | (b << 2) | (c << 1) | d;
      if (idx === 0 || idx === 15) continue;
      const T = Hd(x, y);
      const B = Hd(x, y + 1);
      const L = Vd(x, y);
      const R = Vd(x + 1, y);
      switch (idx) {
        case 8: link(L, T); break; // a
        case 4: link(T, R); break; // b
        case 2: link(R, B); break; // c
        case 1: link(B, L); break; // d
        case 7: link(T, L); break; // not a
        case 11: link(R, T); break; // not b
        case 13: link(B, R); break; // not c
        case 14: link(L, B); break; // not d
        case 12: link(L, R); break; // a b
        case 6: link(T, B); break; // b c
        case 3: link(R, L); break; // c d
        case 9: link(B, T); break; // d a
        case 10: link(R, T); link(L, B); break; // a c (land joined through the middle)
        case 5: link(T, L); link(B, R); break; // b d
      }
    }
  // Half-pixel image coordinates of an edge's midpoint (pixel centre = index + 0.5).
  const pos = (e: number): [number, number] => {
    const k = e >> 1;
    const x = k % w;
    const y = (k - x) / w;
    return e & 1 ? [2 * x + 1, 2 * y + 2] : [2 * x + 2, 2 * y + 1];
  };
  const lines: RawLine[] = [];
  const done = new Set<number>();
  const walk = (start: number) => {
    const xs: number[] = [];
    let e: number | undefined = start;
    let off = 0;
    let px = NaN;
    while (e !== undefined && !done.has(e)) {
      done.add(e);
      const [x0, y] = pos(e);
      let x = x0 + off;
      if (!Number.isNaN(px) && Math.abs(x - px) > w) {
        const shift = x > px ? -2 * w : 2 * w;
        off += shift;
        x += shift;
      }
      xs.push(x, y);
      px = x;
      e = next.get(e);
    }
    let closed = e === start;
    // A loop that runs once around the globe (a polar ice edge, a band of land right round the map)
    // comes back to its start a whole map width east or west of it. Closing it would draw a line
    // straight back across the map: it is an open line instead, ending at its start one turn on.
    if (closed && xs.length >= 4) {
      const endX = xs[0] + 2 * w * Math.round((xs[xs.length - 2] - xs[0]) / (2 * w));
      if (endX !== xs[0]) {
        closed = false;
        xs.push(endX, xs[1]);
      }
    }
    lines.push({ xy: simplifyLine(xs, closed, 2 * simplify, 2 * w), closed });
  };
  for (const e of next.keys()) if (!hasIn.has(e)) walk(e);
  for (const e of next.keys()) if (!done.has(e)) walk(e);
  return lines.filter((l) => l.xy.length >= (l.closed ? 6 : 4));
}

/** Douglas–Peucker on flat [x0,y0,x1,y1,…]; closed lines are split at the point farthest from the first. */
function simplifyLine(xs: number[], closed: boolean, tol: number, period: number): Int32Array {
  const n = xs.length / 2;
  if (n <= 3) return Int32Array.from(xs);
  // Where the closing point (the first one again) sits, continuing from the last point.
  const last = xs[2 * (n - 1)];
  const endX = xs[0] + period * Math.round((last - xs[0]) / period);
  const keep = new Uint8Array(n + 1);
  const P = (i: number) => (i === n ? 0 : i);
  const dp = (s0: number, e0: number) => {
    const stack = [s0, e0];
    keep[s0] = keep[e0] = 1;
    while (stack.length) {
      const e = stack.pop()!;
      const s = stack.pop()!;
      const ax = xs[2 * P(s)];
      const ay = xs[2 * P(s) + 1];
      const bx = e === n ? endX : xs[2 * e];
      const by = xs[2 * P(e) + 1];
      const dx = bx - ax;
      const dy = by - ay;
      const len = Math.hypot(dx, dy);
      let best = -1;
      let bestD = tol;
      for (let i = s + 1; i < e; i++) {
        const px = xs[2 * i] - ax;
        const py = xs[2 * i + 1] - ay;
        const d = len ? Math.abs(px * dy - py * dx) / len : Math.hypot(px, py);
        if (d > bestD) {
          bestD = d;
          best = i;
        }
      }
      if (best >= 0) {
        keep[best] = 1;
        stack.push(s, best, best, e);
      }
    }
  };
  if (closed) {
    let far = 1;
    let farD = -1;
    for (let i = 1; i < n; i++) {
      const d = Math.hypot(xs[2 * i] - xs[0], xs[2 * i + 1] - xs[1]);
      if (d > farD) {
        farD = d;
        far = i;
      }
    }
    dp(0, far);
    dp(far, n);
  } else dp(0, n - 1);
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(xs[2 * i], xs[2 * i + 1]);
  return Int32Array.from(out);
}
