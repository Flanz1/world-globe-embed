/** The Combine parts mode: its panel (Fill gaps up to), the picked parts and the merged preview drawn on the map, and Combine (one undo step). The parts to combine are worked out with merge.ts. */
import { h } from "../dom.ts";
import { MAX_VERTICES } from "../../shared/geo.ts";
import { traceRing, traceRingOutline } from "../../shared/raster.ts";
import { combineKind, combineParts, type MergeResult } from "./merge.ts";
import { countVertices, ringProblem, type History, type Parts, type VRef } from "./model.ts";

type Combine = { set: number[]; res: MergeResult | string; version: number };

export interface CombineToolOptions {
  canvas: HTMLCanvasElement;
  hist: History;
  ky: number;
  vertexCap: number;
  btn: (text: string, title: string, onclick: () => void, data?: string) => HTMLButtonElement;
  dlg: () => HTMLElement;
  view: () => { k: number };
  parts: () => Parts;
  drawing: () => unknown;
  tool: () => string;
  setTool: (t: "select") => void;
  selPart: () => number;
  setSelPart: (p: number) => void;
  pickedNow: () => number[];
  setPicked: (p: number[]) => void;
  selection: () => Map<string, VRef>;
  sx: (lon: number) => number;
  sy: (lat: number) => number;
  partLabel: (p: number) => string;
  tryMerge: (f: () => MergeResult | string) => MergeResult | string;
  toggleSimplify: (show?: boolean) => void;
  selectPart: (p: number) => void;
  setMsg: (text: string, kind?: "muted" | "error" | "ok") => void;
  draw: () => void;
  changed: () => void;
}

export interface CombineTool {
  /** The panel, at the map's top left. */
  panel: HTMLElement;
  /** The picked parts and the result (or why not) while Combine is open, else null. */
  readonly state: Combine | null;
  open: () => void;
  close: (quiet?: boolean) => void;
  apply: () => void;
  togglePart: (here: number[], badge: number) => void;
  draw: (g: CanvasRenderingContext2D, offs: number[]) => void;
  /** After a zoom: works the preview out again at the new scale, once it rests. */
  soon: () => void;
  stop: () => void;
}

export function createCombineTool(o: CombineToolOptions): CombineTool {
  const { canvas, hist, ky, vertexCap, btn, parts, setTool, pickedNow, sx, sy, partLabel, tryMerge, toggleSimplify, selectPart, setMsg, draw, changed } = o;
  const combRange = h("input", { type: "range", min: "0", max: "40", value: "10", ariaLabel: "Fill gaps up to (pixels)", name: "combine-gap" });
  const combGapOut = h("output", {});
  const combInfo = h("p", { className: "small ed-comb-info", ariaLive: "polite" });
  const combApply = btn("Combine", "Combine the picked parts into one (one undo step; Enter)", () => applyCombine(), "combine-apply");
  const combPanel = h(
    "div",
    { className: "ed-combine", hidden: true },
    h("strong", { textContent: "Combine parts" }),
    h("p", { className: "muted small", textContent: "Click parts on the map to add or remove them. Small gaps between them are filled." }),
    h("label", {}, "Fill gaps up to", combRange, combGapOut),
    combInfo,
    h("div", { className: "row" }, combApply, btn("Cancel", "", () => closeCombine())),
  );
  /** The Combine panel: the parts picked (the first keeps its place) and the result or why not. */
  let combine: { set: number[]; res: MergeResult | string; version: number } | null = null;
  let combineTimer = 0;
  /** The Combine gap in map units (degrees of longitude, latitude scaled by ky), from screen pixels at this zoom. */
  const combineGap = () => Number(combRange.value) / o.view().k;
  /** Bounding boxes of part outer rings, in unwrapped longitudes. */
  const partBox = (p: number) => {
    const r = parts()[p]?.[0] ?? [];
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const [x, y] of r) {
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
    return { x0, y0, x1, y1 };
  };
  /** Parts whose boxes come within the gap of part p's (any copy of the map), and that can be combined with it. */
  function combineNeighbours(p: number): number[] {
    const a = partBox(p);
    const gx = combineGap();
    const gy = gx / ky;
    const out: number[] = [];
    parts().forEach((_, q) => {
      if (q === p || typeof combineKind(hist.state.contested, [p, q]) === "string") return;
      const b = partBox(q);
      const k = Math.round(((a.x0 + a.x1) / 2 - (b.x0 + b.x1) / 2) / 360) * 360;
      if (b.x0 + k > a.x1 + gx || b.x1 + k < a.x0 - gx || b.y0 > a.y1 + gy || b.y1 < a.y0 - gy) return;
      const res = tryMerge(() => combineParts(hist.state, [p, q], combineGap(), ky));
      if (typeof res !== "string") out.push(q);
    });
    return out;
  }
  /** "Combine…": opens the panel with the selected part and the parts touching it picked. */
  function openCombineParts(): void {
    if (parts().length < 2) return setMsg("Combine needs at least two parts.", "error");
    if (o.drawing()) return;
    const pk = pickedNow();
    let p = o.selPart();
    if (pk.length < 2 && p < 0 && parts().length === 2) p = 0;
    if (pk.length < 2 && p < 0) return setMsg("Pick the parts to combine first: click one, then Shift+click the others. Then press C.", "error");
    if (o.tool() !== "select") setTool("select");
    toggleSimplify(false);
    // The picked parts are what gets combined; with only one selected, its touching neighbours are offered.
    combine = { set: pk.length >= 2 ? [...pk] : [p, ...combineNeighbours(p)], res: "", version: hist.version };
    o.setPicked([]);
    combPanel.hidden = false;
    updateCombine();
    combRange.focus();
  }
  function closeCombine(quiet = false): void {
    if (!combine) return;
    combine = null;
    // Hiding the panel would drop the focus out of the dialog (and its shortcuts) if the slider had it.
    if (combPanel.contains(document.activeElement)) canvas.focus();
    combPanel.hidden = true;
    if (!quiet) setMsg("Combine cancelled.");
    draw();
  }
  function updateCombine(): void {
    if (!combine) return;
    combGapOut.textContent = ` ${combRange.value} px`;
    const set = combine.set;
    combine.res = set.length < 2 ? "Click another part on the map to combine it with " + partLabel(set[0]) + "." : tryMerge(() => combineParts(hist.state, set, combineGap(), ky));
    const res = combine.res;
    const names = set.map((q) => q + 1).join(", ");
    if (typeof res === "string") {
      combInfo.textContent = set.length < 2 ? res : `Parts ${names}: ${res}`;
      combInfo.className = `small ed-comb-info ${set.length < 2 ? "muted" : "error"}`;
    } else {
      combInfo.textContent = `Parts ${names} → one part (${partLabel(set[0])} keeps its place, colour and label)${res.filled ? ", gaps filled" : ""}.`;
      combInfo.className = "small ed-comb-info ok";
    }
    combApply.disabled = typeof res === "string";
    draw();
  }
  combRange.addEventListener("input", updateCombine);
  /** The gap is in screen pixels: after a zoom (once it rests) the preview is worked out again at the new scale. */
  function combineSoon(): void {
    window.clearTimeout(combineTimer);
    if (combine) combineTimer = window.setTimeout(() => o.dlg().isConnected && updateCombine(), 150);
  }
  /** A click on the map while combining: adds or removes the part under the pointer. */
  function toggleCombinePart(here: number[], badge: number): void {
    if (!combine) return;
    const set = combine.set;
    const p = badge >= 0 ? badge : (here.find((q) => !set.includes(q)) ?? here.find((q) => set.includes(q) && q !== set[0]) ?? -1);
    if (p < 0) return;
    if (set.includes(p)) {
      if (p === set[0]) return setMsg(`${partLabel(p)} is the part the others combine into. Cancel to start from another part.`);
      combine.set = set.filter((q) => q !== p);
    } else {
      const why = combineKind(hist.state.contested, [...set, p]);
      if (typeof why === "string") return setMsg(why, "error");
      combine.set = [...set, p];
    }
    updateCombine();
  }
  function applyCombine(): void {
    if (!combine) return;
    // What the preview shows (worked out for these parts at this state: any other edit closes Combine).
    const res = combine.res;
    if (typeof res === "string") return setMsg(res, "error");
    if (countVertices(res.state.parts) > vertexCap) return setMsg(`That would go over the ${MAX_VERTICES.toLocaleString()}-vertex limit.`, "error");
    const prob = res.problem ?? ringProblem([res.state.parts[res.into]])?.message.toLowerCase();
    if (prob) return setMsg(`Can't combine: ${prob}`, "error");
    const n = combine.set.length;
    hist.apply(`Combine ${n} parts`, res.state);
    o.selection().clear();
    closeCombine(true);
    o.setSelPart(res.into);
    setMsg(`Combined ${n} parts into ${partLabel(res.into)}${res.filled ? ", filling the gaps between them" : ""}. Ctrl+Z undoes it.`, "ok");
    changed();
    selectPart(res.into);
  }
  /** The Combine preview: picked parts outlined, the result drawn dashed over them. */
  function drawCombine(g: CanvasRenderingContext2D, offs: number[]): void {
    if (!combine) return;
    g.save();
    g.lineWidth = 3;
    g.lineJoin = "round";
    g.strokeStyle = "#ffd400";
    g.beginPath();
    for (const p of combine.set) for (const ring of parts()[p] ?? []) traceRingOutline(g, ring, sx, sy, offs);
    g.stroke();
    if (typeof combine.res !== "string") {
      const rings = combine.res.state.parts[combine.res.into];
      g.beginPath();
      for (const ring of rings) traceRing(g, ring, sx, sy, offs);
      g.fillStyle = "rgba(255,255,255,.18)";
      g.fill("evenodd");
      g.setLineDash([6, 4]);
      g.lineWidth = 2;
      g.strokeStyle = "#ffffff";
      g.stroke();
    }
    g.restore();
  }

  return {
    panel: combPanel,
    get state() {
      return combine;
    },
    open: openCombineParts,
    close: closeCombine,
    apply: applyCombine,
    togglePart: toggleCombinePart,
    draw: drawCombine,
    soon: combineSoon,
    stop: () => window.clearTimeout(combineTimer),
  };
}
