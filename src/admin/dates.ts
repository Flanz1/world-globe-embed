/**
 * Years on the admin page (see src/shared/timeline.ts): the From / To fields of a region (editor side panel) and a
 * pin (Pins tab form), and the slot's Timeline settings on the slot settings page (a folded row of its Scale and travel group).
 */
import { checkDates, checkTimeline, isYear, TIMELINE_LABEL_MAX, type Dated, type SlotTimeline } from "../shared/timeline.ts";
import { h, switchRow } from "./dom.ts";

/** A typed year: undefined when blank, NaN when it isn't a whole year in range. */
export function yearValue(text: string): number | undefined {
  const t = text.trim().replace(/^−/, "-");
  if (!t) return undefined;
  if (!/^[-+]?\d+$/.test(t)) return NaN;
  const n = Number(t);
  return isYear(n) ? n : NaN;
}

/** Why the dates can't be saved, or "" when they can. */
export function datesProblem(d: { from?: number; to?: number }): string {
  if (Number.isNaN(d.from) || Number.isNaN(d.to)) return "Years are whole numbers (negative for before year 0).";
  const p = checkDates(d, "x");
  return p.length ? `"To" must come after "From": it's the first year it no longer exists.` : "";
}

/** The From / To pair. `onInput` runs on every change; `read()` gives the values (NaN for a bad one). */
export function datesFields(initial: Dated, opts: { disabled?: boolean; onInput?: () => void; what?: string } = {}): {
  el: HTMLElement;
  read(): { from?: number; to?: number };
  set(d: Dated): void;
  problem(): string;
} {
  const mk = (name: string, label: string, v: number | undefined) =>
    h("input", { type: "text", inputMode: "numeric", autocomplete: "off", name, value: isYear(v) ? String(v) : "", disabled: !!opts.disabled, placeholder: "Any", ariaLabel: label, size: 8 });
  const from = mk("from", "From year", initial.from);
  const to = mk("to", "Until year (not included)", initial.to);
  // Not class "error": forms look up their own message as the first ".error" in them (pins.ts).
  const err = h("span", { className: "small dates-error", role: "alert" });
  err.style.color = "var(--md-sys-color-error)";
  const read = () => ({ from: yearValue(from.value), to: yearValue(to.value) });
  const problem = () => datesProblem(read());
  const show = () => (err.textContent = problem());
  for (const i of [from, to])
    i.addEventListener("input", () => {
      show();
      opts.onInput?.();
    });
  const el = h(
    "fieldset",
    { className: "pv-travel ed-dates", dataset: { dates: "" } },
    h("legend", { textContent: "Dates" }),
    h("p", { className: "muted small", textContent: `The years ${opts.what ?? "it"} exists. Embeds of a slot with a timeline show it only then. Leave a year empty for no limit.` }),
    h("div", { className: "row" }, h("label", { className: "grow" }, "From", from), h("label", { className: "grow" }, "Until (not included)", to)),
    err,
  );
  return {
    el,
    read,
    set(d) {
      from.value = isYear(d.from) ? String(d.from) : "";
      to.value = isYear(d.to) ? String(d.to) : "";
      show();
    },
    problem,
  };
}

/** Writes from/to into `p` (deleting a blank one). Call only when datesProblem is "". */
export function applyDates(p: Dated, d: { from?: number; to?: number }): void {
  if (isYear(d.from)) p.from = d.from;
  else delete p.from;
  if (isYear(d.to)) p.to = d.to;
  else delete p.to;
}

/** The slot's Timeline settings: a folded row ("Timeline · Off" or the years) of the slot settings page, placed after `anchor`. */
export function timelineFields(anchor: HTMLElement, onInput: () => void): {
  set(t: SlotTimeline | undefined): void;
  value(): { timeline: SlotTimeline | null; problem: string };
} {
  const on = h("input", { type: "checkbox", className: "md-switch", role: "switch", name: "timeline-on" });
  const num = (name: string, label: string) => h("input", { type: "text", inputMode: "numeric", autocomplete: "off", name, ariaLabel: label, size: 8 });
  const start = num("timeline-start", "Timeline start year");
  const end = num("timeline-end", "Timeline end year");
  const year = num("timeline-year", "Year embeds start at");
  const label = h("input", { type: "text", maxLength: TIMELINE_LABEL_MAX, name: "timeline-label", placeholder: "e.g. AR", ariaLabel: "Era label", size: 8 });
  const hint = h("span", { className: "muted small", ariaLive: "polite" });
  const state = h("span", { className: "sp-state" });
  const body = h(
    "div",
    { className: "pv-tl" },
    h("div", { className: "row" }, h("label", { className: "grow" }, "Start", start), h("label", { className: "grow" }, "End", end)),
    h("div", { className: "row" }, h("label", { className: "grow" }, "Starts at", year), h("label", { className: "grow" }, "Era label", label)),
  );
  const box = h(
    "details",
    { className: "sp-more", id: "pv-timeline" },
    h("summary", {}, h("span", { className: "sp-l", textContent: "Timeline" }), state),
    h("div", { className: "sp-more-body" }, switchRow("Year slider", on, { help: "Maps and pins with dates show only in their years; readers move a slider." }), body, hint),
  );
  anchor.after(box);
  const read = (): { timeline: SlotTimeline | null; problem: string } => {
    if (!on.checked) return { timeline: null, problem: "" };
    const s = yearValue(start.value);
    const e = yearValue(end.value);
    const y = yearValue(year.value) ?? s;
    if (s === undefined || e === undefined || Number.isNaN(s) || Number.isNaN(e) || Number.isNaN(y)) return { timeline: null, problem: "Give the timeline a start and an end year (whole numbers, negative for before year 0)." };
    const t: SlotTimeline = { start: s, end: e, year: y!, ...(label.value.trim() ? { label: label.value.trim().slice(0, TIMELINE_LABEL_MAX) } : {}) };
    const p = checkTimeline(t, "x");
    return p.length ? { timeline: null, problem: "The start must come before the end, and the year embeds start at must lie between them." } : { timeline: t, problem: "" };
  };
  const describe = () => {
    body.hidden = !on.checked;
    const v = read();
    hint.classList.toggle("error", !!v.problem);
    hint.textContent = v.problem || (on.checked ? "Embeds get a year slider when something they show has dates (?timeline=0 hides it, ?year= picks the start year)." : "Off: dates are ignored unless an embed has ?year=.");
    state.textContent = v.problem ? "Needs a look" : v.timeline ? `${v.timeline.start} to ${v.timeline.end}${v.timeline.label ? ` ${v.timeline.label}` : ""}` : "Off";
    // A problem must not hide in a folded row.
    if (v.problem) box.open = true;
  };
  for (const i of [on, start, end, year, label])
    i.addEventListener("input", () => {
      describe();
      onInput();
    });
  return {
    set(t) {
      on.checked = !!t;
      start.value = t ? String(t.start) : "";
      end.value = t ? String(t.end) : "";
      year.value = t ? String(t.year) : "";
      label.value = t?.label ?? "";
      describe();
    },
    value: read,
  };
}

/** Whether two saved timelines are the same (for "Nothing changed."). */
export const sameTimeline = (a: SlotTimeline | null | undefined, b: SlotTimeline | null | undefined): boolean =>
  !a || !b ? !a === !b : a.start === b.start && a.end === b.end && a.year === b.year && (a.label ?? "") === (b.label ?? "");
