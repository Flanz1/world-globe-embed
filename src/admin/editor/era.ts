/**
 * The region editor's Dates section (side panel, Region tab): the years the region exists, which era group it is in,
 * and "New era from year…", which starts a copy of it (a new region, `eraOf` its base) in any year, before, between or
 * after the group's eras; editor.ts saves it, and the end of the era before it, in one commit (shared/eras.ts insertEra).
 */
import { eraId } from "../../shared/eras.ts";
import { REGION_ID } from "../../shared/region.ts";
import { isYear, type Dated } from "../../shared/timeline.ts";
import { datesFields, yearValue } from "../dates.ts";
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
 * `onDates` gets the typed years whenever they make sense; `newEra` runs "New era from year…". `why` is the reason
 * New era is off (an unsaved region, editing several together, a suggestion), or "".
 */
export function eraPanel(initial: Dated & { eraOf?: string }, o: { id: () => string; onDates: (d: Dated) => void; newEra: () => void; why: () => string }): EraPanel {
  const dates = datesFields(initial, {
    what: "the map",
    onInput: () => {
      if (!dates.problem()) o.onDates(dates.read());
    },
  });
  const info = h("p", { className: "muted small", dataset: { role: "era-info" } });
  const btn = h("button", {
    type: "button",
    className: "ghost",
    textContent: "New era from year…",
    dataset: { act: "new-era" },
    onclick: () => o.newEra(),
  });
  const show = (p: Dated & { eraOf?: string }) => {
    const why = o.why();
    btn.disabled = !!why;
    btn.title = why || "Add a copy of this map that starts in a year of your choice, to redraw its borders for that time";
    info.textContent = p.eraOf ? `An era of "${p.eraOf}". Each era lasts until the next one starts; embeds of any era of the group show the one of the year chosen.` : "";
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
 * Asks for the year the new era starts and its id (default `<base>-<year>`); null when cancelled. `check` says why a
 * year and id won't do, or what saving them does (a sentence about the eras' new years).
 */
export function askNewEra(o: { id: string; base: string; eras: string; check: (year: number, id: string) => { error: string } | { summary: string } }): Promise<{ year: number; id: string } | null> {
  return new Promise((resolve) => {
    const m = modal("New era from year", "name-dlg era-dlg");
    let answer: { year: number; id: string } | null = null;
    const year = h("input", { type: "text", inputMode: "numeric", autocomplete: "off", name: "era-year", ariaLabel: "Year the new era starts" });
    const idIn = h("input", { type: "text", autocomplete: "off", maxLength: 64, name: "era-id", ariaLabel: "Id of the new era" });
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
      if (!isYear(y)) why = year.value.trim() ? "Enter a whole year (negative for before year 0)." : "";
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
    m.body.append(
      h("p", { textContent: `A copy of "${o.id}", a new map, starts in that year: before, between or after the maps you have. Each map shows until the next one starts. Redraw the copy's borders for its time.` }),
      h("p", { className: "muted small", textContent: o.eras }),
      h("label", {}, "Year the new era starts", year),
      h("label", {}, "Id of the new era (permanent, used in embed addresses)", idIn),
      err,
      summary,
    );
    m.foot.append(h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: m.close }), go);
    m.dlg.addEventListener("close", () => resolve(answer));
    year.focus();
  });
}
