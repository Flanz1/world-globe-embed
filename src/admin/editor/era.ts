/**
 * The region editor's Dates section (side panel, Region tab): the years the region exists, which era group it is in,
 * and "New era from year…", which ends this region in a year and starts a copy of it (a new region, `eraOf` its base)
 * there; editor.ts saves both files in one commit (shared/eras.ts splitEra).
 */
import { eraId } from "../../shared/eras.ts";
import { REGION_ID } from "../../shared/region.ts";
import { formatYear, isYear, rangeText, type Dated } from "../../shared/timeline.ts";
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
    what: "the region",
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
    btn.title = why || "End this region in a year and start a copy of it then, to redraw its borders for the next period";
    info.textContent = p.eraOf ? `A later era of "${p.eraOf}". Embeds of any era of the group show the one of the year chosen.` : "";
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

/** Asks for the year the new era starts and its id (default `<base>-<year>`); null when cancelled. */
export function askNewEra(o: { id: string; base: string; dates: Dated; taken: ReadonlySet<string> }): Promise<{ year: number; id: string } | null> {
  return new Promise((resolve) => {
    const m = modal("New era from year", "name-dlg era-dlg");
    let answer: { year: number; id: string } | null = null;
    const year = h("input", { type: "text", inputMode: "numeric", autocomplete: "off", name: "era-year", ariaLabel: "Year the new era starts" });
    const idIn = h("input", { type: "text", autocomplete: "off", maxLength: 64, name: "era-id", ariaLabel: "Id of the new era" });
    const err = h("p", { className: "error small", role: "alert" });
    const go = h("button", { type: "button", textContent: "Save both", disabled: true, dataset: { action: "era-save" } });
    let idTouched = false;
    const check = (): void => {
      const y = yearValue(year.value);
      if (!idTouched) idIn.value = isYear(y) ? eraId(o.base, y) : "";
      const id = idIn.value.trim();
      let why = "";
      if (!isYear(y)) why = year.value.trim() ? "Enter a whole year (negative for before year 0)." : "";
      else if (isYear(o.dates.from) && y <= o.dates.from) why = `The new era has to start after this one does (${formatYear(o.dates.from)}).`;
      else if (isYear(o.dates.to) && y >= o.dates.to) why = `The new era has to start before this one ends (${formatYear(o.dates.to)}).`;
      else if (!REGION_ID.test(id)) why = "The id can only use lowercase letters, digits and dashes.";
      else if (id === o.id || o.taken.has(id)) why = `There's already a region called "${id}".`;
      err.textContent = why;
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
    const range = rangeText(o.dates);
    m.body.append(
      h("p", { textContent: `"${o.id}"${range ? ` (${range})` : ""} will end in that year, and a copy of it, a new region, starts then. Redraw the copy's borders for the new period. Both are saved in one commit.` }),
      h("label", {}, "Year the new era starts", year),
      h("label", {}, "Id of the new era (permanent, used in embed addresses)", idIn),
      err,
    );
    m.foot.append(h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: m.close }), go);
    m.dlg.addEventListener("close", () => resolve(answer));
    year.focus();
  });
}
