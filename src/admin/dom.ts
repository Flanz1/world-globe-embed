/** Tiny DOM helpers for the admin page. Everything is built with createElement and textContent, never HTML strings. */

export const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { dataset?: Record<string, string> } = {},
  ...children: (Node | string | null | false | undefined)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  const { dataset, ...rest } = props;
  Object.assign(el, rest);
  if (dataset) Object.assign(el.dataset, dataset);
  for (const c of children) if (c) el.append(c);
  return el;
}

/** A small round colour chip (the dot before a region's name). */
export function swatch(color: string): HTMLSpanElement {
  const el = h("span", { className: "swatch", ariaHidden: "true" });
  el.style.backgroundColor = color;
  return el;
}

/** The inspector's top line (Regions tab): icon or swatch, the name as a heading, a count, and Close (phones and tablets) when `close` is given. */
export function inspHead(lead: Element | null, title: string, count: string | null, close: (() => void) | null): HTMLElement {
  return h(
    "div",
    { className: "r-insp-head" },
    lead,
    h("h3", { className: "r-insp-title", tabIndex: -1, textContent: title }),
    count ? h("span", { className: "rcount", textContent: count }) : null,
    close ? h("button", { type: "button", className: "text r-insp-close", textContent: "Close", ariaLabel: "Close the details", onclick: close }) : null,
  );
}

/** An action button in an inspector: disabled with `why` as its tooltip, `action` as data-action. */
export const inspBtn = (text: string, action: string, onclick: () => void, why = "", cls = "ghost"): HTMLButtonElement => h("button", { type: "button", className: cls, textContent: text, onclick, disabled: !!why, title: why, dataset: { action } });

/**
 * Copies `text` and says "Copied" in `status`. If the clipboard can't be reached, says so instead: with `field` (the box
 * showing the text) it selects it for Ctrl+C, without it points at the text to select.
 */
export function copyText(text: string, status: HTMLElement, field?: HTMLInputElement | HTMLTextAreaElement): void {
  // No navigator.clipboard at all outside a secure context (plain http on a LAN address): the fallback below then too.
  const wrote = navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject(new Error("no clipboard"));
  void wrote.then(
    () => (status.textContent = "Copied"),
    () => {
      field?.select();
      status.textContent = field ? "Couldn't reach the clipboard; the code is selected, press Ctrl+C." : "Couldn't reach the clipboard: select the address and press Ctrl+C.";
    },
  );
}

/** The site root (the admin page lives at <root>/admin/). */
export const SITE = new URL("../", location.href);

const SVGNS = "http://www.w3.org/2000/svg";

/** An SVG icon (24 x 24 viewBox) with one <path> per entry of `paths` (its `d`). `attrs` go on the <svg> (aria-hidden by default), `pathAttrs` on every path. */
export function svg(paths: string[], attrs: Record<string, string> = { "aria-hidden": "true" }, pathAttrs: Record<string, string> = {}): SVGSVGElement {
  const el = document.createElementNS(SVGNS, "svg");
  el.setAttribute("viewBox", "0 0 24 24");
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const d of paths) {
    const path = document.createElementNS(SVGNS, "path");
    path.setAttribute("d", d);
    for (const [k, v] of Object.entries(pathAttrs)) path.setAttribute(k, v);
    el.append(path);
  }
  return el;
}

/** The folder icon in the Regions and Pins trees. */
export const folderIcon = (): SVGSVGElement => svg(["M3 6.5A1.5 1.5 0 014.5 5H9l2 2h8.5A1.5 1.5 0 0121 8.5v9a1.5 1.5 0 01-1.5 1.5h-15A1.5 1.5 0 013 17.5z"], { "aria-hidden": "true", class: "r-ficon" });

/** A Material You switch: the checkbox gets role=switch and the .md-switch look; `word` adds the On/Off word (standalone switches only). */
export function switchCtl(box: HTMLInputElement, word = false): HTMLElement {
  box.classList.add("md-switch");
  box.setAttribute("role", "switch");
  return h("span", { className: `sw-ctl${word ? " word" : ""}` }, box, h("span", { className: "sw-state", ariaHidden: "true" }));
}

/** A switch row: the label (and a muted help line) on the left, the switch on the right. */
export function switchRow(text: string | Node, box: HTMLInputElement, opts: { help?: string; word?: boolean; className?: string } = {}): HTMLLabelElement {
  return h(
    "label",
    { className: `sw-row${opts.className ? ` ${opts.className}` : ""}` },
    h("span", { className: "sw-text" }, h("span", {}, text), opts.help ? h("span", { className: "sw-help", textContent: opts.help }) : null),
    switchCtl(box, opts.word ?? false),
  );
}

/** Opens a floating popup of switches under (or beside) a button; Esc, a click outside or the button closes it. Phones get a bottom sheet. */
export function switchPopup(btn: HTMLElement, build: () => HTMLElement[], opts: { title?: string; sheetTitle?: string; label: string; align?: "left" | "right"; onClose?: () => void }): { close(): void } {
  const phone = matchMedia("(max-width: 599px)").matches;
  let closeFn = (): void => {};
  // Phones: a bottom sheet with a handle, a title naming what it changes and a Close button; larger screens: a small titled popup.
  const head = phone
    ? [h("div", { className: "sw-grab", ariaHidden: "true" }), h("div", { className: "sw-sheet-head" }, h("h3", { textContent: opts.sheetTitle ?? opts.title ?? opts.label }), h("button", { type: "button", className: "ghost", textContent: "Close", onclick: () => (closeFn(), btn.focus()) }))]
    : [opts.title ? h("div", { className: "sw-menu-title", textContent: opts.title }) : null];
  const menu = h("div", { className: "sw-menu", role: "dialog", ariaLabel: opts.label }, ...head, ...build());
  const scrim = phone ? h("div", { className: "sw-scrim" }) : null;
  if (phone) menu.classList.add("sheet");
  const host = btn.closest("dialog[open]") ?? document.body;
  host.append(...(scrim ? [scrim, menu] : [menu]));
  if (!phone) {
    const r = btn.getBoundingClientRect();
    const w = menu.offsetWidth;
    let left = opts.align === "right" ? r.right - w : r.left;
    left = Math.max(12, Math.min(left, innerWidth - w - 12));
    menu.style.left = `${left}px`;
    let top = r.bottom + 6;
    if (top + menu.offsetHeight > innerHeight - 8) top = Math.max(8, r.top - 6 - menu.offsetHeight);
    menu.style.top = `${top}px`;
  }
  btn.setAttribute("aria-expanded", "true");
  const close = () => {
    menu.remove();
    scrim?.remove();
    btn.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", onDown, true);
    document.removeEventListener("keydown", onKey, true);
    opts.onClose?.();
  };
  closeFn = close;
  const onDown = (e: Event) => {
    const t = e.target as Node;
    if (!menu.contains(t) && !btn.contains(t)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    e.preventDefault();
    close();
    btn.focus();
  };
  document.addEventListener("pointerdown", onDown, true);
  document.addEventListener("keydown", onKey, true);
  menu.querySelector<HTMLElement>("input")?.focus();
  return { close };
}
