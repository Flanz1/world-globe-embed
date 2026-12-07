/**
 * The embed's year, shared by the globe and flat viewers: what is shown is filtered to the items that exist in it
 * (shared/timeline.ts activeAt), a region with eras shows the era of that year, and a slider at the bottom centre lets
 * readers change it. The boot script picks the start year (?year=, else the slot timeline's; null: no filtering).
 *
 * The region painters (region-ui.ts makeVisibility, common.ts layerSwitches) and the pins (pins.ts) read `currentYear()`
 * and listen with `onYear`; each also `register`s its dated items, which decides whether the slider shows (only when
 * something shown has dates or eras, unless ?timeline=1) and where its ticks are. Changing the year never refetches a
 * region: era files load once, on demand, and repaints happen only when what is shown actually changes.
 */
import { changeYears, formatYear, hasDates, nextChange, prevChange, type Dated, type SlotTimeline } from "../shared/timeline.ts";
import { eraAt } from "../shared/eras.ts";
import type { ViewerConfig } from "../shared/types.ts";
import { COMPACT_QUERY } from "../shared/compact.ts";
import type { RegionContext } from "./contract.ts";

type Listener = (year: number) => void;

let year: number | null = null;
let tl: SlotTimeline | null = null;
/** ?timeline=0 hides the slider, ?timeline=1 shows it even with nothing dated (both need a slot timeline). */
let mode: "auto" | "off" | "on" = "auto";
let stageEl: HTMLElement | null = null;
const listeners = new Set<Listener>();
/** Dated items by source (regions, pins, eras): the slider's ticks. */
const sources = new Map<string, Dated[]>();
let ui: { box: HTMLElement; input: HTMLInputElement; out: HTMLOutputElement; prev: HTMLButtonElement; next: HTMLButtonElement; ticks: HTMLElement } | null = null;
let ticks: number[] = [];
let pending = 0;

/** The year shown, or null when dates are ignored. */
export const currentYear = (): number | null => year;

/** Calls `cb` (at most once a frame) whenever the year changes; returns the unsubscribe. */
export function onYear(cb: Listener): () => void {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}

/** Whether `items` (or any member) have dates. */
export const anyDated = (items: Iterable<Dated>): boolean => {
  for (const p of items) if (hasDates(p)) return true;
  return false;
};

/** Tells the timeline what a source shows (its dated items), so the slider appears when needed and ticks each change. */
export function register(key: string, items: Iterable<Dated>): void {
  const dated = [...items].filter(hasDates);
  if (dated.length) sources.set(key, dated);
  else sources.delete(key);
  refresh();
}

/** Moves to `y` (kept within the timeline); listeners hear once the next frame comes. */
export function setYear(y: number): void {
  if (year === null) return;
  const v = tl ? Math.min(tl.end, Math.max(tl.start, Math.round(y))) : Math.round(y);
  if (v === year) return;
  year = v;
  paint();
  if (pending) return;
  pending = requestAnimationFrame(() => {
    pending = 0;
    for (const cb of [...listeners]) cb(year!);
  });
}

/**
 * Called once by each viewer when it starts: the boot script's year and the slot timeline, and with a region that has
 * eras, the swapping between them.
 */
export function initTimeline(stage: HTMLElement, cfg: ViewerConfig, R: RegionContext | null, search = location.search): void {
  stageEl = stage;
  year = cfg.year ?? null;
  tl = cfg.timeline ?? null;
  const p = new URLSearchParams(search).get("timeline");
  mode = p === "0" || p === "false" ? "off" : p === "1" || p === "true" ? "on" : "auto";
  const eras = R?.eras;
  if (eras && year !== null) {
    register("eras", eras.list);
    // The era on screen, and the one last asked for (they differ while it loads, or after a failed load).
    let shown = eras.shown;
    let asked = shown;
    let seq = 0;
    let prefetched = false;
    // Lazily: every era once, the first time the reader touches the slider, so a swap is instant.
    const prefetch = () => {
      if (prefetched) return;
      prefetched = true;
      for (const e of eras.list) void eras.load(e.id);
    };
    stage.addEventListener("wge-timeline-touch", prefetch, { once: true });
    onYear((y) => {
      // No era exists in that year: keep the last one (its own dates hide it).
      const want = eraAt(eras.list, y) ?? asked;
      if (want === asked) return;
      asked = want;
      const n = ++seq;
      // Back to the era on screen before the other one loaded: nothing to swap.
      if (want === shown) return;
      void eras.load(want).then((r) => {
        if (n !== seq) return;
        if (r) {
          shown = want;
          eras.show(want, r);
        } else {
          // Failed: the next move of the slider asks again.
          asked = shown;
        }
      });
    });
  }
  refresh();
}

/** Shows, hides and updates the slider. */
function refresh(): void {
  if (!stageEl || year === null || !tl || mode === "off") return;
  if (mode === "auto" && !sources.size) {
    if (ui) ui.box.hidden = true;
    return;
  }
  ui ??= build(stageEl, tl);
  ui.box.hidden = false;
  ticks = changeYears([...sources.values()].flat(), tl.start, tl.end);
  const span = tl.end - tl.start;
  ui.ticks.replaceChildren(
    ...ticks.map((t) => {
      const i = document.createElement("i");
      // Native range thumbs are about 16 px wide: their centre runs from 8 px in to 8 px from the end.
      i.style.left = `calc(8px + (100% - 16px) * ${((t - tl!.start) / span).toFixed(5)})`;
      return i;
    }),
  );
  paint();
}

function paint(): void {
  if (!ui || year === null) return;
  const text = formatYear(year, tl?.label);
  if (ui.input.value !== String(year)) ui.input.value = String(year);
  ui.input.setAttribute("aria-valuetext", text);
  ui.out.textContent = text;
  const p = prevChange(ticks, year);
  const n = nextChange(ticks, year);
  ui.prev.disabled = p === null;
  ui.next.disabled = n === null;
  ui.prev.title = p === null ? "No earlier change" : `Previous change: ${formatYear(p, tl?.label)}`;
  ui.next.title = n === null ? "No later change" : `Next change: ${formatYear(n, tl?.label)}`;
}

const CSS = `
.wtl{position:absolute;left:50%;bottom:8px;z-index:2;transform:translateX(-50%);box-sizing:border-box;width:min(240px,calc(100% - 136px));padding:6px 10px 8px;border-radius:10px;background:var(--wge-panel);-webkit-backdrop-filter:var(--wge-blur);backdrop-filter:var(--wge-blur);color:var(--wge-on);font:12px/1.3 system-ui,sans-serif}
.wtl[hidden]{display:none}
.wtl-row{display:flex;align-items:center;gap:4px}
.wtl-year{flex:1;min-width:0;text-align:center;font:600 15px/1.3 system-ui,sans-serif;font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wtl-step{all:unset;box-sizing:border-box;flex:none;width:28px;height:28px;display:grid;place-items:center;border-radius:7px;cursor:pointer;font-size:18px;line-height:1}
.wtl-step:hover:not(:disabled){background:var(--wge-hover)}
.wtl-step:disabled{opacity:.35;cursor:default}
.wtl-step:focus-visible{outline:2px solid var(--wge-accent)}
.wtl-track{position:relative;padding-bottom:6px}
.wtl input{display:block;width:100%;margin:4px 0 0;accent-color:var(--wge-accent);cursor:pointer}
.wtl input:focus-visible{outline:2px solid var(--wge-accent);outline-offset:2px;border-radius:4px}
.wtl-ticks{position:absolute;left:0;right:0;bottom:0;height:5px;pointer-events:none}
.wtl-ticks i{position:absolute;top:0;width:2px;height:5px;margin-left:-1px;border-radius:1px;background:var(--wge-on);opacity:.6}
.wtl-ends{display:flex;justify-content:space-between;gap:8px;color:var(--wge-muted);font-size:11px;font-variant-numeric:tabular-nums}
@media (pointer:coarse){.wtl-step{width:44px;height:44px}.wtl input{height:28px}}
@media (pointer:coarse) and (max-width:340px){.wtl{padding:6px 6px 8px}.wtl-step{width:36px;height:36px}.wtl-year{font-size:13px}}
.rstack{max-height:min(60%,calc(100% - 64px),calc(100% - 2 * var(--wge-tl,0px) - 16px))}
@media ${COMPACT_QUERY}{.rstack{max-height:min(35%,calc(100% - 52px),calc(100% - var(--wge-tl,0px) - 24px))}}
`.replace(/\n/g, "");

function build(stage: HTMLElement, t: SlotTimeline): NonNullable<typeof ui> {
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);
  const box = document.createElement("div");
  box.className = "wtl";
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", "Year shown");
  const step = (dir: "prev" | "next", glyph: string, label: string) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "wtl-step";
    b.dataset.step = dir;
    b.textContent = glyph;
    b.setAttribute("aria-label", label);
    b.addEventListener("click", () => {
      touch();
      const to = year === null ? null : dir === "prev" ? prevChange(ticks, year) : nextChange(ticks, year);
      if (to !== null) setYear(to);
    });
    return b;
  };
  const prev = step("prev", "‹", "Previous change");
  const next = step("next", "›", "Next change");
  const out = document.createElement("output");
  out.className = "wtl-year";
  out.setAttribute("aria-live", "polite");
  const row = document.createElement("div");
  row.className = "wtl-row";
  row.append(prev, out, next);
  const input = document.createElement("input");
  input.type = "range";
  input.min = String(t.start);
  input.max = String(t.end);
  input.step = "1";
  input.setAttribute("aria-label", "Year");
  input.addEventListener("input", () => setYear(Number(input.value)));
  const tickBox = document.createElement("div");
  tickBox.className = "wtl-ticks";
  tickBox.setAttribute("aria-hidden", "true");
  const track = document.createElement("div");
  track.className = "wtl-track";
  track.append(input, tickBox);
  const ends = document.createElement("div");
  ends.className = "wtl-ends";
  ends.setAttribute("aria-hidden", "true");
  for (const v of [t.start, t.end]) {
    const s = document.createElement("span");
    s.textContent = formatYear(v, t.label);
    ends.append(s);
  }
  box.append(row, track, ends);
  const touch = () => stage.dispatchEvent(new Event("wge-timeline-touch"));
  for (const ev of ["pointerdown", "focusin"] as const) box.addEventListener(ev, touch);
  // Drags and the wheel on the slider shouldn't reach the map under it.
  for (const ev of ["pointerdown", "wheel"] as const) box.addEventListener(ev, (e) => e.stopPropagation());
  // Bottom centre, clear of the corner buttons' column on both sides (and the hint and part card rise above it: --wge-tl).
  stage.append(box);
  const root = document.documentElement.style;
  new ResizeObserver(() => (box.hidden ? root.removeProperty("--wge-tl") : root.setProperty("--wge-tl", `${box.offsetHeight + 8}px`))).observe(box);
  return { box, input, out, prev, next, ticks: tickBox };
}
