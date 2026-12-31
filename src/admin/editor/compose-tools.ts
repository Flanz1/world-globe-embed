/**
 * Compose-mode canvas interactions for the unified editor:
 * - Select: drag part label pills, drag callout/label anchor dots independently, drag standalone annotations,
 *   drag frame handles, or click territories to select them.
 * - Paint: click any part to assign it the active legend swatch (solid or striped); right-click resets to default;
 *   clicking a visible neighbour region copies its borders into this map painted with that swatch.
 * - Label / Callout: click to drop a standalone label or leader-line callout and edit immediately in Context Inspector.
 * - Frame: drag a custom flat viewport crop box or adjust existing crop handles.
 */
import { MAX_VERTICES, round, wrapLonHalfOpen, type Position } from "../../shared/geo.ts";
import { PARTS_MAX } from "../../shared/combine.ts";
import { ANNOTATIONS_MAX, OWN_COLOUR, type MapAnnotation, type PartLabelOverride } from "../../shared/region.ts";
import { savePinFrom } from "../pins.ts";
import { canEdit } from "../session.ts";
import type { EditorCtx } from "./ctx.ts";
import type { FrameHandle } from "./compose-state.ts";
import { countVertices, partAt, partsFromGeometry } from "./model.ts";

const ANCHOR_HIT_R = 10;
const HANDLE_HIT_R = 10;

export interface ComposeTools {
  /** Handles pointerdown in Compose mode; returns true when consumed. */
  onDown: (e: PointerEvent) => boolean;
  /** Handles pointermove in Compose mode; returns true when consumed. */
  onMove: (e: PointerEvent) => boolean;
  /** Handles pointerup/cancel in Compose mode; returns true when consumed. */
  onUp: (cancelled?: boolean) => boolean;
  /** Handles contextmenu in Compose mode; returns true when consumed. */
  onContextMenu: (e: MouseEvent) => boolean;
  /** Handles Delete/Backspace/Escape in Compose mode; returns true when consumed. */
  onKey: (e: KeyboardEvent) => boolean;
}

const clampLat = (lat: number) => Math.max(-89.9, Math.min(89.9, lat));
const makeAnnId = (): string => `ann_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

export function createComposeTools(c: EditorCtx): ComposeTools {
  const { compose, hist, canvas, local, wx, wy, sx, sy, parts, changed, setMsg, selectPart, overlays, neighbours } = c;

  function hitFrameHandle(x: number, y: number): FrameHandle | null {
    if (!compose.showGuides || !hist.state.props.frame) return null;
    for (const h of compose.frameHandles) {
      if (Math.hypot(h.x - x, h.y - y) <= HANDLE_HIT_R) return h.handle;
    }
    const fr = hist.state.props.frame;
    const x0 = Math.min(sx(fr[0]), sx(fr[2]));
    const x1 = Math.max(sx(fr[0]), sx(fr[2]));
    const y0 = Math.min(sy(fr[3]), sy(fr[1]));
    const y1 = Math.max(sy(fr[3]), sy(fr[1]));
    if (compose.tool === "frame") {
      if (x >= x0 && x <= x1 && y >= y0 && y <= y1) return "move";
    } else {
      // In Select mode, allow dragging any edge of the dashed crop border to move the frame.
      const nearH = (Math.abs(y - y0) <= 7 || Math.abs(y - y1) <= 7) && x >= x0 - 7 && x <= x1 + 7;
      const nearV = (Math.abs(x - x0) <= 7 || Math.abs(x - x1) <= 7) && y >= y0 - 7 && y <= y1 + 7;
      if (nearH || nearV) return "move";
    }
    return null;
  }

  function hitAnchor(x: number, y: number): (typeof compose.labelHits)[number] | null {
    for (let i = compose.labelHits.length - 1; i >= 0; i--) {
      const h = compose.labelHits[i];
      if (h.anchor && Math.hypot(h.anchor.x - x, h.anchor.y - y) <= ANCHOR_HIT_R) return h;
    }
    return null;
  }

  function hitPill(x: number, y: number): (typeof compose.labelHits)[number] | null {
    for (let i = compose.labelHits.length - 1; i >= 0; i--) {
      const h = compose.labelHits[i];
      if (x >= h.x0 - 3 && x <= h.x1 + 3 && y >= h.y0 - 3 && y <= h.y1 + 3) return h;
    }
    return null;
  }

  function ensureOffsets(): (PartLabelOverride | null)[] {
    const n = parts().length;
    const cur = hist.state.labelOffsets ?? [];
    return Array.from({ length: n }, (_, i) => (cur[i] ? { ...cur[i]! } : null));
  }

  function paintPart(p: number, swatch: number): void {
    const s = hist.state;
    const target = swatch >= 0 && swatch < s.props.legend.length ? swatch : OWN_COLOUR;
    if ((s.styles[p] ?? OWN_COLOUR) === target) return;
    const styles = [...s.styles];
    styles[p] = target;
    hist.apply("Paint territory", { ...s, styles });
    selectPart(p);
    changed();
  }

  function importNeighbourAndPaint(w0: Position, swatch: number): boolean {
    const shown = neighbours.filter((_, i) => overlays.visible(i));
    for (const nb of shown) {
      const nbParts = partsFromGeometry(nb.geometry);
      const hitIdx = partAt(nbParts, w0);
      if (hitIdx < 0) continue;
      const s = hist.state;
      if (s.parts.length >= PARTS_MAX) {
        setMsg(`At most ${PARTS_MAX} parts per map.`, "error");
        return true;
      }
      const addPart = nbParts[hitIdx];
      if (countVertices(s.parts) + countVertices([addPart]) > c.vertexCap) {
        setMsg(`Adding "${nb.id}" would pass the ${MAX_VERTICES.toLocaleString()}-vertex limit.`, "error");
        return true;
      }
      const target = swatch >= 0 && swatch < s.props.legend.length ? swatch : OWN_COLOUR;
      const addLabel = nb.properties.partLabels?.[hitIdx] || nb.properties.name || nb.id;
      const nextParts = [...s.parts, addPart];
      const nextStyles = [...s.styles, target];
      const nextLabels = [...s.labels, addLabel];
      const nextContested = [...s.contested, -1];
      const nextLocked = [...s.locked, true];
      const nextHidden = [...s.labelHidden, false];
      const nextOffsets = s.labelOffsets ? [...s.labelOffsets, null] : undefined;
      const nextOwners = s.owners ? [...s.owners, c.doc.newOwner] : undefined;
      hist.apply(`Paint ${addLabel}`, {
        ...s,
        parts: nextParts,
        styles: nextStyles,
        labels: nextLabels,
        contested: nextContested,
        locked: nextLocked,
        labelHidden: nextHidden,
        ...(nextOffsets ? { labelOffsets: nextOffsets } : {}),
        ...(nextOwners ? { owners: nextOwners } : {}),
      });
      selectPart(nextParts.length - 1);
      setMsg(`Added "${addLabel}" from ${nb.id} painted in ${c.entryName(target)}.`, "ok");
      changed();
      return true;
    }
    return false;
  }

  function onDown(e: PointerEvent): boolean {
    if (compose.mode !== "compose") return false;
    if (c.pinTool.active() || c.routeTool.active() || c.commentTool.active()) return false;
    if (e.button === 1 || c.gest.spaceHeld) return false;
    const { x, y } = local(e);
    const w0: Position = [wrapLonHalfOpen(wx(x)), clampLat(wy(y))];

    // Right-click in Paint mode unpaints back to default colour.
    if (e.button === 2) {
      if (compose.tool === "paint") {
        const p = partAt(parts(), w0, hist.state.contested);
        if (p >= 0) paintPart(p, OWN_COLOUR);
        return true;
      }
      return false;
    }
    if (e.button !== 0) return false;

    if (compose.tool === "paint") {
      const p = partAt(parts(), w0, hist.state.contested);
      if (p >= 0) {
        paintPart(p, compose.paintSwatch);
        return true;
      }
      if (importNeighbourAndPaint(w0, compose.paintSwatch)) return true;
      setMsg("Click a territory (or enable Other maps to paint existing canonical regions).");
      return true;
    }

    if (compose.tool === "label" || compose.tool === "callout") {
      const cur = hist.state.props.annotations ?? [];
      if (cur.length >= ANNOTATIONS_MAX) {
        setMsg(`At most ${ANNOTATIONS_MAX} annotations per map.`, "error");
        return true;
      }
      const isCallout = compose.tool === "callout";
      const dxDeg = 54 / Math.max(1, c.cam.view.k);
      const dyDeg = 32 / Math.max(1, c.cam.view.k * c.ky);
      const ann: MapAnnotation = {
        id: makeAnnId(),
        text: isCallout ? "Callout note" : "New label",
        at: isCallout ? [round(wrapLonHalfOpen(w0[0] + dxDeg)), round(clampLat(w0[1] + dyDeg))] : [round(w0[0]), round(w0[1])],
        ...(isCallout ? { anchor: [round(w0[0]), round(w0[1])] as Position, leader: true } : {}),
        style: isCallout ? "dark" : "light",
        tier: isCallout ? "minor" : "medium",
      };
      hist.apply(isCallout ? "Add callout" : "Add label", {
        ...hist.state,
        props: { ...hist.state.props, annotations: [...cur, ann] },
      });
      compose.sel = { kind: "annotation", id: ann.id };
      compose.tool = "select";
      c.side.show("compose");
      changed();
      c.composePanel.focusSelectedText();
      return true;
    }

    if (compose.tool === "frame") {
      const fh = hitFrameHandle(x, y);
      hist.begin();
      compose.sel = { kind: "frame" };
      compose.drag = {
        kind: "frame",
        handle: fh ?? "new",
        x0: x,
        y0: y,
        w0,
        frame0: hist.state.props.frame ? ([...hist.state.props.frame] as [number, number, number, number]) : null,
        moved: false,
      };
      canvas.setPointerCapture(e.pointerId);
      c.draw();
      return true;
    }

    // Compose Select tool: frame handles/edges → anchor dots → pin captions → label/annotation pills → pin icons → territories/pan.
    const fh = hitFrameHandle(x, y);
    if (fh) {
      hist.begin();
      compose.sel = { kind: "frame" };
      compose.drag = {
        kind: "frame",
        handle: fh,
        x0: x,
        y0: y,
        w0,
        frame0: [...hist.state.props.frame!] as [number, number, number, number],
        moved: false,
      };
      canvas.setPointerCapture(e.pointerId);
      c.draw();
      return true;
    }

    const anc = hitAnchor(x, y);
    if (anc) {
      hist.begin();
      if (anc.kind === "annotation" && anc.id) {
        compose.sel = { kind: "annotation", id: anc.id };
        compose.drag = { kind: "ann-anchor", id: anc.id, x0: x, y0: y, base: structuredClone(hist.state.props.annotations ?? []), moved: false };
      } else if (anc.kind === "part-label" && anc.part !== undefined) {
        compose.sel = { kind: "part-label", part: anc.part };
        compose.drag = { kind: "part-anchor", part: anc.part, x0: x, y0: y, base: ensureOffsets(), moved: false };
      }
      c.side.show("compose");
      canvas.setPointerCapture(e.pointerId);
      changed();
      return true;
    }

    const capHit = c.pinsLayer.captionHitAt?.(x, y) ?? null;
    if (capHit && c.pinsLayer.isOwn(capHit.pin)) {
      compose.sel = { kind: "pin-label", pinId: capHit.pin.id };
      c.side.show("compose");
      if (canEdit(capHit.pin)) {
        const draft = structuredClone(capHit.pin);
        compose.drag = {
          kind: "pin-caption",
          pin: capHit.pin,
          draft,
          x0: x,
          y0: y,
          ox: capHit.cx - x,
          oy: capHit.cy - y,
          moved: false,
        };
        canvas.setPointerCapture(e.pointerId);
      }
      changed();
      return true;
    }

    const pill = hitPill(x, y);
    if (pill) {
      if (pill.kind === "annotation" && pill.id) {
        const cur = hist.state.props.annotations ?? [];
        const ann = cur.find((a) => a.id === pill.id);
        if (!ann) return false;
        hist.begin();
        compose.sel = { kind: "annotation", id: ann.id };
        compose.drag = { kind: "ann-text", id: ann.id, x0: x, y0: y, at0: [...ann.at] as Position, base: structuredClone(cur), moved: false };
      } else if (pill.kind === "part-label" && pill.part !== undefined) {
        hist.begin();
        const auto = c.composeRender.partAutoAt(pill.part) ?? w0;
        const ov = hist.state.labelOffsets?.[pill.part];
        compose.sel = { kind: "part-label", part: pill.part };
        selectPart(pill.part);
        compose.drag = {
          kind: "part-label",
          part: pill.part,
          x0: x,
          y0: y,
          at0: [...(ov?.at ?? auto)] as Position,
          autoAt: auto,
          base: ensureOffsets(),
          moved: false,
        };
      } else {
        return false;
      }
      c.side.show("compose");
      canvas.setPointerCapture(e.pointerId);
      changed();
      return true;
    }

    const hitPin = c.pinsLayer.pinAt?.(x, y, c.offsets()) ?? null;
    if (hitPin && c.pinsLayer.isOwn(hitPin)) {
      if (canEdit(hitPin)) {
        const draft = structuredClone(hitPin);
        compose.drag = { kind: "pin-icon", pin: hitPin, draft, x0: x, y0: y, moved: false };
        c.pinsLayer.setDraft(draft);
        canvas.setPointerCapture(e.pointerId);
        c.draw();
      } else {
        void c.pinTool.edit(hitPin);
      }
      return true;
    }

    // Territory click in Compose Select mode selects the part AND still lets the user drag-pan smoothly!
    const p = partAt(parts(), w0, hist.state.contested);
    if (p >= 0) {
      compose.sel = { kind: "part-label", part: p };
      selectPart(p);
      c.side.show("compose");
      c.gest.drag = { kind: "pan", x0: x, y0: y, v0: { ...c.cam.view } };
      canvas.setPointerCapture(e.pointerId);
      changed();
      return true;
    }

    // Empty space in Compose Select mode: clear Compose selection and let user drag-pan smoothly!
    compose.sel = null;
    c.gest.drag = { kind: "pan", x0: x, y0: y, v0: { ...c.cam.view } };
    canvas.style.cursor = "grabbing";
    canvas.setPointerCapture(e.pointerId);
    changed();
    return true;
  }

  function onMove(e: PointerEvent): boolean {
    if (compose.mode !== "compose") return false;
    const d = compose.drag;
    const { x, y } = local(e);
    if (!d) {
      if (compose.tool === "select") {
        const fh = hitFrameHandle(x, y);
        const anc = hitAnchor(x, y);
        const capPin = c.pinsLayer.captionAt?.(x, y) ?? null;
        const canDragCap = !!capPin && c.pinsLayer.isOwn(capPin) && canEdit(capPin);
        const pill = hitPill(x, y);
        const hitPin = c.pinsLayer.pinAt?.(x, y, c.offsets()) ?? null;
        const canDragPin = !!hitPin && c.pinsLayer.isOwn(hitPin) && canEdit(hitPin);
        canvas.style.cursor = fh ? (fh === "move" ? "grab" : "nwse-resize") : anc || canDragCap || pill || canDragPin ? "grab" : c.gest.spaceHeld ? "grab" : "default";
      } else if (compose.tool === "paint") {
        canvas.style.cursor = "crosshair";
      } else {
        canvas.style.cursor = "crosshair";
      }
      return false;
    }
    const w: Position = [wrapLonHalfOpen(wx(x)), clampLat(wy(y))];
    if (!d.moved && Math.hypot(x - d.x0, y - d.y0) < 3) return true;
    d.moved = true;
    canvas.style.cursor = "grabbing";

    if (d.kind === "pin-icon") {
      d.draft.geometry.coordinates = [round(w[0]), round(w[1])];
      c.pinsLayer.setDraft(d.draft);
      c.draw();
      return true;
    }
    if (d.kind === "pin-caption") {
      const cw: Position = [wrapLonHalfOpen(wx(x + d.ox)), clampLat(wy(y + d.oy))];
      d.draft.properties.labelAt = [round(cw[0]), round(cw[1])];
      d.draft.properties.labelAlways = true;
      c.pinsLayer.setDraft(d.draft);
      c.draw();
      return true;
    }

    if (d.kind === "ann-text") {
      const next = d.base.map((a) => (a.id === d.id ? { ...a, at: [round(w[0]), round(w[1])] as Position } : a));
      hist.preview({ ...hist.state, props: { ...hist.state.props, annotations: next } });
      changed();
      return true;
    }
    if (d.kind === "ann-anchor") {
      const next = d.base.map((a) => (a.id === d.id ? { ...a, anchor: [round(w[0]), round(w[1])] as Position, leader: true } : a));
      hist.preview({ ...hist.state, props: { ...hist.state.props, annotations: next } });
      changed();
      return true;
    }
    if (d.kind === "part-label") {
      const next = d.base.map((o) => (o ? { ...o } : null));
      const prev = next[d.part] ?? {};
      const distPx = Math.hypot(sx(w[0]) - sx(d.autoAt[0]), sy(w[1]) - sy(d.autoAt[1]));
      const leader = prev.leader || distPx > 32;
      next[d.part] = {
        ...prev,
        at: [round(w[0]), round(w[1])] as Position,
        ...(leader ? { leader: true, anchor: prev.anchor ?? ([round(d.autoAt[0]), round(d.autoAt[1])] as Position) } : {}),
      };
      hist.preview({ ...hist.state, labelOffsets: next });
      changed();
      return true;
    }
    if (d.kind === "part-anchor") {
      const next = d.base.map((o) => (o ? { ...o } : null));
      const prev = next[d.part] ?? {};
      next[d.part] = { ...prev, anchor: [round(w[0]), round(w[1])] as Position, leader: true };
      hist.preview({ ...hist.state, labelOffsets: next });
      changed();
      return true;
    }
    if (d.kind === "frame") {
      let [fw, fs, fe, fn] = d.frame0 ?? [d.w0[0], d.w0[1], d.w0[0], d.w0[1]];
      if (d.handle === "new") {
        fw = Math.min(d.w0[0], w[0]);
        fe = Math.max(d.w0[0], w[0]);
        fs = Math.min(d.w0[1], w[1]);
        fn = Math.max(d.w0[1], w[1]);
      } else if (d.handle === "move") {
        const spanLon = fe - fw;
        const spanLat = fn - fs;
        const dl = w[0] - d.w0[0];
        const da = w[1] - d.w0[1];
        fw = Math.max(-180, Math.min(180 - Math.min(spanLon, 0.2), fw + dl));
        fe = Math.min(360, fw + spanLon);
        if (fe - fw < spanLon) fw = Math.max(-180, fe - spanLon);
        fs = Math.max(-89.9, Math.min(89.9 - spanLat, fs + da));
        fn = Math.min(89.9, fs + spanLat);
      } else {
        if (d.handle.includes("w")) fw = Math.max(-180, Math.min(180, Math.min(fe - 0.2, w[0])));
        if (d.handle.includes("e")) fe = Math.min(360, Math.max(-180, Math.max(fw + 0.2, w[0])));
        if (d.handle.includes("s")) fs = Math.max(-89.9, Math.min(fn - 0.2, w[1]));
        if (d.handle.includes("n")) fn = Math.min(89.9, Math.max(fs + 0.2, w[1]));
      }
      fw = Math.max(-180, Math.min(180, fw));
      fe = Math.max(-180, Math.min(360, fe));
      fs = clampLat(fs);
      fn = clampLat(fn);
      if (fe - fw >= 0.2 && fn - fs >= 0.2) {
        hist.preview({
          ...hist.state,
          props: { ...hist.state.props, frame: [round(fw), round(fs), round(fe), round(fn)] },
        });
        changed();
      }
      return true;
    }
    return false;
  }

  function onUp(cancelled = false): boolean {
    if (!compose.drag) return false;
    const d = compose.drag;
    compose.drag = null;
    canvas.style.cursor = "default";
    if (cancelled) {
      if (d.kind === "pin-icon" || (d.kind === "pin-caption" && d.moved)) c.pinsLayer.setDraft(null);
      else if (hist.dragging) hist.cancel();
      changed();
      return true;
    }
    if (d.kind === "pin-icon" || d.kind === "pin-caption") {
      if (d.moved) {
        let applied = false;
        void savePinFrom(d.draft, false, () => {
          applied = true;
          c.pinsLayer.setDraft(null);
          c.pinsLayer.refresh();
          c.lists.renderPinsList();
          c.composePanel.sync();
        }).then((why) => {
          if (!applied) c.pinsLayer.setDraft(null);
          if (why) setMsg(why, "error");
          c.pinsLayer.refresh();
          c.lists.renderPinsList();
          c.composePanel.sync();
        });
      } else {
        if (d.kind === "pin-caption") return true;
        c.pinsLayer.setDraft(null);
        void c.pinTool.edit(d.pin);
      }
      c.draw();
      return true;
    }
    if (d.moved) {
      const msg =
        d.kind === "frame"
          ? "Adjust frame"
          : d.kind === "ann-anchor" || d.kind === "part-anchor"
            ? "Move leader anchor"
            : "Move label";
      hist.commit(msg);
    } else {
      hist.cancel();
    }
    changed();
    return true;
  }

  function onContextMenu(e: MouseEvent): boolean {
    if (compose.mode !== "compose") return false;
    if (compose.tool === "paint") {
      e.preventDefault();
      return true;
    }
    return false;
  }

  function onKey(e: KeyboardEvent): boolean {
    if (compose.mode !== "compose") return false;
    if ((e.key === "Delete" || e.key === "Backspace") && compose.sel?.kind === "annotation") {
      const id = compose.sel.id;
      const next = (hist.state.props.annotations ?? []).filter((a) => a.id !== id);
      hist.apply("Delete annotation", { ...hist.state, props: { ...hist.state.props, annotations: next.length ? next : undefined } });
      compose.sel = null;
      changed();
      return true;
    }
    if (e.key === "Escape" && (compose.drag || compose.tool !== "select" || compose.sel)) {
      if (compose.drag) {
        if (compose.drag.kind === "pin-icon" || compose.drag.kind === "pin-caption") c.pinsLayer.setDraft(null);
        if (hist.dragging) hist.cancel();
        compose.drag = null;
      }
      compose.tool = "select";
      compose.sel = null;
      changed();
      return true;
    }
    return false;
  }

  return { onDown, onMove, onUp, onContextMenu, onKey };
}
