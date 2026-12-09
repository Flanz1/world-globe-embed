/** The Parts tab's dock (groups-panel.ts): the selected part's name, colour (and map), Contested, Lock and label. */
import { h } from "../dom.ts";
import { OWN_COLOUR } from "../../shared/region.ts";
import { isOccupied } from "./model.ts";
import type { GroupsPanelOptions } from "./groups-panel.ts";

export function createPartDock(o: GroupsPanelOptions) {
  const { hist, dock, dockBadge, dockTitle, dockLive, dockColour, dockOwner, dockCentre, dockOcc, dockLock, dockDel, dockLabelIn, pickedNow, dockPart, partColour, entryName } = o;
  /** The dock follows the selected part: its name, colour (and region), the state of Contested, Lock and its label. */
  let dockShown = -1;
  function syncDock(): void {
    const s = hist.state;
    const p = dockPart();
    // Colour menu: the region's own colour, then the legend's (texts follow the labels as they're typed).
    const keys = [OWN_COLOUR, ...s.props.legend.map((_, i) => i)];
    if (dockColour.options.length !== keys.length) dockColour.replaceChildren(...keys.map((k) => h("option", { value: String(k) })));
    keys.forEach((k, i) => {
      const o = dockColour.options[i];
      o.value = String(k);
      const t = entryName(k);
      if (o.textContent !== t) o.textContent = t;
    });
    dock.hidden = p < 0;
    if (p < 0) {
      dockShown = -1;
      return;
    }
    const picks = pickedNow();
    const many = picks.length > 1 && picks.includes(p);
    const label = s.labels[p]?.trim() ?? "";
    dockTitle.textContent = `Part ${p + 1}${label ? ` · ${label}` : ""}`;
    dockTitle.title = many ? `${picks.length} parts picked: the colour${dockOwner ? " and map" : ""} menu changes all of them; the buttons act on part ${p + 1}` : "";
    if (many) dockTitle.textContent += ` (+${picks.length - 1} picked)`;
    if (p !== dockShown) {
      dockShown = p;
      dockLive.textContent = `Part ${p + 1}${label ? `, ${label}` : ""}: its actions are at the bottom of the panel.`;
    }
    dockBadge.textContent = String(p + 1);
    dockBadge.style.borderColor = partColour(p);
    dockColour.dataset.part = String(p);
    dockColour.setAttribute("aria-label", many ? `Colour of the ${picks.length} picked parts` : `Colour of part ${p + 1}`);
    if (document.activeElement !== dockColour) dockColour.value = String(s.styles[p] ?? OWN_COLOUR);
    if (dockOwner) {
      dockOwner.dataset.partOwner = String(p);
      dockOwner.setAttribute("aria-label", many ? `Map of the ${picks.length} picked parts` : `Map of part ${p + 1}`);
      if (document.activeElement !== dockOwner) dockOwner.value = s.owners?.[p] ?? "";
    }
    dockCentre.title = `Show part ${p + 1} on the map and the globe`;
    const occ = isOccupied(s, p);
    dockOcc.setAttribute("aria-pressed", String(occ));
    dockOcc.title = occ
      ? `Part ${p + 1} is a contested (occupied) area: the borders of the parts under it stay as they were. Click to make it a normal part.`
      : `Make part ${p + 1} a contested (occupied) area: striped and dash-bordered where it lies over other colours, while the borders of the parts under it stay as they were.`;
    const locked = s.locked[p] !== false;
    dockLock.setAttribute("aria-pressed", String(locked));
    (dockLock.querySelector(".ed-lbl") as HTMLElement).textContent = locked ? "Locked" : "Lock";
    dockLock.title = locked ? `Unlock part ${p + 1} so it can be moved again (L)` : `Lock part ${p + 1}: it can't be moved, but its vertices and midpoints still edit (L)`;
    dockDel.title = `Delete part ${p + 1} (asks first)`;
    const lblOff = s.labelHidden[p] === true;
    dockLabelIn.checked = !lblOff;
    dockLabelIn.title = lblOff ? `Show part ${p + 1}'s label in the embed again` : `Hide part ${p + 1}'s label in the embed (the text is kept)`;
  }

  return { syncDock };
}
