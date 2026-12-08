/**
 * The slot settings page's form (`#maps/slot/<slug>`, markup in admin/index.html, opened by base-maps.ts): the real viewer
 * (preview/?map=<id>) in a same-origin iframe on one side, the settings on the other, three groups with the label left
 * and the control right. Changing a setting adjusts the preview live with postMessage; nothing reaches the live embed
 * until *Save to slot*, which hands the values to `save`. The unsaved-changes bar (Undo changes · Save to slot) shows
 * only while the values differ from what the slot has.
 */
import type { PreviewMessage } from "../viewer/contract.ts";
import type { MapMeta, Slot, TravelSpeed, ViewMode } from "../shared/types.ts";
import { DEFAULT_VIEW } from "../shared/types.ts";
import type { SlotTimeline } from "../shared/timeline.ts";
import { timelineFields } from "./timeline-settings.ts";
import { EARTH_RADIUS_KM, KM_PER_MI, MAX_KM_PER_DAY, MAX_RADIUS_KM, MIN_KM_PER_DAY, MIN_RADIUS_KM, TRAVEL_PRESETS, cleanTravel, formatLength, validKmPerDay, validRadius, type DistUnit } from "../shared/measure.ts";

/** What *Save to slot* writes into the slot. */
export interface SlotPatch {
  map: string;
  view: ViewMode;
  north: number;
  south: number;
  pole: string;
  shift: number;
  radius: number;
  travel: TravelSpeed[];
  timeline: SlotTimeline | null;
}

export interface SlotSettings {
  /** Fills the form from a slot and starts the preview. The saved values become the baseline for the unsaved-changes bar. */
  open(slug: string, slot: Slot): void;
  /** Stops the preview (and forgets the form). */
  close(): void;
  /** Whether the form differs from what the slot has. */
  dirty(): boolean;
  /** The saved values changed (after a save): the form now matches them. */
  markSaved(saved: string, patch: SlotPatch): void;
  /** The base maps changed: refreshes the Base map choice, keeping the picked one. */
  setMaps(maps: MapMeta[]): void;
}

export interface SlotSettingsDeps {
  maps: () => MapMeta[];
  /** Called with the values when Save to slot is pressed. */
  save: (slug: string, patch: SlotPatch) => void;
}

const SITE = new URL("../", location.href);
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Degrees rounded to 2 decimals and kept within ±180. */
export function roundShift(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.round(Math.max(-180, Math.min(180, v)) * 100) / 100;
}

/** The world radius typed in, in km: 0 when blank (no ruler in the embed), NaN when it isn't a usable size. */
export function radiusKm(text: string, unit: DistUnit): number {
  if (text.trim() === "") return 0;
  const v = Number(text) * (unit === "mi" ? KM_PER_MI : 1);
  const km = Math.round(v * 10) / 10;
  return validRadius(km) ? km : NaN;
}

/** Padding (split evenly) that keeps a base map wider than 2:1 in proportion on the sphere. */
export function fitPadding(aspect: number): number {
  return aspect > 2 ? Math.round(((1 - 2 / aspect) / 2) * 1000) / 10 : 0;
}

export function initSlotSettings(deps: SlotSettingsDeps): SlotSettings {
  const frame = $<HTMLIFrameElement>("pv-frame");
  const mapSel = $<HTMLSelectElement>("pv-map");
  const north = $<HTMLInputElement>("pv-north");
  const south = $<HTMLInputElement>("pv-south");
  const northV = $<HTMLOutputElement>("pv-north-v");
  const southV = $<HTMLOutputElement>("pv-south-v");
  const pole = $<HTMLInputElement>("pv-pole");
  const grid = $<HTMLInputElement>("pv-grid");
  const fit = $<HTMLButtonElement>("pv-fit");
  const save = $<HTMLButtonElement>("pv-save");
  const undo = $<HTMLButtonElement>("pv-undo");
  const bar = $<HTMLElement>("pv-bar");
  const hint = $<HTMLParagraphElement>("pv-hint");
  const note = $<HTMLParagraphElement>("pv-note");
  const shift = $<HTMLInputElement>("pv-shift");
  const shiftN = $<HTMLInputElement>("pv-shift-n");
  const radius = $<HTMLInputElement>("pv-radius");
  const radiusUnit = $<HTMLSelectElement>("pv-radius-unit");
  const radiusHint = $<HTMLElement>("pv-radius-hint");
  const earth = $<HTMLButtonElement>("pv-earth");
  const travelBox = $<HTMLFieldSetElement>("pv-travel");
  const travelDet = $<HTMLDetailsElement>("pv-travel-det");
  const travelCount = $<HTMLElement>("pv-travel-count");
  const travelHint = $<HTMLElement>("pv-travel-hint");
  const viewBtns = [$<HTMLButtonElement>("pv-view-globe"), $<HTMLButtonElement>("pv-view-flat")];

  let slug: string | null = null;
  let view: ViewMode = "globe";
  /** What the form held when it was filled (or last saved), as JSON: the unsaved-changes bar compares against it. */
  let baseline = "";

  function showView(): void {
    for (const b of viewBtns) {
      const on = b.dataset.view === view;
      b.className = on ? "" : "ghost";
      b.setAttribute("aria-pressed", String(on));
    }
  }

  // The timeline and calendar (src/admin/timeline-settings.ts): built here, after the travel speeds.
  const timelineUi = timelineFields(travelDet, () => describeRadius());
  const TRAVEL_ROWS = [
    ...TRAVEL_PRESETS.map((t) => ({ ...t, on: $<HTMLInputElement>(`pv-tr-${t.id}`), km: $<HTMLInputElement>(`pv-tr-${t.id}-km`), name: null as HTMLInputElement | null })),
    { id: "custom", label: "Custom", kmPerDay: 50, on: $<HTMLInputElement>("pv-tr-custom"), km: $<HTMLInputElement>("pv-tr-custom-km"), name: $<HTMLInputElement>("pv-tr-custom-name") },
  ];

  /** The ticked travel speeds; `bad` is true when a ticked row has no usable speed or name. */
  function travelValue(): { list: TravelSpeed[]; bad: boolean } {
    const list: TravelSpeed[] = [];
    let bad = false;
    for (const r of TRAVEL_ROWS) {
      if (!r.on.checked) continue;
      const label = r.name ? r.name.value.trim() : r.label;
      const kmPerDay = Number(r.km.value);
      if (!label || r.km.value.trim() === "" || !validKmPerDay(kmPerDay)) bad = true;
      else list.push({ label, kmPerDay });
    }
    return { list, bad };
  }

  /** Fills the rows from a slot's saved speeds: presets by name, the first other one as the custom row. */
  function setTravel(saved: unknown): void {
    const list = cleanTravel(saved);
    for (const r of TRAVEL_ROWS) {
      const hit = r.name ? list.find((t) => !TRAVEL_PRESETS.some((p) => p.label === t.label)) : list.find((t) => t.label === r.label);
      r.on.checked = !!hit;
      r.km.value = String(hit?.kmPerDay ?? r.kmPerDay);
      if (r.name) r.name.value = hit?.label ?? "";
    }
  }

  const values = () => {
    const r = radiusKm(radius.value, radiusUnit.value as DistUnit);
    return { north: Number(north.value), south: Number(south.value), pole: pole.value, shift: roundShift(Number(shift.value)), radius: Number.isNaN(r) ? 0 : r, travel: travelValue().list };
  };

  /** Everything Save to slot would write, plus what stops it (a bad radius, speed or timeline). */
  function snapshot(): { patch: SlotPatch; problem: boolean } {
    const v = values();
    const r = radiusKm(radius.value, radiusUnit.value as DistUnit);
    const tl = timelineUi.value();
    const noRadius = !r || Number.isNaN(r);
    return {
      patch: { map: mapSel.value, view, north: v.north, south: v.south, pole: v.pole, shift: v.shift, radius: v.radius, travel: v.travel, timeline: tl.timeline },
      problem: Number.isNaN(r) || (!noRadius && travelValue().bad) || !!tl.problem,
    };
  }
  const key = (s: { patch: SlotPatch; problem: boolean }) => JSON.stringify(s);

  /** The bar shows while the form differs from the baseline; Save waits for values that can be saved. */
  function refreshBar(): void {
    const s = snapshot();
    const changed = !!slug && key(s) !== baseline;
    bar.hidden = !changed;
    save.disabled = s.problem;
  }

  function describeRadius(): void {
    const r = radiusKm(radius.value, radiusUnit.value as DistUnit);
    radiusHint.classList.toggle("error", Number.isNaN(r));
    radiusHint.textContent = Number.isNaN(r)
      ? `Enter a radius between ${MIN_RADIUS_KM.toLocaleString()} and ${MAX_RADIUS_KM.toLocaleString()} km.`
      : r
        ? `Circumference ${formatLength(2 * Math.PI * r, radiusUnit.value as DistUnit)}. Readers get a ruler (distance and area) in every embed of this slot.`
        : "Leave empty for no ruler. Earth's radius is 6,371 km.";
    const noRadius = !r || Number.isNaN(r);
    travelBox.disabled = noRadius;
    const tv = travelValue();
    const badTravel = !noRadius && tv.bad;
    travelHint.classList.toggle("error", badTravel);
    travelHint.textContent = noRadius
      ? "Set a world radius first to use travel speeds."
      : badTravel
        ? `Give each ticked speed a name and between ${MIN_KM_PER_DAY} and ${MAX_KM_PER_DAY.toLocaleString()} km per day.`
        : "Readers pick one on the ruler and see the travel time for the distance they measure.";
    travelCount.textContent = noRadius ? "Needs a world radius" : `${tv.list.length} of ${TRAVEL_ROWS.length} on`;
    // A problem must not hide in a folded row.
    if (badTravel) travelDet.open = true;
    refreshBar();
  }

  function describe(): void {
    describeRadius();
    northV.value = `${north.value}%`;
    southV.value = `${south.value}%`;
    const m = deps.maps().find((x) => x.id === mapSel.value);
    if (!m) return void (hint.textContent = "");
    const band = 100 - Number(north.value) - Number(south.value);
    const ideal = 200 / m.aspect; // band height (in %) that keeps the map undistorted
    const stretch = ideal / band;
    const padded = Number(north.value) + Number(south.value) > 0;
    hint.textContent =
      `${m.width}×${m.height} (${m.aspect.toFixed(2)}:1). ` +
      (Math.abs(stretch - 1) < 0.03
        ? "Shown in correct proportions."
        : stretch < 1
          ? `Stretched ${Math.round((1 / stretch - 1) * 100)}% north–south. More padding fixes it.`
          : `Squashed ${Math.round((1 - 1 / stretch) * 100)}% north–south.${padded ? " Less padding fixes it." : ""}`);
  }

  function send(): void {
    describe();
    const msg: PreviewMessage = { type: "wge-preview", ...values(), grid: grid.checked };
    frame.contentWindow?.postMessage(msg, SITE.origin);
  }

  function load(): void {
    const q = new URLSearchParams({
      map: mapSel.value,
      view,
      north: north.value,
      south: south.value,
      pole: pole.value,
      shift: shift.value,
      radius: String(values().radius),
      ...(values().travel.length ? { travel: JSON.stringify(values().travel) } : {}),
      grid: grid.checked ? "1" : "0",
      rotate: "0",
    });
    frame.src = new URL(`preview/?${q}`, SITE).href;
    describe();
  }

  north.addEventListener("input", send);
  south.addEventListener("input", send);
  pole.addEventListener("input", send);
  shift.addEventListener("input", () => {
    shiftN.value = String(roundShift(Number(shift.value)));
    send();
  });
  // Typing: update live while the number is valid, tidy it up (clamp, 2 decimals) when leaving the field.
  shiftN.addEventListener("input", () => {
    if (shiftN.value.trim() === "" || !Number.isFinite(Number(shiftN.value))) return;
    shift.value = String(roundShift(Number(shiftN.value)));
    send();
  });
  shiftN.addEventListener("change", () => {
    const v = roundShift(Number(shiftN.value));
    shiftN.value = String(v);
    shift.value = String(v);
    send();
  });
  grid.addEventListener("change", send);
  radius.addEventListener("input", send);
  for (const r of TRAVEL_ROWS) for (const el of [r.on, r.km, r.name]) el?.addEventListener("input", send);
  radiusUnit.addEventListener("change", () => {
    // Keep the same size: convert what's typed into the other unit.
    const km = radiusKm(radius.value, radiusUnit.value === "mi" ? "km" : "mi");
    if (km) radius.value = String(Math.round((radiusUnit.value === "mi" ? km / KM_PER_MI : km) * 100) / 100);
    send();
  });
  earth.addEventListener("click", () => {
    radius.value = String(radiusUnit.value === "mi" ? Math.round((EARTH_RADIUS_KM / KM_PER_MI) * 100) / 100 : EARTH_RADIUS_KM);
    send();
  });
  // The globe and the flat map are different viewers, so switching reloads the iframe (with the current settings).
  for (const b of viewBtns)
    b.addEventListener("click", () => {
      const v: ViewMode = b.dataset.view === "flat" ? "flat" : "globe";
      if (v === view) return;
      view = v;
      showView();
      load();
    });
  mapSel.addEventListener("change", load);
  fit.addEventListener("click", () => {
    const m = deps.maps().find((x) => x.id === mapSel.value);
    if (!m) return;
    const p = fitPadding(m.aspect);
    north.value = south.value = String(p);
    send();
  });
  save.addEventListener("click", () => {
    if (!slug) return;
    const s = snapshot();
    if (s.problem) return;
    deps.save(slug, s.patch);
  });

  /** Fills every control from a slot (the values the form starts from, or goes back to on Undo). */
  function fill(s: Slot): void {
    shift.value = shiftN.value = String(roundShift(s.shift ?? DEFAULT_VIEW.shift));
    north.value = String(s.north ?? DEFAULT_VIEW.north);
    south.value = String(s.south ?? DEFAULT_VIEW.south);
    pole.value = s.pole && /^#[0-9a-f]{6}$/i.test(s.pole) ? s.pole : DEFAULT_VIEW.pole;
    radiusUnit.value = "km";
    radius.value = s.radius ? String(s.radius) : "";
    // The folded rows start folded each time the page opens.
    travelDet.open = false;
    document.getElementById("pv-timeline")?.removeAttribute("open");
    setTravel(s.travel);
    timelineUi.set(s.timeline);
    grid.checked = s.grid ?? false;
    view = s.view === "flat" ? "flat" : "globe";
    showView();
    const maps = deps.maps();
    mapSel.replaceChildren(...maps.map((m) => Object.assign(document.createElement("option"), { value: m.id, textContent: m.name, selected: m.id === s.map })));
    // A slot may name a base map that's gone; keep it choosable so the form still shows what the slot has.
    if (!maps.some((m) => m.id === s.map)) mapSel.prepend(Object.assign(document.createElement("option"), { value: s.map, textContent: s.map, selected: true }));
    mapSel.value = s.map;
  }

  let from: Slot | null = null;
  undo.addEventListener("click", () => {
    if (!from) return;
    fill(from);
    baseline = key(snapshot());
    load();
  });

  return {
    open(next, slot) {
      slug = next;
      from = slot;
      fill(slot);
      note.textContent = "Save to slot commits the base map, default view, padding, prime meridian, world radius, travel speeds and timeline to this slot. Dragging and zooming here don't change the embed's starting view.";
      baseline = key(snapshot());
      load();
    },
    close() {
      slug = null;
      from = null;
      frame.src = "about:blank";
      bar.hidden = true;
    },
    dirty: () => !!slug && key(snapshot()) !== baseline,
    markSaved(saved, patch) {
      // Another slot was opened while this one saved: its form and baseline are not this save's to change.
      if (saved !== slug) return;
      from = { ...(from ?? { map: patch.map }), map: patch.map, view: patch.view, north: patch.north, south: patch.south, pole: patch.pole, shift: patch.shift, radius: patch.radius, travel: patch.travel, timeline: patch.timeline ?? undefined };
      // What was saved is the new baseline; edits made while it saved stay unsaved.
      baseline = key({ patch, problem: false });
      refreshBar();
    },
    setMaps(maps) {
      const keep = mapSel.value;
      mapSel.replaceChildren(...maps.map((m) => Object.assign(document.createElement("option"), { value: m.id, textContent: m.name, selected: m.id === keep })));
      if (keep && !maps.some((m) => m.id === keep)) mapSel.prepend(Object.assign(document.createElement("option"), { value: keep, textContent: keep, selected: true }));
      mapSel.value = keep;
      if (slug) describe();
    },
  };
}
