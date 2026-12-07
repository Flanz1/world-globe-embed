/**
 * The region editor's Dates section (side panel, Region tab): when the map exists, which other dates it has been made
 * at, and "Add this map at another date…", which ties a copy of it (a new region, `eraOf` its base) to any date:
 * before, between or after the ones it has. Each map shows until the next one starts, so only the copy is written
 * (shared/eras.ts eraCopy; editor.ts saves it).
 */
import { eraId } from "../../shared/eras.ts";
import { REGION_ID } from "../../shared/region.ts";
import { calendarProblem, formatDate, isYear, type Calendar, type Dated } from "../../shared/timeline.ts";
import { DATE_HOW, dateInput, dateList, datesFields, yearValue } from "../dates.ts";
import { h } from "../dom.ts";
import { modal } from "../region-dialogs.ts";

export interface EraPanel {
  el: HTMLElement;
  /** Why the typed dates can't be saved, or "". */
  problem(): string;
  /** Shows the state's dates and era (after undo, redo or a save). */
  sync(p: Dated & { eraOf?: string }): void;
}

/**
 * `onDates` gets the typed dates whenever they make sense; `newEra` runs "Add this map at another date…". `why` is the
 * reason that is off (an unsaved region, editing several together, a suggestion), or "". `calendar` is the slot's timeline.
 */
export function eraPanel(initial: Dated & { eraOf?: string }, o: { id: () => string; onDates: (d: Dated) => void; newEra: () => void; why: () => string; calendar?: Calendar | null }): EraPanel {
  const dates = datesFields(initial, {
    what: "the map",
    calendar: o.calendar,
    onInput: () => {
      if (!dates.problem()) o.onDates(dates.read());
    },
  });
  const info = h("p", { className: "muted small", dataset: { role: "era-info" } });
  const btn = h("button", {
    type: "button",
    className: "ghost",
    textContent: "Add this map at another date…",
    dataset: { act: "new-era" },
    onclick: () => o.newEra(),
  });
  const show = (p: Dated & { eraOf?: string }) => {
    const why = o.why();
    btn.disabled = !!why;
    btn.title = why || "Make a copy of this map tied to another date, to redraw its borders for that time";
    info.textContent = p.eraOf ? `"${p.eraOf}" at another date. Each of its maps shows from its own date until the next one starts; an embed of any of them shows the one of the date chosen.` : "";
    info.hidden = !p.eraOf;
  };
  show(initial);
  dates.el.append(info, h("div", { className: "row" }, btn));
  return {
    el: dates.el,
    problem: dates.problem,
    sync(p) {
      // Not while the person is typing a year (their text stays as typed).
      if (!(document.activeElement instanceof HTMLInputElement && dates.el.contains(document.activeElement))) dates.set(p);
      show(p);
    },
  };
}

/**
 * Asks for the date the copy is tied to and its id (default `<base>-<date>`); null when cancelled. `check` says why a
 * date and id won't do, or what saving them does (a sentence). `maps` lists the dates the map already has.
 */
export function askNewEra(o: { id: string; base: string; maps: string; calendar?: Calendar | null; check: (year: number, id: string) => { error: string } | { summary: string } }): Promise<{ year: number; id: string } | null> {
  return new Promise((resolve) => {
    const m = modal("This map at another date", "name-dlg era-dlg");
    let answer: { year: number; id: string } | null = null;
    const list = dateList(o.calendar);
    const year = dateInput("era-year", "Date of the new map", undefined, { list });
    const idIn = h("input", { type: "text", autocomplete: "off", maxLength: 64, name: "era-id", ariaLabel: "Id of the new map" });
    const err = h("p", { className: "error small", role: "alert" });
    const summary = h("p", { className: "muted small", ariaLive: "polite", dataset: { role: "era-summary" } });
    const go = h("button", { type: "button", textContent: "Save", disabled: true, dataset: { action: "era-save" } });
    let idTouched = false;
    const check = (): void => {
      const y = yearValue(year.value);
      if (!idTouched) idIn.value = isYear(y) ? eraId(o.base, y) : "";
      const id = idIn.value.trim();
      let why = "";
      let what = "";
      if (!isYear(y)) why = year.value.trim() ? `Type ${DATE_HOW}.` : "";
      else if (calendarProblem(y, o.calendar)) why = calendarProblem(y, o.calendar);
      else if (!REGION_ID.test(id)) why = "The id can only use lowercase letters, digits and dashes.";
      else {
        const r = o.check(y, id);
        if ("error" in r) why = r.error;
        else what = r.summary;
      }
      err.textContent = why;
      summary.textContent = what;
      go.disabled = !isYear(y) || !!why;
    };
    year.addEventListener("input", check);
    idIn.addEventListener("input", () => {
      idTouched = true;
      check();
    });
    go.addEventListener("click", () => {
      if (go.disabled) return;
      answer = { year: yearValue(year.value)!, id: idIn.value.trim() };
      m.close();
    });
    m.dlg.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") {
        e.preventDefault();
        go.click();
      }
    });
    const named = o.calendar?.dates?.filter((d) => d.name).length ? ` The timeline's dates are offered as you type (${o.calendar!.dates!.filter((d) => d.name).slice(0, 3).map((d) => formatDate(d.at, o.calendar)).join(", ")}${o.calendar!.dates!.filter((d) => d.name).length > 3 ? "…" : ""}).` : "";
    m.body.append(
      h("p", { textContent: `A copy of "${o.id}", a new map, is tied to that date: before, between or after the dates it already has. Each map shows from its date until the next one starts, so nothing else changes. Redraw the copy's borders for its time.` }),
      h("p", { className: "muted small", textContent: o.maps }),
      h("label", {}, `Date of the new map: ${DATE_HOW}.${named}`, year),
      h("label", {}, "Id of the new map (permanent, used in embed addresses)", idIn),
      err,
      summary,
    );
    if (list) m.body.append(list);
    m.foot.append(h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: m.close }), go);
    m.dlg.addEventListener("close", () => resolve(answer));
    year.focus();
  });
}
