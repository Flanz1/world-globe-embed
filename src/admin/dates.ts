/**
 * Dates on the admin page (see src/shared/timeline.ts): the From / Until fields of a region (editor side panel), a pin
 * and a route. A date is typed as a year ("412"), a year and month ("412-3") or a year, month and day ("412-3-14");
 * with the slot's timeline at hand the field offers its named dates and says how the date reads in the slot's
 * calendar. The slot's own Timeline settings are in timeline-settings.ts.
 */
import { calendarProblem, checkDates, dateText, formatDate, isYear, parseDate, rangeText, type Calendar, type Dated } from "../shared/timeline.ts";
import { h } from "./dom.ts";

/** A typed date: undefined when blank, NaN when it isn't one. The name is from when every date was a whole year. */
export function yearValue(text: string): number | undefined {
  if (!text.trim()) return undefined;
  return parseDate(text) ?? NaN;
}

/** What to type, for hints and errors. */
export const DATE_HOW = "a year (412), or year-month-day (412-3-14; negative years for before year 0)";

/** Why the dates can't be saved, or "" when they can. `cal` (the slot's timeline) also checks them against its months. */
export function datesProblem(d: { from?: number; to?: number }, cal?: Calendar | null): string {
  if (Number.isNaN(d.from) || Number.isNaN(d.to)) return `Type ${DATE_HOW}.`;
  const p = checkDates(d, "x");
  if (p.length) return `"Until" must come after "From": it's the first date it no longer exists.`;
  return (isYear(d.from) && calendarProblem(d.from, cal)) || (isYear(d.to) && calendarProblem(d.to, cal)) || "";
}

let lists = 0;
/** A <datalist> of the timeline's dates (typed form, with how each reads), or null when it has none. Put it in the page and point inputs at its id. */
export function dateList(cal: Calendar | null | undefined): HTMLDataListElement | null {
  if (!cal?.dates?.length) return null;
  const el = h("datalist", { id: `date-list-${++lists}` });
  for (const d of cal.dates) el.append(h("option", { value: dateText(d.at), label: formatDate(d.at, cal) }));
  return el;
}

/** A date field: plain text (see DATE_HOW), offering the timeline's dates when `list` is given. */
export function dateInput(name: string, label: string, v: number | undefined, o: { disabled?: boolean; placeholder?: string; list?: HTMLDataListElement | null } = {}): HTMLInputElement {
  const i = h("input", { type: "text", autocomplete: "off", name, value: isYear(v) ? dateText(v) : "", disabled: !!o.disabled, placeholder: o.placeholder ?? "", ariaLabel: label, size: 8 });
  if (o.list) i.setAttribute("list", o.list.id);
  return i;
}

/** The From / Until pair. `onInput` runs on every change; `read()` gives the values (NaN for a bad one). `calendar` is the slot's timeline, when it has one. */
export function datesFields(initial: Dated, opts: { disabled?: boolean; onInput?: () => void; what?: string; calendar?: Calendar | null } = {}): {
  el: HTMLElement;
  read(): { from?: number; to?: number };
  set(d: Dated): void;
  problem(): string;
} {
  const cal = opts.calendar ?? null;
  const list = dateList(cal);
  const from = dateInput("from", "From date", initial.from, { disabled: opts.disabled, placeholder: "Any", list });
  const to = dateInput("to", "Until date (not included)", initial.to, { disabled: opts.disabled, placeholder: "Any", list });
  // Not class "error": forms look up their own message as the first ".error" in them (pins.ts).
  const err = h("span", { className: "small dates-error", role: "alert" });
  err.style.color = "var(--md-sys-color-error)";
  // How the typed dates read in the slot's calendar ("14 Frostmoon 412 AR–The Sundering").
  const reads = h("span", { className: "muted small", ariaLive: "polite", dataset: { role: "dates-read" } });
  const read = () => ({ from: yearValue(from.value), to: yearValue(to.value) });
  const problem = () => datesProblem(read(), cal);
  const show = () => {
    const why = problem();
    err.textContent = why;
    const text = why ? "" : rangeText(read(), cal);
    reads.textContent = text ? `Shows ${text}.` : "";
  };
  for (const i of [from, to])
    i.addEventListener("input", () => {
      show();
      opts.onInput?.();
    });
  const el = h(
    "fieldset",
    { className: "pv-travel ed-dates", dataset: { dates: "" } },
    h("legend", { textContent: "Dates" }),
    h("p", { className: "muted small", textContent: `When ${opts.what ?? "it"} exists. Embeds of a slot with a timeline show it only then. Type ${DATE_HOW}; leave one empty for no limit.` }),
    h("div", { className: "row" }, h("label", { className: "grow" }, "From", from), h("label", { className: "grow" }, "Until (not included)", to)),
    reads,
    err,
    list,
  );
  show();
  return {
    el,
    read,
    set(d) {
      from.value = isYear(d.from) ? dateText(d.from) : "";
      to.value = isYear(d.to) ? dateText(d.to) : "";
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
