/** Saving and deleting the open route (route-tool.ts), one commit each (../routes.ts). A save or delete takes seconds: only the route it was for, if it is still open, takes the result. */
import { round, type Position } from "../../shared/geo.ts";
import { isRouteKind, linesOf, routeGeometry, type RouteFeature } from "../../shared/routes.ts";
import { confirmBox } from "../region-dialogs.ts";
import { deleteRouteById, saveRouteFrom } from "../routes.ts";
import { prefs, type RouteState } from "./route-state.ts";
import type { EditorCtx } from "./ctx.ts";

export interface RouteSaveOptions {
  st: RouteState;
  c: EditorCtx;
  state: () => string;
  render: () => void;
  savedOf: (id: string | null) => RouteFeature | null;
  close: () => void;
}

export interface RouteSave {
  commit: (err: HTMLElement) => Promise<void>;
  remove: (err: HTMLElement) => Promise<void>;
}

export function createRouteSave(host: RouteSaveOptions): RouteSave {
  const { st, c, state, render, savedOf, close } = host;
  async function commit(err: HTMLElement): Promise<void> {
    if (!st.draft || st.busy) return;
    if (st.drawing !== null) return void (err.textContent = "Finish the line first (double-click or Enter).");
    const ls = st.lines.filter((l) => l.length >= 2);
    if (!ls.length) return void (err.textContent = "Draw the route first: click the map to add at least two points.");
    const isNew = st.selected === "new";
    const f: RouteFeature = structuredClone(st.draft);
    f.geometry = routeGeometry(ls.map((l) => l.map(([x, y]) => [round(x), round(y)] as Position)));
    f.properties.slot = c.slotName;
    f.properties.map = c.map?.id || f.properties.map;
    // The commit takes seconds: by the time it lands the person may have closed this route, opened another, left the
    // tool or kept editing. Only the route that was saved, if it is still open, takes the saved state.
    const subject = st.draft;
    const at = state();
    st.busy = true;
    let why: string | null;
    try {
      why = await saveRouteFrom(f, isNew, (s) => {
        prefs.lastKind = isRouteKind(s.properties.kind) ? s.properties.kind : prefs.lastKind;
        if (st.draft !== subject || !st.draft) return;
        st.selected = s.id;
        if (state() === at) {
          // Stays open as saved, so it can be changed again or embedded.
          st.draft = structuredClone(s);
          st.lines = structuredClone(linesOf(s.geometry));
          st.snapshot = state();
        } else {
          // Changed while it was saving: keep those changes, now as changes to the saved route.
          st.draft.id = s.id;
          st.draft.properties.createdBy = s.properties.createdBy;
          st.draft.properties.created = s.properties.created;
          st.draft.properties.updatedBy = s.properties.updatedBy;
          st.draft.properties.updated = s.properties.updated;
          st.snapshot = JSON.stringify([s.properties, linesOf(s.geometry)]);
        }
        render();
        c.draw();
      });
    } finally {
      st.busy = false;
    }
    if (why) {
      if (st.draft === subject) err.textContent = why;
      return;
    }
    c.lists.renderRoutesList();
  }

  async function remove(err: HTMLElement): Promise<void> {
    if (!st.draft || st.selected === "new" || st.busy) return;
    const subject = st.draft;
    const f = savedOf(st.selected) ?? st.draft;
    if (!(await confirmBox("Delete route", `Delete “${f.properties.name}”? Embeds stop showing it once the site has rebuilt. It can be restored from Recently deleted for a few days.`, "Delete route", "Cancel", true))) return;
    // Closed, switched or already saving while the question was open.
    if (st.draft !== subject || st.busy) return;
    st.busy = true;
    let why: string | null;
    try {
      why = await deleteRouteById(f.id);
    } finally {
      st.busy = false;
    }
    if (why) {
      if (st.draft === subject) err.textContent = why;
      return;
    }
    // Close it only if it is still the route open (not one opened while the delete was saving).
    if (st.draft === subject) close();
    c.lists.renderRoutesList();
  }

  return { commit, remove };
}
