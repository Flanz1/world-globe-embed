/** The editor's drawing tools (G1 step 9): picking a tool, starting and ending an outline or line, and what a finished one does (a new part, a cut, a split, a province border, land added by Extend, a filled area); and the province border edits (delete a point or a border). */
import { MAX_VERTICES, closeOverPole, simplifyRing, unwrapRing, type Position } from "../../shared/geo.ts";
import { OWN_COLOUR, PROVINCE_BORDER_MAX, type RegionFeature } from "../../shared/region.ts";
import type { CommentTool } from "./comments.ts";
import type { DocState } from "./doc-state.ts";
import { fillArea, type Barrier } from "./fill.ts";
import type { GestureState } from "./gesture-state.ts";
import { ownEntry } from "./live.ts";
import { extendPart, type MergeResult } from "./merge.ts";
import { OCCUPIED, addPart, countVertices, cutParts, partAt, ringProblem, splitParts, trimStrokeOvershoot, type CutResult, type History, type Parts } from "./model.ts";
import type { PinTool } from "./pin-tool.ts";
import type { RouteTool } from "./route-tool.ts";
import type { SnapPrefs } from "./snap-prefs.ts";
import { findSnap, followBorders, partRings, posKey, type Snap, type SnapRing } from "./snap.ts";
import type { DrawTarget, Tool, ToolState } from "./tool-state.ts";
import type { ViewState } from "./view-state.ts";

/** Gaps up to this many screen pixels between an Extend shape and its part are filled. */
const EXTEND_GAP_PX = 12;

export interface DrawToolsOptions {
  tsel: ToolState;
  pinTool: PinTool;
  routeTool: RouteTool;
  commentTool: CommentTool;
  gest: GestureState;
  prefs: SnapPrefs;
  canvas: HTMLCanvasElement;
  toggleSimplify: (show?: boolean | "until-found") => void;
  closeCombine: (quiet?: boolean) => void;
  changed: (only?: "panel") => void;
  parts: () => Parts;
  setMsg: (text: string, kind?: "muted" | "error" | "ok") => void;
  nearest: (lon: number, near: number) => number;
  ky: number;
  draw: () => void;
  vertexCap: number;
  hist: History;
  doc: DocState;
  live: { id: string; sha: string; feature: RegionFeature; }[] | null;
  setParts: (label: string, next: Parts, merge?: string, styles?: number[], labels?: string[], contested?: number[], locked?: boolean[], labelHidden?: boolean[], owners?: string[] | undefined) => void;
  entryName: (k: number) => string;
  cam: ViewState;
  shownNbRings: () => SnapRing[];
  coastRings: (tol?: number) => SnapRing[];
  lineRings: () => SnapRing[];
  tryMerge: (f: () => MergeResult | string) => MergeResult | string;
  partLabel: (p: number) => string;
  selectPart: (p: number, hint?: string) => void;
}

export interface DrawTools {
  closeOpenLine: (lon?: number) => void;
  closedAt: (ring: Position[], lon: number) => Position[];
  deleteBorder: (l: number) => void;
  deleteLinePoint: (l: number, k: number) => void;
  endDraw: () => void;
  fillAt: (w0: Position) => void;
  finishLine: (line: Position[]) => boolean;
  finishRing: (ring: Position[]) => boolean;
  lineDragSnap: (l: number) => { rings: SnapRing[]; skip: (ring: number) => boolean; };
  lineTarget: () => boolean;
  setTool: (t: Tool) => void;
  startDraw: (t: DrawTarget, setup?: () => void) => void;
  startExtend: () => void;
}

export function createDrawTools(host: DrawToolsOptions): DrawTools {
  const { tsel, pinTool, routeTool, commentTool, gest, prefs, canvas, toggleSimplify, closeCombine, changed, parts, setMsg } = host;
  const { nearest, ky, draw, vertexCap, hist, doc, live, setParts, entryName, cam, shownNbRings, coastRings } = host;
  const { lineRings, tryMerge, partLabel, selectPart } = host;
  /** Whether the drawing tools draw an open line (a split line or a province border) rather than an outline. */
  const lineTarget = () => tsel.target === "split" || tsel.target === "border";
  const afterPlaceTools = (fn: () => void): void => {
    if (!pinTool.active() && !routeTool.active() && !commentTool.active()) return fn();
    void (async () => {
      if (pinTool.active() && !(await pinTool.toggle(false))) return;
      if (routeTool.active() && !(await routeTool.toggle(false))) return;
      if (commentTool.active() && !(await commentTool.toggle(false))) return;
      fn();
    })();
  };
  function setTool(t: Tool): void {
    afterPlaceTools(() => {
      if (gest.drawing && t !== "polygon" && !(t === "freehand" && prefs.keepOpen)) gest.drawing = null;
      tsel.tool = t;
      if (t === "polygon" || t === "freehand") tsel.drawTool = t;
      if (t !== "polygon" && t !== "freehand") tsel.target = "part";
      canvas.style.cursor = t === "select" ? "default" : "crosshair";
      toggleSimplify(false);
      closeCombine(true);
      changed();
    });
  }
  /** `setup`: what the new part will be (colour, contested, region), set only once the drawing really starts. */
  function startDraw(t: DrawTarget, setup?: () => void): void {
    afterPlaceTools(() => {
      closeCombine(true);
      if ((t === "cut" || t === "split" || t === "border") && !parts().length) return setMsg(`Draw a part first, then ${t === "border" ? "draw province borders in it" : `${t} it`}.`, "error");
      tsel.selLine = -1;
      tsel.target = t;
      gest.drawing = null;
      tsel.tool = tsel.drawTool;
      canvas.style.cursor = "crosshair";
      setMsg("");
      setup?.();
      changed();
    });
  }

  /**
   * The outline `ring` closed on the copy of its first point nearest longitude `lon` (where it was closed): when that's
   * the next copy, the start one turn on is added, so finishRing closes it over the pole (see closeOverPole).
   */
  function closedAt(ring: Position[], lon: number): Position[] {
    if (!ring.length) return ring;
    const [x0, y0] = ring[0];
    const x = nearest(x0, lon);
    return x === x0 ? ring : [...ring, [x, y0]];
  }
  /** Closes the open freehand line into an outline where it was closed (`lon`); a stroke overshooting the start is trimmed back to the loop. */
  function closeOpenLine(lon = gest.drawing?.[0]?.[0] ?? 0): void {
    if (!gest.drawing) return;
    const ring = gest.drawing.length > 1 ? trimStrokeOvershoot(gest.drawing.map((q) => [...q] as Position), ky) : gest.drawing;
    if (!finishRing(closedAt(ring, lon))) draw();
  }

  /** Validates and adds a closed outline from the polygon or freehand tool. */
  function finishRing(ring: Position[]): boolean {
    // An outline drawn once round the globe (along the polar coast, say) closes over the nearer pole.
    if (tsel.target !== "cut") ring = closeOverPole(ring);
    if (ring.length < 3) {
      setMsg("An outline needs at least 3 points.", "error");
      return false;
    }
    const prob = ringProblem([[ring]]);
    if (prob) {
      setMsg(prob.message, "error");
      return false;
    }
    if (countVertices(parts()) + ring.length > vertexCap) {
      setMsg(`That would go over the ${MAX_VERTICES.toLocaleString()}-vertex limit.`, "error");
      return false;
    }
    if (tsel.target === "cut") return applyCut(cutParts(hist.state, [ring]), "Cut");
    if (tsel.target === "extend") return finishExtend(ring);
    const owner = doc.newPartOwner ?? doc.newOwner;
    let style = tsel.newPartStyle >= 0 && tsel.newPartStyle < hist.state.props.legend.length ? tsel.newPartStyle : OWN_COLOUR;
    // Editing together: the default colour of a new part is its own region's colour.
    if (live && style === OWN_COLOUR && ownEntry(hist.state, owner) >= 0) style = ownEntry(hist.state, owner);
    const s0 = hist.state;
    const occ = tsel.newPartOccupied;
    setParts(
      occ ? "Add contested area" : parts().length ? "Add part" : "Draw outline",
      addPart(parts(), ring),
      undefined,
      [...s0.styles, style],
      [...s0.labels, ""],
      [...s0.contested, occ ? OCCUPIED : -1],
      s0.locked,
      s0.labelHidden,
      s0.owners && [...s0.owners, owner],
    );
    setMsg(`${occ ? "Contested area" : "Part"} ${parts().length} added to ${entryName(style)}${live ? ` in ${owner}` : ""}. Drag vertices to refine it.`, "ok");
    tsel.selPart = parts().length - 1;
    endDraw();
    return true;
  }
  function endDraw(): void {
    tsel.target = "part";
    tsel.newPartStyle = OWN_COLOUR;
    tsel.newPartOccupied = false;
    doc.newPartOwner = null;
    gest.extendTarget = -1;
    gest.drawing = null;
    tsel.tool = "select";
    canvas.style.cursor = "default";
    changed();
  }

  /** Commits a cut or split (one undo step) and says what it did. False if it changed nothing. */
  function applyCut(res: CutResult, label: string): boolean {
    if (!res.cut.length) {
      setMsg(
        label === "Split" ? "The line has to go right across a part, from outside it to outside it." : "That doesn't overlap any part, so there's nothing to cut.",
        "error",
      );
      return false;
    }
    if (countVertices(res.state.parts) > vertexCap) {
      setMsg(`That would go over the ${MAX_VERTICES.toLocaleString()}-vertex limit.`, "error");
      return false;
    }
    const prob = res.problem ?? ringProblem(res.state.parts)?.message.toLowerCase();
    if (prob) {
      setMsg(`Can't ${label.toLowerCase()} there: ${prob}`, "error");
      return false;
    }
    hist.apply(label, res.state);
    tsel.selection.clear();
    if (tsel.selPart >= 0) tsel.selPart = res.index[tsel.selPart] ?? -1;
    const total = res.state.parts.length;
    const first = total - res.added + 1;
    const bits: string[] = [];
    if (res.added) bits.push(res.added === 1 ? `part ${first} is new` : `parts ${first}–${total} are new`);
    if (res.removed) bits.push(`${res.removed} cut away`);
    if (res.orphaned) bits.push(`${res.orphaned} zone${res.orphaned === 1 ? "" : "s"} now normal`);
    setMsg(bits.length ? `${label}: ${bits.join(", ")}.` : "Cut. Drag vertices to refine it.", "ok");
    endDraw();
    return true;
  }

  /**
   * The fill tool: traces the area under `w0` out to the coast and to the borders of the region's own
   * parts and the visible neighbours, then adds it like a drawn outline.
   */
  function fillAt(w0: Position): void {
    const inside = partAt(parts(), w0, hist.state.contested);
    if (inside >= 0) return setMsg(`That spot is already inside part ${inside + 1}. Fill an area outside the parts, or use Extend to add to a part.`, "error");
    const tol = 1 / cam.view.k;
    const rings = [...partRings(parts()), ...shownNbRings()];
    const coastR = prefs.coast && prefs.coastOn ? coastRings(tol) : [];
    const barriers: Barrier[] = [
      ...rings.map((r) => ({ pts: r.pts, closed: true })),
      ...coastR.map((r) => ({ pts: r.pts, closed: !r.open })),
    ];
    const res = fillArea(w0, barriers, ky, tol);
    if (!res.ok) {
      const why =
        res.reason === "line"
          ? "Click a little to one side: that spot is on a line."
          : res.reason === "none"
            ? `There's nothing to fill against here${prefs.coast ? " (turn the coast on with O)" : ""}: draw the area's outline instead.`
            : "That area isn't closed in: its edge has a gap or is open sea. Click inside land or a province between borders, or draw the outline.";
      return setMsg(why, "error");
    }
    // Stretches along a border take that border's own vertices, so neighbours share it exactly.
    const all = [...rings, ...coastR];
    const sc = { k: 1 / res.cell, ky };
    const isCoast = (i: number) => all[i].src.kind === "coast";
    const at = (q: Position): Snap | null => findSnap(all, q, sc, 2.5, isCoast) ?? findSnap(all, q, sc, 2.5, (i) => !isCoast(i));
    // The whole outline along one closed line (an island): that line's own vertices.
    const first = at(res.ring[0]);
    const isClosed = !!first && !all[first.ring].open;
    const one = !!first && isClosed && res.ring.every((q) => at(q)?.ring === first.ring);
    let out = one ? all[first!.ring].pts.map((q) => [q[0], q[1]] as Position) : followBorders(res.ring, at, all, ky, res.cell, true).pts;
    if (out.length < 3) out = simplifyRing(res.ring.map(([x, y]) => [x, y * ky]), res.cell).map(([x, y]) => [x, y / ky] as Position);
    finishRing(out);
  }

  /** Finishes a split line or a province border from the polygon or freehand tool. */
  function finishLine(line: Position[]): boolean {
    if (line.length < 2) {
      setMsg(`A ${tsel.target === "border" ? "province border" : "split line"} needs at least 2 points.`, "error");
      return false;
    }
    if (tsel.target === "border") return addBorder(line);
    return applyCut(splitParts(hist.state, line, undefined, ky), "Split");
  }
  /** Adds a province border (one undo step). */
  function addBorder(line: Position[]): boolean {
    const lines = hist.state.lines ?? [];
    const used = lines.reduce((n, l) => n + l.length, 0);
    if (used + line.length > PROVINCE_BORDER_MAX) {
      setMsg(`Province borders can have at most ${PROVINCE_BORDER_MAX.toLocaleString()} points in all.`, "error");
      return false;
    }
    const copy = lines.map((l) => l.map(([x, y]) => [x, y] as Position));
    const nl = line.map(([x, y]) => [x, y] as Position);
    // Starting (or ending) on the end of an existing border continues that border.
    const same = (a: Position, b: Position) => posKey(a) === posKey(b);
    const at = copy.findIndex((l) => same(l[l.length - 1], nl[0]) || same(l[0], nl[0]) || same(l[l.length - 1], nl[nl.length - 1]) || same(l[0], nl[nl.length - 1]));
    let sel = copy.length;
    if (at >= 0) {
      let base = copy[at];
      let add = nl;
      if (same(base[0], add[0]) || same(base[0], add[add.length - 1])) base = [...base].reverse(); // join at base's start: flip so the join is at its end
      if (!same(base[base.length - 1], add[0])) add = [...add].reverse();
      if (same(base[base.length - 1], add[0])) {
        const unwrapped = unwrapRing([...base, ...add.slice(1)]);
        copy[at] = unwrapped;
        sel = at;
      } else copy.push(nl);
    } else copy.push(nl);
    hist.apply(sel < lines.length ? "Extend province border" : "Add province border", { ...hist.state, lines: copy });
    tsel.selLine = sel;
    setMsg(sel < lines.length ? "Province border extended." : "Province border added. Click it to select it, drag its points, drag a midpoint to add one, Alt+click a point to remove it. Delete removes the border.", "ok");
    endDraw();
    return true;
  }
  /** Snap targets for dragging a point of line l: everything but that line itself. */
  function lineDragSnap(l: number): { rings: SnapRing[]; skip: (ring: number) => boolean } {
    const rings = [...partRings(parts()), ...lineRings(), ...shownNbRings()];
    const mine = parts().reduce((n, rs) => n + rs.length, 0) + l;
    return { rings, skip: (i) => i === mine };
  }
  /** Removes point k of province border l (a border keeps at least 2 points: with 2 it deletes the border). */
  function deleteLinePoint(l: number, k: number): void {
    const lines = hist.state.lines ?? [];
    const line = lines[l];
    if (!line) return;
    if (line.length <= 2) return deleteBorder(l);
    hist.apply("Delete border point", { ...hist.state, lines: lines.map((q, i) => (i === l ? q.filter((_, j) => j !== k) : q.map(([x, y]) => [x, y] as Position))) });
    changed();
  }
  /** Deletes province border l (one undo step). */
  function deleteBorder(l: number): void {
    const lines = hist.state.lines ?? [];
    if (l < 0 || l >= lines.length) return;
    hist.apply("Delete province border", { ...hist.state, lines: lines.filter((_, i) => i !== l) });
    tsel.selLine = -1;
    setMsg("Province border deleted (undo brings it back).");
    changed();
  }

  /** "Extend": draw land onto the selected part (or, with none selected, the part the shape starts in). */
  function startExtend(): void {
    if (!parts().length) return setMsg("Draw a part first, then extend it.", "error");
    const into = tsel.selPart >= 0 ? tsel.selPart : parts().length === 1 ? 0 : -1;
    startDraw("extend", () => (gest.extendTarget = into));
  }
  function finishExtend(ring: Position[]): boolean {
    let p = gest.extendTarget;
    if (p < 0) p = partAt(parts(), ring[0], hist.state.contested);
    if (p < 0) {
      setMsg("Start the shape inside the part you want to extend, or select the part first.", "error");
      return false;
    }
    const res = tryMerge(() => extendPart(hist.state, p, ring, EXTEND_GAP_PX / cam.view.k, ky));
    if (typeof res === "string") {
      setMsg(res, "error");
      return false;
    }
    if (countVertices(res.state.parts) > vertexCap) {
      setMsg(`That would go over the ${MAX_VERTICES.toLocaleString()}-vertex limit.`, "error");
      return false;
    }
    const prob = res.problem ?? ringProblem([res.state.parts[res.into]])?.message.toLowerCase();
    if (prob) {
      setMsg(`Can't extend there: ${prob}`, "error");
      return false;
    }
    hist.apply(`Extend part ${p + 1}`, res.state);
    tsel.selection.clear();
    setMsg(`Extended ${partLabel(p)}. Drag vertices to refine it; Ctrl+Z undoes it.`, "ok");
    endDraw();
    selectPart(res.into);
    return true;
  }

  return { closeOpenLine, closedAt, deleteBorder, deleteLinePoint, endDraw, fillAt, finishLine, finishRing, lineDragSnap, lineTarget, setTool, startDraw, startExtend };
}
