/**
 * Turns a region into what raster.ts paints: a colour per part, which parts overlap which, and the
 * contested land where parts of different colours overlap. Only a region's own parts are ever compared:
 * other regions on the slot are separate maps (a religion's spread, a kingdom's borders) and never mark
 * this one. Loaded with the viewers and the admin page, not the boot script.
 */
import { regionBorders } from "./borders.ts";
import { clash, findClashes, prepare, type Prepared } from "./clash.ts";
import { normalizeWinding, polygonsOf, type Position, type Ring } from "./geo.ts";
import type { PaintLayer, PaintSpec } from "./raster.ts";
import { OWN_COLOUR, legendRows, regionLayers, type LegendEntry, type RegionData } from "./region.ts";

export type PaintInput = Pick<RegionData, "color" | "colorStripe" | "legend" | "parts" | "occupied" | "geometry" | "provinceBorders" | "nationalBorders" | "internalBorders">;

/** The colour each part is drawn in: its legend colour, else the region's. */
export function partColours(r: Pick<RegionData, "color" | "legend" | "parts">, n: number): string[] {
  return Array.from({ length: n }, (_, i) => {
    const k = r.parts[i] ?? OWN_COLOUR;
    return k >= 0 && k < r.legend.length ? r.legend[k].color : r.color;
  });
}

/** Optional second stripe colour per part (for dual-colour striped legend swatches). */
export function partStripes(r: Pick<RegionData, "colorStripe" | "legend" | "parts">, n: number): (string | undefined)[] {
  return Array.from({ length: n }, (_, i) => {
    const k = r.parts[i] ?? OWN_COLOUR;
    return k >= 0 && k < r.legend.length ? r.legend[k].stripeColor : r.colorStripe;
  });
}

/** Where a region's own parts overlap each other, as pairs [i, j] with i < j. */
export interface Clashes {
  internal: [number, number][];
}

export function regionClashes(polys: Ring[][], prepared?: Prepared[]): Clashes {
  return { internal: findClashes(prepared ?? polys.map((p) => prepare(p))) };
}

/** At most this many contested areas are drawn (a safety cap: real regions have a handful). */
const CELL_MAX = 4000;
/** At most this many sets are looked at: many parts of one colour all overlapping each other add no cells but would make the search exponential. */
const STEP_MAX = 50_000;

/**
 * Contested land: every set of parts that all overlap each other and have two or more colours between
 * them, with the other parts overlapping any of them (to leave out, so each area is painted once). They
 * get equal stripes of every colour, in part order.
 */
export function contestedCells(colours: readonly string[], overlaps: readonly number[][]): PaintSpec["cells"] {
  const cells: PaintSpec["cells"] = [];
  const nb = overlaps.map((o) => new Set(o));
  let steps = 0;
  const grow = (set: number[], cand: number[]): void => {
    for (let k = 0; k < cand.length && cells.length < CELL_MAX && steps++ < STEP_MAX; k++) {
      const v = cand[k];
      const next = [...set, v];
      const distinct = [...new Set(next.map((i) => colours[i]))];
      if (next.length >= 2 && distinct.length >= 2) {
        const around = new Set<number>();
        for (const i of next) for (const j of overlaps[i]) around.add(j);
        for (const i of next) around.delete(i);
        cells.push({ parts: next, outside: [...around].sort((a, b) => a - b), colors: distinct });
      }
      grow(next, cand.slice(k + 1).filter((u) => nb[v].has(u)));
    }
  };
  for (let v = 0; v < overlaps.length; v++) grow([v], overlaps[v].filter((u) => u > v));
  return cells;
}

/** A PaintSpec from a region and its overlaps (worked out with regionClashes, or by the caller incrementally). */
export function paintSpecOf(r: PaintInput, clashes: Clashes): PaintSpec {
  const polys = polygonsOf(r.geometry);
  // Only when the region asks for them: lines parts share exactly are national borders between different
  // legend colours, hidden within one (or drawn as thin solid internal ink lines when internalBorders is set).
  const wantBorders = !!(r.nationalBorders || r.internalBorders);
  const rawBorders = wantBorders
    ? regionBorders(polys, (i) => r.parts[i] ?? OWN_COLOUR)
    : { hide: polys.map((poly) => poly.map(() => new Set<number>())), national: [] as Position[][], internal: [] as Position[][] };
  const national = r.nationalBorders ? rawBorders.national : [];
  const internal = r.internalBorders ? rawBorders.internal : [];
  const provincial = r.provinceBorders ?? [];
  const hidden = rawBorders.hide.some((poly) => poly.some((h) => h.size));
  const shared = hidden || national.length > 0 || internal.length > 0 || provincial.length > 0;
  const occupied = polys.map((_, i) => r.occupied?.[i] === true);
  const stripes = partStripes(r, polys.length);
  const plain = !clashes.internal.length && !shared && !occupied.some(Boolean) && !stripes.some(Boolean);
  const colours = partColours(r, polys.length);
  const front: number[][] = polys.map(() => []);
  const overlaps: number[][] = polys.map(() => []);
  for (const [a, b] of clashes.internal) {
    if (!polys[a] || !polys[b] || a === b) continue;
    const [lo, hi] = a < b ? [a, b] : [b, a];
    front[lo].push(hi);
    overlaps[lo].push(hi);
    overlaps[hi].push(lo);
  }
  for (const o of overlaps) o.sort((a, b) => a - b);
  return {
    plain,
    layers: plain ? regionLayers(r) : [],
    parts: polys.map((rings, i) => ({
      rings,
      color: colours[i],
      ...(stripes[i] ? { stripeColor: stripes[i] } : {}),
      ...(occupied[i] ? { occupied: true } : {}),
      ...(shared && rawBorders.hide[i].some((h) => h.size) ? { hide: rawBorders.hide[i] } : {}),
    })),
    front,
    overlaps,
    cells: contestedCells(colours, overlaps),
    ...(shared ? { borders: { national, provincial, ...(internal.length ? { internal } : {}) } } : {}),
  };
}

/** The embed's spec: the region's parts and where they overlap. */
export function regionPaintSpec(r: PaintInput): PaintSpec {
  return paintSpecOf(r, regionClashes(polygonsOf(r.geometry)));
}

/** Whether the legend gets its "Contested" row: some parts of different colours overlap (occupied areas included). */
export const hasContestedMarks = (spec: PaintSpec): boolean => spec.cells.length > 0 || spec.parts.some((p) => p.occupied);

/** hasContestedMarks for stacked layers. */
export const hasContestedLayers = (layers: readonly PaintLayer[]): boolean => layers.some((l) => hasContestedMarks(l.spec));

/**
 * The legend rows to show. Stacked regions list every region's rows; a region shown under layers lists, for
 * each layer, only the colours some part of which lies inside the region (the others aren't seen).
 */
export function legendRowsFor(r: RegionData, pick?: (m: RegionData) => boolean): LegendEntry[] {
  const members = r.members;
  if (members?.some((m) => m.underOf)) {
    // Stacked regions with underlays of their own: an underlay lists only the colours that lie inside its host.
    const host = (m: RegionData) => (m.underOf && m.underClipped !== false ? members.find((h) => h.id === m.underOf) : undefined);
    const hostPrepared = new Map<string, Prepared[]>();
    const seenRows = new Set<string>();
    return members
      .flatMap((m) => {
        if (pick && !pick(m)) return [];
        const h = host(m);
        if (!h) return legendRows(m);
        if (!hostPrepared.has(h.id)) hostPrepared.set(h.id, polygonsOf(h.geometry).map((p) => prepare(p)));
        return presentRows(m, hostPrepared.get(h.id)!);
      })
      .filter((e) => !seenRows.has(`${e.color}\u0000${e.stripeColor ?? ""}\u0000${e.label}`) && !!seenRows.add(`${e.color}\u0000${e.stripeColor ?? ""}\u0000${e.label}`));
  }
  if (!members || !r.clip) {
    if (!members || !pick) return legendRows(r);
    const seen = new Set<string>();
    return members
      .filter(pick)
      .flatMap(legendRows)
      .filter((e) => !seen.has(`${e.color}\u0000${e.stripeColor ?? ""}\u0000${e.label}`) && !!seen.add(`${e.color}\u0000${e.stripeColor ?? ""}\u0000${e.label}`));
  }
  const top = members[members.length - 1];
  const topPrepared = polygonsOf(top.geometry).map((p) => prepare(p));
  const seen = new Set<string>();
  return members
    .flatMap((m, i) => (pick && !pick(m) ? [] : i === members.length - 1 ? legendRows(m) : presentRows(m, topPrepared)))
    .filter((e) => !seen.has(`${e.color}\u0000${e.stripeColor ?? ""}\u0000${e.label}`) && !!seen.add(`${e.color}\u0000${e.stripeColor ?? ""}\u0000${e.label}`));
}

function presentRows(m: RegionData, within: Prepared[]): LegendEntry[] {
  const used = new Set<number>();
  polygonsOf(m.geometry).forEach((poly, i) => {
    const k = m.parts[i] ?? OWN_COLOUR;
    const key = k >= 0 && k < m.legend.length ? k : OWN_COLOUR;
    if (used.has(key)) return;
    const prepared = prepare(poly);
    if (within.some((t) => clash(prepared, t))) used.add(key);
  });
  return [{ label: m.colorLabel, color: m.color, stripeColor: m.colorStripe, key: OWN_COLOUR }, ...m.legend.map((e, j) => ({ ...e, key: j }))]
    .filter((e) => e.label.trim() && used.has(e.key))
    .map(({ label, color, stripeColor }) => ({ label, color, ...(stripeColor ? { stripeColor } : {}) }));
}

/** What a map has under it: no layer, layers that only hold pins or routes, or at least one layer that has parts. */
export type LayersShown = "none" | "pins" | "parts";

/**
 * The opacity a map paints its own parts with, or null for no fill. The one rule the embed, the admin preview and the
 * editor share: with no layer shown it is `fillOpacity`; with layers, `layerFill` when set (0: no fill); else the fill
 * is hidden under a layer that has parts and kept under layers that only have pins or routes. `whole`: the layers are
 * not cut to the map (underClip: false); left to itself the map then keeps its fill over them.
 */
export function fillUnderLayers(fillOpacity: number, layerFill: number | undefined, shown: LayersShown, whole = false): number | null {
  const o = shown === "none" ? fillOpacity : layerFill !== undefined ? layerFill : shown === "parts" && !whole ? 0 : fillOpacity;
  return o > 0 ? Math.min(1, o) : null;
}

/**
 * What the embed paints: one layer per region, in drawing order (a lone region is one layer). Stacked regions
 * (see mergeRegions) are each their own map: parts are only ever compared within a region, never across
 * them. With `clip`, every layer but the top one is cut to the top region's outline.
 */
export function regionPaintLayers(r: PaintInput & { members?: RegionData[]; clip?: boolean; layered?: boolean; fillOpacity?: number }): PaintLayer[] {
  if (!r.members) return [{ spec: regionPaintSpec(r), opacity: r.fillOpacity ?? 0.35 }];
  const top = r.members[r.members.length - 1];
  const clip = r.clip ? polygonsOf(top.geometry).map(normalizeWinding) : undefined;
  const members = r.members;
  // Once per stack: which members have parts (a map of pins or routes only paints no fill of its own).
  const hasParts = new Map(members.map((m) => [m, polygonsOf(m.geometry).length > 0]));
  return members.map((m, i) => {
    // An underlay of a stacked region is cut to that region.
    const host = m.underOf && m.underClipped !== false ? members.find((h) => h.id === m.underOf) : undefined;
    const hostClip = host ? polygonsOf(host.geometry).map(normalizeWinding) : undefined;
    // The layers shown under this map: all the others when it is the top of a map with its layers (cut to it or
    // not), else the members that are its underlays (a stacked host).
    const topOfLayers = (r.clip || r.layered) && i === members.length - 1;
    const layers = members.filter((x) => x !== m && (topOfLayers || x.underOf === m.id));
    // Layers shown whole (underClip: false), the same answer on every path: one map, a stacked host, the editor.
    const whole = topOfLayers ? !r.clip : layers.every((x) => x.underClipped === false);
    // Over layers the map keeps its borders; its fill follows fillUnderLayers.
    const fill = layers.length ? fillUnderLayers(m.fillOpacity, m.layerFill, layers.some((x) => hasParts.get(x)) ? "parts" : "pins", whole) : m.fillOpacity;
    return {
      spec: regionPaintSpec(m),
      opacity: fill ?? m.fillOpacity,
      ...(clip && i < members.length - 1 ? { clip } : hostClip ? { clip: hostClip } : {}),
      ...(fill === null ? { noFill: true } : {}),
    };
  });
}
