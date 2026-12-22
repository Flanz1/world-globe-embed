/** Bounds of the editor's rings, worked out once per ring: rings are never edited in place, so each is kept for as long as the ring object lives. No DOM. */
import { openRing, unwrapRing, type Position } from "../../shared/geo.ts";

/** [west, south, east, north] */
export type Box = [number, number, number, number];

function boundsOf(ring: readonly Position[]): Box {
  const b: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of ring) {
    if (x < b[0]) b[0] = x;
    if (x > b[2]) b[2] = x;
    if (y < b[1]) b[1] = y;
    if (y > b[3]) b[3] = y;
  }
  return b;
}

const kept = (of: (ring: Position[]) => Box) => {
  const boxes = new WeakMap<Position[], Box>();
  return (ring: Position[]): Box => {
    let b = boxes.get(ring);
    if (!b) boxes.set(ring, (b = of(ring)));
    return b;
  };
};

/** Bounds of a ring's vertices as they are. */
export const ringBox = kept(boundsOf);

/** Bounds of a ring as pointInRing (shared/geo-planar.ts) reads it: unwrapped first. */
const insideBox = kept((ring) => boundsOf(openRing(unwrapRing(ring))));

/** False when a point can't be inside the ring in any copy of the map pointInRing tries, from the ring's bounds alone. */
export function mayContain(ring: Position[], [x, y]: Position): boolean {
  const [w, s, e, n] = insideBox(ring);
  return y >= s && y < n && [0, -360, 360, -720, 720].some((k) => x + k >= w && x + k <= e);
}
