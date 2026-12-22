/**
 * Health tab: the content health check (src/shared/health.ts) over what the page has already loaded
 * (regions, pins, folders, slots). Read-only, and it costs no requests.
 * Groups with a problem come first; a group of fewer than ten starts open, a bigger one folded. Each row names the
 * maps and has one button, Fix in editor. Checks that found nothing are one folded line, each with a tick.
 */
import { $, h } from "./dom.ts";
import { plural } from "./helpers.ts";
import { HEALTH_CHECKS, groupIssues, type HealthInput, type HealthIssue, type HealthSpot } from "../shared/health.ts";
import { finish, spotJobs, type SpotJob } from "../shared/health-gaps.ts";
import { vertexCount } from "../shared/geo.ts";
import { categories } from "./categories.ts";
import { pinEntries } from "./pins.ts";
import { routeEntries } from "./routes.ts";
import { regionDisplayName, regionEntries } from "./regions.ts";
import { canEdit } from "./session.ts";
import { checkRead, unreadText } from "./unread.ts";
import { brokenEmbedsSection, currentBrokenEmbeds } from "./usage-health.ts";
import type { SlotsFile } from "../shared/types.ts";

export interface HealthDeps {
  slots: () => SlotsFile;
  /** Whether the initial content load (regions, pins, slots) has finished. */
  loaded: () => boolean;
  /** Opens a map in the editor (the Maps list when it can't be edited), centred on `spot` when one is given. Returns false when it no longer exists. */
  openRegion: (id: string, spot?: HealthSpot & { text?: string }) => boolean;
  /** Loads everything again: the way out for files that didn't download. */
  reload: () => void;
}

let deps: HealthDeps;
export const initHealth = (d: HealthDeps) => void (deps = d);

/*
 * Gaps and slivers between regions (shared/health-gaps.ts) take a few hundred milliseconds on a big map, so with
 * many vertices they are found after the tab has been drawn (one slot and folder at a time, so the page keeps
 * answering) and only while the tab is open. What was found is kept until the regions, folders or slots change.
 */
const SPOTS_NOW_VERTICES = 8000;
/** How long one slice of the gap and sliver search runs before the page gets a turn (ms). */
const SLICE_MS = 12;
/** A group with fewer notices than this starts open; a bigger one starts folded. */
const OPEN_BELOW = 10;
let spots: { key: string; issues: HealthIssue[] } | null = null;
let spotsRunning = "";

/** What the gap and sliver check depends on: the regions as saved (by blob SHA), the folders and the slots. */
const spotKey = (input: HealthInput, regions: ReturnType<typeof regionEntries>): string =>
  `${regions.map((r) => `${r.id}:${r.sha}`).join(",")}|${JSON.stringify(input.categories?.categories.map((c) => [c.id, c.parent, c.regions]))}|${JSON.stringify(input.slots)}`;

function findSpots(input: HealthInput, key: string, checked: boolean): void {
  if (spotsRunning === key) return;
  spotsRunning = key;
  const jobs = spotJobs(input);
  const found: HealthIssue[] = [];
  let job: SpotJob | null = null;
  const next = (): void => {
    if (spotsRunning !== key) return;
    // Left the tab: stop. Coming back draws the tab again, which starts over (renderHealth).
    if ($("#tab-health").hidden) return void (spotsRunning = "");
    // A few milliseconds of work, then back to the page.
    const until = performance.now() + SLICE_MS;
    while (performance.now() < until) {
      job ??= jobs.shift()?.() ?? null;
      if (!job) {
        spots = { key, issues: found };
        spotsRunning = "";
        return renderHealth(checked);
      }
      const r = job.next();
      if (r.done) {
        found.push(...r.value);
        job = null;
      }
    }
    window.setTimeout(next, 0);
  };
  window.setTimeout(next, 0);
}

/** Draws the tab's list and the count on the tab button. `checked` shows "Checked just now" after a press of Check again. */
export function renderHealth(checked = false): void {
  const panel = $("#tab-health");
  const regions = regionEntries();
  const pins = pinEntries();
  const loaded = deps.loaded();
  const input: HealthInput = { regions, pins, routes: routeEntries(), categories: categories(), slots: deps.slots() };
  const key = loaded ? spotKey(input, regions) : "";
  if (loaded && spots?.key !== key) {
    spots = null;
    const big = regions.reduce((n, r) => n + (r.feature ? vertexCount(r.feature.geometry) : 0), 0) > SPOTS_NOW_VERTICES;
    if (!big) spots = { key, issues: spotJobs(input).flatMap((j) => finish(j())) };
    else if (!panel.hidden) findSpots(input, key, checked);
  }
  const pending = loaded && !spots;
  const issues = loaded ? checkRead(input, { spots: spots?.issues ?? [] }) : [];
  const unread = loaded ? unreadText() : "";
  // Broken embeds are listed in their own section below, but they're problems too: they count here and keep "All clear" away.
  const broken = loaded ? currentBrokenEmbeds(deps.slots()).length : 0;
  const problems = issues.filter((i) => i.severity === "problem").length + broken;
  const total = issues.length + broken;
  const notices = total - problems;

  const btn = $("#tab-btn-health");
  // The rail item keeps its icon and name; only the small count pill on its icon changes.
  btn.querySelector(".nav-badge")?.remove();
  if (total) btn.append(h("span", { className: `nav-badge ${problems ? "error" : "warn"}`, textContent: String(total), ariaHidden: "true" }));
  const count = problems && notices ? `${plural(problems, "problem")}, ${plural(notices, "notice")}` : problems ? plural(problems, "problem") : plural(notices, "notice");
  btn.setAttribute("aria-label", total ? `Health, ${count}` : "Health");

  const counts = [problems ? `✕ ${plural(problems, "problem")}` : "", notices ? `! ${plural(notices, "notice")}` : ""].filter(Boolean);
  const summary = !loaded ? "Loading…" : pending ? [...counts, "Looking for gaps and slivers…"].join(" · ") : !total ? (unread ? "Nothing to fix in what loaded" : "✓ All clear · nothing to fix") : counts.join(" · ");

  // Groups holding a problem first (open), then notice-only groups (closed).
  const groups = groupIssues(issues);
  const hasProblem = (g: (typeof groups)[number]) => g.issues.some((i) => i.severity === "problem");
  const ordered = [...groups.filter(hasProblem), ...groups.filter((g) => !hasProblem(g))];
  const found = new Set(groups.map((g) => g.check.code));
  const clear = HEALTH_CHECKS.filter((c) => !found.has(c.code)).map((c) => c.title);

  const passedLine = loaded && clear.length && !pending ? checkedLine(clear, total > 0) : "";
  panel.replaceChildren(
    h(
      "section",
      { className: "card" },
      h(
        "div",
        { className: "card-head" },
        h("h2", {}, "Content health", total ? h("span", { className: "rcount-pill", textContent: String(total) }) : null),
        h("button", { type: "button", className: "ghost", textContent: "Check again", onclick: () => ((spots = null), (spotsRunning = ""), renderHealth(true)) }),
      ),
      h("p", { className: "muted small", textContent: "Things in maps, pins and folders worth a look. Nothing here blocks saving." }),
      h(
        "div",
        { className: "row hl-head" },
        h("strong", { id: "hl-summary", textContent: summary }),
        h("span", { className: "muted small", ariaLive: "polite", textContent: checked ? "Checked just now" : "" }),
      ),
      unread
        ? h("p", { className: "warn small", dataset: { unread: "" } }, `${unread} couldn't be downloaded, so ${/^1 \w+$/.test(unread) ? "it wasn't" : "they weren't"} checked. `, h("button", { type: "button", className: "text tiny", textContent: "Try again", dataset: { action: "reload" }, onclick: () => deps.reload() }))
        : "",
      ...ordered.map((g) =>
        h(
          "details",
          { className: "hl-group", open: g.issues.length < OPEN_BELOW, dataset: { check: g.check.code } },
          h("summary", {}, g.check.title, h("span", { className: "badge", textContent: String(g.issues.length) })),
          h("p", { className: "muted small", textContent: g.check.help }),
          h("ul", { className: "hl-list" }, ...g.issues.map(row)),
        ),
      ),
      passedLine,
      loaded ? brokenEmbedsSection(deps.slots()) : "",
    ),
  );
}

/** One folded line naming the checks that found nothing, each with a tick. */
function checkedLine(passed: string[], others: boolean): HTMLElement {
  return h(
    "details",
    { className: "hl-checked", dataset: { checked: String(passed.length) } },
    h("summary", {}, others ? "Also checked" : "Checked", h("span", { className: "muted small", textContent: ` · ${plural(passed.length, "check")} passed` })),
    h("ul", { className: "hl-ticks" }, ...passed.map((t) => h("li", {}, h("span", { className: "hl-tick", ariaHidden: "true", textContent: "✓" }), t))),
  );
}

/** One row: what kind of finding it is, which map or maps and what is wrong, and one button, Fix in editor. */
function line(i: HealthIssue, kind: string, names: string, button: HTMLElement | null, extra: Record<string, string> = {}): HTMLElement {
  return h(
    "li",
    { className: `hl-row${i.spot ? " hl-spot" : ""}`, dataset: { severity: i.severity, ...extra } },
    h("span", { className: "hl-kind small", textContent: `${i.severity === "problem" ? "Problem" : "Notice"} · ${kind}` }),
    h("span", { className: "hl-what" }, h("strong", { className: "hl-maps", textContent: names }), " ", h("span", { className: "muted", textContent: i.message })),
    button,
  );
}

/** The one button of a row. Disabled, with the reason as its tooltip, when the person may not edit the map. */
function fixButton(target: string, editable: boolean, open: () => void, extra: Record<string, string>): HTMLElement {
  return h("button", {
    type: "button",
    className: "tonal tiny",
    textContent: "Fix in editor",
    disabled: !editable,
    title: editable ? `Open ${regionDisplayName(target) ?? target} in the editor` : "You can't edit this map",
    dataset: extra,
    onclick: open,
  });
}

/** "A", "A and B", "A, B and C". */
const sentence = (xs: string[]): string => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

const editableMap = (id: string): boolean => {
  const f = regionEntries().find((e) => e.id === id)?.feature;
  return !!f && canEdit(f);
};

/** A gap or sliver: the maps it involves, what it is, and Fix in editor on the first of them the person may edit, centred on the spot. */
function spotRow(i: HealthIssue): HTMLElement {
  const spot = i.spot!;
  const focus = { ...spot, text: i.message };
  const target = spot.regions.find(editableMap) ?? spot.regions[0];
  const names = sentence(spot.regions.map((id) => regionDisplayName(id) ?? id));
  return line(i, spot.kind, names, fixButton(target, editableMap(target), () => void deps.openRegion(target, focus), { act: "open-spot" }), { kind: spot.kind });
}

function row(i: HealthIssue): HTMLElement {
  if (i.spot) return spotRow(i);
  const { kind, id } = i.subject;
  // A pin or route opens in the editor of the map it belongs to (when that map is there).
  const feature = kind === "pin" ? pinEntries().find((e) => e.id === id)?.feature : kind === "route" ? routeEntries().find((e) => e.id === id)?.feature : undefined;
  const target = kind === "region" ? id : feature?.properties.region;
  const readable = kind === "region" ? !!regionEntries().find((e) => e.id === id)?.feature : !!target && !!regionEntries().find((e) => e.id === target)?.feature;
  const names = kind === "region" ? (regionDisplayName(id) ?? id) : `${kind === "pin" ? "Pin" : "Route"} ${feature?.properties.name?.trim() || id}`;
  const label = kind === "region" ? "map" : kind;
  // Nothing to open in the editor: an unreadable file, or a pin or route whose map isn't there. Say where the file is.
  const button = target && readable ? fixButton(target, editableMap(target), () => void deps.openRegion(target), { act: "fix" }) : h("code", { className: "hl-file small", textContent: `content/${kind === "region" ? "region" : kind}s/${id}.json` });
  return line(i, label, names, button);
}
