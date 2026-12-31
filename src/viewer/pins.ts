/**
 * Map pins in the embed, shared by the globe and flat viewers: ?pins=1 (or ?pins=holy-sites for the pins of the map with
 * that id; a map's embed shows its own pins by itself) fetches pins/<slot>.json and draws each pin as a small round marker on top of the map and the regions. A marker
 * shows its name on hover or focus; clicking it opens a card with the description and a link (normally to
 * the place's note in the Obsidian vault). Everything from the data is set with textContent or checked
 * first (links must be https), and the markers are plain DOM: no extra canvas, no WebGL.
 */
import { lonDelta } from "../shared/geo.ts";
import { pinIcon, inkFor } from "../shared/pin-icons.ts";
import type { PinStyleDefaults } from "../shared/region.ts";
import { leaderSvg, leftStack } from "./stack.ts";
import type { PinsMessage, PinsWantedMessage, Unchecked } from "./contract.ts";
import { activeAt, hasDates } from "../shared/timeline.ts";
import { currentYear, onYear, register } from "./timeline.ts";
import { PIN_ID, PIN_KINDS, kindInfo, cleanLegends, kindLabel, legendTitle, markerSize, resolveLegend, selectionIds, type LegendsByMap, parsePinsFile, parsePinsParam, pinColor, pinShown, safeLink, type PinData } from "../shared/pins.ts";

/** Where a pin is on screen, or that it can't be seen (far side of the globe, outside the flat view). */
export interface PinPoint {
  x: number;
  y: number;
  visible: boolean;
}

/** Asks the viewer to zoom in on these pins ([lon, lat] in the map image's frame); false if it can't zoom in any further. */
export type ZoomTo = (points: [number, number][]) => boolean;

export interface PinLayer {
  /** Positions every marker. `project` gets a pin's [lon, lat] in the map image's frame. */
  place(project: (at: [number, number]) => PinPoint): void;
  /** Applies region-level pin styling (contrast badges, dynamic anti-overlap sizing, always-on captions, unified legend). */
  setStyle?(style?: PinStyleDefaults, unified?: boolean): void;
  /** Passes current zoom & lock state so dynamic icons and captions scale/fade smoothly. */
  setZoomContext?(ctx: { zoomRatio?: number; unlocked?: boolean }): void;
  /** Takes the markers and the card off the page. */
  destroy(): void;
}

const SVG_NS = "http://www.w3.org/2000/svg";

const CSS = `
.wpins{position:absolute;inset:0;z-index:2;pointer-events:none;overflow:hidden}
.wpin{all:unset;box-sizing:border-box;position:absolute;left:0;top:0;display:grid;place-items:center;border-radius:50%;border:1.5px solid color-mix(in srgb,var(--wge-on) 75%,transparent);box-shadow:0 2px 6px rgba(0,0,0,.38);cursor:pointer;pointer-events:auto;will-change:transform}
.wpin.contrast{background:var(--wge-solid)!important;color:var(--wge-on)!important;border:2px solid var(--pin-c,var(--wge-accent));box-shadow:0 2px 8px rgba(0,0,0,.38)}
.wpin[hidden]{display:none}
.wpin:focus-visible{outline:2px solid #fff;outline-offset:2px}
.wpin[aria-expanded=true]{box-shadow:0 0 0 3px color-mix(in srgb,var(--wge-accent) 55%,transparent),0 2px 6px rgba(0,0,0,.45);z-index:2}
.wpin::after{content:attr(data-name);position:absolute;left:50%;bottom:calc(100% + 5px);transform:translateX(-50%);padding:3px 9px;border-radius:999px;background:var(--wge-solid);color:var(--wge-on);border:1px solid var(--wge-line);font:500 12px/1.3 system-ui,-apple-system,sans-serif;white-space:nowrap;max-width:60vw;overflow:hidden;text-overflow:ellipsis;opacity:0;pointer-events:none;transition:opacity .12s}
.wpin.has-cap::after{display:none}
.wpin:hover::after,.wpin:focus-visible::after{opacity:1}
.wpin-cap{position:absolute;left:0;top:0;z-index:3;padding:2px 9px;border-radius:999px;background:var(--wge-chip);color:var(--wge-on);border:1px solid var(--wge-line);-webkit-backdrop-filter:var(--wge-blur);backdrop-filter:var(--wge-blur);font:500 11.5px/1.3 system-ui,-apple-system,sans-serif;letter-spacing:.01em;white-space:nowrap;pointer-events:none;max-width:55vw;overflow:hidden;text-overflow:ellipsis;box-shadow:0 1px 4px rgba(0,0,0,.22);transition:opacity .18s ease}
.wpin-cap[hidden]{display:none}
.wpin-cap.light{background:color-mix(in srgb,var(--wge-on) 92%,var(--wge-bg));color:var(--wge-bg);border-color:color-mix(in srgb,var(--wge-bg) 16%,transparent);box-shadow:0 2px 6px rgba(0,0,0,.24)}
.wpin-cap.plain{background:none;border:0;box-shadow:none;-webkit-backdrop-filter:none;backdrop-filter:none;color:var(--wge-on);font-weight:600;text-shadow:0 1px 3px var(--wge-solid),0 0 6px var(--wge-solid);padding:1px 4px}
.wpin-cap .date{font-weight:400;font-size:10.5px;color:var(--wge-muted);margin-left:5px;font-variant-numeric:tabular-nums}
.wpin-cap.light .date{color:inherit}
@media (prefers-reduced-motion:reduce){.wpin::after{transition:none}}
@media (prefers-reduced-motion:reduce){.wpin-cap{transition:none}}
.wpin:hover,.wpin:focus-visible{z-index:2}
.wpin-card{position:absolute;left:8px;bottom:8px;z-index:6;box-sizing:border-box;width:min(300px,calc(100% - 16px));max-height:60%;overflow:auto;padding:10px 12px;border-radius:8px;background:var(--wge-solid);color:var(--wge-on);font:13px/1.4 system-ui,sans-serif;pointer-events:auto}
.wpin-card[hidden]{display:none}
.wpin-card h3{margin:0 24px 2px 0;font:700 14px/1.3 system-ui,sans-serif;overflow-wrap:anywhere}
.wpin-card .kind{margin:0 0 6px;font-size:11px;letter-spacing:.02em;color:var(--wge-muted)}
.wpin-card p{margin:0 0 8px;overflow-wrap:anywhere}
.wpin-card a{display:inline-block;padding:4px 10px;border-radius:6px;background:var(--wge-accent);color:var(--wge-on-accent);font-weight:600;text-decoration:none}
.wpin-card a:focus-visible,.wpin-card .x:focus-visible{outline:2px solid var(--wge-on);outline-offset:2px}
.wpin-card .x{all:unset;position:absolute;right:6px;top:6px;width:22px;height:22px;display:grid;place-items:center;border-radius:5px;cursor:pointer;font-size:16px;line-height:1}
.wpin-card .x:hover{background:var(--wge-hover)}
.wpin.wcl{border-color:color-mix(in srgb,var(--wge-on) 90%,transparent);background:var(--wge-solid);color:var(--wge-on);font:700 12px/1 system-ui,sans-serif;box-shadow:0 0 0 3px var(--ring,color-mix(in srgb,var(--wge-on) 30%,transparent)),0 1px 4px rgba(0,0,0,.55)}
.wcl-list{position:absolute;z-index:3;box-sizing:border-box;width:min(240px,calc(100% - 16px));max-height:50%;overflow:auto;padding:4px;border-radius:8px;background:var(--wge-solid);color:var(--wge-on);font:13px/1.3 system-ui,sans-serif;pointer-events:auto}
.wcl-list[hidden]{display:none}
.wcl-list button{all:unset;box-sizing:border-box;display:block;width:100%;padding:6px 8px;border-radius:5px;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wcl-list button:hover{background:var(--wge-hover)}
.wcl-list button:focus-visible{outline:2px solid var(--wge-on);outline-offset:-2px}
.wpl{border-radius:10px;background:var(--wge-panel);-webkit-backdrop-filter:var(--wge-blur);backdrop-filter:var(--wge-blur);color:var(--wge-on);font:12px/1.3 system-ui,sans-serif;display:flex;flex-direction:column;overflow:hidden;order:2}
.wpl[hidden]{display:none}
.wpl-head{all:unset;box-sizing:border-box;display:block;width:100%;padding:4px 8px;font-weight:600;cursor:pointer}
.wpl-head::after{content:"▾";margin-left:6px;opacity:.7}.wpl-head[aria-expanded=false]::after{content:"▸"}
.wpl-chips{display:flex;flex-direction:column;gap:3px;padding:0 6px 6px;overflow:auto;max-height:calc(6 * 31px)}
.wpl-chips[hidden]{display:none}
.wpl-group{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:28px;padding:0 4px 0 6px;cursor:pointer}
.wpl-group span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wpl-chip{all:unset;box-sizing:border-box;display:flex;align-items:center;min-height:28px;cursor:pointer}
.wpl-pill{flex:1;min-width:0;display:flex;align-items:center;gap:6px;min-height:28px;padding:0 8px;border-radius:14px;border:1px solid color-mix(in srgb,var(--wge-on) 45%,transparent);background:color-mix(in srgb,var(--wge-on) 8%,transparent);white-space:nowrap}
.wpl-pill i{flex:none;display:grid;place-items:center;width:18px;height:18px;border-radius:50%}
.wpl-pill span{overflow:hidden;text-overflow:ellipsis}
.wpl-pill .n{margin-left:auto;padding-left:8px;font-size:11px;font-variant-numeric:tabular-nums;text-decoration:none}
.wpl-pill::after{content:"✓";flex:none;width:12px;text-align:center}
.wpl-chip[aria-pressed=false] .wpl-pill{background:none;border-color:color-mix(in srgb,var(--wge-on) 30%,transparent)}
.wpl-chip[aria-pressed=false] .wpl-pill::after{content:""}
.wpl-chip[aria-pressed=false] .wpl-pill span:not(.n){text-decoration:line-through}
.wpl-chip:focus-visible .wpl-pill,.wpl-head:focus-visible{outline:2px solid var(--wge-on);outline-offset:1px}
.wpl-head:focus-visible{outline-offset:-2px}
@media (pointer:coarse){.wpl-chips{max-height:none;gap:0}.wpl-chip,.wpl-group{min-height:44px}}
`.replace(/\n/g, "");

/** Fetches and draws this slot's pins if the page asked for them (?pins=…); null when it didn't or there is nothing to show. */
/**
 * `fallback` is what a region embed asks for by itself (the region's own pins and its layers' pins) when the URL has no ?pins=.
 * `regionOff` says whether a region is switched off in the legend (a layer group's switch): the pins that belong to it hide with it.
 */
export async function setupPins(stage: HTMLElement, canvas: HTMLElement, slug: string, search = location.search, fallback?: string, zoomTo?: ZoomTo, legends?: LegendsByMap, regionOff?: (id: string) => boolean, prefetched?: Promise<unknown>): Promise<PinLayer | null> {
  const sel = parsePinsParam(new URLSearchParams(search).get("pins") ?? fallback);
  // The admin preview page has no pins file of its own: it gets them from the admin page (watchPreviewPins).
  if (!sel || slug === "preview" || !PIN_ID.test(slug)) return null;
  let file: ReturnType<typeof parsePinsFile>;
  try {
    // Usually the boot script has already fetched it (StartContext.firstPins); validated here either way.
    if (prefetched) file = parsePinsFile(await prefetched);
    else {
      const r = await fetch(new URL(`../../pins/${slug}.json`, location.href));
      file = r.ok ? parsePinsFile(await r.json()) : null;
    }
  } catch {
    file = null;
  }
  // The legend words belong to the maps the region shows by itself, so they only apply then (not with an own ?pins=).
  return buildPins(stage, canvas, file, sel, zoomTo, new URLSearchParams(search).has("pins") ? undefined : legends, selectionIds(fallback), regionOff);
}

/**
 * Admin preview only: the admin page sends the pins to show ({ type: "wge-pins", file, show }), as it has them
 * before they are deployed. Only same-origin messages from the parent count; the data is validated like a fetched file.
 * `regionOff` works as in setupPins: the pins of a layer that is switched off (or starts off) hide with it, as in the embed.
 */
export function watchPreviewPins(stage: HTMLElement, canvas: HTMLElement, set: (layer: PinLayer | null) => void, zoomTo?: ZoomTo, regionOff?: (id: string) => boolean): void {
  let layer: PinLayer | null = null;
  window.addEventListener("message", (e: MessageEvent<Unchecked<PinsMessage> | null>) => {
    if (e.origin !== location.origin || e.source !== window.parent || e.data?.type !== "wge-pins") return;
    layer?.destroy();
    const sel = parsePinsParam(typeof e.data.show === "string" ? e.data.show : null);
    layer = sel ? buildPins(stage, canvas, parsePinsFile(e.data.file), sel, zoomTo, cleanLegends(e.data.legends), typeof e.data.show === "string" ? selectionIds(e.data.show) : [], regionOff) : null;
    set(layer);
  });
  // The viewer starts after the page has loaded, so the admin page can't know when it's listening: ask for the pins.
  if (window.parent !== window) window.parent.postMessage({ type: "wge-pins-wanted" } satisfies PinsWantedMessage, location.origin);
}

function buildPins(stage: HTMLElement, canvas: HTMLElement, file: ReturnType<typeof parsePinsFile>, sel: NonNullable<ReturnType<typeof parsePinsParam>>, zoomTo?: ZoomTo, legends?: LegendsByMap, order: string[] = [], regionOff?: (id: string) => boolean): PinLayer | null {
  // The name of the map a pin belongs to, for its card.
  const mapName = new Map((file?.regions ?? []).map((m) => [m.id, m.name]));
  const labelOf = (p: PinData) => (p.region && mapName.get(p.region)) || "";
  const pins = (file?.pins ?? []).filter((p) => pinShown(sel, p));
  if (!pins.length) return null;
  const legend = resolveLegend(pins, legends, order);

  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);
  const layer = document.createElement("div");
  layer.className = "wpins";
  const card = document.createElement("div");
  card.className = "wpin-card";
  card.hidden = true;
  card.setAttribute("role", "dialog");
  stage.append(layer, card);

  // Wheel over a marker still zooms the map (the markers sit above the canvas).
  layer.addEventListener(
    "wheel",
    (e) => {
      const fwd = new WheelEvent("wheel", { deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, clientX: e.clientX, clientY: e.clientY, cancelable: true, bubbles: false });
      canvas.dispatchEvent(fwd);
      if (fwd.defaultPrevented) e.preventDefault();
    },
    { passive: false },
  );

  let open: HTMLButtonElement | null = null;
  let lastProject: ((at: [number, number]) => PinPoint) | null = null;
  const close = () => {
    const wasOpen = !!open;
    open?.setAttribute("aria-expanded", "false");
    open = null;
    card.hidden = true;
    if (wasOpen && lastProject) cluster(lastProject);
  };
  const show = (btn: HTMLButtonElement, p: PinData) => {
    if (open === btn) return close();
    open?.setAttribute("aria-expanded", "false");
    open = btn;
    btn.setAttribute("aria-expanded", "true");
    const title = document.createElement("h3");
    title.textContent = p.name;
    const kind = document.createElement("p");
    kind.className = "kind";
    kind.textContent = labelOf(p) ? `${labelOf(p)} · ${kindLabel(p.kind, legend)}` : kindLabel(p.kind, legend);
    const x = document.createElement("button");
    x.type = "button";
    x.className = "x";
    x.textContent = "×";
    x.setAttribute("aria-label", "Close");
    x.addEventListener("click", close);
    const parts: Node[] = [x, title, kind];
    if (p.description) {
      const d = document.createElement("p");
      d.textContent = p.description;
      parts.push(d);
    }
    const href = p.link ? safeLink(p.link) : null;
    if (href) {
      const a = document.createElement("a");
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = "Open note";
      parts.push(a);
    }
    card.replaceChildren(...parts);
    card.setAttribute("aria-label", p.name);
    card.hidden = false;
  };
  const gone = new AbortController();
  stage.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape" && open) {
        const b = open;
        close();
        focusPin(b);
      }
    },
    { signal: gone.signal },
  );
  // A click on the map itself (not a marker) puts the card away.
  canvas.addEventListener("pointerdown", close, { signal: gone.signal });

  const size = markerSize(Math.min(stage.clientWidth, stage.clientHeight));
  let regionStyle: PinStyleDefaults | undefined;
  let unifiedLegend = false;
  let zoomRatio = 1;
  let unlocked = false;
  const capLayer = document.createElement("div");
  capLayer.className = "wpins";
  capLayer.style.zIndex = "3";
  stage.append(capLayer);

  const markers = pins.map((p) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "wpin";
    b.hidden = true;
    b.dataset.name = p.name;
    b.setAttribute("aria-label", `${p.name}, ${labelOf(p) ? `${labelOf(p)}, ` : ""}${kindLabel(p.kind, legend)}`);
    b.setAttribute("aria-expanded", "false");
    const bg = pinColor(p);
    b.style.setProperty("--pin-c", bg);
    b.style.background = bg;
    b.style.color = inkFor(bg);
    b.style.width = b.style.height = `${size}px`;
    const svgIcon = pinIcon(p.kind, Math.round(size * 0.6));
    b.append(svgIcon);
    b.addEventListener("click", () => show(b, p));
    layer.append(b);
    const cap = document.createElement("div");
    cap.className = "wpin-cap";
    cap.hidden = true;
    cap.setAttribute("aria-hidden", "true");
    cap.textContent = p.name;
    if (p.dateLabel) {
      const dt = document.createElement("span");
      dt.className = "date";
      dt.textContent = p.dateLabel;
      cap.append(dt);
    }
    capLayer.append(cap);
    return { b, svgIcon, cap, capDims: null as { w: number; h: number } | null, line: null as SVGLineElement | null, p, x: 0, y: 0, d: size, on: false };
  });

  const applyMarkerStyle = () => {
    for (const m of markers) {
      const badge = m.p.badge ?? regionStyle?.badge ?? "classic";
      m.b.classList.toggle("contrast", badge === "contrast");
      const showCap = m.p.labelAlways === true || regionStyle?.showLabels === true;
      m.b.classList.toggle("has-cap", showCap);
      const st = m.p.labelStyle ?? "dark";
      m.cap.classList.toggle("light", st === "light");
      m.cap.classList.toggle("plain", st === "plain");
      m.capDims = null;
    }
  };
  applyMarkerStyle();

  /* ── Kind filter: one toggle chip per kind present, in the top-left stack ── */
  const off = new Set<string>();
  const counts = new Map<string, number>();
  for (const p of pins) counts.set(p.kind, (counts.get(p.kind) ?? 0) + 1);
  let panel: HTMLElement | null = null;
  let chips: HTMLDivElement | null = null;
  const dockPinChips = () => {
    if (!chips) return;
    const slot = unifiedLegend ? stage.querySelector<HTMLElement>(".rkey-pins") : null;
    if (slot) {
      slot.replaceChildren(...[...chips.children]);
      if (panel) panel.hidden = true;
    } else if (panel) {
      const existing = stage.querySelector<HTMLElement>(".rkey-pins");
      if (existing && existing.childElementCount) chips.replaceChildren(...[...existing.children]);
      panel.hidden = counts.size < 2;
    }
  };
  if (counts.size >= 1) {
    panel = document.createElement("div");
    panel.className = "wpl";
    if (counts.size < 2) panel.hidden = true;
    const head = document.createElement("button");
    head.type = "button";
    head.className = "wpl-head";
    head.textContent = legendTitle(legend);
    chips = document.createElement("div");
    chips.className = "wpl-chips";
    chips.id = "wpl-chips";
    head.setAttribute("aria-controls", chips.id);
    const fold = (open: boolean) => {
      head.setAttribute("aria-expanded", String(open));
      head.title = open ? "Hide pin filter" : "Show pin filter";
      chips!.hidden = !open;
    };
    fold(stage.clientWidth >= 420);
    head.addEventListener("click", () => fold(head.getAttribute("aria-expanded") !== "true"));
    for (const k of PIN_KINDS) {
      const n = counts.get(k.id);
      if (!n) continue;
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "wpl-chip";
      chip.setAttribute("aria-pressed", "true");
      chip.setAttribute("aria-label", `${kindLabel(k.id, legend)}, ${n} ${n === 1 ? "pin" : "pins"}`);
      const sw = document.createElement("i");
      sw.style.background = k.color;
      sw.style.color = inkFor(k.color);
      sw.append(pinIcon(k.id, 12));
      const label = document.createElement("span");
      const count = document.createElement("span");
      count.className = "n";
      count.textContent = String(n);
      label.textContent = kindLabel(k.id, legend);
      const pill = document.createElement("span");
      pill.className = "wpl-pill";
      pill.append(sw, label, count);
      chip.append(pill);
      chip.addEventListener("click", () => {
        const now = !off.has(k.id);
        if (now) off.add(k.id);
        else off.delete(k.id);
        chip.setAttribute("aria-pressed", String(!now));
        closeList();
        if (open && off.has(markers.find((m) => m.b === open)!.p.kind)) close();
        if (lastProject) cluster(lastProject);
      });
      chips.append(chip);
    }
    panel.append(head, chips);
    for (const t of ["pointerdown", "wheel"] as const) panel.addEventListener(t, (e) => e.stopPropagation());
    leftStack(stage).append(panel);
  }

  /* ── Clusters: markers that would overlap merge into one numbered marker ── */
  const gap = size * 1.1;
  const csize = size + 8;
  const clusterEls: HTMLButtonElement[] = [];
  const list = document.createElement("div");
  list.className = "wcl-list";
  list.hidden = true;
  stage.append(list);
  /** The cluster marker the list was opened from. */
  let listFrom: HTMLButtonElement | null = null;
  function closeList(): void {
    list.hidden = true;
  }
  const showList = (members: { p: PinData; b: HTMLButtonElement }[], x: number, y: number) => {
    list.replaceChildren(
      ...members.map(({ p, b }) => {
        const it = document.createElement("button");
        it.type = "button";
        it.textContent = p.name;
        it.addEventListener("click", () => {
          closeList();
          b.hidden = false;
          show(b, p);
          if (lastProject) cluster(lastProject);
          b.focus();
        });
        return it;
      }),
    );
    list.style.left = `${Math.max(8, Math.min(x - 120, stage.clientWidth - 248))}px`;
    list.style.top = `${Math.max(8, Math.min(y + csize / 2 + 4, stage.clientHeight - 60))}px`;
    list.hidden = false;
    (list.firstElementChild as HTMLElement | null)?.focus();
  };
  stage.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || list.hidden) return;
      // Focus in the list would drop to the page as it hides: back to the cluster it was opened from.
      const inList = list.contains(document.activeElement);
      closeList();
      if (inList && listFrom?.isConnected && !listFrom.hidden) listFrom.focus();
    },
    { signal: gone.signal },
  );
  canvas.addEventListener("pointerdown", closeList, { signal: gone.signal });

  const clusterBtn = (i: number): HTMLButtonElement => {
    let c = clusterEls[i];
    if (!c) {
      c = document.createElement("button");
      c.type = "button";
      c.className = "wpin wcl";
      c.style.width = c.style.height = `${csize}px`;
      layer.append(c);
      clusterEls[i] = c;
    }
    return c;
  };
  const clusterData = new Map<HTMLButtonElement, { members: typeof markers; x: number; y: number }>();
  /** Focus on a marker, or on the cluster it went back into once its card closed. */
  function focusPin(b: HTMLButtonElement): void {
    if (!b.hidden) return b.focus();
    for (const [c, d] of clusterData) if (d.members.some((m) => m.b === b)) return c.focus();
  }
  layer.addEventListener("click", (e) => {
    const c = (e.target as Element).closest<HTMLButtonElement>(".wcl");
    const d = c && clusterData.get(c);
    if (!d) return;
    listFrom = c;
    closeList();
    const pts = d.members.map((m) => m.p.at);
    const spread = Math.max(...pts.map((a) => Math.abs(lonDelta(pts[0][0], a[0])) + Math.abs(a[1] - pts[0][1])));
    if (spread < 1e-4 || !zoomTo || !zoomTo(pts)) showList(d.members, d.x, d.y);
  });

  /* ── Years (timeline.ts): a pin shows only in the years it exists; the open card closes when its pin goes ── */
  const dated = pins.some(hasDates);
  register("pins", pins);
  const aliveNow = (p: PinData) => {
    const y = currentYear();
    return y === null || activeAt(p, y);
  };
  const aliveKey = () => (dated ? pins.map((p) => (aliveNow(p) ? "1" : "0")).join("") : "");
  let alive = aliveKey();
  const stopYear = onYear(() => {
    const k = aliveKey();
    if (k === alive) return;
    alive = k;
    const o = open && markers.find((m) => m.b === open);
    if (o && !aliveNow(o.p)) close();
    closeList();
    if (lastProject) cluster(lastProject);
  });

  /** Positions every marker, applies dynamic anti-overlap sizing, captions, leader lines, or clustering. */
  function cluster(project: (at: [number, number]) => PinPoint): void {
    lastProject = project;
    // A pin whose region was switched off in the legend (its layer's switch) goes with it, an open card too.
    const offByLayer = (p: PinData) => !!p.region && !!regionOff?.(p.region);
    const openPin = open && markers.find((m) => m.b === open);
    if (open && openPin && offByLayer(openPin.p)) {
      open.setAttribute("aria-expanded", "false");
      open = null;
      card.hidden = true;
    }
    const noCluster = regionStyle?.cluster === false;
    const hidePinCap = (m: (typeof markers)[number]) => {
      if (!m.cap.hidden) m.cap.hidden = true;
      if (m.line) m.line.style.display = "none";
    };
    const placePinCap = (m: (typeof markers)[number], d: number) => {
      const showCap = m.p.labelAlways === true || regionStyle?.showLabels === true;
      if (!showCap || m.b.hidden) return hidePinCap(m);
      // Smoothly fade pin captions when unlocked and zoomed far out.
      const capAlpha = unlocked ? Math.max(0, Math.min(1, (zoomRatio - 0.55) / 0.25)) : 1;
      if (capAlpha <= 0.02) return hidePinCap(m);
      const r = d / 2;
      let cx = m.x + r + 5;
      let cy = m.y;
      let hasLeader = false;
      if (m.p.labelAt) {
        const lp = project(m.p.labelAt);
        if (lp.visible && Number.isFinite(lp.x) && Number.isFinite(lp.y)) {
          cx = lp.x;
          cy = lp.y;
          hasLeader = Math.hypot(cx - m.x, cy - m.y) > r + 4;
        }
      }
      if (m.cap.hidden) m.cap.hidden = false;
      if (!m.capDims) {
        const w = m.cap.offsetWidth;
        const h = m.cap.offsetHeight;
        if (w > 0 && h > 0) m.capDims = { w, h };
      }
      const cw = m.capDims?.w ?? 60;
      const ch = m.capDims?.h ?? 18;
      const left = m.p.labelAt ? Math.round(cx - cw / 2) : Math.round(cx);
      const top = Math.round(cy - ch / 2);
      m.cap.style.transform = `translate(${left}px,${top}px)`;
      m.cap.style.opacity = capAlpha < 0.99 ? capAlpha.toFixed(2) : "";
      if (hasLeader) {
        if (!m.line) {
          m.line = document.createElementNS(SVG_NS, "line");
          m.line.setAttribute("class", "rleader-g");
          m.line.setAttribute("stroke", "var(--wge-on)");
          m.line.setAttribute("stroke-opacity", "0.62");
          m.line.setAttribute("stroke-width", "1.25");
          m.line.setAttribute("stroke-linecap", "round");
          leaderSvg(stage).append(m.line);
        }
        m.line.style.display = "";
        m.line.style.opacity = capAlpha < 0.99 ? capAlpha.toFixed(2) : "";
        m.line.setAttribute("x1", String(Math.round(m.x)));
        m.line.setAttribute("y1", String(Math.round(m.y)));
        m.line.setAttribute("x2", String(Math.round(cx)));
        m.line.setAttribute("y2", String(Math.round(cy)));
      } else if (m.line) {
        m.line.style.display = "none";
      }
    };
    const sizeMarker = (m: (typeof markers)[number], d: number) => {
      const di = Math.round(d);
      if (m.d !== di) {
        m.d = di;
        m.b.style.width = m.b.style.height = `${di}px`;
        m.b.style.borderWidth = `${Math.max(1.2, Math.min(2.2, di * 0.085)).toFixed(1)}px`;
        const isz = String(Math.max(8, Math.round(di * 0.6)));
        m.svgIcon.setAttribute("width", isz);
        m.svgIcon.setAttribute("height", isz);
      }
    };
    const visMarkers: (typeof markers)[number][] = [];
    for (const m of markers) {
      const pt = project(m.p.at);
      m.on = pt.visible && Number.isFinite(pt.x) && Number.isFinite(pt.y) && !off.has(m.p.kind) && !offByLayer(m.p) && aliveNow(m.p);
      m.x = pt.x;
      m.y = pt.y;
      if (m.on) visMarkers.push(m);
    }
    if (noCluster) {
      clusterData.clear();
      for (const c of clusterEls) c.hidden = true;
      // Zoom-responsive + nearest-neighbor anti-overlap sizing so nearby event markers never swallow each other.
      const zoomFactor = Math.max(0.55, Math.min(1.25, Math.pow(Math.max(0.15, zoomRatio), 0.25)));
      for (const m of visMarkers) {
        const dyn = m.p.dynamic ?? regionStyle?.dynamic ?? true;
        const sc = m.p.scale ?? regionStyle?.scale ?? 1;
        let d = size * sc * (dyn ? zoomFactor : 1);
        if (dyn && visMarkers.length > 1) {
          let nearest = Infinity;
          for (const o of visMarkers) {
            if (o === m) continue;
            const dist = Math.hypot(o.x - m.x, o.y - m.y);
            if (dist < nearest) nearest = dist;
          }
          if (nearest < d * 1.25) d = Math.max(11, Math.min(d, nearest * 0.82));
        }
        d = Math.max(11, Math.min(34, d));
        sizeMarker(m, d);
        if (m.b.hidden) m.b.hidden = false;
        m.b.style.transform = `translate(${Math.round(m.x - m.d / 2)}px,${Math.round(m.y - m.d / 2)}px)`;
        placePinCap(m, m.d);
      }
      for (const m of markers)
        if (!m.on) {
          if (!m.b.hidden) m.b.hidden = true;
          hidePinCap(m);
        }
      return;
    }
    const cell = gap;
    const grid = new Map<string, { x: number; y: number; members: typeof markers }[]>();
    const groups: { x: number; y: number; members: typeof markers }[] = [];
    const keyOf = (cx: number, cy: number) => `${cx},${cy}`;
    for (const m of visMarkers) {
      // The open marker stays a single pin so its card keeps pointing at something.
      let g: (typeof groups)[number] | undefined;
      if (m.b !== open) {
        const cx = Math.floor(m.x / cell);
        const cy = Math.floor(m.y / cell);
        search: for (let dx = -1; dx <= 1; dx++)
          for (let dy = -1; dy <= 1; dy++)
            for (const c of grid.get(keyOf(cx + dx, cy + dy)) ?? []) {
              if (Math.hypot(c.x - m.x, c.y - m.y) < gap && c.members[0].b !== open) {
                g = c;
                break search;
              }
            }
      }
      if (g) {
        g.members.push(m);
        continue;
      }
      g = { x: m.x, y: m.y, members: [m] };
      groups.push(g);
      const k = keyOf(Math.floor(m.x / cell), Math.floor(m.y / cell));
      const a = grid.get(k);
      if (a) a.push(g);
      else grid.set(k, [g]);
    }
    let ci = 0;
    clusterData.clear();
    for (const g of groups) {
      if (g.members.length === 1) {
        const m = g.members[0];
        const sc = m.p.scale ?? regionStyle?.scale ?? 1;
        const dyn = m.p.dynamic ?? regionStyle?.dynamic ?? false;
        const zf = dyn ? Math.max(0.6, Math.min(1.2, Math.pow(Math.max(0.15, zoomRatio), 0.25))) : 1;
        sizeMarker(m, Math.max(12, Math.min(34, size * sc * zf)));
        if (m.b.hidden) m.b.hidden = false;
        m.b.style.transform = `translate(${Math.round(m.x - m.d / 2)}px,${Math.round(m.y - m.d / 2)}px)`;
        placePinCap(m, m.d);
        continue;
      }
      // Cluster centre: the mean of its members.
      const x = g.members.reduce((a, m) => a + m.x, 0) / g.members.length;
      const y = g.members.reduce((a, m) => a + m.y, 0) / g.members.length;
      const c = clusterBtn(ci++);
      const n = g.members.length;
      const kinds = new Set(g.members.map((m) => m.p.kind));
      c.textContent = String(n);
      c.dataset.name = `${n} pins`;
      c.setAttribute("aria-label", `${n} pins, zoom in`);
      c.style.setProperty("--ring", kinds.size === 1 ? kindInfo([...kinds][0]).color : "color-mix(in srgb,var(--wge-on) 30%,transparent)");
      c.hidden = false;
      c.style.transform = `translate(${Math.round(x - csize / 2)}px,${Math.round(y - csize / 2)}px)`;
      clusterData.set(c, { members: g.members, x, y });
      for (const m of g.members) {
        m.b.hidden = true;
        hidePinCap(m);
      }
    }
    for (let i = ci; i < clusterEls.length; i++) clusterEls[i].hidden = true;
    for (const m of markers)
      if (!m.on) {
        if (!m.b.hidden) m.b.hidden = true;
        hidePinCap(m);
      }
  }

  return {
    setStyle(st, unified) {
      regionStyle = st;
      if (unified !== undefined && unified !== unifiedLegend) {
        unifiedLegend = unified;
        dockPinChips();
      }
      applyMarkerStyle();
      if (lastProject) cluster(lastProject);
    },
    setZoomContext(ctx) {
      zoomRatio = ctx.zoomRatio ?? 1;
      unlocked = !!ctx.unlocked;
    },
    destroy() {
      gone.abort();
      stopYear();
      register("pins", []);
      if (unifiedLegend) stage.querySelector<HTMLElement>(".rkey-pins")?.replaceChildren();
      for (const m of markers) m.line?.remove();
      layer.remove();
      capLayer.remove();
      card.remove();
      list.remove();
      panel?.remove();
      style.remove();
    },
    place: cluster,
  };
}
