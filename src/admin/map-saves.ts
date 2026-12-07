/**
 * "Recent saves" in a picked map's detail pane: the last few saves that changed its file (who, what, when) from the
 * admin API's save log, read once per saved version of the map, with *Full history…* for the rest.
 */
import type { HistoryEntry } from "../shared/history.ts";
import { withoutPageTrailer } from "../shared/history.ts";
import { h } from "./dom.ts";
import type { GitHub } from "./github.ts";

const SHOWN = 3;
/** Saves by path @ blob SHA: a new save changes the SHA, so the list is read again only then. */
const cache = new Map<string, Promise<HistoryEntry[]>>();

const when = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

export function recentSaves(gh: GitHub, path: string, sha: string, full: () => void): HTMLElement {
  const key = `${path}@${sha}`;
  let saves = cache.get(key);
  if (!saves) {
    saves = gh.history({ path, limit: SHOWN }).then((p) => p.entries);
    saves.catch(() => cache.delete(key));
    cache.set(key, saves);
  }
  const list = h("ul", { className: "r-saves", ariaLabel: "Recent saves" }, h("li", { className: "muted small", textContent: "Loading…" }));
  void saves.then(
    (entries) =>
      list.replaceChildren(
        ...(entries.length
          ? entries.slice(0, SHOWN).map((e) =>
              h(
                "li",
                { className: "r-save" },
                h("span", { className: "r-av", ariaHidden: "true", textContent: (e.author.login[0] ?? "?").toUpperCase() }),
                h("span", { className: "r-save-what", textContent: withoutPageTrailer(e.message).split("\n")[0], title: `${e.author.login} · ${new Date(e.date).toLocaleString()}` }),
                h("span", { className: "muted small", textContent: when(e.date) }),
              ),
            )
          : [h("li", { className: "muted small", textContent: "No saves found." })]),
      ),
    () => list.replaceChildren(h("li", { className: "muted small", textContent: "Couldn't read the saves." })),
  );
  return h(
    "section",
    { className: "r-saves-box", ariaLabel: "Recent saves" },
    h("h4", { className: "r-insp-h", textContent: "Recent saves" }),
    list,
    h("button", { type: "button", className: "text r-saves-full", textContent: "Full history…", dataset: { action: "full-history" }, onclick: full }),
  );
}
