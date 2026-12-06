/**
 * Health tab: the content health check (src/shared/health.ts) over what the page has already loaded
 * (regions, pins, folders, slots). Read-only, and it costs no requests.
 * Groups with a problem come first and start open; groups with only notices start closed; checks that
 * found nothing are named in one closing line.
 */
import { $, h } from "./dom.ts";
import { plural } from "./helpers.ts";
import { HEALTH_CHECKS, checkHealth, groupIssues, type HealthInput, type HealthIssue } from "../shared/health.ts";
import { finish, spotJobs, type SpotJob } from "../shared/health-gaps.ts";
import { vertexCount } from "../shared/geo.ts";
import { categories } from "./categories.ts";
import { pinEntries } from "./pins.ts";
import { routeEntries } from "./routes.ts";
import { openRegionById, regionEntries } from "./regions.ts";
import { canEdit } from "./session.ts";
import { brokenEmbedsSection } from "./usage-health.ts";
import type { SlotsFile } from "../shared/types.ts";

export interface HealthDeps {
  slots: () => SlotsFile;
  /** Whether the initial content load (regions, pins, slots) has finished. */
  loaded: () => boolean;
  /** Opens a region (editor or the Regions tab). Returns false when it no longer exists. */
  openRegion: (id: string) => boolean;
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
  const issues = loaded ? checkHealth(input, { spots: spots?.issues ?? [] }) : [];
  const problems = issues.filter((i) => i.severity === "problem").length;
  const notices = issues.length - problems;

  const btn = $("#tab-btn-health");
  // The rail item keeps its icon and name; only the small count pill on its icon changes.
  btn.querySelector(".nav-badge")?.remove();
  if (issues.length) btn.append(h("span", { className: `nav-badge ${problems ? "error" : "warn"}`, textContent: String(issues.length), ariaHidden: "true" }));
  const count = problems && notices ? `${plural(problems, "problem")}, ${plural(notices, "notice")}` : problems ? plural(problems, "problem") : plural(notices, "notice");
  btn.setAttribute("aria-label", issues.length ? `Health, ${count}` : "Health");

  const counts = [problems ? `✕ ${plural(problems, "problem")}` : "", notices ? `! ${plural(notices, "notice")}` : ""].filter(Boolean);
  const summary = !loaded ? "Loading…" : pending ? [...counts, "Looking for gaps and slivers…"].join(" · ") : !issues.length ? "✓ All clear · nothing to fix" : counts.join(" · ");

  // Groups holding a problem first (open), then notice-only groups (closed).
  const groups = groupIssues(issues);
  const hasProblem = (g: (typeof groups)[number]) => g.issues.some((i) => i.severity === "problem");
  const ordered = [...groups.filter(hasProblem), ...groups.filter((g) => !hasProblem(g))];
  const found = new Set(groups.map((g) => g.check.code));
  const clear = HEALTH_CHECKS.filter((c) => !found.has(c.code)).map((c) => c.title);

  panel.replaceChildren(
    h(
      "section",
      { className: "card" },
      h(
        "div",
        { className: "card-head" },
        h("h2", {}, "Content health", issues.length ? h("span", { className: "rcount-pill", textContent: String(issues.length) }) : null),
        h("button", { type: "button", className: "ghost", textContent: "Check again", onclick: () => ((spots = null), (spotsRunning = ""), renderHealth(true)) }),
      ),
      h("p", { className: "muted small", textContent: "Things in maps, pins and folders worth a look. Nothing here blocks saving." }),
      h(
        "div",
        { className: "row hl-head" },
        h("strong", { id: "hl-summary", textContent: summary }),
        h("span", { className: "muted small", ariaLive: "polite", textContent: checked ? "Checked just now" : "" }),
      ),
      ...ordered.map((g) =>
        h(
          "details",
          { className: "hl-group", open: hasProblem(g), dataset: { check: g.check.code } },
          h("summary", {}, g.check.title, h("span", { className: "badge", textContent: String(g.issues.length) })),
          h("p", { className: "muted small", textContent: g.check.help }),
          h("ul", { className: "hl-list" }, ...g.issues.map(row)),
        ),
      ),
      loaded && issues.length && clear.length && !pending ? h("p", { className: "muted small", textContent: `Also checked: ${clear.join(", ")}.` }) : "",
      loaded ? brokenEmbedsSection(deps.slots()) : "",
    ),
  );
}

/** A gap or sliver: the regions it involves (each opens the editor at the spot), what it is, and Open in editor. */
function spotRow(i: HealthIssue): HTMLElement {
  const spot = i.spot!;
  const focus = { ...spot, text: i.message };
  const editable = spot.regions.filter((id) => {
    const f = regionEntries().find((e) => e.id === id)?.feature;
    return !!f && canEdit(f);
  });
  const target = editable[0] ?? spot.regions[0];
  const open = (id: string) => () => void openRegionById(id, focus);
  return h(
    "li",
    { className: "hl-row hl-spot", dataset: { severity: i.severity, kind: spot.kind } },
    h("span", { className: "muted small", textContent: `Notice · ${spot.kind}` }),
    ...spot.regions.map((id) => h("button", { type: "button", className: "link", textContent: id, title: `Open ${id} in the editor at this spot`, onclick: open(id) })),
    h("span", { className: "muted", textContent: i.message }),
    h("button", {
      type: "button",
      className: "tonal tiny",
      textContent: "Open in editor",
      disabled: !editable.length,
      title: editable.length ? `Open ${target} in the editor, centred on the spot` : "You can't edit these maps",
      dataset: { act: "open-spot" },
      onclick: open(target),
    }),
  );
}

function row(i: HealthIssue): HTMLElement {
  if (i.spot) return spotRow(i);
  const { kind, id } = i.subject;
  // A pin or route opens in the editor of the map it belongs to (when that map is there).
  const map = kind === "pin" ? pinEntries().find((e) => e.id === id)?.feature?.properties.region : kind === "route" ? routeEntries().find((e) => e.id === id)?.feature?.properties.region : undefined;
  const target = kind === "region" ? id : map;
  const open = h("button", {
    type: "button",
    className: "link",
    textContent: id,
    title: target ? (kind === "region" ? `Open ${id}` : `Open the map ${target}, which holds this ${kind}`) : `content/${kind}s/${id}.json`,
    onclick: () => {
      if (target && deps.openRegion(target)) return;
      location.hash = "#regions";
    },
  });
  return h(
    "li",
    { className: "hl-row", dataset: { severity: i.severity } },
    h("span", { className: "muted small", textContent: `${i.severity === "problem" ? "Problem" : "Notice"} · ${kind === "region" ? "map" : kind}` }),
    open,
    h("span", { className: "muted", textContent: i.message }),
  );
}
