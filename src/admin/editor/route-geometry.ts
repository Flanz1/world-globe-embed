/** Where the Route tool (route-tool.ts) draws on the flat map: routes are great circles on the globe, so they bend there. */
import { globeToImage, imageToGlobe, toLonLat as vecToLonLat, toVec, type GlobeFrame, type Position } from "../../shared/geo.ts";
import { globePath, unwrapLine } from "../../shared/routes.ts";

/** A section as drawn on the flat map: great circles on the globe, back in the map image's frame, longitudes continuous. */
export function displayLine(line: readonly Position[], frame: GlobeFrame): Position[] {
  return unwrapLine(globePath(line, frame).map((p) => globeToImage(p, frame)));
}

/** The middle of an edge along its great circle, in the map image's frame. */
export function edgeMid(a: Position, b: Position, frame: GlobeFrame): Position {
  const va = toVec(imageToGlobe(a, frame));
  const vb = toVec(imageToGlobe(b, frame));
  const m = globeToImage(vecToLonLat([va[0] + vb[0], va[1] + vb[1], va[2] + vb[2]]), frame);
  return [m[0], Math.max(-90, Math.min(90, m[1]))];
}

export const near = (lon: number, ref: number) => lon + 360 * Math.round((ref - lon) / 360);
