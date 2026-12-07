/**
 * The slot's Timeline settings on the slot settings page (a folded row of its Scale and travel group; see
 * src/shared/timeline.ts): the world's calendar (its months, what follows a year, how dates are written) and the
 * timeline itself, a list of dates readers scroll through in the slot's embeds, each with an optional name of its own,
 * plus the date embeds open at. Everything is edited here and saved with the slot.
 */
import {
  calendarProblem,
  checkTimeline,
  DATE_FORMAT_MAX,
  DATE_NAME_MAX,
  DATE_PART_MAX,
  dateOf,
  dateParts,
  dateText,
  defaultFormats,
  formatDate,
  isYear,
  MONTH_NAME_MAX,
  MONTHS_MAX,
  TIMELINE_DATES_MAX,
  TIMELINE_LABEL_MAX,
  writeDate,
  type CalendarMonth,
  type DateFormats,
  type SlotTimeline,
  type TimelineDate,
} from "../shared/timeline.ts";
import { DATE_HOW, yearValue } from "./dates.ts";
import { h, switchRow } from "./dom.ts";

/** Earth's months, for worlds that keep them (February with its leap day). */
const GREGORIAN: CalendarMonth[] = [
  ["January", 31],
  ["February", 29],
  ["March", 31],
  ["April", 30],
  ["May", 31],
  ["June", 30],
  ["July", 31],
  ["August", 31],
  ["September", 30],
  ["October", 31],
  ["November", 30],
  ["December", 31],
].map(([name, days]) => ({ name: name as string, days: days as number }));

type MonthRow = { el: HTMLElement; n: HTMLElement; name: HTMLInputElement; days: HTMLInputElement };
type DateRow = { el: HTMLElement; at: HTMLInputElement; name: HTMLInputElement };

/** The slot's Timeline settings: a folded row ("Timeline · Off" or what it has), placed after `anchor`. */
export function timelineFields(anchor: HTMLElement, onInput: () => void): {
  set(t: SlotTimeline | undefined): void;
  value(): { timeline: SlotTimeline | null; problem: string };
} {
  const on = h("input", { type: "checkbox", className: "md-switch", role: "switch", name: "timeline-on" });
  const label = h("input", { type: "text", maxLength: TIMELINE_LABEL_MAX, name: "timeline-label", placeholder: "e.g. AR", ariaLabel: "What follows a year", size: 8 });
  const year = h("input", { type: "text", autocomplete: "off", name: "timeline-year", ariaLabel: "Date embeds open at", size: 8 });
  const hint = h("span", { className: "muted small", ariaLive: "polite", dataset: { role: "timeline-hint" } });
  const state = h("span", { className: "sp-state" });

  const changed = (): void => {
    describe();
    onInput();
  };
  const remove = (what: string, go: () => void) => h("button", { type: "button", className: "ghost text tl-x", textContent: "×", ariaLabel: `Remove ${what}`, title: `Remove ${what}`, onclick: go });

  /* ── Months ── */
  let months: MonthRow[] = [];
  const monthList = h("div", { className: "tl-rows", dataset: { role: "timeline-months" } });
  const monthRow = (m?: CalendarMonth): MonthRow => {
    const row: MonthRow = {
      n: h("span", { className: "tl-n muted small" }),
      name: h("input", { type: "text", maxLength: MONTH_NAME_MAX, name: "timeline-month", placeholder: "Month name", value: m?.name ?? "", ariaLabel: "Month name" }),
      days: h("input", { type: "text", inputMode: "numeric", autocomplete: "off", name: "timeline-month-days", placeholder: "Days", value: m?.days ? String(m.days) : "", ariaLabel: "Days in the month", size: 4 }),
      el: h("div", { className: "tl-row" }),
    };
    row.el.append(
      row.n,
      row.name,
      row.days,
      remove("this month", () => {
        months = months.filter((r) => r !== row);
        drawMonths();
        changed();
      }),
    );
    for (const i of [row.name, row.days]) i.addEventListener("input", changed);
    return row;
  };
  const addMonth = h("button", { type: "button", className: "ghost", textContent: "Add month", dataset: { act: "timeline-add-month" } });
  const earth = h("button", { type: "button", className: "ghost text", textContent: "Use Earth's months", dataset: { act: "timeline-earth" } });
  const drawMonths = (): void => {
    months.forEach((r, i) => (r.n.textContent = `${i + 1}.`));
    monthList.replaceChildren(...months.map((r) => r.el));
    addMonth.disabled = months.length >= MONTHS_MAX;
  };
  addMonth.addEventListener("click", () => {
    const row = monthRow();
    months.push(row);
    drawMonths();
    row.name.focus();
    changed();
  });
  earth.addEventListener("click", () => {
    months = GREGORIAN.map(monthRow);
    drawMonths();
    changed();
  });

  /* ── How dates are written ── */
  const fmt = (k: keyof DateFormats, what: string) => h("input", { type: "text", maxLength: DATE_FORMAT_MAX, autocomplete: "off", name: `timeline-format-${k}`, ariaLabel: `How ${what} is written` });
  const formats = { day: fmt("day", "a full date"), month: fmt("month", "a month"), year: fmt("year", "a year") };
  const sample = h("span", { className: "muted small", ariaLive: "polite", dataset: { role: "timeline-sample" } });
  for (const i of [label, year, ...Object.values(formats)]) i.addEventListener("input", changed);

  /* ── The timeline's dates ── */
  let dates: DateRow[] = [];
  const dateBox = h("div", { className: "tl-rows", dataset: { role: "timeline-dates" } });
  const dateRow = (d?: TimelineDate): DateRow => {
    const row: DateRow = {
      at: h("input", { type: "text", autocomplete: "off", name: "timeline-date", placeholder: "412-3-14", value: d ? dateText(d.at) : "", ariaLabel: "Date", size: 9 }),
      name: h("input", { type: "text", maxLength: DATE_NAME_MAX, name: "timeline-date-name", value: d?.name ?? "", ariaLabel: "Name of the date (optional)" }),
      el: h("div", { className: "tl-row" }),
    };
    row.el.append(
      row.at,
      row.name,
      remove("this date", () => {
        dates = dates.filter((r) => r !== row);
        drawDates();
        changed();
      }),
    );
    for (const i of [row.at, row.name]) i.addEventListener("input", changed);
    return row;
  };
  const addDate = h("button", { type: "button", className: "ghost", textContent: "Add date", dataset: { act: "timeline-add-date" } });
  const drawDates = (): void => {
    dateBox.replaceChildren(...dates.map((r) => r.el));
    addDate.disabled = dates.length >= TIMELINE_DATES_MAX;
  };
  addDate.addEventListener("click", () => {
    const row = dateRow();
    dates.push(row);
    drawDates();
    row.at.focus();
    changed();
  });

  const group = (title: string, help: string, ...kids: (Node | null)[]) => h("fieldset", { className: "pv-travel tl-group" }, h("legend", { textContent: title }), h("p", { className: "muted small", textContent: help }), ...kids);
  const body = h(
    "div",
    { className: "pv-tl" },
    group(
      "Dates of the timeline",
      `The dates readers scroll through, in any order (they are sorted by their number). Type ${DATE_HOW}. A name replaces the written date in embeds ("The Sundering").`,
      dateBox,
      h("div", { className: "row" }, addDate),
      h("label", {}, "Embeds open at (empty: the last date)", year),
    ),
    group(
      "Calendar",
      "The world's own months, in order; leave the list empty for a calendar of years only. Days are optional: with them, a day past the month's end is refused. A day outside any month (a festival) is a month of its own.",
      monthList,
      h("div", { className: "row" }, addMonth, earth),
      h("label", {}, "What follows a year", label),
    ),
    group(
      "How dates are written",
      "Leave these empty for the usual order. {d} is the day, {month} the month's name, {m} its number, {y} the year; anything else is kept as typed.",
      h("label", {}, "A full date", formats.day),
      h("label", {}, "A month", formats.month),
      h("label", {}, "A year", formats.year),
      sample,
    ),
  );
  const box = h(
    "details",
    { className: "sp-more", id: "pv-timeline" },
    h("summary", {}, h("span", { className: "sp-l", textContent: "Timeline" }), state),
    h("div", { className: "sp-more-body" }, switchRow("Timeline", on, { help: "Maps and places with dates show only at their dates; readers scroll through the timeline in the embed." }), body, hint),
  );
  anchor.after(box);
  on.addEventListener("input", changed);

  /** The calendar as typed (bad rows left out), for previews while something else is still wrong. */
  const calendar = (): Pick<SlotTimeline, "label" | "months" | "formats"> => {
    const f: DateFormats = {};
    for (const k of ["day", "month", "year"] as const) if (formats[k].value.trim()) f[k] = formats[k].value.trim();
    const m = months.map((r, i) => ({ name: r.name.value.trim() || String(i + 1), ...(/^\d+$/.test(r.days.value.trim()) && Number(r.days.value) >= 1 && Number(r.days.value) <= DATE_PART_MAX ? { days: Number(r.days.value) } : {}) }));
    return { ...(label.value.trim() ? { label: label.value.trim().slice(0, TIMELINE_LABEL_MAX) } : {}), ...(m.length ? { months: m } : {}), ...(Object.keys(f).length ? { formats: f } : {}) };
  };

  const read = (): { timeline: SlotTimeline | null; problem: string } => {
    if (!on.checked) return { timeline: null, problem: "" };
    const bad = (problem: string) => ({ timeline: null, problem });
    for (const [i, r] of months.entries()) {
      if (!r.name.value.trim()) return bad(`Give month ${i + 1} a name, or remove it.`);
      const d = r.days.value.trim();
      if (d && !(/^\d+$/.test(d) && Number(d) >= 1 && Number(d) <= DATE_PART_MAX)) return bad(`${r.name.value.trim()} needs between 1 and ${DATE_PART_MAX} days (or none, to leave them uncounted).`);
    }
    const cal = calendar();
    const list: TimelineDate[] = [];
    for (const r of dates) {
      const name = r.name.value.trim();
      const at = yearValue(r.at.value);
      if (at === undefined) {
        if (name) return bad(`"${name}" needs a date: ${DATE_HOW}.`);
        continue;
      }
      if (Number.isNaN(at)) return bad(`"${r.at.value.trim()}" isn't a date. Type ${DATE_HOW}.`);
      if (list.some((d) => d.at === at)) return bad(`${writeDate(at, cal)} is on the timeline twice.`);
      const why = calendarProblem(at, cal);
      if (why) return bad(`${dateText(at)}: ${why}`);
      list.push({ at, ...(name ? { name } : {}) });
    }
    list.sort((a, b) => a.at - b.at);
    const y = yearValue(year.value) ?? list[list.length - 1]?.at;
    if (y === undefined) return bad("Add a date to the timeline, or say which date embeds open at.");
    if (Number.isNaN(y)) return bad(`The date embeds open at isn't a date. Type ${DATE_HOW}.`);
    const why = calendarProblem(y, cal);
    if (why) return bad(`The date embeds open at: ${why}`);
    const t: SlotTimeline = { year: y, ...cal, ...(list.length ? { dates: list } : {}) };
    const p = checkTimeline(t, "x");
    return p.length ? bad(p[0].replace(/^x: /, "")) : { timeline: t, problem: "" };
  };

  function describe(): void {
    body.hidden = !on.checked;
    const v = read();
    const cal = calendar();
    // What an unnamed date shows as, and what each format gives when left empty.
    for (const r of dates) {
      const at = yearValue(r.at.value);
      r.name.placeholder = isYear(at) ? `${writeDate(at, cal)} (or a name of its own)` : "Name (optional)";
    }
    const defaults = defaultFormats(cal);
    for (const k of ["day", "month", "year"] as const) formats[k].placeholder = defaults[k];
    const sampleYear = isYear(v.timeline?.year) ? dateParts(v.timeline!.year).year : 412;
    const sampleMonth = Math.min(3, months.length || 3);
    sample.textContent = `Reads as: ${writeDate(dateOf(sampleYear, sampleMonth, 14), cal)} · ${writeDate(dateOf(sampleYear, sampleMonth), cal)} · ${writeDate(sampleYear, cal)}`;
    hint.classList.toggle("error", !!v.problem);
    hint.textContent =
      v.problem ||
      (on.checked
        ? `Embeds get a timeline to scroll through when something they show has dates (?timeline=0 hides it, ?year= picks the date they open at). They open at ${formatDate(v.timeline!.year, v.timeline)}.`
        : "Off: dates are ignored unless an embed has ?year=.");
    const n = v.timeline?.dates?.length ?? 0;
    const m = v.timeline?.months?.length ?? 0;
    state.textContent = v.problem ? "Needs a look" : v.timeline ? [n ? `${n} date${n === 1 ? "" : "s"}` : "", m ? `${m} month${m === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ") || "On" : "Off";
    // A problem must not hide in a folded row.
    if (v.problem) box.open = true;
  }

  return {
    set(t) {
      on.checked = !!t;
      label.value = t?.label ?? "";
      months = (t?.months ?? []).map(monthRow);
      const sorted = [...(t?.dates ?? [])].sort((a, b) => a.at - b.at);
      dates = sorted.map(dateRow);
      for (const k of ["day", "month", "year"] as const) formats[k].value = t?.formats?.[k] ?? "";
      // Left empty when it is the timeline's last date anyway, so adding a later date moves it along.
      year.value = t && isYear(t.year) && t.year !== sorted[sorted.length - 1]?.at ? dateText(t.year) : "";
      drawMonths();
      drawDates();
      describe();
    },
    value: read,
  };
}
