/** The Route tool's popover (route-tool.ts): the instructions while a line is drawn, else the open route's form (name, kind, colour, description, link, years), and where the popover sits. */
import { hex6 } from "../../shared/combine.ts";
import { formatLength, validRadius } from "../../shared/measure.ts";
import { lineSample } from "../../shared/route-draw.ts";
import { ROUTE_DESCRIPTION_MAX, ROUTE_KINDS, ROUTE_NAME_MAX, routeColor, routeKindInfo, routeLengthKm, routeVertexCount, type RouteFeature } from "../../shared/routes.ts";
import { applyDates, datesFields } from "../dates.ts";
import { h, switchRow } from "../dom.ts";
import { canDelete } from "../session.ts";
import { prefs, type RouteState } from "./route-state.ts";
import type { EditorCtx } from "./ctx.ts";

/** The width a popover keeps inside: beside the floating inspector when it fits there, else the whole canvas. */
function popoverWidth(s: { w: number; vw?: number }, pw: number): number {
  return s.vw && s.vw >= pw + 16 ? s.vw : s.w;
}

export interface RouteFormOptions {
  st: RouteState;
  c: EditorCtx;
  popover: HTMLDivElement;
  dirty: () => boolean;
  editable: () => boolean;
  okToLeave: () => Promise<boolean>;
  finish: () => void;
  addSection: () => void;
  embedDialog: (f: RouteFeature) => void;
  commit: (err: HTMLElement) => Promise<void>;
  remove: (err: HTMLElement) => Promise<void>;
}

export interface RouteForm {
  refreshForm: () => void;
  render: () => void;
  reposition: () => void;
}

export function createRouteForm(host: RouteFormOptions): RouteForm {
  const { st, c, popover, dirty, editable, okToLeave, finish, addSection, embedDialog, commit, remove } = host;
  /** The globe's radius in km, when the slot has one: route lengths are shown then. */
  const radius = validRadius(c.slot.radius) ? c.slot.radius! : 0;
  const lengthText = (): string => {
    const ls = st.lines.filter((l) => l.length >= 2);
    const n = routeVertexCount(st.lines);
    const pts_ = `${n} point${n === 1 ? "" : "s"}`;
    if (!radius || !ls.length) return pts_;
    const km = routeLengthKm(ls, c.frame, radius);
    return `${pts_} · ${formatLength(km, "km")} (${formatLength(km, "mi")})`;
  };

  function updateButtons(): void {
    const save = popover.querySelector<HTMLButtonElement>("button[type=submit]");
    if (save) {
      save.disabled = !dirty() || st.drawing !== null || !st.lines.some((l) => l.length >= 2);
      save.title = st.drawing !== null ? "Finish the line first (double-click or Enter)" : "";
    }
  }

  /** Updates what changes while drawing or dragging (the readout, the buttons), without rebuilding the form (keeps focus). */
  function refreshForm(): void {
    const len = popover.querySelector<HTMLElement>(".rt-len");
    if (len) len.textContent = lengthText();
    updateButtons();
  }

  const kindRadios = (p: RouteFeature["properties"], ok: boolean, onPick: () => void): HTMLElement => {
    const group = h("div", { className: "rt-kinds", role: "radiogroup", ariaLabel: "Kind (decides how the line is drawn)" });
    for (const k of ROUTE_KINDS) {
      const b = h("button", { type: "button", className: "ghost tiny rt-kind", role: "radio", ariaChecked: String(k.id === p.kind), tabIndex: k.id === p.kind ? 0 : -1, disabled: !ok, dataset: { kind: k.id }, title: k.label }, h("span", { className: "rt-sw" }, lineSample(k.id, k.color)), h("span", { textContent: k.label }));
      b.addEventListener("click", () => {
        p.kind = k.id;
        for (const c of group.querySelectorAll<HTMLElement>("[data-kind]")) {
          c.setAttribute("aria-checked", String(c.dataset.kind === k.id));
          c.tabIndex = c.dataset.kind === k.id ? 0 : -1;
        }
        onPick();
      });
      b.addEventListener("keydown", (e) => {
        const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        const all = [...group.querySelectorAll<HTMLButtonElement>("[data-kind]")];
        const next = all[(all.indexOf(b) + step + all.length) % all.length];
        next.click();
        next.focus();
      });
      group.append(b);
    }
    return group;
  };

  function render(): void {
    const f = st.draft;
    if (!f) return;
    const p = f.properties;
    const ok = editable();
    const isNew = st.selected === "new";
    const snap = h("input", { type: "checkbox", checked: prefs.snapPins, dataset: { action: "route-snap" }, ariaLabel: "Snap to pins" });
    snap.addEventListener("change", () => (prefs.snapPins = snap.checked));
    const close_ = h("button", { type: "button", className: "ghost", textContent: isNew ? "Cancel" : "Close", dataset: { action: "close-route" } });
    close_.addEventListener("click", () => void okToLeave());
    const head = h("div", { className: "ed-pin-head" }, h("strong", {}, h("span", { className: "rt-sw" }, lineSample(p.kind, routeColor(p))), " ", isNew ? "New route" : p.name || "Route"));
    const readout = h("p", { className: "muted small" }, h("span", { className: "rt-len", textContent: lengthText() }), h("span", { className: "rt-status", role: "status", ariaLive: "polite" }));
    if (st.drawing !== null) {
      // While drawing only the instructions show, so the form doesn't cover the map.
      popover.classList.add("drawing");
      popover.replaceChildren(
        h(
          "div",
          { className: "ed-pin-form rt-form", dataset: { route: st.selected ?? "" } },
          head,
          h(
            "div",
            { className: "ed-pin-body rt-drawing" },
            h("p", { className: "small", role: "status", ariaLive: "polite", textContent: "Click to add points. Double-click or Enter finishes, Backspace removes one, Esc cancels." }),
            readout,
            h("div", { className: "row rt-tools" }, h("button", { type: "button", className: "tonal tiny", textContent: "Finish line", dataset: { action: "finish-route" }, onclick: finish }), switchRow("Snap to pins", snap, { className: "rt-snap" })),
          ),
          h("div", { className: "ed-pin-foot" }, h("span", { className: "grow" }), close_),
        ),
      );
      reposition();
      return;
    }
    popover.classList.remove("drawing");
    const name = h("input", { type: "text", name: "route-name", maxLength: ROUTE_NAME_MAX, value: p.name, required: true, disabled: !ok, autocomplete: "off", ariaLabel: "Name", placeholder: "e.g. The King's Road" });
    const kindLabel = h("span", { className: "small", textContent: `Kind: ${routeKindInfo(p.kind).label}` });
    const kinds = kindRadios(p, ok, () => {
      kindLabel.textContent = `Kind: ${routeKindInfo(p.kind).label}`;
      if (!useColor.checked) color.value = routeKindInfo(p.kind).color;
      sync();
    });
    const useColor = h("input", { type: "checkbox", checked: !!p.color, disabled: !ok, ariaLabel: "Use a custom colour", name: "route-use-color" });
    // The colour input only takes #rrggbb: a saved #rgb is shown as its long form (the same colour).
    const color = h("input", { type: "color", value: p.color && /^#([0-9a-f]{3}){1,2}$/i.test(p.color) ? hex6(p.color) : routeKindInfo(p.kind).color, disabled: !ok || !p.color, ariaLabel: "Colour", name: "route-color" });
    const desc = h("textarea", { rows: 2, maxLength: ROUTE_DESCRIPTION_MAX, value: p.description ?? "", disabled: !ok, ariaLabel: "Description", name: "route-description" });
    const link = h("input", { type: "url", value: p.link ?? "", disabled: !ok, placeholder: "https://… (the route's note)", autocomplete: "off", ariaLabel: "Link", name: "route-link" });
    const err = h("p", { className: "error small", role: "alert" });
    // The years the route exists (src/admin/dates.ts); only applied while they make sense.
    const dates = datesFields(p, { disabled: !ok, onInput: () => sync(), what: "the route", calendar: c.slot.timeline });
    const save = h("button", { type: "submit", textContent: "Save route", dataset: { action: "save-route" } });
    const del = h("button", { type: "button", className: "ghost danger", textContent: "Delete route", dataset: { action: "delete-route" } });
    const sync = () => {
      p.name = name.value;
      color.disabled = !ok || !useColor.checked;
      // Unchanged, a saved colour keeps its own spelling (#rgb stays #rgb).
      if (useColor.checked) {
        if (!p.color || hex6(p.color) !== hex6(color.value)) p.color = color.value;
      } else delete p.color;
      const d = desc.value.trim();
      if (d) p.description = d;
      else delete p.description;
      const l = link.value.trim();
      if (l) p.link = l;
      else delete p.link;
      if (!dates.problem()) applyDates(p, dates.read());
      err.textContent = "";
      updateButtons();
      c.draw();
    };
    for (const c of [name, useColor, color, desc, link]) c.addEventListener("input", sync);
    const tools = ok
      ? h(
          "div",
          { className: "rt-drawing" },
          h("p", { className: "muted small", textContent: "Drag points to move, midpoints to add. Alt+click or right-click deletes." }),
          h("div", { className: "row rt-tools" }, h("button", { type: "button", className: "ghost tiny", textContent: "+ Section", title: "Add another line to this route", dataset: { action: "add-section" }, onclick: addSection }), switchRow("Snap to pins", snap, { className: "rt-snap" })),
        )
      : null;
    const form = h(
      "form",
      { className: "ed-pin-form rt-form", dataset: { route: st.selected ?? "" } },
      head,
      h(
        "div",
        { className: "ed-pin-body" },
        tools,
        readout,
        h("label", {}, "Name", name),
        h("div", { className: "ed-pin-kindfield" }, kindLabel, kinds),
        h("div", { className: "ed-pin-color" }, switchRow("Custom colour", useColor), color),
        h("label", {}, `Description (optional, up to ${ROUTE_DESCRIPTION_MAX} characters)`, desc),
        h("label", {}, "Link to the note (optional)", link),
        dates.el,
        p.createdBy ? h("p", { className: "muted small", textContent: `Drawn by ${p.createdBy.login}${p.updated ? ` · saved ${new Date(p.updated).toLocaleString()}` : ""}` }) : null,
        err,
        ok ? null : h("p", { className: "muted small", textContent: "View only. Only whoever drew it, or someone who can edit others' maps, can change it." }),
      ),
      h(
        "div",
        { className: "ed-pin-foot" },
        !isNew && canDelete(f) ? del : null,
        !isNew ? h("button", { type: "button", className: "ghost", textContent: "Embed code…", dataset: { action: "route-embed" }, onclick: () => embedDialog(f) }) : null,
        h("span", { className: "grow" }),
        close_,
        ok ? save : null,
      ),
    );
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (dates.problem()) return void (err.textContent = dates.problem());
      void commit(err);
    });
    del.addEventListener("click", () => void remove(err));
    form.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        void okToLeave();
      }
    });
    popover.replaceChildren(form);
    updateButtons();
    reposition();
  }

  /** Beside the route (right of it, or left when that doesn't fit); while drawing, at the bottom of the map. On phones CSS makes it a bottom sheet. */
  function reposition(): void {
    if (!st.draft || popover.hidden) return;
    if (window.matchMedia("(max-width: 600px)").matches) {
      popover.style.left = popover.style.top = "";
      return;
    }
    const { h: hh } = c.size();
    const pw = popover.offsetWidth;
    const ph = popover.offsetHeight;
    const w = popoverWidth(c.size(), pw);
    if (st.drawing !== null || !st.vertexHandles.length) {
      popover.style.left = `${Math.round(Math.max(8, (w - pw) / 2))}px`;
      popover.style.top = `${Math.round(Math.max(8, hh - ph - 56))}px`;
      return;
    }
    const xs = st.vertexHandles.map((v) => v.x);
    const ys = st.vertexHandles.map((v) => v.y);
    const gap = 22;
    let x = Math.max(...xs) + gap;
    if (x + pw > w - 8) x = Math.min(...xs) - gap - pw;
    x = Math.max(8, Math.min(w - pw - 8, x));
    const y = Math.max(8, Math.min(hh - ph - 8, (Math.min(...ys) + Math.max(...ys)) / 2 - ph / 2));
    popover.style.left = `${Math.round(x)}px`;
    popover.style.top = `${Math.round(y)}px`;
  }

  return { refreshForm, render, reposition };
}
