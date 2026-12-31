/**
 * The region embed's legend, shared by the globe and flat viewers: colour rows and layer switches in the left-edge
 * stack, folded into a chip that opens as a panel on a small embed. Split out of region-ui.ts, which re-exports it.
 */
import type { LegendEntry, LegendPosition } from "../shared/region.ts";
import { COMPACT_QUERY } from "../shared/compact.ts";
import { dismissable, watchQuery } from "./compact.ts";
import { leftStack, setStackPosition } from "./stack.ts";

/** Swatch CSS background: solid colour, or crisp 135° dual-colour diagonal stripes when `stripeColor` is set. */
const swatchBg = (e: Pick<LegendEntry, "color" | "stripeColor">): string =>
  e.stripeColor ? `repeating-linear-gradient(135deg, ${e.color} 0 4px, ${e.stripeColor} 4px 8px)` : e.color;

/** One section of the legend's layer switches: the regions it switches (ids), its name and the colours it lists. */
export interface LegendSection {
  ids: string[];
  name: string;
  rows: readonly LegendEntry[];
}

/** Rows of a section: its colours, a name once however many of its regions use it. */
export function mergeRows(rows: readonly LegendEntry[]): LegendEntry[] {
  const seen = new Set<string>();
  return rows.filter((e) => !seen.has(e.label.trim().toLowerCase()) && !!seen.add(e.label.trim().toLowerCase()));
}

/**
 * The legend's chip and panel (the legend's base look is in shared/page.ts). The rows sit in `.rkey-body`: in the flow of
 * the legend at normal sizes, the panel under the chip on a small embed (COMPACT_QUERY), where the header is the chip.
 */
export const LEGEND_CSS = `
.rkey{--ch:36px}.rkey-body{display:contents}.rkey-body[hidden]{display:none}@media (pointer:coarse){.rkey{--ch:44px}}
@media ${COMPACT_QUERY}{.rkey{flex:none;overflow:visible;max-height:none;background:none;box-shadow:none;-webkit-backdrop-filter:none;backdrop-filter:none;font-size:14px}.rkey-head{display:flex;align-items:center;gap:6px;width:auto;max-width:100%;min-height:var(--ch);padding:0 12px;border-radius:calc(var(--ch) / 2);background:var(--wge-panel);box-shadow:0 0 0 1px var(--wge-line);-webkit-backdrop-filter:var(--wge-blur);backdrop-filter:var(--wge-blur);font-size:14px}.rkey-t{min-width:0;overflow:hidden;text-overflow:ellipsis}.rkey-head::before{content:"▾";content:"▾" / "";order:2;flex:none;opacity:.7}.rkey-head[aria-expanded=false]::before{content:"▸";content:"▸" / ""}.rkey-head[aria-expanded]::after{content:"· " attr(data-n);order:1;flex:none;margin-left:0;opacity:1}.rkey-body{display:block;position:absolute;left:0;top:calc(100% + 6px);z-index:1;box-sizing:border-box;width:max-content;min-width:min(200px,calc(100vw - 80px));max-width:calc(100vw - 16px - max(60px,var(--wge-ins,0px)));max-height:calc(70vh - var(--ch) - 14px);max-height:calc(70dvh - var(--ch) - 14px);overflow:auto;overscroll-behavior:contain;padding-top:6px;border-radius:14px;background:var(--wge-panel);-webkit-backdrop-filter:var(--wge-blur);backdrop-filter:var(--wge-blur);box-shadow:0 0 0 1px var(--wge-line)}.rkey-body:focus-visible{outline:2px solid var(--wge-accent);outline-offset:-2px}}
`.replace(/\n/g, "");

let legendStyled = false;
function styleLegend(): void {
  if (legendStyled) return;
  legendStyled = true;
  const style = document.createElement("style");
  style.textContent = LEGEND_CSS;
  document.head.append(style);
}

/**
 * The region's legend: a colour swatch and a label per entry in the left-edge stack (.rstack), folded and
 * unfolded with its header button. Labels are set with textContent; colours are validated #rgb/#rrggbb before they get here.
 * On a small embed (compact.ts) the header is a chip (title and row count) and the rows open as a panel over the map,
 * which a press outside, Escape or the chip closes; focus moves into the panel and back.
 */
export function makeLegend(stage: HTMLElement): {
  set(entries: readonly LegendEntry[], title: string, contested?: boolean): void;
  /** Places the legend card in the requested corner (default: "left"). */
  setPosition(pos?: LegendPosition): void;
  /** Enables/disables unified legend mode (pin symbol filters docked inside the legend card). */
  setUnified(on: boolean): void;
  /**
   * Layer sections (set again to rebuild): a switch per section to show or hide its regions, with its colour keys
   * underneath (folded away while it is off).
   */
  layers(sections: readonly LegendSection[], hidden: ReadonlySet<string>, onToggle: (ids: string[], show: boolean) => void): void;
  /** `cb` runs whenever the open panel's size changes (the viewers lay the map labels out again, clear of it). */
  onLayout(cb: () => void): void;
} {
  styleLegend();
  const box = document.createElement("div");
  box.className = "rkey";
  box.hidden = true;
  const head = document.createElement("button");
  head.type = "button";
  head.className = "rkey-head";
  head.id = "rkey-head";
  head.setAttribute("aria-expanded", "true");
  const titleEl = document.createElement("span");
  titleEl.className = "rkey-t";
  head.append(titleEl);
  // The rows (and layer switches): in the flow of the legend, or the panel under the chip on a small embed.
  const body = document.createElement("div");
  body.className = "rkey-body";
  body.setAttribute("role", "group");
  body.setAttribute("aria-labelledby", head.id);
  body.tabIndex = -1;
  const list = document.createElement("ul");
  body.id = "rkey-body";
  head.setAttribute("aria-controls", body.id);
  const layerBox = document.createElement("div");
  layerBox.className = "rlayers";
  layerBox.hidden = true;
  const pinsSlot = document.createElement("div");
  pinsSlot.className = "rkey-pins";
  pinsSlot.hidden = true;
  body.append(list, pinsSlot, layerBox);
  box.append(head, body);
  leftStack(stage).append(box);
  let count = 0;
  let unifiedOn = false;
  const compact = watchQuery(COMPACT_QUERY, (c) => {
    // The embed was resized across the threshold: start over the way a fresh page would.
    open = !c;
    apply();
  });
  // Small embeds (the 360x240 Obsidian size, a phone) start folded so the legend doesn't cover the map.
  let open = !compact.matches;
  const syncBoxVisible = () => {
    const hasPins = unifiedOn && pinsSlot.childElementCount > 0;
    pinsSlot.hidden = !open || !hasPins;
    box.hidden = !count && !layerBox.childElementCount && !hasPins;
  };
  const apply = () => {
    head.setAttribute("aria-expanded", String(open));
    head.title = open ? "Hide legend" : "Show legend";
    body.hidden = !open;
    list.hidden = !open;
    layerBox.hidden = !open || !layerBox.childElementCount;
    syncBoxVisible();
  };
  /** The chip's row count: colour rows, docked pin rows, layer switches and their colour rows. */
  const refreshCount = () => {
    const pinRows = unifiedOn ? pinsSlot.querySelectorAll(".wpl-chip").length : 0;
    head.dataset.n = String(list.childElementCount + pinRows + layerBox.querySelectorAll(".rgroup-head, .rgroup-keys li").length);
  };
  new MutationObserver(() => {
    refreshCount();
    syncBoxVisible();
  }).observe(pinsSlot, { childList: true });
  head.addEventListener("click", () => {
    open = !open;
    apply();
    // On a small embed the panel takes the focus; the chip itself is where it goes back to (it has it already).
    if (open && compact.matches) body.focus({ preventScroll: true });
  });
  dismissable(box, () => open && compact.matches, (why) => {
    const inside = box.contains(document.activeElement);
    open = false;
    apply();
    if (why === "escape" || inside) head.focus({ preventScroll: true });
  });
  const layoutWatchers: (() => void)[] = [];
  let seen: ResizeObserver | null = null;
  // Clicks and drags on the legend shouldn't reach the viewer under it.
  for (const t of ["pointerdown", "wheel"] as const) box.addEventListener(t, (e) => e.stopPropagation());
  apply();
  return {
    setPosition(pos) {
      setStackPosition(stage, pos);
    },
    setUnified(on) {
      unifiedOn = on;
      apply();
      refreshCount();
    },
    onLayout(cb) {
      layoutWatchers.push(cb);
      seen ??= new ResizeObserver(() => layoutWatchers.forEach((f) => f()));
      seen.observe(body);
    },
    layers(sections, hidden, onToggle) {
      const blocks = sections.map((sec) => {
        const block = document.createElement("div");
        block.className = "rgroup";
        const label = document.createElement("label");
        label.className = "rgroup-head";
        const t = document.createElement("span");
        t.textContent = sec.name;
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.setAttribute("role", "switch");
        cb.checked = !sec.ids.every((id) => hidden.has(id));
        label.append(t, cb);
        block.append(label);
        const keys = mergeRows(sec.rows).map((e) => {
          const li = document.createElement("li");
          const sw = document.createElement("i");
          sw.style.background = swatchBg(e);
          const k = document.createElement("span");
          k.textContent = e.label;
          li.append(sw, k);
          return li;
        });
        if (keys.length) {
          const ul = document.createElement("ul");
          ul.className = "rgroup-keys";
          ul.hidden = !cb.checked;
          ul.append(...keys);
          block.append(ul);
          cb.addEventListener("change", () => (ul.hidden = !cb.checked));
        }
        cb.addEventListener("change", () => onToggle(sec.ids, cb.checked));
        return block;
      });
      layerBox.replaceChildren(...blocks);
      apply();
      refreshCount();
      syncBoxVisible();
    },
    set(entries, title, contested = false) {
      titleEl.textContent = title || "Legend";
      const rows = entries.map((e) => {
        const li = document.createElement("li");
        const sw = document.createElement("i");
        sw.style.background = swatchBg(e);
        const t = document.createElement("span");
        t.textContent = e.label;
        li.append(sw, t);
        return li;
      });
      if (contested) {
        // Hatching: where parts of different colours overlap.
        const li = document.createElement("li");
        li.className = "rkey-contested";
        const sw = document.createElement("i");
        sw.className = "dash";
        const t = document.createElement("span");
        t.textContent = "Contested";
        li.append(sw, t);
        rows.push(li);
      }
      list.replaceChildren(...rows);
      count = rows.length;
      refreshCount();
      syncBoxVisible();
    },
  };
}
