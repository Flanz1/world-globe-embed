/**
 * The editor's edits on the vertices and parts: deleting vertices (with the ones attached to them) or a whole part
 * (after a warning), snapping to the neighbour at the health spot, nudging with the arrow keys, and undo/redo.
 * Each is one undo step and says what it did on the status line.
 */
import { OWN_COLOUR, type RegionFeature } from "../../shared/region.ts";
import { polygonsOf, type Position } from "../../shared/geo.ts";
import { confirmBox } from "../region-dialogs.ts";
import { countVertices, deleteParts, deleteVertices, remapContested, ringProblem, translate, vkey, type History, type Parts, type VRef } from "./model.ts";
import { carryLines, lineCarry, type LineCarry } from "./snap.ts";
import { snapToNeighbours, type SpotFocus } from "./spot.ts";
import type { ViewState } from "./view-state.ts";
import type { ToolState } from "./tool-state.ts";
import type { GestureState } from "./gesture-state.ts";

export interface EditsHost {
  ky: number;
  neighbours: RegionFeature[];
  spot: SpotFocus | null;
  vertexCap: number;
  hist: History;
  cam: ViewState;
  tsel: ToolState;
  gest: GestureState;
  parts: () => Parts;
  setParts: (label: string, next: Parts, merge?: string, styles?: number[], labels?: string[], contested?: number[], locked?: boolean[], labelHidden?: boolean[], owners?: string[] | undefined) => void;
  moveSet: (p: number | null) => { parts: number[] | null } | { refused: string };
  setMsg: (text: string, kind?: "muted" | "error" | "ok") => void;
  changed: (only?: "panel") => void;
  glued: (refs: VRef[]) => VRef[];
  lineBase: (base: Parts) => { baseLines: Position[][]; carry: LineCarry };
}

export function createEdits(host: EditsHost) {
  const { ky, neighbours, spot, vertexCap, hist, cam, tsel, gest, parts, setParts, moveSet, setMsg, changed, glued, lineBase } = host;
  function deleteRefs(refs: VRef[], label = refs.length > 1 ? `Delete ${refs.length} vertices` : "Delete vertex"): void {
    if (!refs.length) return;
    // A vertex attached to other parts' vertices goes with them, so the shared border stays shared.
    refs = glued(refs);
    const res = deleteVertices(parts(), refs);
    const prob = ringProblem(res.parts);
    if (prob) return setMsg(`Can't delete that: ${prob.message.toLowerCase()}`, "error");
    const zones = remapContested(hist.state.contested, res.kept);
    setParts(
      label,
      res.parts,
      undefined,
      res.kept.map((p) => hist.state.styles[p] ?? OWN_COLOUR),
      res.kept.map((p) => hist.state.labels[p] ?? ""),
      zones.contested,
      res.kept.map((p) => hist.state.locked[p] ?? true),
      res.kept.map((p) => hist.state.labelHidden[p] === true),
      hist.state.owners && res.kept.map((p) => hist.state.owners![p]),
    );
    tsel.selection.clear();
    if (res.removedParts) tsel.selPart = tsel.selPart >= 0 ? res.kept.indexOf(tsel.selPart) : -1;
    const orphans = zones.orphaned ? ` ${zones.orphaned === 1 ? "Its contested zone is" : `Its ${zones.orphaned} contested zones are`} now normal part${zones.orphaned === 1 ? "" : "s"}.` : "";
    setMsg(
      res.removedParts
        ? `A ring needs at least 3 vertices, so the whole part was deleted (undo brings it back).${orphans}`
        : res.removedHoles
          ? "Hole deleted (undo brings it back)."
          : "",
      res.removedParts ? "error" : res.removedHoles ? "ok" : "muted",
    );
    changed();
  }
  /** Deletes a whole part after a warning, every time. Undo brings it back. */
  async function askDeletePart(p: number): Promise<void> {
    const s = hist.state;
    if (p < 0 || p >= s.parts.length) return;
    const name = `Part ${p + 1}${s.labels[p]?.trim() ? ` (${s.labels[p].trim()})` : ""}`;
    const rings = s.parts[p];
    const verts = rings.reduce((n, r) => n + r.length, 0);
    const text = [
      `This deletes ${name} with all ${verts} of its vertices${rings.length > 1 ? ` and ${rings.length - 1} hole(s)` : ""}.`,
      s.parts.length === 1 ? "It's the only part, so the map will have no outline left." : "",
      "You can undo this with Ctrl+Z until you close the editor.",
    ]
      .filter(Boolean)
      .join(" ");
    if (!(await confirmBox(`Delete ${name}?`, text, "Delete part", "Keep it", true))) return;
    // The state may have moved on while the warning was open; only go ahead if it's the same part.
    if (hist.state !== s) return setMsg("The map changed while the warning was open, so nothing was deleted.", "error");
    const res = deleteParts(s.parts, [p]);
    const remapped = remapContested(s.contested, res.kept);
    // Province borders that lay in the deleted part go with it.
    const owners = lineCarry(s.parts, s.lines ?? [], s.contested).owners;
    const keptLines = (s.lines ?? []).filter((_, l) => owners[l] !== p);
    setParts(
      `Delete part ${p + 1}`,
      res.parts,
      `del-lines:${p}`,
      res.kept.map((k) => s.styles[k] ?? OWN_COLOUR),
      res.kept.map((k) => s.labels[k] ?? ""),
      remapped.contested,
      res.kept.map((k) => s.locked[k] ?? true),
      res.kept.map((k) => s.labelHidden[k] === true),
      s.owners && res.kept.map((k) => s.owners![k]),
    );
    if (keptLines.length !== (s.lines ?? []).length) hist.apply(`Delete part ${p + 1}`, { ...hist.state, lines: keptLines }, `del-lines:${p}`);
    tsel.selection.clear();
    tsel.selPart = -1;
    setMsg(`${name} deleted (undo brings it back).`);
    changed();
  }
  /** Snap to neighbour (spot.ts): the vertices near the spot onto the border of the other regions it involves, one undo step. */
  function snapToSpot(): void {
    if (!spot) return;
    const others = neighbours.filter((n) => spot.regions.includes(n.id as string));
    const res = snapToNeighbours(parts(), others.flatMap((n) => polygonsOf(n.geometry)), spot);
    if (!res) return setMsg("Nothing near the spot is close enough to the neighbouring border to snap. Draw the outline over the border by hand.", "error");
    if (countVertices(res.parts) > vertexCap) return setMsg(`Snapping would go over the ${vertexCap.toLocaleString()}-vertex limit.`, "error");
    const prob = ringProblem(res.parts);
    if (prob && !ringProblem(parts())) return setMsg(`Can't snap: ${prob.message.toLowerCase()} Draw the outline over the border by hand.`, "error");
    setParts("Snap to neighbour", res.parts);
    const names = others.map((n) => `"${n.properties.name?.trim() || n.id}"`).join(" and ");
    setMsg(`Snapped ${res.moved} vertices onto the border of ${names}${res.added ? `, with ${res.added} added along it` : ""}. Undo (Ctrl+Z) puts them back. Save, then Check again on the Health tab.`, "ok");
    changed();
  }
  function nudge(dxPx: number, dyPx: number): void {
    const dLon = dxPx / cam.view.k;
    const dLat = -dyPx / (cam.view.k * ky);
    if (tsel.selection.size) {
      const refs = glued([...tsel.selection.values()]);
      const keys = new Set(refs.map(vkey));
      const next = parts().map((rings, p) => rings.map((ring, r) => ring.map((pt, i) => (keys.has(vkey({ p, r, i })) ? ([pt[0] + dLon, Math.max(-90, Math.min(90, pt[1] + dLat))] as Position) : pt))));
      const prob = ringProblem(next, refs);
      if (prob) return setMsg(prob.message, "error");
      // Same parts, same count: the province borders pinned to the nudged vertices go with them.
      const lb = lineBase(parts());
      hist.apply("Nudge", { ...hist.state, parts: next, lines: carryLines(lb.baseLines, lb.carry, parts(), next, []) }, "nudge");
    } else if (parts().length) {
      const one = tsel.selPart >= 0 && !!parts()[tsel.selPart];
      const plan = moveSet(one ? tsel.selPart : null);
      if ("refused" in plan) return setMsg(plan.refused, "error");
      const moved = translate(parts(), plan.parts, dLon, dLat);
      const lb = lineBase(parts());
      hist.apply(one ? "Nudge part" : "Nudge shape", { ...hist.state, parts: moved, lines: carryLines(lb.baseLines, lb.carry, parts(), moved, plan.parts) }, one ? "nudge-part" : "nudge");
    }
    changed();
  }
  /** Ctrl+Z / Ctrl+Y mid-drag (a vertex, border point or part still held): ignored, the drag ends first. */
  function undo(): void {
    if (hist.dragging) return;
    if (gest.drawing) {
      gest.drawing = null;
      return changed();
    }
    if (hist.undo()) setMsg("Undone.");
    tsel.selection.clear();
    changed();
  }
  function redo(): void {
    if (hist.dragging) return;
    if (hist.redo()) setMsg("Redone.");
    tsel.selection.clear();
    changed();
  }
  return { snapToSpot, undo, redo, askDeletePart, deleteRefs, nudge };
}
