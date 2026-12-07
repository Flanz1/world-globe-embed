/**
 * The Maps tab's "Keyboard shortcuts" dialog: what `?` and the ⋮ menu's Keyboard shortcuts… open. The keys themselves
 * are in maps-keys.ts; this is the list a person reads, in the shared dialog (title and Close in the header, focus back
 * where it was).
 */
import { h } from "./dom.ts";
import { modal } from "./region-dialogs.ts";

interface Group {
  title: string;
  rows: [keys: string[], what: string][];
}

export const SHORTCUTS: Group[] = [
  {
    title: "On the Maps screen",
    rows: [
      [["/"], "Search maps"],
      [["N"], "New map (with several slots, opens the list of slots)"],
      [["?"], "Show these keys"],
    ],
  },
  {
    title: "In the list",
    rows: [
      [["↑", "↓"], "Previous or next map or folder"],
      [["→"], "Open a folder; on an open folder, go to its first map"],
      [["←"], "Close a folder; on a map or a closed folder, go up to its folder"],
      [["Home", "End"], "First or last one"],
      [["Space"], "Tick or untick the map or folder"],
      [["Enter"], "Open the map in the editor"],
      [["Delete"], "Delete the ticked maps, the map in focus or the picked map (it always asks first)"],
      [["Esc"], "Leave the ticks, then close the details"],
    ],
  },
  {
    title: "In Grid view",
    rows: [
      [["←", "→"], "Previous or next map"],
      [["↑", "↓"], "The map above or below"],
      [["Home", "End"], "First or last map"],
    ],
  },
];

/** `back` is where focus goes when the dialog closes if the control that opened it is gone (a menu item that closed). */
export function openShortcuts(back?: () => HTMLElement | null): void {
  const opener = document.activeElement as HTMLElement | null;
  const m = modal("Keyboard shortcuts", "keys-dlg");
  m.dlg.setAttribute("data-keys", "");
  m.body.append(
    h("p", { className: "muted small", textContent: "These work on the Maps screen when the cursor isn't in a field or a dialog." }),
    ...SHORTCUTS.map((g) =>
      h(
        "section",
        { className: "keys-group" },
        h("h3", { textContent: g.title }),
        h("dl", { className: "keys-list" }, ...g.rows.flatMap(([keys, what]) => [h("dt", {}, ...keys.flatMap((k, i) => [i ? " " : "", h("kbd", { textContent: k })])), h("dd", { textContent: what })])),
      ),
    ),
  );
  m.dlg.addEventListener("close", () => {
    // The browser puts focus back on the opener; when that was a menu item that has closed, the ⋮ button gets it instead.
    if (document.activeElement && document.activeElement !== document.body) return;
    const to = opener?.isConnected && opener.getClientRects().length ? opener : back?.();
    to?.focus();
  });
}
