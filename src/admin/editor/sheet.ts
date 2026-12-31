/** The editor's inspector: one set of tabbed sections (Map, Parts, Pins, Routes, Legend). Wide screens: docked beside the
 *  map (never over it), with one header row (the tabs, each with its icon and name, then Fold); its left edge drags it
 *  narrower or wider, and Fold leaves an icon strip. Phones and tablets: a bottom sheet (peek / half / full) under the map,
 *  the same header row without Fold.
 *  Also the minimap: the globe preview as a rounded square over the map's bottom left, with Centre and Bigger globe. */
import { h } from "../dom.ts";
import { icon, type IconName } from "./icons.ts";

/**
 * One tab. `head` and `foot` (optional) stay put above and below the scrolling body while the tab is open: a toolbar,
 * a docked bar. The tab hides itself when nothing in `children` is shown.
 */
export type SheetSection = { id: string; title: string; icon: IconName; children: (Node | null | false)[]; head?: HTMLElement; foot?: HTMLElement };
import { SNAPS, nearestSnap, snapHeights, startTab, type SnapName } from "./sheet-math.ts";
import { tryStorage } from "../../shared/storage.ts";
const SHEET_KEY = "wge-ed-sheet";
const TAB_KEY = "wge-ed-tab";
const FOLD_KEY = "wge-ed-insp";
const WIDTH_KEY = "wge-ed-insp-w";
export const SHEET_QUERY = "(max-width: 860px)";
/** The docked inspector's width: what it starts at, and how narrow and wide it can be dragged. */
export const INSPECTOR_WIDTH = { start: 360, min: 280, max: 560 } as const;

/** Reading `sessionStorage` or `localStorage` can itself throw, so the store is named, not passed. */
const store = (s: "local" | "session"): Storage => (s === "local" ? localStorage : sessionStorage);
const read = (s: "local" | "session", k: string): string | null => tryStorage(() => store(s).getItem(k), null);
// Private window or blocked storage: the panel just doesn't remember.
const write = (s: "local" | "session", k: string, v: string): void => tryStorage(() => store(s).setItem(k, v), undefined);

export function sidePanel(opts: { frame: HTMLElement; banners: HTMLElement[]; sections: SheetSection[]; centre?: () => void; onLayout?: () => void; start?: string }): {
  el: HTMLElement;
  minimap: HTMLElement;
  refresh: () => void;
  badge: (id: string, text: string) => void;
  show: (id: string) => void;
  dispose: () => void;
} {
  const mq = matchMedia(SHEET_QUERY);
  // No visible title: the header row is the tabs. The panel keeps its name for screen readers.
  const el = h("div", { className: "ed-side", role: "region", ariaLabel: "Inspector" });
  let snap: SnapName = (SNAPS as string[]).includes(read("session", SHEET_KEY) ?? "") ? (read("session", SHEET_KEY) as SnapName) : "peek";
  // Wide screens open on opts.start (Parts; Region for a new region, which needs its id). The bottom sheet remembers its tab.
  let active = startTab(mq.matches ? read("session", TAB_KEY) : null, opts.start, opts.sections.map((s) => s.id));

  const handle = h("button", { type: "button", className: "ed-handle", ariaLabel: "Resize panel", title: "Resize panel: drag, or press the arrow keys" });
  handle.setAttribute("role", "slider");
  handle.setAttribute("aria-valuemin", "0");
  handle.setAttribute("aria-valuemax", "2");
  handle.append(h("span", { className: "ed-handle-bar", ariaHidden: "true" }));
  const tabs = h("div", { className: "ed-tabs", role: "tablist", ariaLabel: "Panel sections" });
  /** The folded inspector: an icon strip (one per tab, then Open). */
  const strip = h("div", { className: "ed-insp-strip", role: "toolbar", ariaLabel: "Inspector (folded)" });
  strip.setAttribute("aria-orientation", "vertical");
  const iconBtn = (name: IconName, label: string, act: string, onclick: () => void) => {
    const b = h("button", { type: "button", className: "ed-ib", title: label, ariaLabel: label, dataset: { act }, onclick });
    b.append(icon(name));
    return b;
  };
  const secs = opts.sections.map((s) => {
    const bodyId = `ed-sec-${s.id}`;
    const badge = h("span", { className: "ed-tab-badge", hidden: true, ariaHidden: "true" });
    const tab = h("button", { type: "button", className: "ed-tab", id: `${bodyId}-tab`, title: s.title }, icon(s.icon), h("span", { className: "ed-tab-name", textContent: s.title }), badge);
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-controls", bodyId);
    tab.dataset.sec = s.id;
    const body = h("div", { className: "ed-sec-body", id: bodyId }, ...s.children);
    const sec = h("section", { className: "ed-sec" }, body);
    sec.dataset.sec = s.id;
    sec.setAttribute("aria-label", s.title);
    const pick = iconBtn(s.icon, s.title, `inspector-${s.id}`, () => {
      show(s.id);
      setFolded(false);
    });
    pick.dataset.sec = s.id;
    tabs.append(tab);
    strip.append(pick);
    const head = s.head ? h("div", { className: "ed-sec-head", dataset: { sec: s.id } }, s.head) : null;
    const foot = s.foot ? h("div", { className: "ed-sec-foot", dataset: { sec: s.id } }, s.foot) : null;
    return { s, tab, sec, body, badge, pick, head, foot };
  });

  // Wide screens: the inspector is docked beside the map and folds to the icon strip.
  let folded = read("local", FOLD_KEY) === "folded";
  const setFolded = (f: boolean, save = true): void => {
    folded = f;
    if (save) write("local", FOLD_KEY, f ? "folded" : "open");
    el.dataset.folded = String(f);
    foldBtn.setAttribute("aria-expanded", String(!f));
    if (save) opts.onLayout?.();
  };
  const foldBtn = iconBtn("panel", "Fold the inspector", "inspector-fold", () => setFolded(true));
  strip.append(h("span", { className: "sep", ariaHidden: "true" }), iconBtn("panel", "Open the inspector", "inspector-open", () => setFolded(false)));
  /** Desktop studio header above the vertical Layer stack: "Layers" eyebrow + live count + Fold. */
  const layersCount = h("span", { className: "ed-sec-hint" });
  const layersHead = h("div", { className: "ed-layers-head" }, h("span", { className: "ed-layers-title", textContent: "Layers" }), layersCount, foldBtn);
  /** The header row: vertical Layer stack on desktop, compact horizontal tab bar on phones/tablets. */
  const inspHead = h("div", { className: "ed-insp-head" }, layersHead, tabs);
  /** Desktop Properties section eyebrow right below the Layer stack divider. */
  const propsBadge = h("span", { className: "ed-props-badge" });
  const propsHead = h("div", { className: "ed-props-head" }, h("span", { className: "ed-props-title", textContent: "Properties" }), propsBadge);

  // The left edge of the docked inspector: drag it (or use the arrow keys on it) to make the inspector narrower or wider.
  const grip = h("div", { className: "ed-insp-grip", tabIndex: 0, title: "Drag or use arrow keys to resize the inspector" });
  grip.setAttribute("role", "separator");
  grip.setAttribute("aria-orientation", "vertical");
  grip.setAttribute("aria-label", "Inspector width");
  grip.setAttribute("aria-valuemin", String(INSPECTOR_WIDTH.min));
  grip.setAttribute("aria-valuemax", String(INSPECTOR_WIDTH.max));
  const stored = Number(read("local", WIDTH_KEY));
  let width: number = stored >= INSPECTOR_WIDTH.min && stored <= INSPECTOR_WIDTH.max ? stored : INSPECTOR_WIDTH.start;
  const setWidth = (px: number, save = true): void => {
    width = Math.round(Math.max(INSPECTOR_WIDTH.min, Math.min(INSPECTOR_WIDTH.max, px)));
    el.style.setProperty("--ed-insp-w", `${width}px`);
    grip.setAttribute("aria-valuenow", String(width));
    if (save) write("local", WIDTH_KEY, String(width));
  };
  setWidth(width, false);
  let gripDrag: { x: number; w0: number } | null = null;
  grip.addEventListener("pointerdown", (e) => {
    if (mq.matches || folded) return;
    gripDrag = { x: e.clientX, w0: width };
    grip.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  grip.addEventListener("pointermove", (e) => {
    if (gripDrag) setWidth(gripDrag.w0 + (gripDrag.x - e.clientX), false);
  });
  const gripEnd = (e: PointerEvent): void => {
    if (!gripDrag) return;
    gripDrag = null;
    if (grip.hasPointerCapture(e.pointerId)) grip.releasePointerCapture(e.pointerId);
    setWidth(width);
  };
  grip.addEventListener("pointerup", gripEnd);
  grip.addEventListener("pointercancel", gripEnd);
  grip.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 64 : 16;
    const to = e.key === "ArrowLeft" ? width + step : e.key === "ArrowRight" ? width - step : e.key === "Home" ? INSPECTOR_WIDTH.max : e.key === "End" ? INSPECTOR_WIDTH.min : NaN;
    if (Number.isNaN(to)) return;
    e.preventDefault();
    setWidth(to);
  });

  // The minimap: the globe preview, cropped to a rounded square over the map's bottom left; its button makes it bigger.
  const grow = iconBtn("expand", "Bigger globe", "minimap-size", () => {
    const big = minimap.classList.toggle("big");
    grow.title = big ? "Smaller globe" : "Bigger globe";
    grow.setAttribute("aria-label", grow.title);
    grow.setAttribute("aria-pressed", String(big));
  });
  grow.setAttribute("aria-pressed", "false");
  // Centre on region: turns the globe it sits on, so it lives here (not in the Region tab).
  const centre = opts.centre ? iconBtn("centre", "Centre on map", "centre", opts.centre) : null;
  if (centre) centre.title = "Turn the globe to face the map";
  const miniBar = h("div", { className: "ed-mini-bar" }, h("span", { className: "ed-mini-lbl", textContent: "3D Globe" }), centre, grow);
  const minimap = h("div", { className: "ed-mini" }, h("div", { className: "ed-mini-disc" }, opts.frame), miniBar);
  for (const t of ["pointerdown", "mousedown", "wheel"] as const) minimap.addEventListener(t, (e) => e.stopPropagation());

  const scroll = h("div", { className: "ed-side-body" }, ...opts.banners, ...secs.map((x) => x.sec));
  const heads = h("div", { className: "ed-sec-heads" }, ...secs.map((x) => x.head));
  const foots = h("div", { className: "ed-sec-foots" }, ...secs.map((x) => x.foot));
  el.append(h("div", { className: "ed-sheet-head" }, handle, inspHead), propsHead, heads, scroll, foots, strip, grip);
  setFolded(folded, false);

  const bodyEl = (): HTMLElement | null => el.parentElement;
  /** The height the sheet and the map share: the body, less anything else stacked in it (the tool rail on phones). */
  const total = (): number => {
    const b = bodyEl();
    if (!b) return 600;
    let t = b.clientHeight;
    for (const c of b.children) if (c !== el && !c.classList.contains("ed-canvas-wrap")) t -= (c as HTMLElement).offsetHeight;
    return t;
  };
  const applyHeight = (px: number | null): void => {
    const b = bodyEl();
    if (!b) return;
    if (px === null || !mq.matches) b.style.removeProperty("--ed-sheet");
    else b.style.setProperty("--ed-sheet", `${Math.round(px)}px`);
  };
  const setSnap = (n: SnapName, save = true): void => {
    snap = n;
    if (save) write("session", SHEET_KEY, n);
    applyHeight(snapHeights(total())[n]);
    handle.setAttribute("aria-valuenow", String(SNAPS.indexOf(n)));
    handle.setAttribute("aria-valuetext", n);
    el.dataset.snap = n;
  };
  const visible = (x: (typeof secs)[number]): boolean => [...x.body.children].some((c) => !(c as HTMLElement).hidden);
  const show = (id: string): void => {
    active = id;
    if (mq.matches) write("session", TAB_KEY, id);
    for (const x of secs) {
      const on = x.s.id === id;
      x.tab.setAttribute("aria-selected", String(on));
      x.tab.tabIndex = on ? 0 : -1;
      x.sec.classList.toggle("active", on);
      x.pick.setAttribute("aria-pressed", String(on));
      if (x.head) x.head.hidden = !on;
      if (x.foot) x.foot.hidden = !on;
      if (on) propsBadge.textContent = x.s.title;
    }
  };
  const refresh = (): void => {
    let shownCount = 0;
    for (const x of secs) {
      const v = visible(x);
      if (v) shownCount++;
      x.tab.hidden = !v;
      x.pick.hidden = !v;
      x.sec.hidden = !v;
      if (!v && x.head) x.head.hidden = true;
      if (!v && x.foot) x.foot.hidden = true;
    }
    layersCount.textContent = `${shownCount} layers`;
    const first = secs.find(visible);
    if (first && !secs.some((x) => x.s.id === active && visible(x))) show(first.s.id);
    else show(active);
  };
  for (const x of secs) {
    x.body.setAttribute("role", "tabpanel");
    x.body.setAttribute("aria-labelledby", x.tab.id);
  }
  const mode = (): void => {
    const sheet = mq.matches;
    el.dataset.mode = sheet ? "sheet" : "panel";
    if (sheet) setSnap(snap, false);
    else applyHeight(null);
    opts.onLayout?.();
  };
  // A banner (unsaved work kept, someone else editing) or an error message opens a folded inspector, so it isn't missed.
  const unfoldFor = new MutationObserver(() => {
    if (folded && opts.banners.some((b) => !b.hidden && (b.textContent ?? "").trim() && (!b.classList.contains("ed-msg") || b.classList.contains("error")))) {
      setFolded(false, false);
      opts.onLayout?.();
    }
  });
  for (const b of opts.banners) unfoldFor.observe(b, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["hidden", "class"] });

  for (const x of secs)
    x.tab.addEventListener("click", () => {
      show(x.s.id);
      if (mq.matches && snap === "peek") setSnap("half");
    });
  tabs.addEventListener("keydown", (e) => {
    const shown = secs.filter((x) => !x.tab.hidden);
    const i = shown.findIndex((x) => x.tab === document.activeElement);
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d || i < 0) return;
    e.preventDefault();
    const n = shown[(i + d + shown.length) % shown.length];
    show(n.s.id);
    n.tab.focus();
  });

  // Drag the handle (or the strip around it); a tap steps up one height, then back to peek.
  // `onHandle`: the press began on the handle (pointerup's target is sheetHead itself, which holds the capture).
  let drag: { y: number; h0: number; moved: boolean; onHandle: boolean } | null = null;
  const sheetHead = el.firstElementChild as HTMLElement;
  sheetHead.addEventListener("pointerdown", (e) => {
    if (!mq.matches || (e.target as HTMLElement).closest(".ed-tab, .ed-palette, .ed-ib")) return;
    drag = { y: e.clientY, h0: el.getBoundingClientRect().height, moved: false, onHandle: !!(e.target as HTMLElement).closest(".ed-handle") };
    sheetHead.setPointerCapture(e.pointerId);
  });
  sheetHead.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dy = drag.y - e.clientY;
    if (Math.abs(dy) > 4) drag.moved = true;
    if (!drag.moved) return;
    const s = snapHeights(total());
    applyHeight(Math.max(s.peek, Math.min(s.full, drag.h0 + dy)));
  });
  const end = (e: PointerEvent): void => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (sheetHead.hasPointerCapture(e.pointerId)) sheetHead.releasePointerCapture(e.pointerId);
    if (d.moved) setSnap(nearestSnap(el.getBoundingClientRect().height, total()));
    else if (d.onHandle && e.type === "pointerup") setSnap(SNAPS[(SNAPS.indexOf(snap) + 1) % SNAPS.length]);
  };
  sheetHead.addEventListener("pointerup", end);
  sheetHead.addEventListener("pointercancel", end);
  handle.addEventListener("keydown", (e) => {
    const i = SNAPS.indexOf(snap);
    const to = e.key === "ArrowUp" || e.key === "ArrowRight" ? i + 1 : e.key === "ArrowDown" || e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? 2 : e.key === "Enter" || e.key === " " ? (i + 1) % 3 : -1;
    if (to < 0) return;
    e.preventDefault();
    setSnap(SNAPS[Math.max(0, Math.min(2, to))]);
  });
  // A pointer tap fires a click too; keyboard Enter/Space is handled above, so swallow the click.
  handle.addEventListener("click", (e) => e.preventDefault());

  const onResize = (): void => {
    if (mq.matches) setSnap(snap, false);
  };
  mq.addEventListener("change", mode);
  addEventListener("resize", onResize);
  // Measuring needs the dialog to be shown, so the editor calls refresh() after showModal().
  return {
    el,
    minimap,
    show: (id) => {
      if (secs.some((x) => x.s.id === id && !x.tab.hidden)) show(id);
    },
    badge: (id, text) => {
      const x = secs.find((y) => y.s.id === id);
      if (!x) return;
      x.badge.textContent = text;
      x.badge.hidden = !text;
      x.pick.title = text ? `${x.s.title} (${text})` : x.s.title;
    },
    refresh: () => {
      refresh();
      mode();
    },
    dispose: () => {
      mq.removeEventListener("change", mode);
      removeEventListener("resize", onResize);
      unfoldFor.disconnect();
    },
  };
}
