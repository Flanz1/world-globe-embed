/**
 * Compose-mode UI panel and tool rail for the unified Geometry | Compose editor:
 * - Top bar mode switch (Geometry | Compose)
 * - Compose left tool rail (Select, Frame, Paint, Label, Callout, plus quick Pin / Route / Comment)
 * - Compose inspector tab: Selection-driven Context Inspector + Paint Swatch Bar + Base Map & Frame +
 *   Legend & Pin Presentation + Annotations list.
 * Uses strictly M3 design tokens from src/admin/css/tokens.css (zero hard-coded UI colours).
 */
import { round, type Position } from "../../shared/geo.ts";
import { pinIcon } from "../../shared/pin-icons.ts";
import { kindInfo, kindLabel, type PinFeature, type PinKind } from "../../shared/pins.ts";
import {
  ANNOTATION_TEXT_MAX,
  OWN_COLOUR,
  type BasemapStyle,
  type FillBlend,
  type LabelStyleVariant,
  type LabelTier,
  type LegendPosition,
  type MapAnnotation,
  type PartLabelOverride,
  type PinStyleDefaults,
} from "../../shared/region.ts";
import { h, switchRow } from "../dom.ts";
import { savePinFrom } from "../pins.ts";
import { canEdit } from "../session.ts";
import type { EditorCtx } from "./ctx.ts";
import type { ComposeTool, EditorMode } from "./compose-state.ts";
import { icon, iconify, type IconName } from "./icons.ts";

export interface ComposePanel {
  /** Top bar segmented switch (Compose | Geometry). */
  modeSwitch: HTMLElement;
  /** Compose-mode tool rail (shown in place of the Geometry palette when mode === "compose"). */
  rail: HTMLElement;
  /** Footer mode-switch button mounted below the Geometry rail (outside .ed-rail). */
  geoSwitchBtn: HTMLButtonElement;
  /** Floating top-left Paint swatch / Frame action bar on the canvas. */
  floatBar: HTMLElement;
  /** Live WYSIWYG Unified Legend Card overlay on the canvas. */
  canvasLegend: HTMLElement;
  /** Quick Basemap cycle pill for the top-right canvas bar. */
  basemapBtn: HTMLButtonElement;
  /** Inspector tab content for the Compose tab. */
  section: HTMLElement;
  /** Switches between Geometry and Compose modes cleanly. */
  setMode: (mode: EditorMode) => void;
  /** Syncs all Compose inspector controls with hist.state & compose state. */
  sync: () => void;
  /** Focuses the selected annotation's text input after dropping a new label/callout. */
  focusSelectedText: () => void;
}

const swatchStyle = (color: string, stripe?: string): string =>
  stripe ? `repeating-linear-gradient(135deg, ${color} 0 4px, ${stripe} 4px 8px)` : color;

export function createComposePanel(c: EditorCtx): ComposePanel {
  const { compose, hist, changed, typed, setMsg, size, wx, wy } = c;

  /* ── Top bar mode switch: Compose | Geometry ── */
  const btnComp = h("button", { type: "button", className: "ed-mode-btn", role: "radio", ariaChecked: "false", title: "Frame detail maps, paint factions, drag labels, callouts, and legend", dataset: { mode: "compose" }, onclick: () => setMode("compose") }, h("span", { className: "ed-mode-tick", ariaHidden: "true" }), "Compose");
  const btnGeo = h("button", { type: "button", className: "ed-mode-btn", role: "radio", ariaChecked: "true", title: "Draw and reshape borders, vertices, coast snapping", dataset: { mode: "geometry" }, onclick: () => setMode("geometry") }, h("span", { className: "ed-mode-tick", ariaHidden: "true" }), "Geometry");
  const modeSwitch = h("div", { className: "ed-mode-sw", role: "radiogroup", ariaLabel: "Editor mode" }, btnComp, btnGeo);

  /* ── Compose tool rail ── */
  const composeBtns = new Map<ComposeTool, HTMLButtonElement>();
  const mkTool = (t: ComposeTool, text: string, ic: IconName, title: string) => {
    const b = iconify(
      h("button", {
        type: "button",
        className: "ed-rb",
        textContent: text,
        title,
        dataset: { ctool: t },
        onclick: () => {
          void c.pinTool.toggle(false);
          void c.routeTool.toggle(false);
          void c.commentTool.toggle(false);
          compose.tool = t;
          if (t === "paint") c.side.show("compose");
          sync();
          c.draw();
        },
      }),
      ic,
      true,
    );
    composeBtns.set(t, b);
    return b;
  };
  const mkPlaceProxy = (text: string, ic: IconName, title: string, onClick: () => void, key: string) =>
    iconify(h("button", { type: "button", className: "ed-rb", textContent: text, title, dataset: { cplace: key }, onclick: onClick }), ic, true);

  const pinProxy = mkPlaceProxy("Pin", "pin", "Place or edit pins (I)", () => c.palette.run("pin", () => void c.pinTool.toggle()), "pin");
  const routeProxy = mkPlaceProxy("Route", "route", "Draw or edit routes (R)", () => c.palette.run("route", () => void c.routeTool.toggle()), "route");
  const commentProxy = mkPlaceProxy("Comment", "comment", "Add or read comments", () => c.palette.run("comment", () => void c.commentTool.toggle()), "comment");

  const railInner = h(
    "div",
    { className: "ed-crail", role: "toolbar", ariaLabel: "Compose tools" },
    mkTool("select", "Select", "select", "Select & drag labels, callout anchors, frame handles, or territories"),
    h(
      "div",
      { className: "ed-tgroup", role: "group", ariaLabel: "Layout" },
      h("span", { className: "ed-gh", textContent: "Layout" }),
      h(
        "div",
        { className: "ed-gtools" },
        mkTool("frame", "Frame", "frame", "Drag a custom flat embed crop frame"),
        mkTool("paint", "Paint", "paint", "Click territories to paint them with a legend swatch (solid or striped)"),
      ),
    ),
    h(
      "div",
      { className: "ed-tgroup", role: "group", ariaLabel: "Annotate" },
      h("span", { className: "ed-gh", textContent: "Annotate" }),
      h(
        "div",
        { className: "ed-gtools" },
        mkTool("label", "Label", "label", "Click map to add a standalone label"),
        mkTool("callout", "Callout", "callout", "Click map to add a callout note with a draggable leader line"),
      ),
    ),
    h(
      "div",
      { className: "ed-tgroup", role: "group", ariaLabel: "Place" },
      h("span", { className: "ed-gh", textContent: "Place" }),
      h("div", { className: "ed-gtools" }, pinProxy, routeProxy, commentProxy),
    ),
  );
  const compSwitchBtn = h(
    "button",
    { type: "button", className: "ed-rail-switch", title: "Switch to Geometry tools to draw or edit borders", onclick: () => setMode("geometry") },
    h("strong", { textContent: "Edit borders" }),
    h("span", { textContent: "Geometry ↗" }),
  );
  const geoSwitchBtn = h(
    "button",
    { type: "button", className: "ed-rail-switch", title: "Switch to Compose mode to frame, paint factions, drag labels & callouts", onclick: () => setMode("compose") },
    h("strong", { textContent: "Style map" }),
    h("span", { textContent: "Compose ↗" }),
  );
  const rail = h("div", { className: "ed-palette ed-compose-palette", hidden: true }, railInner, compSwitchBtn);

  /* ── Quick Basemap cycle pill (top-right canvas view bar) ── */
  const BASEMAP_ORDER: BasemapStyle[] = ["default", "muted", "grayscale"];
  const BASEMAP_LABEL: Record<BasemapStyle, string> = { default: "Full", muted: "Muted", grayscale: "Grayscale" };
  const basemapVal = h("strong", { textContent: "Full" });
  const basemapBtn = h(
    "button",
    {
      type: "button",
      className: "ghost ed-bm-pill",
      title: "Cycle basemap treatment (Full colour / Muted / Grayscale)",
      dataset: { act: "basemap-cycle" },
      onclick: () => {
        const cur = hist.state.props.basemapStyle ?? "default";
        const next = BASEMAP_ORDER[(BASEMAP_ORDER.indexOf(cur) + 1) % BASEMAP_ORDER.length];
        const props = { ...hist.state.props };
        if (next === "default") delete props.basemapStyle;
        else {
          props.basemapStyle = next;
          if (next === "grayscale" && props.basemapBrightness === undefined) props.basemapBrightness = 1.04;
        }
        hist.apply("Basemap style", { ...hist.state, props }, "prop:basemapStyle");
        changed();
      },
    },
    "Basemap: ",
    basemapVal,
  );

  /* ── Floating top-left active tool sub-bar (Paint swatches / Frame controls) ── */
  const floatBar = h("div", { className: "ed-float-tl", hidden: true, role: "toolbar", ariaLabel: "Active Compose tool options" });

  /* ── Live WYSIWYG Unified Legend Card on the editor canvas ── */
  const canvasLegend = h("div", {
    className: "ed-canvas-legend",
    hidden: true,
    tabIndex: 0,
    role: "button",
    title: "Live legend preview — click to configure Legend & corner",
    onclick: () => {
      c.side.show(compose.mode === "compose" ? "compose" : "legend");
    },
    onkeydown: (e: KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        c.side.show(compose.mode === "compose" ? "compose" : "legend");
      }
    },
  });

  /* ── Context Inspector (top of Compose tab) ── */
  const ctxBox = h("div", { className: "ed-comp-card", dataset: { role: "compose-context" } });
  const paintBox = h("div", { className: "ed-comp-card", dataset: { role: "compose-paint" } });

  /* ── Base Map & Frame card ── */
  const bmStyleSel = h(
    "select",
    { name: "basemap-style", ariaLabel: "Basemap style" },
    h("option", { value: "default", textContent: "Full colour" }),
    h("option", { value: "muted", textContent: "Muted terrain" }),
    h("option", { value: "grayscale", textContent: "Grayscale" }),
  );
  bmStyleSel.addEventListener("change", () => {
    const v = bmStyleSel.value as BasemapStyle;
    const props = { ...hist.state.props };
    if (v === "default") delete props.basemapStyle;
    else {
      props.basemapStyle = v;
      if (v === "grayscale" && props.basemapBrightness === undefined) props.basemapBrightness = 1.04;
    }
    hist.apply("Basemap style", { ...hist.state, props }, "prop:basemapStyle");
    changed();
  });

  const bmBrightIn = h("input", { type: "range", min: "0.4", max: "1.6", step: "0.02", value: "1", ariaLabel: "Basemap brightness" });
  const bmBrightOut = h("output", { textContent: "100%" });
  bmBrightIn.addEventListener("input", () => {
    const n = Number(bmBrightIn.value);
    const props = { ...hist.state.props };
    if (Math.abs(n - 1) < 0.005) delete props.basemapBrightness;
    else props.basemapBrightness = Math.round(n * 100) / 100;
    hist.apply("Basemap brightness", { ...hist.state, props }, "prop:basemapBrightness");
    changed();
  });

  const blendSel = h(
    "select",
    { name: "fill-blend", ariaLabel: "Fill blend mode" },
    h("option", { value: "wash", textContent: "Wash (translucent)" }),
    h("option", { value: "tint", textContent: "Tint (vivid over linework)" }),
    h("option", { value: "multiply", textContent: "Multiply" }),
  );
  blendSel.addEventListener("change", () => {
    const v = blendSel.value as FillBlend;
    const props = { ...hist.state.props };
    if (v === "wash") delete props.fillBlend;
    else props.fillBlend = v;
    hist.apply("Fill blend", { ...hist.state, props }, "prop:fillBlend");
    changed();
  });

  const internalIn = h("input", { type: "checkbox", name: "internal-borders" });
  internalIn.addEventListener("change", () => {
    const props = { ...hist.state.props };
    if (internalIn.checked) props.internalBorders = true;
    else delete props.internalBorders;
    hist.apply("Internal borders", { ...hist.state, props }, "prop:internalBorders");
    changed();
  });

  const guidesIn = h("input", { type: "checkbox", checked: true, name: "compose-guides" });
  guidesIn.addEventListener("change", () => {
    compose.showGuides = guidesIn.checked;
    c.draw();
  });

  const frameInfo = h("p", { className: "muted small", textContent: "Automatic (fits parts + 15% margin)" });
  const setFrameViewBtn = h("button", {
    type: "button",
    className: "ghost tiny",
    textContent: "Frame current view",
    onclick: () => {
      const { w, h: hh } = size();
      const pad = 24;
      const f: [number, number, number, number] = [
        round(Math.max(-180, wx(pad))),
        round(Math.max(-89, wy(hh - pad))),
        round(Math.min(360, wx(w - pad))),
        round(Math.min(89, wy(pad))),
      ];
      if (!(f[2] > f[0] && f[3] > f[1])) return;
      hist.apply("Set custom frame", { ...hist.state, props: { ...hist.state.props, frame: f } });
      compose.sel = { kind: "frame" };
      changed();
    },
  });
  const clearFrameBtn = h("button", {
    type: "button",
    className: "ghost tiny",
    textContent: "Clear frame",
    onclick: () => {
      const props = { ...hist.state.props };
      delete props.frame;
      hist.apply("Clear custom frame", { ...hist.state, props });
      if (compose.sel?.kind === "frame") compose.sel = null;
      changed();
    },
  });

  const baseCard = h(
    "section",
    { className: "ed-comp-card" },
    h("h4", { className: "ed-sub", textContent: "Base map & frame" }),
    h("label", {}, "Basemap style", bmStyleSel),
    h("label", { className: "ed-fill" }, h("span", { className: "small" }, "Brightness"), bmBrightIn, bmBrightOut),
    h("label", {}, "Fill blend", blendSel),
    switchRow("Internal polity borders", internalIn, { help: "Thin dark ink between same-colour parts" }),
    switchRow("Show Compose guides", guidesIn, { help: "Frame box & live legend preview" }),
    frameInfo,
    h("div", { className: "row" }, setFrameViewBtn, clearFrameBtn),
  );

  /* ── Legend & Pin Presentation card ── */
  const legPosSel = h(
    "select",
    { name: "legend-pos", ariaLabel: "Legend corner" },
    h("option", { value: "left", textContent: "Left (default)" }),
    h("option", { value: "top-left", textContent: "Top-left" }),
    h("option", { value: "top-right", textContent: "Top-right" }),
    h("option", { value: "bottom-left", textContent: "Bottom-left" }),
    h("option", { value: "bottom-right", textContent: "Bottom-right" }),
  );
  legPosSel.addEventListener("change", () => {
    const v = legPosSel.value as LegendPosition;
    const props = { ...hist.state.props };
    if (v === "left") delete props.legendPosition;
    else props.legendPosition = v;
    hist.apply("Legend position", { ...hist.state, props }, "prop:legendPosition");
    changed();
  });

  const legUnifiedIn = h("input", { type: "checkbox", name: "legend-unified" });
  legUnifiedIn.addEventListener("change", () => {
    const props = { ...hist.state.props };
    if (legUnifiedIn.checked) props.legendUnified = true;
    else delete props.legendUnified;
    hist.apply("Unified legend", { ...hist.state, props }, "prop:legendUnified");
    changed();
  });

  const updatePinStyle = (patch: Partial<PinStyleDefaults>, label: string) => {
    const next: PinStyleDefaults = { ...(hist.state.props.pinStyle ?? {}), ...patch };
    for (const [k, v] of Object.entries(next)) if (v === undefined) delete (next as Record<string, unknown>)[k];
    const props = { ...hist.state.props };
    if (Object.keys(next).length) props.pinStyle = next;
    else delete props.pinStyle;
    hist.apply(label, { ...hist.state, props }, `prop:pinStyle:${label}`);
    changed();
  };

  const pinBadgeSel = h(
    "select",
    { name: "pin-badge", ariaLabel: "Pin badge theme" },
    h("option", { value: "classic", textContent: "Filled colour" }),
    h("option", { value: "contrast", textContent: "Elevated surface" }),
  );
  pinBadgeSel.addEventListener("change", () =>
    updatePinStyle({ badge: pinBadgeSel.value === "classic" ? undefined : "contrast" }, "Pin badge"),
  );

  const pinDynIn = h("input", { type: "checkbox", name: "pin-dynamic" });
  pinDynIn.addEventListener("change", () => updatePinStyle({ dynamic: pinDynIn.checked ? true : undefined }, "Pin dynamic sizing"));

  const pinLabelsIn = h("input", { type: "checkbox", name: "pin-show-labels" });
  pinLabelsIn.addEventListener("change", () => updatePinStyle({ showLabels: pinLabelsIn.checked ? true : undefined }, "Always show pin captions"));

  const pinNoClusterIn = h("input", { type: "checkbox", name: "pin-no-cluster" });
  pinNoClusterIn.addEventListener("change", () => updatePinStyle({ cluster: pinNoClusterIn.checked ? false : undefined }, "Pin clustering"));

  const pinScaleIn = h("input", { type: "range", min: "0.5", max: "2", step: "0.05", value: "1", ariaLabel: "Pin icon scale" });
  const pinScaleOut = h("output", { textContent: "100%" });
  pinScaleIn.addEventListener("input", () => {
    const sc = Number(pinScaleIn.value);
    updatePinStyle({ scale: Math.abs(sc - 1) < 0.01 ? undefined : Math.round(sc * 100) / 100 }, "Pin scale");
  });

  const legendPinCard = h(
    "section",
    { className: "ed-comp-card" },
    h("h4", { className: "ed-sub", textContent: "Legend & pins" }),
    h("label", {}, "Legend corner", legPosSel),
    switchRow("Unified legend card", legUnifiedIn, { help: "Combine colours & active pin symbols" }),
    h("label", {}, "Event icon style", pinBadgeSel),
    switchRow("Dynamic anti-overlap icons", pinDynIn, { help: "Scale icons with zoom & neighbor spacing" }),
    switchRow("Always-visible pin captions", pinLabelsIn),
    switchRow("Unclustered detail pins", pinNoClusterIn, { help: "Show every event marker separately" }),
    h("label", { className: "ed-fill" }, h("span", { className: "small" }, "Icon scale"), pinScaleIn, pinScaleOut),
  );

  /* ── Annotations list card ── */
  const annListEl = h("div", { className: "ed-comp-ann-list" });
  const annCard = h(
    "section",
    { className: "ed-comp-card" },
    h("div", { className: "ed-comp-card-head" }, h("h4", { className: "ed-sub", textContent: "Labels & callouts" })),
    annListEl,
  );

  const section = h("div", { className: "ed-comp-sec" }, ctxBox, paintBox, baseCard, legendPinCard, annCard);

  /* ── Context Inspector rendering ── */
  function renderContext(): void {
    const sel = compose.sel;
    if (!sel) {
      ctxBox.hidden = true;
      return;
    }
    if (sel.kind === "annotation") {
      const list = hist.state.props.annotations ?? [];
      const ann = list.find((a) => a.id === sel.id);
      if (!ann) {
        compose.sel = null;
        ctxBox.hidden = true;
        return;
      }
      ctxBox.hidden = false;
      const patchAnn = (patch: Partial<MapAnnotation>, label: string, isTyping = false) => {
        const next = (hist.state.props.annotations ?? []).map((a) => (a.id === ann.id ? { ...a, ...patch } : a));
        hist.apply(label, { ...hist.state, props: { ...hist.state.props, annotations: next } }, `ann:${ann.id}:${label}`);
        if (isTyping) typed();
        else changed();
      };
      const textIn = h("input", { type: "text", maxLength: ANNOTATION_TEXT_MAX, value: ann.text, dataset: { role: "ann-text" }, ariaLabel: "Label text" });
      textIn.addEventListener("input", () => patchAnn({ text: textIn.value.slice(0, ANNOTATION_TEXT_MAX) }, "text", true));
      const styleSel = h(
        "select",
        { ariaLabel: "Label style" },
        h("option", { value: "dark", textContent: "Surface pill" }),
        h("option", { value: "light", textContent: "Inverse pill" }),
        h("option", { value: "plain", textContent: "Plain text" }),
      );
      styleSel.value = ann.style ?? "dark";
      styleSel.addEventListener("change", () => patchAnn({ style: styleSel.value as LabelStyleVariant }, "style"));
      const tierSel = h(
        "select",
        { ariaLabel: "Size tier" },
        h("option", { value: "major", textContent: "Major" }),
        h("option", { value: "medium", textContent: "Medium" }),
        h("option", { value: "minor", textContent: "Minor" }),
      );
      tierSel.value = ann.tier ?? "medium";
      tierSel.addEventListener("change", () => patchAnn({ tier: tierSel.value as LabelTier }, "tier"));
      const leaderIn = h("input", { type: "checkbox", checked: !!ann.leader });
      leaderIn.addEventListener("change", () => {
        const on = leaderIn.checked;
        const dx = 42 / Math.max(1, c.cam.view.k);
        const dy = 26 / Math.max(1, c.cam.view.k * c.ky);
        const anchor: Position | undefined = on ? ann.anchor ?? [round(ann.at[0] - dx), round(ann.at[1] - dy)] : undefined;
        patchAnn({ leader: on || undefined, anchor }, "leader");
      });
      const resetAnchor = h("button", {
        type: "button",
        className: "ghost tiny",
        textContent: "Reset anchor",
        disabled: !ann.leader,
        onclick: () => {
          const dx = 42 / Math.max(1, c.cam.view.k);
          const dy = 26 / Math.max(1, c.cam.view.k * c.ky);
          patchAnn({ anchor: [round(ann.at[0] - dx), round(ann.at[1] - dy)] }, "reset-anchor");
        },
      });
      const delBtn = h("button", {
        type: "button",
        className: "ghost tiny danger",
        textContent: "Delete",
        onclick: () => {
          const next = (hist.state.props.annotations ?? []).filter((a) => a.id !== ann.id);
          hist.apply("Delete annotation", { ...hist.state, props: { ...hist.state.props, annotations: next.length ? next : undefined } });
          compose.sel = null;
          changed();
        },
      });
      ctxBox.replaceChildren(
        h("h4", { className: "ed-sub", textContent: ann.leader ? "Selected callout" : "Selected label" }),
        h("label", {}, "Text", textIn),
        h("div", { className: "ed-comp-grid2" }, h("label", {}, "Style", styleSel), h("label", {}, "Size", tierSel)),
        switchRow("Show leader line", leaderIn, { help: "Drag the anchor dot on canvas to move it" }),
        h("div", { className: "row" }, resetAnchor, delBtn),
      );
      return;
    }

    if (sel.kind === "pin-label") {
      const pin = c.pinsLayer.findById(sel.pinId);
      if (!pin) {
        compose.sel = null;
        ctxBox.hidden = true;
        return;
      }
      ctxBox.hidden = false;
      const ok = canEdit(pin);
      const patchPin = (mutate: (next: PinFeature) => void) => {
        if (!ok) return;
        const next = structuredClone(pin);
        mutate(next);
        void savePinFrom(next, false, () => {
          c.pinsLayer.refresh();
          c.lists.renderPinsList();
          sync();
        }).then((why) => {
          if (why) setMsg(why, "error");
          c.pinsLayer.refresh();
          c.lists.renderPinsList();
          sync();
        });
      };
      const styleSel = h(
        "select",
        { disabled: !ok, ariaLabel: "Pin label style" },
        h("option", { value: "", textContent: "Default (surface)" }),
        h("option", { value: "dark", textContent: "Surface pill" }),
        h("option", { value: "light", textContent: "Inverse pill" }),
        h("option", { value: "plain", textContent: "Plain text" }),
      );
      styleSel.value = pin.properties.labelStyle ?? "";
      styleSel.addEventListener("change", () =>
        patchPin((next) => {
          const v = styleSel.value;
          if (v === "dark" || v === "light" || v === "plain") next.properties.labelStyle = v;
          else delete next.properties.labelStyle;
        }),
      );
      const alwaysIn = h("input", { type: "checkbox", checked: pin.properties.labelAlways === true, disabled: !ok });
      alwaysIn.addEventListener("change", () =>
        patchPin((next) => {
          if (alwaysIn.checked) next.properties.labelAlways = true;
          else delete next.properties.labelAlways;
        }),
      );
      const resetPosBtn = h("button", {
        type: "button",
        className: "ghost tiny",
        textContent: "Reset position",
        disabled: !ok || !pin.properties.labelAt,
        onclick: () =>
          patchPin((next) => {
            delete next.properties.labelAt;
          }),
      });
      const editPinBtn = h("button", {
        type: "button",
        className: "ghost tiny",
        textContent: "Edit pin…",
        onclick: () => void c.pinTool.edit(pin),
      });
      ctxBox.replaceChildren(
        h("h4", { className: "ed-sub", textContent: "Selected pin label" }),
        h("p", { className: "muted small", textContent: `${pin.properties.name || "(unnamed)"} · ${kindInfo(pin.properties.kind).label}` }),
        h("label", {}, "Style", styleSel),
        switchRow("Always show label", alwaysIn, { help: "Drag this label on canvas to move it & draw a leader line" }),
        h("div", { className: "row" }, resetPosBtn, editPinBtn),
      );
      return;
    }

    if (sel.kind === "part-label") {
      const p = sel.part;
      if (p < 0 || p >= hist.state.parts.length) {
        compose.sel = null;
        ctxBox.hidden = true;
        return;
      }
      ctxBox.hidden = false;
      const ov = hist.state.labelOffsets?.[p] ?? null;
      const patchOffset = (fn: (cur: PartLabelOverride) => PartLabelOverride | null, label: string) => {
        const arr = Array.from({ length: hist.state.parts.length }, (_, i) => (hist.state.labelOffsets?.[i] ? { ...hist.state.labelOffsets[i]! } : null));
        arr[p] = fn({ ...(arr[p] ?? {}) });
        hist.apply(label, { ...hist.state, labelOffsets: arr.some(Boolean) ? arr : undefined }, `plo:${p}:${label}`);
        changed();
      };
      const lblIn = h("input", { type: "text", value: hist.state.labels[p] ?? "", placeholder: `Part ${p + 1} label`, ariaLabel: "Territory label" });
      lblIn.addEventListener("input", () => {
        const labels = [...hist.state.labels];
        labels[p] = lblIn.value.slice(0, 80);
        hist.apply("Part label", { ...hist.state, labels }, `part-label:${p}`);
        typed();
      });
      const styleSel = h(
        "select",
        { ariaLabel: "Label style" },
        h("option", { value: "dark", textContent: "Surface pill" }),
        h("option", { value: "light", textContent: "Inverse pill" }),
        h("option", { value: "plain", textContent: "Plain text" }),
      );
      styleSel.value = ov?.style ?? "dark";
      styleSel.addEventListener("change", () =>
        patchOffset((cur) => ({ ...cur, style: styleSel.value === "dark" ? undefined : (styleSel.value as LabelStyleVariant) }), "style"),
      );
      const tierSel = h(
        "select",
        { ariaLabel: "Size tier" },
        h("option", { value: "major", textContent: "Major" }),
        h("option", { value: "medium", textContent: "Medium" }),
        h("option", { value: "minor", textContent: "Minor" }),
      );
      tierSel.value = ov?.tier ?? "medium";
      tierSel.addEventListener("change", () =>
        patchOffset((cur) => ({ ...cur, tier: tierSel.value === "medium" ? undefined : (tierSel.value as LabelTier) }), "tier"),
      );
      const leaderIn = h("input", { type: "checkbox", checked: !!ov?.leader });
      leaderIn.addEventListener("change", () => {
        const auto = c.composeRender.partAutoAt(p);
        patchOffset((cur) => {
          if (leaderIn.checked) return { ...cur, leader: true, anchor: cur.anchor ?? auto ?? undefined };
          const copy = { ...cur };
          delete copy.leader;
          delete copy.anchor;
          return Object.keys(copy).length ? copy : null;
        }, "leader");
      });
      const resetBtn = h("button", {
        type: "button",
        className: "ghost tiny",
        textContent: "Reset position",
        disabled: !ov,
        onclick: () => patchOffset(() => null, "reset-pos"),
      });
      ctxBox.replaceChildren(
        h("h4", { className: "ed-sub", textContent: `Selected territory (Part ${p + 1})` }),
        h("label", {}, "Label", lblIn),
        h("div", { className: "ed-comp-grid2" }, h("label", {}, "Style", styleSel), h("label", {}, "Size", tierSel)),
        switchRow("Show leader line", leaderIn, { help: "Drag the label or its anchor dot on canvas" }),
        h("div", { className: "row" }, resetBtn),
      );
      return;
    }

    ctxBox.hidden = true;
  }

  function renderPaintSwatches(): void {
    const show = compose.tool === "paint" || compose.mode === "compose";
    paintBox.hidden = !show;
    if (!show) return;
    const p = hist.state.props;
    const entries: { key: number; label: string; color: string; stripe?: string }[] = [
      { key: OWN_COLOUR, label: p.colorLabel.trim() || "Default colour", color: p.color, stripe: p.colorStripe },
      ...p.legend.map((e, i) => ({ key: i, label: e.label.trim() || `Colour ${i + 1}`, color: e.color, stripe: e.stripeColor })),
    ];
    const grid = h(
      "div",
      { className: "ed-comp-swatches" },
      ...entries.map((e) => {
        const sw = h("i", { className: "ed-comp-sw-chip" });
        sw.style.background = swatchStyle(e.color, e.stripe);
        const active = compose.paintSwatch === e.key;
        const b = h(
          "button",
          {
            type: "button",
            className: "ghost tiny ed-comp-sw",
            ariaPressed: String(active),
            title: `Paint territories with ${e.label}`,
            onclick: () => {
              compose.paintSwatch = e.key;
              compose.tool = "paint";
              sync();
              c.draw();
            },
          },
          sw,
          h("span", { textContent: e.label }),
        );
        return b;
      }),
    );
    paintBox.replaceChildren(
      h(
        "div",
        { className: "ed-comp-card-head" },
        h("h4", { className: "ed-sub", textContent: "Faction swatches (Paint)" }),
        h("button", { type: "button", className: "ghost tiny", textContent: "+ Colour", onclick: () => c.addLegendEntry() }),
      ),
      grid,
    );
  }

  function renderAnnList(): void {
    const list = hist.state.props.annotations ?? [];
    if (!list.length) {
      annListEl.replaceChildren(h("p", { className: "muted small", textContent: "Use Label or Callout on the left rail to place standalone labels or leader-line notes." }));
      return;
    }
    annListEl.replaceChildren(
      ...list.map((a) => {
        const active = compose.sel?.kind === "annotation" && compose.sel.id === a.id;
        return h(
          "button",
          {
            type: "button",
            className: `ghost tiny ed-comp-ann-row${active ? " sel" : ""}`,
            onclick: () => {
              compose.sel = { kind: "annotation", id: a.id };
              sync();
              c.draw();
            },
          },
          icon(a.leader ? "callout" : "label"),
          h("span", { textContent: a.text }),
        );
      }),
    );
  }

  function setMode(mode: EditorMode): void {
    if (compose.mode === mode) return;
    compose.mode = mode;
    compose.drag = null;
    if (mode === "compose") {
      // End any open drawing or combine preview cleanly when entering Compose.
      c.gest.drawing = null;
      c.combineTool.close(true);
      c.setTool("select");
      c.side.show("compose");
      setMsg("Compose mode: drag labels & anchor dots, paint factions, or frame your detail view.");
    } else {
      compose.sel = null;
      c.side.show("parts");
      setMsg("Geometry mode: full border drawing, coast snapping, and vertex editing.");
    }
    sync();
    c.draw();
  }

  function renderFloatBar(): void {
    const isComp = compose.mode === "compose";
    const placeActive = c.pinTool.active() || c.routeTool.active() || c.commentTool.active();
    if (!isComp || placeActive) {
      floatBar.hidden = true;
      return;
    }
    if (compose.tool === "paint") {
      const s = hist.state;
      const items: { idx: number; color: string; stripe?: string; label: string }[] = [
        { idx: OWN_COLOUR, color: s.props.color, stripe: s.props.colorStripe, label: s.props.colorLabel?.trim() || s.props.name?.trim() || "Default" },
        ...s.props.legend.map((e, i) => ({ idx: i, color: e.color, stripe: e.stripeColor, label: e.label.trim() || `Colour ${i + 1}` })),
      ];
      floatBar.hidden = false;
      floatBar.replaceChildren(
        h("span", { className: "ed-float-lbl", textContent: "Paint:" }),
        ...items.map((it) => {
          const active = compose.paintSwatch === it.idx;
          const chip = h("span", { className: "ed-comp-sw-chip" });
          chip.style.background = swatchStyle(it.color, it.stripe);
          return h(
            "button",
            {
              type: "button",
              className: "ed-float-sw",
              ariaPressed: String(active),
              title: `Paint territories with ${it.label}`,
              onclick: () => {
                compose.paintSwatch = it.idx;
                sync();
              },
            },
            chip,
            h("span", { textContent: it.label }),
          );
        }),
        h("button", { type: "button", className: "ed-float-act", textContent: "+ Colour", title: "Add a new faction swatch", onclick: () => c.addLegendEntry() }),
      );
      return;
    }
    if (compose.tool === "frame") {
      const f = hist.state.props.frame;
      floatBar.hidden = false;
      floatBar.replaceChildren(
        h("span", { className: "ed-float-lbl", textContent: f ? `Frame: ${(f[2] - f[0]).toFixed(1)}° × ${(f[3] - f[1]).toFixed(1)}°` : "Frame: drag on map to set crop" }),
        h("button", { type: "button", className: "ed-float-act", textContent: "Frame view", onclick: () => setFrameViewBtn.click() }),
        ...(f ? [h("button", { type: "button", className: "ed-float-act", textContent: "Clear", onclick: () => clearFrameBtn.click() })] : []),
      );
      return;
    }
    floatBar.hidden = true;
  }

  function renderCanvasLegend(): void {
    const p = hist.state.props;
    if (!compose.showGuides) {
      canvasLegend.hidden = true;
      return;
    }
    const rows: { color: string; stripe?: string; label: string }[] = [];
    if (p.colorLabel?.trim()) rows.push({ color: p.color, stripe: p.colorStripe, label: p.colorLabel.trim() });
    for (const e of p.legend) if (e.label.trim()) rows.push({ color: e.color, stripe: e.stripeColor, label: e.label.trim() });
    const ownPins = c.lists.ownPinsNow();
    const kinds: PinKind[] = [];
    if (p.legendUnified) {
      for (const pin of ownPins) if (!kinds.includes(pin.properties.kind)) kinds.push(pin.properties.kind);
    }
    if (!rows.length && !kinds.length) {
      canvasLegend.hidden = true;
      return;
    }
    canvasLegend.hidden = false;
    canvasLegend.dataset.corner = p.legendPosition ?? "top-right";
    const title = p.legendTitle?.trim() || p.name?.trim() || "Legend";
    const ul = h("ul", {});
    for (const r of rows) {
      const sw = h("span", { className: "ed-leg-sw" });
      sw.style.background = swatchStyle(r.color, r.stripe);
      ul.append(h("li", {}, sw, h("span", { textContent: r.label })));
    }
    const partsOut: HTMLElement[] = [h("h4", { textContent: title })];
    if (rows.length) partsOut.push(ul);
    if (rows.length && kinds.length) partsOut.push(h("div", { className: "ed-leg-div" }));
    if (kinds.length) {
      const kul = h("ul", {});
      for (const k of kinds) {
        const ic = h("span", { className: "ed-leg-ic" }, pinIcon(k, 12));
        ic.style.borderColor = kindInfo(k).color;
        kul.append(h("li", {}, ic, h("span", { textContent: kindLabel(k, p.pinLegend) })));
      }
      partsOut.push(kul);
    }
    canvasLegend.replaceChildren(...partsOut);
  }

  function sync(): void {
    const isComp = compose.mode === "compose";
    btnGeo.setAttribute("aria-checked", String(!isComp));
    btnComp.setAttribute("aria-checked", String(isComp));
    c.palette.el.hidden = isComp;
    rail.hidden = !isComp;
    c.dlg.dataset.editorMode = compose.mode;

    const placeActive = c.pinTool.active() || c.routeTool.active() || c.commentTool.active();
    for (const [k, b] of composeBtns) b.setAttribute("aria-pressed", String(!placeActive && compose.tool === k));
    pinProxy.setAttribute("aria-pressed", String(c.pinTool.active()));
    routeProxy.setAttribute("aria-pressed", String(c.routeTool.active()));
    commentProxy.setAttribute("aria-pressed", String(c.commentTool.active()));

    const p = hist.state.props;
    const bmStyle = p.basemapStyle ?? "default";
    bmStyleSel.value = bmStyle;
    basemapVal.textContent = BASEMAP_LABEL[bmStyle];
    basemapBtn.setAttribute("aria-pressed", String(bmStyle !== "default"));
    const br = p.basemapBrightness ?? 1;
    bmBrightIn.value = String(br);
    bmBrightOut.value = `${Math.round(br * 100)}%`;
    blendSel.value = p.fillBlend ?? "wash";
    internalIn.checked = p.internalBorders === true;
    guidesIn.checked = compose.showGuides;
    frameInfo.textContent = p.frame
      ? `Custom crop: ${(p.frame[2] - p.frame[0]).toFixed(1)}° × ${(p.frame[3] - p.frame[1]).toFixed(1)}°`
      : "Automatic (fits parts + 15% margin)";
    clearFrameBtn.disabled = !p.frame;

    legPosSel.value = p.legendPosition ?? "left";
    legUnifiedIn.checked = p.legendUnified === true;
    const ps = p.pinStyle ?? {};
    pinBadgeSel.value = ps.badge ?? "classic";
    pinDynIn.checked = ps.dynamic === true;
    pinLabelsIn.checked = ps.showLabels === true;
    pinNoClusterIn.checked = ps.cluster === false;
    const sc = ps.scale ?? 1;
    pinScaleIn.value = String(sc);
    pinScaleOut.value = `${Math.round(sc * 100)}%`;

    // Skip rebuilding Context Inspector while user is typing inside it so focus stays rock solid.
    if (!ctxBox.contains(document.activeElement)) renderContext();
    renderPaintSwatches();
    renderAnnList();
    renderFloatBar();
    renderCanvasLegend();
  }

  function focusSelectedText(): void {
    const inp = ctxBox.querySelector<HTMLInputElement>('input[data-role="ann-text"]');
    inp?.focus();
    inp?.select();
  }

  return { modeSwitch, rail, geoSwitchBtn, floatBar, canvasLegend, basemapBtn, section, setMode, sync, focusSelectedText };
}
