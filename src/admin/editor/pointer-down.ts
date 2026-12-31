/** Pressing the pointer on the editor's map (pointer.ts): starts a pinch or pan, adds a point to the outline being drawn, a freehand stroke, a fill, or (Select) a border point, vertex, midpoint, part or box drag. */
import { MAX_VERTICES, type Position } from "../../shared/geo.ts";
import { countVertices, insertVertex, partsAt, vkey } from "./model.ts";
import { insertOnEdges, lineCarry, sharedEdges } from "./snap.ts";
import type { EditorCtx } from "./ctx.ts";

export function attachPointerDown(c: EditorCtx): void {
  const { canvas, local, pointers, gest, hist, tsel, cam, wx, wy } = c;
  const { parts, sx, sy, changed, nearest, dragSnap, lineBase, vertexCap, setMsg, selectPart, togglePick, pickedNow, moveSet } = c;
  canvas.addEventListener("pointerdown", (e) => {
    canvas.focus();
    c.hideMenu();
    if (e.button === 2) return;
    const { x, y } = local(e);
    pointers.set(e.pointerId, { x, y });
    canvas.setPointerCapture(e.pointerId);
    if (pointers.size === 2) {
      // Pinch: abandon whatever the first finger started (Geometry or Compose drag).
      if (gest.drag && gest.drag.kind !== "pan" && hist.dragging) hist.cancel();
      gest.drag = null;
      if (c.compose?.drag) {
        if (c.compose.drag.kind === "pin-icon" || c.compose.drag.kind === "pin-caption") c.pinsLayer.setDraft(null);
        if (hist.dragging) hist.cancel();
        c.compose.drag = null;
      }
      tsel.problem = null;
      gest.snapHint = null;
      const [a, b] = [...pointers.values()];
      gest.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
      c.draw();
      return;
    }
    if (e.button === 1 || gest.spaceHeld) {
      e.preventDefault();
      gest.drag = { kind: "pan", x0: x, y0: y, v0: { ...cam.view } };
      canvas.style.cursor = "grabbing";
      return;
    }
    if (c.composeTools?.onDown(e)) return;
    if (e.button === 2) return;
    const w0: Position = [wx(x), wy(y)];
    if (c.simp.preview) return;
    if (c.combineTool.state) return void c.combineTool.togglePart(partsAt(parts(), w0, hist.state.contested), c.hitBadge(x, y));
    const free = e.ctrlKey || e.metaKey;
    if (tsel.tool === "polygon") {
      const sn = free ? null : c.snapAt(w0);
      const at = sn ? sn.pos : w0;
      if (!gest.drawing) {
        gest.drawing = [at];
        gest.drawSnaps = [sn];
        gest.strokeAt = [];
      } else if (c.closesAt(x, y)) {
        // Closing on the first point: follow the border back to it when both ends are on one.
        const tr = free ? [] : c.traceTo(gest.drawSnaps[0]);
        gest.traceFlip = false;
        return void c.finishRing(c.closedAt([...gest.drawing, ...tr.map((t) => t.pos)], w0[0]));
      } else {
        const last = gest.drawing[gest.drawing.length - 1];
        if (Math.hypot(sx(last[0]) - sx(at[0]), sy(last[1]) - sy(at[1])) > 2) {
          for (const t of c.traceTo(sn)) {
            gest.drawing.push(t.pos);
            gest.drawSnaps.push(t);
          }
          gest.drawing.push(at);
          gest.drawSnaps.push(sn);
        }
      }
      gest.traceFlip = false;
      return c.draw();
    }
    if (tsel.tool === "freehand") {
      // An open line (Keep open): tapping its first point closes it.
      if (gest.drawing && !c.lineTarget() && c.closesAt(x, y)) return void c.closeOpenLine(w0[0]);
      gest.drag = { kind: "free", pts: [w0] };
      return c.draw();
    }
    if (tsel.tool === "fill") return void c.fillAt(w0);
    // Select tool.
    gest.edgePick = null;
    if (tsel.selLine >= 0 && !c.simp.preview) {
      const lh = c.hitLinePoint(x, y);
      if (lh) {
        const lines = hist.state.lines ?? [];
        if (lh.mid) {
          // A midpoint of the selected border: insert a point there and drag it.
          const next = lines.map((l) => l.map(([qx, qy]) => [qx, qy] as Position));
          next[tsel.selLine].splice(lh.k + 1, 0, [lh.pos[0], lh.pos[1]]);
          hist.begin();
          hist.preview({ ...hist.state, lines: next });
          gest.drag = { kind: "lvertex", l: tsel.selLine, k: lh.k + 1, base: next, x0: x, y0: y, moved: true, ...c.lineDragSnap(tsel.selLine) };
          return changed();
        }
        if (e.altKey) return c.deleteLinePoint(tsel.selLine, lh.k);
        hist.begin();
        gest.drag = { kind: "lvertex", l: tsel.selLine, k: lh.k, base: lines, x0: x, y0: y, moved: false, ...c.lineDragSnap(tsel.selLine) };
        return c.draw();
      }
    }
    const v = c.hitVertex(x, y);
    if (v) {
      if (e.altKey) return c.deleteRefs([v]);
      const k = vkey(v);
      const was = tsel.selection.has(k);
      if (!was) {
        if (!e.shiftKey) tsel.selection.clear();
        tsel.selection.set(k, v);
      }
      const chosen = [...tsel.selection.values()];
      // Attached vertices (other parts' vertices on the same spot) come along, unless Ctrl pulls this one free.
      const refs = free ? chosen : c.glued(chosen);
      const vp = parts()[v.p][v.r][v.i];
      hist.begin();
      gest.drag = {
        kind: "vertex",
        base: parts(),
        refs,
        grab: v,
        x0: x,
        y0: y,
        w0: [nearest(vp[0], w0[0]), vp[1]],
        moved: false,
        label: chosen.length > 1 ? `Move ${chosen.length} vertices` : "Move vertex",
        toggle: was && e.shiftKey,
        ...dragSnap(parts(), refs),
        ...lineBase(parts()),
      };
      return c.draw();
    }
    const m = c.hitMidpoint(x, y);
    if (m) {
      // On a shared border the vertex goes into both sides, attached.
      const edges = [{ p: m.p, r: m.r, i: m.i }, ...(free ? [] : sharedEdges(parts(), m.p, m.r, m.i, c.glue().index))];
      if (countVertices(parts()) + edges.length > vertexCap) return setMsg(`That would pass the ${MAX_VERTICES.toLocaleString()}-vertex limit.`, "error");
      hist.begin();
      const ins = edges.length > 1 ? insertOnEdges(parts(), edges, m.pos) : (({ parts: ps, v: nv }) => ({ parts: ps, refs: [nv] }))(insertVertex(parts(), m.p, m.r, m.i, m.pos));
      const grab = ins.refs.find((q) => q.p === m.p && q.r === m.r) ?? ins.refs[0];
      hist.preview({ ...hist.state, parts: ins.parts });
      // A drag keeps who is attached to whom from before it, but here the vertices were just renumbered.
      c.prefs.glueCache.parts = null;
      tsel.selection = new Map([[vkey(grab), grab]]);
      gest.drag = {
        kind: "vertex",
        base: ins.parts,
        refs: ins.refs,
        grab,
        x0: x,
        y0: y,
        w0: [nearest(m.pos[0], w0[0]), m.pos[1]],
        moved: true,
        label: "Add vertex",
        toggle: false,
        ...dragSnap(ins.parts, ins.refs),
        ...lineBase(ins.parts),
      };
      changed();
      return;
    }
    // On a province border (and not on an outline): a click selects it, a drag draws a selection box.
    if (!e.altKey && !c.hitEdge(x, y) && c.hitBorder(x, y) >= 0) {
      gest.drag = { kind: "box", x0: x, y0: y, x1: x, y1: y, add: e.shiftKey };
      return;
    }
    // On a line: a click selects its ring, a drag falls through to the usual part move / box select.
    if (!e.altKey) gest.edgePick = c.hitEdge(x, y);
    const here = partsAt(parts(), w0, hist.state.contested);
    const badge = c.hitBadge(x, y);
    if (e.altKey && here.length) {
      // Alt+click: the next part under the pointer (topmost first, wrapping round).
      const same = tsel.cycle && Math.hypot(tsel.cycle.x - x, tsel.cycle.y - y) < 4 && tsel.cycle.list.join() === here.join();
      const i = same ? (tsel.cycle!.i + 1) % here.length : (here.indexOf(tsel.selPart) + 1) % here.length;
      tsel.cycle = { x, y, list: here, i };
      selectPart(here[i], `Part ${here[i] + 1} (${i + 1} of ${here.length} here, Alt+click for the next)`);
      return;
    }
    // A click keeps the selected part when it's under the pointer (picked with Alt+click), else takes the topmost.
    const p = badge >= 0 ? badge : here.includes(tsel.selPart) ? tsel.selPart : (here[0] ?? -1);
    if (p >= 0) {
      tsel.cycle = null;
      if (e.shiftKey && !e.ctrlKey && !e.metaKey) return togglePick(p);
      const i = here.indexOf(p);
      if (tsel.picked.length && !pickedNow().includes(p)) tsel.picked = [];
      selectPart(p, here.length > 1 && i >= 0 ? `Part ${p + 1} (${i + 1} of ${here.length} here, Alt+click for the next)` : "");
      const whole = e.ctrlKey || e.metaKey;
      const plan = moveSet(whole ? null : p);
      // Locked: the drag draws a selection box instead (to pick the part's vertices), and says why.
      if ("refused" in plan) {
        gest.drag = { kind: "box", x0: x, y0: y, x1: x, y1: y, add: e.shiftKey, refused: plan.refused };
        return;
      }
      const moving = plan.parts;
      hist.begin();
      const baseLines = hist.state.lines ?? [];
      gest.drag = { kind: "shape", base: parts(), part: moving, w0, moved: false, baseLines, carry: lineCarry(parts(), baseLines, hist.state.contested) };
      canvas.style.cursor = "move";
      return;
    }
    gest.drag = { kind: "box", x0: x, y0: y, x1: x, y1: y, add: e.shiftKey };
  });

}
