/**
 * Editing several saved regions together ("Edit together" in the Combine regions dialog): their parts
 * load into one editor state, each part tagged with the region it belongs to (`owners`), and saving
 * splits the state back into one state per region. Pure data, unit-tested directly.
 *
 * Colours: the first region's own colour is the editor's own colour (OWN_COLOUR). Every other region's
 * own colour, and every region's legend entries, become legend entries tagged with where they came
 * from, so each part keeps exactly its colour and a save puts each entry back where it was. A part
 * that ends up using a colour from another region (or a new one) gets that colour added to its own
 * region's legend.
 */
import { LEGEND_LABEL_MAX, LEGEND_MAX, LEGEND_TITLE_MAX, OWN_COLOUR, REGION_COLOR, type LegendEntry, type LinkedNames, type PartLabelOverride } from "../../shared/region.ts";
import { hex6, ownLabel } from "../../shared/combine.ts";
import { cloneState, OCCUPIED, type EditorLegendEntry, type EditorState } from "./model.ts";

export { MAX_LIVE } from "../../shared/categories.ts";

export interface LiveSource {
  id: string;
  /** The region as saved, in editor form (model.ts stateOf). */
  state: EditorState;
  /** The region's name (its legend label when its own colour has no label). */
  name?: string;
}

/** What a source's own colour is called in the live legend when it has no colour label: the region's name, else its id made readable. */
const srcLabel = (src: LiveSource): string => ownLabel({ colorLabel: src.state.props.colorLabel, name: src.name ?? src.state.props.name }, src.id);

/** The heading the linked regions give the combined legend (the first one with a heading). */
const sourceTitle = (sources: readonly LiveSource[]) => sources.map((x) => x.state.props.legendTitle.trim()).find((t) => t) ?? "";

/** The regions' parts in one state: the sources in order, each one's parts in its own order. */
export function liveState(sources: readonly LiveSource[]): EditorState {
  if (!sources.length) throw new Error("Nothing to edit.");
  const first = sources[0].state;
  const legend: EditorLegendEntry[] = [];
  const labelOffsets: (PartLabelOverride | null)[] = [];
  const out: EditorState = {
    parts: [],
    styles: [],
    labels: [],
    labelHidden: [],
    contested: [],
    locked: [],
    owners: [],
    // Province borders aren't tied to parts: each region keeps its own (see splitLive).
    lines: [],
    // The combined legend's heading is the first one a region has (as combineRegions and linkedNamesOf take it).
    props: { ...first.props, legend, legendTitle: sourceTitle(sources) },
  };
  for (const [si, src] of sources.entries()) {
    const s = src.state;
    const base = legend.length;
    for (const [j, e] of s.props.legend.entries())
      legend.push({ label: e.label, color: e.color, ...(e.stripeColor ? { stripeColor: e.stripeColor } : {}), src: src.id, srcIdx: j });
    let own = OWN_COLOUR;
    if (si > 0) {
      own = legend.length;
      legend.push({ label: srcLabel(src), color: s.props.color, ...(s.props.colorStripe ? { stripeColor: s.props.colorStripe } : {}), src: src.id, own: true });
    }
    s.parts.forEach((rings, p) => {
      const k = s.styles[p] ?? OWN_COLOUR;
      out.parts.push(rings.map((r) => r.map(([x, y]) => [x, y] as [number, number])));
      out.styles.push(k === OWN_COLOUR ? own : base + k);
      out.labels.push(s.labels[p] ?? "");
      out.labelHidden.push(s.labelHidden?.[p] === true);
      labelOffsets.push(s.labelOffsets?.[p] ?? null);
      out.contested.push((s.contested?.[p] ?? -1) === -1 ? -1 : OCCUPIED);
      out.locked.push(s.locked?.[p] !== false);
      out.owners!.push(src.id);
    });
  }
  if (labelOffsets.some(Boolean)) out.labelOffsets = labelOffsets;
  return out;
}

/** The legend entry of region `id`'s own colour in a live state (-1 for the first region, or if it was removed). */
export function ownEntry(s: EditorState, id: string): number {
  return s.props.legend.findIndex((e) => e.src === id && e.own);
}

/**
 * Removes legend entry `k` in a live state: its parts go back to their own region's colour (not the
 * first region's), later indices shift down.
 */
export function removeLiveEntry(s: EditorState, k: number): EditorState {
  const next = cloneState(s);
  next.props.legend.splice(k, 1);
  next.styles = next.styles.map((v, p) => {
    if (v > k) return v - 1;
    if (v !== k) return v;
    const own = ownEntry(next, next.owners?.[p] ?? "");
    return own >= 0 ? own : OWN_COLOUR;
  });
  return next;
}

/** The label a live legend entry has in an unrenamed live state (liveState). */
function liveLabel(e: EditorLegendEntry, src: LiveSource): string | null {
  if (e.own) return srcLabel(src);
  return e.srcIdx !== undefined ? (src.state.props.legend[e.srcIdx]?.label ?? null) : null;
}

/**
 * Where a live legend entry came from: the label the combined legend gives it before any linked-region
 * renaming (the key of LinkedNames.legend), and its label in an unrenamed live state. Null for an entry
 * added while editing.
 */
function origin(e: EditorLegendEntry, sources: readonly LiveSource[]): { from: string; plain: string } | null {
  const src = sources.find((x) => x.id === e.src);
  const plain = src ? liveLabel(e, src) : null;
  if (!src || plain === null) return null;
  return { from: (e.own ? srcLabel(src) : plain).slice(0, LEGEND_LABEL_MAX), plain };
}

/** A live state with a linked region's own names applied: renamed colours, own-colour label and legend heading. */
export function applyLinkedNames(s: EditorState, sources: readonly LiveSource[], names: LinkedNames | undefined): EditorState {
  if (!names) return s;
  const next = cloneState(s);
  for (const e of next.props.legend) {
    const o = origin(e, sources);
    const hit = o && names.legend?.find((n) => n.from === o.from && hex6(n.color) === hex6(e.color));
    if (hit) e.label = hit.label;
  }
  if (names.colorLabel !== undefined) next.props.colorLabel = names.colorLabel;
  if (names.legendTitle !== undefined) next.props.legendTitle = names.legendTitle;
  return next;
}

/** A live state with every source colour's label put back as its source region has it, so a save leaves the linked regions' names alone. */
export function revertLinkedNames(s: EditorState, sources: readonly LiveSource[]): EditorState {
  const next = cloneState(s);
  for (const e of next.props.legend) {
    const o = origin(e, sources);
    if (o) e.label = o.plain;
  }
  next.props.colorLabel = sources[0].state.props.colorLabel;
  next.props.legendTitle = sourceTitle(sources);
  return next;
}

/** The names a linked region keeps of its own: whatever the live state names differently from its source regions. */
export function linkedNamesOf(s: EditorState, sources: readonly LiveSource[]): LinkedNames | undefined {
  const out: LinkedNames = {};
  const legend: NonNullable<LinkedNames["legend"]> = [];
  for (const e of s.props.legend) {
    const o = origin(e, sources);
    if (!o || e.label === o.plain || !REGION_COLOR.test(e.color)) continue;
    const entry = { color: hex6(e.color), from: o.from, label: e.label.slice(0, LEGEND_LABEL_MAX) };
    const at = legend.findIndex((x) => x.color === entry.color && x.from === entry.from);
    if (at >= 0) legend[at] = entry;
    else legend.push(entry);
  }
  if (legend.length) out.legend = legend;
  if (s.props.colorLabel.trim() !== sources[0].state.props.colorLabel.trim()) out.colorLabel = s.props.colorLabel.trim().slice(0, LEGEND_LABEL_MAX);
  if (s.props.legendTitle.trim() !== sourceTitle(sources)) out.legendTitle = s.props.legendTitle.trim().slice(0, LEGEND_TITLE_MAX);
  return Object.keys(out).length ? out : undefined;
}

export interface LiveSplit {
  id: string;
  /** That region's state with its parts from the live state; its region-wide settings and province borders as saved. */
  state: EditorState;
  /** Why it can't be saved (no parts left, too many colours), or null. */
  problem: string | null;
}

const sameEntry = (a: LegendEntry, b: LegendEntry) => a.label === b.label && a.color === b.color && (a.stripeColor ?? "") === (b.stripeColor ?? "");

/** Splits a live state back into one state per source region, in source order. */
export function splitLive(s: EditorState, sources: readonly LiveSource[]): LiveSplit[] {
  const firstId = sources[0]?.id;
  return sources.map((src, si) => {
    const orig = src.state;
    const props = { ...orig.props };
    // Its own colour: the editor's own colour for the first region, its tagged entry for the others.
    if (si === 0) {
      props.color = s.props.color;
      props.colorLabel = s.props.colorLabel;
      if (s.props.colorStripe) props.colorStripe = s.props.colorStripe;
      else delete props.colorStripe;
    } else {
      const own = s.props.legend[ownEntry(s, src.id)];
      if (own) {
        props.color = own.color;
        if (own.stripeColor) props.colorStripe = own.stripeColor;
        else delete props.colorStripe;
        // The entry's label falls back to the region's name (or id) when the colour had none: keep it unlabelled then.
        props.colorLabel = own.label === srcLabel(src) && !orig.props.colorLabel ? "" : own.label;
      }
    }
    // Its legend: its own entries still in the live legend (in the live order, with any edits), then colours its parts borrowed.
    const legend: LegendEntry[] = [];
    const map = new Map<number, number>();
    s.props.legend.forEach((e, k) => {
      if (e.src === src.id && e.srcIdx !== undefined) {
        map.set(k, legend.length);
        legend.push({ label: e.label, color: e.color, ...(e.stripeColor ? { stripeColor: e.stripeColor } : {}) });
      }
    });
    const borrow = (e: LegendEntry): number => {
      const entry: LegendEntry = { label: e.label.slice(0, LEGEND_LABEL_MAX), color: e.color, ...(e.stripeColor ? { stripeColor: e.stripeColor } : {}) };
      const at = legend.findIndex((x) => sameEntry(x, entry));
      if (at >= 0) return at;
      legend.push(entry);
      return legend.length - 1;
    };
    const styleOf = (k: number): number => {
      if (k === OWN_COLOUR) {
        if (si === 0 || (s.props.color === props.color && (s.props.colorStripe ?? "") === (props.colorStripe ?? ""))) return OWN_COLOUR;
        return borrow({ label: s.props.colorLabel || (sources[0] ? srcLabel(sources[0]) : firstId), color: s.props.color, ...(s.props.colorStripe ? { stripeColor: s.props.colorStripe } : {}) });
      }
      const e = s.props.legend[k];
      if (!e) return OWN_COLOUR;
      if (e.src === src.id && e.own) return OWN_COLOUR;
      const mine = map.get(k);
      if (mine !== undefined) return mine;
      // A colour from another region, or one added while editing together. The same colour as its own: just that.
      if (e.color === props.color && (e.stripeColor ?? "") === (props.colorStripe ?? "") && (e.label === props.colorLabel || !e.label)) return OWN_COLOUR;
      return borrow(e);
    };
    const ps = s.parts.flatMap((_, p) => ((s.owners?.[p] ?? firstId) === src.id ? [p] : []));
    const offsets = ps.map((p) => s.labelOffsets?.[p] ?? null);
    const state: EditorState = {
      parts: ps.map((p) => s.parts[p].map((r) => r.map(([x, y]) => [x, y] as [number, number]))),
      styles: ps.map((p) => styleOf(s.styles[p] ?? OWN_COLOUR)),
      labels: ps.map((p) => s.labels[p] ?? ""),
      labelHidden: ps.map((p) => s.labelHidden?.[p] === true),
      ...(offsets.some(Boolean) ? { labelOffsets: offsets } : {}),
      contested: ps.map((p) => ((s.contested?.[p] ?? -1) === -1 ? -1 : OCCUPIED)),
      locked: ps.map((p) => s.locked?.[p] !== false),
      lines: (orig.lines ?? []).map((l) => l.map(([x, y]) => [x, y] as [number, number])),
      props: { ...props, legend },
    };
    // A region that had parts shouldn't lose them all by accident; one that never had any (it holds pins) may stay empty.
    const problem = !ps.length && orig.parts.length
      ? `${src.id} would have no parts left. Move one back, or delete the map in the Maps tab.`
      : legend.length > LEGEND_MAX
        ? `${src.id} would use ${legend.length} legend colours; a map can have at most ${LEGEND_MAX}. Reuse colours it already has.`
        : null;
    return { id: src.id, state, problem };
  });
}

/**
 * The live legend squeezed to what one region may show (for the globe preview only): identical
 * entries are shared, and past the limit the rest show in the main colour.
 */
export function previewLegend(s: EditorState): { legend: LegendEntry[]; styles: number[] } {
  const legend: LegendEntry[] = [];
  const map = s.props.legend.map((e) => {
    const at = legend.findIndex((x) => sameEntry(x, e));
    if (at >= 0) return at;
    if (legend.length >= LEGEND_MAX) return OWN_COLOUR;
    legend.push({ label: e.label.slice(0, LEGEND_LABEL_MAX), color: e.color, ...(e.stripeColor ? { stripeColor: e.stripeColor } : {}) });
    return legend.length - 1;
  });
  return { legend, styles: s.styles.map((k) => (k === OWN_COLOUR ? OWN_COLOUR : (map[k] ?? OWN_COLOUR))) };
}
