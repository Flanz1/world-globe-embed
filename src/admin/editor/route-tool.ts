/**
 * The region editor's Route tool: lines (roads, trade routes, rivers, sea lanes, army marches, pilgrim paths) that
 * belong to the open map, like its pins. While it is on: click the map to start a route and to add points, double-click
 * or Enter to finish, Backspace removes the last point, Esc cancels. Click a route to open it; then drag a point to move
 * it, drag a midpoint to add one, Alt+click or right-click a point to delete it. Points snap to the pins on the map
 * (Snap to pins). Drag empty map to pan. A popover (a bottom sheet on phones) holds the route's form: name, kind,
 * colour, description, link and years. Routes save on their own, one commit each (../routes.ts); they are not part of
 * the region's Save or its undo history. A map that has never been saved has no id yet, so routes can't be drawn on it.
 */
import "../routes.css";
import { type Position } from "../../shared/geo.ts";
import {
  MAX_ROUTES_PER_SLOT,
  linesOf,
  type RouteFeature,
} from "../../shared/routes.ts";
import { h } from "../dom.ts";
import { confirmBox } from "../region-dialogs.ts";
import { can, canEdit } from "../session.ts";
import { createRouteState, prefs } from "./route-state.ts";
import { createRouteEmbed } from "./route-embed.ts";
import { createRouteSave } from "./route-save.ts";
import { createRouteForm } from "./route-form.ts";
import { attachRoutePointer } from "./route-pointer.ts";
import { createRouteLayer } from "./route-layer.ts";
import type { EditorCtx } from "./ctx.ts";

export interface RouteTool {
  button: HTMLButtonElement;
  popover: HTMLElement;
  active: () => boolean;
  toggle: (on?: boolean) => Promise<boolean>;
  /** Resolves true when it is fine to carry on (no route with unsaved changes, or the person discarded it). */
  okToLeave: () => Promise<boolean>;
  /** Esc: cancels the section being drawn, closes the open route, or leaves the tool. Returns true if the tool was on. */
  escape: () => boolean;
  /** Enter and Backspace while drawing; true when the key was used. */
  key: (e: KeyboardEvent) => boolean;
  /** Puts the popover beside its route (call after the view changed). */
  reposition: () => void;
  /** Turns the tool on and opens a saved route (the Routes list in the side panel). */
  edit: (f: RouteFeature) => Promise<void>;
  /** Paints the routes (after the pins layer). */
  draw: (g: CanvasRenderingContext2D) => void;
  /** Moves what was painted along with a frame that was only slid (see Render.slide). */
  slide: (dx: number, dy: number) => void;
}

export function createRouteTool(c: EditorCtx): RouteTool {
  const st = createRouteState();

  const button = h("button", { type: "button", className: "ghost", textContent: "Route", title: "Route (R): click the map to draw a route, click a route to edit it, drag the map to pan", ariaPressed: "false", dataset: { act: "route-tool", action: "draw-route" } });
  const popover = h("div", { className: "ed-route-pop", hidden: true, role: "dialog", ariaLabel: "Route" });
  for (const t of ["pointerdown", "pointerup", "mousedown", "wheel", "dblclick", "contextmenu"] as const) popover.addEventListener(t, (e) => e.stopPropagation());
  // For the browser checks (scripts/e2e/routes.mjs): where the open route's points and midpoints are, in canvas pixels.
  (c.canvas as HTMLCanvasElement & { wgeRoutes?: unknown }).wgeRoutes = {
    points: () => st.vertexHandles.map((v) => [v.x, v.y]),
    mids: () => st.midHandles.map((m) => [m.x, m.y]),
    /** How many saved routes the editor knows of (0 until the admin has loaded them). */
    count: () => c.slotRoutes().length,
  };

  const state = () => JSON.stringify([st.draft?.properties, st.lines]);
  const savedOf = (id: string | null) => (id && id !== "new" ? (c.slotRoutes().find((r) => r.id === id) ?? null) : null);
  const editable = (): boolean => !!st.draft && (st.selected === "new" ? can("regions") : canEdit(st.draft));
  function dirty(): boolean {
    if (!st.draft) return false;
    if (st.selected === "new") return st.lines.some((l) => l.length > 0) || !!st.draft.properties.name.trim();
    return state() !== st.snapshot;
  }

  async function okToLeave(): Promise<boolean> {
    if (!st.draft) return true;
    if (dirty() && !(await confirmBox("Unsaved route", "The route you are drawing or editing has changes that aren't saved. Discard them?", "Discard route", "Keep editing", true))) return false;
    close();
    return true;
  }

  function close(): void {
    if (popover.contains(document.activeElement)) c.canvas.focus();
    st.selected = null;
    st.draft = null;
    st.lines = [];
    st.drawing = null;
    st.hoverAt = null;
    // A drag that was going on points into the lines just dropped (Esc mid-drag).
    st.gesture = null;
    st.pts.clear();
    popover.hidden = true;
    popover.replaceChildren();
    c.draw();
  }

  /** Opens a saved route, or starts a new one at `at` (drawing its first section). */
  async function open(f: RouteFeature | null, at?: Position): Promise<void> {
    if (f && st.selected === f.id) return;
    if (!(await okToLeave())) return;
    if (!f) {
      const home = c.toolHome("route");
      if ("why" in home) return c.setMsg(home.why, "error");
      if (c.slotRoutes().length >= MAX_ROUTES_PER_SLOT) return c.setMsg(`This slot already has ${MAX_ROUTES_PER_SLOT} routes, the most an embed draws.`, "error");
      st.selected = "new";
      st.draft = { $schema: "../../schema/route.schema.json", type: "Feature", id: "", properties: { slot: c.slotName, map: (c.map?.id ?? ""), name: "", kind: prefs.lastKind, region: home.id }, geometry: { type: "LineString", coordinates: [] } };
      st.lines = [at ? [at] : []];
      st.drawing = 0;
    } else {
      st.selected = f.id;
      st.draft = structuredClone(f);
      st.lines = structuredClone(linesOf(f.geometry));
      st.drawing = null;
    }
    st.snapshot = state();
    render();
    popover.hidden = false;
    reposition();
    c.draw();
  }

  /** Draws another section into the open route (a road broken by a ferry, a river's second arm). */
  function addSection(): void {
    if (!st.draft || st.drawing !== null || !editable()) return;
    st.lines.push([]);
    st.drawing = st.lines.length - 1;
    render();
    c.canvas.focus();
    c.draw();
  }

  /** Ends drawing: a section with fewer than two points is dropped, and a new route with nothing left is closed. */
  function finish(): void {
    if (st.drawing === null) return;
    if ((st.lines[st.drawing]?.length ?? 0) < 2) st.lines.splice(st.drawing, 1);
    st.drawing = null;
    st.hoverAt = null;
    if (!st.lines.length && st.selected === "new") return close();
    if (!st.lines.length) st.lines = structuredClone(linesOf(savedOf(st.selected)!.geometry));
    render();
    c.draw();
    const name = popover.querySelector<HTMLInputElement>("input[name=route-name]");
    if (name && !name.value) name.focus();
  }

  /** Esc while drawing: drops the section being drawn (a new route with nothing else is closed). */
  function cancelDrawing(): void {
    if (st.drawing === null) return;
    st.lines.splice(st.drawing, 1);
    st.drawing = null;
    st.hoverAt = null;
    if (!st.lines.length && st.selected === "new") return close();
    if (!st.lines.length) st.lines = structuredClone(linesOf(savedOf(st.selected)!.geometry));
    render();
    c.canvas.focus();
    c.draw();
  }

  /* ── Drawing ── */

  const { draw, slide } = createRouteLayer({ c, st, editable });

  /* ── Pointer ── */

  const { key } = attachRoutePointer({
    c,
    st,
    popover,
    refreshForm: (...a) => refreshForm(...a),
    editable,
    reposition: (...a) => reposition(...a),
    open,
    savedOf,
    finish,
  });

  /* ── The form ── */

  const { refreshForm, render, reposition } = createRouteForm({
    st,
    c,
    popover,
    dirty,
    editable,
    okToLeave,
    finish,
    addSection,
    embedDialog: (...a) => embedDialog(...a),
    commit: (...a) => commit(...a),
    remove: (...a) => remove(...a),
  });

  /* ── Saving ── */

  const { commit, remove } = createRouteSave({ st, c, state, render, savedOf, close });
  const { embedDialog } = createRouteEmbed(c);

  async function toggle(v = !st.on): Promise<boolean> {
    if (v === st.on) return true;
    if (v && !(await c.otherToolsOff("route"))) return false;
    if (!v && !(await okToLeave())) return false;
    if (v === st.on) return true;
    st.on = v;
    button.setAttribute("aria-pressed", String(st.on));
    c.canvas.style.cursor = st.on ? "crosshair" : "";
    if (!st.on) close();
    c.placeToolToggled(st.on);
    return true;
  }
  button.addEventListener("click", () => void toggle());

  return {
    button,
    popover,
    active: () => st.on,
    toggle,
    okToLeave,
    key,
    reposition,
    draw,
    slide,
    edit: async (f) => {
      if (!(await toggle(true))) return;
      await open(f);
    },
    escape: () => {
      if (!st.on) return false;
      if (st.drawing !== null) cancelDrawing();
      else if (st.draft) void okToLeave();
      else void toggle(false);
      return true;
    },
  };
}

