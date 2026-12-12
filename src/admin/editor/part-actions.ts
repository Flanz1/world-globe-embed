/**
 * The editor's actions on one part (or every picked part): its colour, its layer, contested, owner, lock and label,
 * and centring the view on it. Each is one undo step and says what it did on the status line.
 */
import { OWN_COLOUR, DEFAULT_COLOUR_NAME, flatFit } from "../../shared/region.ts";
import { layerTarget, reorderPart, isOccupied, setOccupied, setLocked, setLabelHidden, toGeometry } from "./model.ts";
import { ownEntry } from "./live.ts";
import { geometryBounds } from "../../shared/geo.ts";
import type { RegionFeature } from "../../shared/region.ts";
import type { Tool, ToolState } from "./tool-state.ts";
import type { History, Parts } from "./model.ts";
import type { ViewState } from "./view-state.ts";
import type { ClashState } from "./render-clashes.ts";

export interface PartActionsHost {
  aspect: number;
  live: { id: string; sha: string; feature: RegionFeature }[] | null;
  hist: History;
  cam: ViewState;
  size: () => { w: number; h: number; vw: number };
  tsel: ToolState;
  parts: () => Parts;
  selectPart: (p: number, hint?: string) => void;
  pickedNow: () => number[];
  setMsg: (text: string, kind?: "muted" | "error" | "ok") => void;
  clashState: () => ClashState;
  partName: (p: number) => string;
  draw: () => void;
  sendPreview: (centre?: boolean, focus?: number) => void;
  changed: (only?: "panel") => void;
  setTool: (t: Tool) => void;
}

export function createPartActions(host: PartActionsHost) {
  const { aspect, live, hist, cam, size, tsel, parts, selectPart, pickedNow, setMsg, clashState, partName, draw, sendPreview, changed, setTool } = host;
  const entryName = (k: number) => (k === OWN_COLOUR ? hist.state.props.colorLabel.trim() || DEFAULT_COLOUR_NAME : hist.state.props.legend[k]?.label.trim() || `Colour ${k + 1}`);
  function setPartStyle(p: number, k: number): void {
    // With several parts picked (Shift/Ctrl+click), the change applies to all of them.
    const ps = pickedNow().includes(p) ? pickedNow() : [p];
    const styles = [...hist.state.styles];
    for (const q of ps) styles[q] = k;
    hist.apply("Part colour", { ...hist.state, styles });
    setMsg(`${ps.length > 1 ? `${ps.length} parts` : `Part ${p + 1}`} moved to ${entryName(k)}.`, "ok");
    changed();
  }
  /** Bring forward (dir 1) or send backward (dir -1): part p moves past the nearest part it overlaps that way. */
  function moveLayer(p: number, dir: 1 | -1): void {
    const n = parts().length;
    const to = layerTarget(n, clashState().clashes.internal, p, dir);
    if (to < 0) return setMsg(dir > 0 ? `Part ${p + 1} is already the top layer.` : `Part ${p + 1} is already the bottom layer.`);
    // The part it now sits directly above (forward) or below (backward), at its new number.
    const other = dir > 0 ? to - 1 : to + 1;
    const wasOver = clashState().clashes.internal.some(([i, j]) => (i === p && j === to) || (j === p && i === to));
    hist.apply(dir > 0 ? "Bring forward" : "Send backward", reorderPart(hist.state, p, to));
    tsel.selection.clear();
    tsel.picked = [];
    tsel.hoverPart = -1;
    tsel.selPart = to;
    const where = wasOver ? `, ${dir > 0 ? "on top of" : "under"} ${partName(other)}` : "";
    setMsg(`Part ${p + 1} is now part ${to + 1}${where}.`, "ok");
    changed();
  }
  function togglePartOccupied(p: number): void {
    if (p < 0 || p >= parts().length) return;
    const on = !isOccupied(hist.state, p);
    hist.apply(on ? "Make contested area" : "Make normal part", setOccupied(hist.state, p, on));
    setMsg(on ? `Part ${p + 1} is now a contested (occupied) area: the borders under it stay as they were.` : `Part ${p + 1} is a normal part again: overlaps with other colours are striped in every colour.`, "ok");
    changed();
  }
  /** Editing together: moves part p (or every picked part, when it's one of them) to region `to`. Its colour stays. */
  function setPartOwner(p: number, to: string): void {
    if (!hist.state.owners || !live?.some((x) => x.id === to)) return;
    const ps = pickedNow().includes(p) ? pickedNow() : [p];
    const owners = [...hist.state.owners];
    const styles = [...hist.state.styles];
    for (const q of ps) {
      // A part in its old region's own colour takes its new region's own colour.
      const from = owners[q];
      const k = styles[q];
      if (from !== to && (k === OWN_COLOUR ? live[0].id === from : hist.state.props.legend[k]?.src === from && hist.state.props.legend[k]?.own)) {
        const own = ownEntry(hist.state, to);
        styles[q] = own >= 0 ? own : OWN_COLOUR;
      }
      owners[q] = to;
    }
    hist.apply("Move part to map", { ...hist.state, owners, styles });
    setMsg(`${ps.length > 1 ? `${ps.length} parts` : `Part ${p + 1}`} now belong${ps.length > 1 ? "" : "s"} to ${to}.`, "ok");
    changed();
  }
  function togglePartLock(p: number): void {
    if (p < 0 || p >= parts().length) return;
    const on = hist.state.locked[p] === false;
    hist.apply(on ? "Lock part" : "Unlock part", setLocked(hist.state, p, on));
    setMsg(on ? `Part ${p + 1} is locked: it won't move, but its vertices and midpoints still edit.` : `Part ${p + 1} is unlocked.`, "ok");
    changed();
  }
  /** Switches part p's label off or on in the embed (the text stays). */
  function togglePartLabel(p: number): void {
    if (p < 0 || p >= parts().length) return;
    const hide = hist.state.labelHidden[p] !== true;
    hist.apply(hide ? "Hide part label" : "Show part label", setLabelHidden(hist.state, p, hide));
    setMsg(hide ? `Part ${p + 1}'s label is hidden in the embed.` : `Part ${p + 1}'s label is shown in the embed.`, "ok");
    changed();
  }
  /** Pans the flat map to part p and turns the globe preview to it. */
  function centrePart(p: number): void {
    const rings = parts()[p];
    if (!rings) return;
    const { vw, h: hh } = size();
    const v = flatFit(geometryBounds(toGeometry([rings])), aspect, vw, hh);
    cam.view = { cx: v.cx, cy: v.cy, k: v.k };
    cam.touched = true;
    setTool("select");
    selectPart(p);
    // The preview's part indices are after storing, which drops degenerate parts; they match here.
    sendPreview(true, p);
    draw();
  }
  return { moveLayer, setPartStyle, setPartOwner, centrePart, togglePartOccupied, togglePartLock, togglePartLabel, entryName };
}
