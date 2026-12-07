/**
 * Routes in the embed (roads, trade routes, rivers, sea lanes, army marches, pilgrim paths), shared by the globe and the
 * flat viewer and loaded only when asked (route-load.ts): fetches routes/<slot>.json and draws each route on a 2D canvas
 * over the map, every edge a great circle, redrawn in screen space each frame so the lines stay crisp at any zoom.
 * The canvas sits right above the map and the regions and below the pins. Hovering a line shows its name, clicking it
 * opens a card with its kind, real length (with the slot's world radius) and travel times, description and note link.
 * Every route also has an invisible button at its midpoint, so it can be reached with the keyboard; the left stack gets
 * a legend with one switch per kind. Everything from the data is set with textContent or checked first.
 */
import type { Position } from "../shared/geo.ts";
import { pointSegmentDistance } from "../shared/geo.ts";
import { cleanTravel, formatDuration, formatLength, validRadius } from "../shared/measure.ts";
import { routeShown, type RouteSelection } from "../shared/params.ts";
import { drawArrows, lineSample, strokeCasing, strokeRuns } from "../shared/route-draw.ts";
import { globePath, lineStyle, midpoint, parseRoutesFile, routeColor, routeKindInfo, routeLengthKm, ROUTE_ID, ROUTE_KINDS, wrapCopies, type LineStyle, type RouteData, type RouteKind } from "../shared/routes.ts";
import { safeLink } from "../shared/pins.ts";
import type { ViewerConfig } from "../shared/types.ts";
import { leftStack } from "./stack.ts";
import { activeAt } from "../shared/timeline.ts";
import { currentYear, onYear, register } from "./timeline.ts";

export interface RouteHost {
  canvas: HTMLCanvasElement;
  stage: HTMLElement;
  /** Stage-local position of a globe position (after padding and shift): the ruler's project. `nearX` keeps a line on one copy of the flat map. */
  project(p: Position, nearX?: number): { x: number; y: number; ok: boolean };
  /** Flat map only: how wide one copy of the map is on screen (it repeats sideways). */
  span?: () => number;
  /** Whether a map (region id) is switched off in the legend: its routes hide with its pins. */
  regionOff?: (id: string) => boolean;
}

export interface RouteLayer {
  /** Draws the routes for the current view. */
  redraw(): void;
  destroy(): void;
}

const LINE_W = 2.5;

const CSS = `
.wrt-cv{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
.wrt-layer{position:absolute;inset:0;pointer-events:none;overflow:hidden}
.wrt-btn{all:unset;box-sizing:border-box;position:absolute;left:0;top:0;width:22px;height:22px;border-radius:50%;pointer-events:none;will-change:transform}
.wrt-btn[hidden]{display:none}
.wrt-btn:focus-visible{outline:2px solid var(--wge-on);outline-offset:1px;background:color-mix(in srgb,var(--wge-solid) 55%,transparent);z-index:2}
.wrt-btn::after,.wrt-tip{position:absolute;padding:2px 7px;border-radius:5px;background:var(--wge-solid);color:var(--wge-on);font:600 12px/1.3 system-ui,sans-serif;white-space:nowrap;max-width:60vw;overflow:hidden;text-overflow:ellipsis;pointer-events:none}
.wrt-btn::after{content:attr(data-name);left:50%;bottom:calc(100% + 5px);transform:translateX(-50%);opacity:0}
.wrt-btn:focus-visible::after{opacity:1}
.wrt-tip{left:0;top:0;z-index:2}
.wrt-tip[hidden]{display:none}
.wrt-card{position:absolute;left:8px;bottom:8px;z-index:3;box-sizing:border-box;width:min(300px,calc(100% - 16px));max-height:60%;overflow:auto;padding:10px 12px;border-radius:8px;background:var(--wge-solid);color:var(--wge-on);font:13px/1.4 system-ui,sans-serif;pointer-events:auto}
@media (max-width:420px){.wrt-card{width:calc(100% - 68px)}}
@media (max-width:420px) and (pointer:coarse){.wrt-card{width:calc(100% - 84px)}}
.wrt-card[hidden]{display:none}
.wrt-card h3{margin:0 34px 2px 0;font:700 14px/1.3 system-ui,sans-serif;overflow-wrap:anywhere}
.wrt-card .kind{margin:0 0 6px;font-size:12px;color:var(--wge-muted)}
.wrt-card dl{margin:6px 0 8px;display:grid;gap:6px;border-top:1px solid var(--wge-accent);padding-top:6px}
.wrt-card dt{font-size:11px;font-weight:600;letter-spacing:.02em;color:var(--wge-muted)}
.wrt-card dd{margin:0;overflow-wrap:anywhere}
.wrt-card p{margin:0 0 8px;overflow-wrap:anywhere}
.wrt-card a{display:inline-block;padding:4px 10px;border-radius:6px;background:var(--wge-accent);color:var(--wge-on-accent);font-weight:600;text-decoration:none}
.wrt-card a:focus-visible,.wrt-card .x:focus-visible{outline:2px solid var(--wge-on);outline-offset:2px}
.wrt-card .x{all:unset;position:absolute;right:4px;top:4px;width:32px;height:32px;display:grid;place-items:center;border-radius:6px;cursor:pointer;font-size:20px;line-height:1}
@media (pointer:coarse){.wrt-card .x{width:44px;height:44px;right:0;top:0}}
.wrt-card .x:hover{background:var(--wge-hover)}
.wrl{border-radius:10px;background:var(--wge-panel);-webkit-backdrop-filter:var(--wge-blur);backdrop-filter:var(--wge-blur);color:var(--wge-on);font:12px/1.3 system-ui,sans-serif;display:flex;flex-direction:column;overflow:hidden;order:3}
.wrl-head{all:unset;box-sizing:border-box;display:block;width:100%;padding:4px 8px;font-weight:600;cursor:pointer}
.wrl-head::after{content:"▾";margin-left:6px;opacity:.7}.wrl-head[aria-expanded=false]::after{content:"▸"}
.wrl-head:focus-visible{outline:2px solid var(--wge-on);outline-offset:-2px}
.wrl-chips{display:flex;flex-direction:column;gap:3px;padding:0 6px 6px;overflow:auto;max-height:calc(6 * 31px)}
.wrl-chips[hidden]{display:none}
.wrl-chip{all:unset;box-sizing:border-box;display:flex;align-items:center;min-height:28px;cursor:pointer}
.wrl-pill{flex:1;min-width:0;display:flex;align-items:center;gap:6px;min-height:28px;padding:0 8px;border-radius:14px;border:1px solid color-mix(in srgb,var(--wge-on) 45%,transparent);background:color-mix(in srgb,var(--wge-on) 16%,transparent);white-space:nowrap}
.wrl-pill svg{flex:none}
.wrl-pill span{overflow:hidden;text-overflow:ellipsis}
.wrl-pill .n{margin-left:auto;padding-left:8px;opacity:.75}
.wrl-pill::after{content:"✓";flex:none;width:12px;text-align:center}
.wrl-chip[aria-pressed=false] .wrl-pill{background:none;border-color:color-mix(in srgb,var(--wge-on) 30%,transparent)}
.wrl-chip[aria-pressed=false] .wrl-pill::after{content:""}
.wrl-chip[aria-pressed=false] .wrl-pill span:not(.n){text-decoration:line-through;opacity:.8}
.wrl-chip:focus-visible .wrl-pill{outline:2px solid var(--wge-on);outline-offset:1px}
@media (pointer:coarse){.wrl-chips{max-height:none;gap:0}.wrl-chip{min-height:44px}}
`.replace(/\n/g, "");

interface Item {
  r: RouteData;
  /** Sections in the globe's frame, every edge a great circle. */
  paths: Position[][];
  /** Halfway along, in the globe's frame. */
  mid: Position | null;
  km: number;
  color: string;
  style: LineStyle;
  btn: HTMLButtonElement;
  /** What the last draw put on screen: runs of stage-local points (the far side of the globe splits a section). */
  runs: { x: number; y: number }[][];
}

/** Fetches the slot's routes and draws those in `sel`; null when there are none to show. */
export async function setupRoutes(cfg: ViewerConfig, host: RouteHost, sel: RouteSelection): Promise<RouteLayer | null> {
  if (!ROUTE_ID.test(cfg.slug)) return null;
  let file: ReturnType<typeof parseRoutesFile>;
  try {
    const r = await fetch(new URL(`../../routes/${cfg.slug}.json`, location.href));
    file = r.ok ? parseRoutesFile(await r.json()) : null;
  } catch {
    file = null;
  }
  const routes = (file?.routes ?? []).filter((r) => routeShown(sel, r));
  if (!routes.length) return null;
  return buildRoutes(cfg, host, routes, new Map((file?.regions ?? []).map((m) => [m.id, m.name])));
}

/**
 * Admin preview only: builds the layer from a routes file the admin page sent (with the pins, { type: "wge-pins", routes,
 * show }), validated like a fetched one. Null when none of them is shown.
 */
export function previewRoutes(cfg: ViewerConfig, host: RouteHost, sel: RouteSelection, data: unknown): RouteLayer | null {
  const file = parseRoutesFile(data);
  const routes = (file?.routes ?? []).filter((r) => routeShown(sel, r));
  if (!routes.length) return null;
  return buildRoutes(cfg, host, routes, new Map((file?.regions ?? []).map((m) => [m.id, m.name])));
}

function buildRoutes(cfg: ViewerConfig, host: RouteHost, routes: RouteData[], mapNames: Map<string, string>): RouteLayer {
  const { stage, canvas } = host;
  const frame = { north: cfg.north, south: cfg.south, shift: cfg.shift };
  const radius = validRadius(cfg.radius) ? cfg.radius : 0;
  const travel = cleanTravel(cfg.travel);
  const coarse = matchMedia("(pointer: coarse)").matches;

  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);
  const cv = document.createElement("canvas");
  cv.className = "wrt-cv";
  cv.setAttribute("aria-hidden", "true");
  const layer = document.createElement("div");
  layer.className = "wrt-layer";
  const tip = document.createElement("div");
  tip.className = "wrt-tip";
  tip.hidden = true;
  tip.setAttribute("aria-hidden", "true");
  const card = document.createElement("div");
  card.className = "wrt-card";
  card.hidden = true;
  card.setAttribute("role", "dialog");
  // Right above the map (and the regions drawn on it), below the labels, pins and cards appended after it.
  canvas.after(cv, layer);
  stage.append(tip, card);

  const kindText = (r: RouteData) => {
    const k = routeKindInfo(r.kind).label;
    const m = r.region && mapNames.get(r.region);
    return m ? `${m} · ${k}` : k;
  };
  const items: Item[] = routes.map((r) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "wrt-btn";
    btn.hidden = true;
    btn.dataset.name = r.name;
    btn.dataset.route = r.id;
    btn.setAttribute("aria-label", `${r.name}, ${kindText(r)}, route`);
    btn.setAttribute("aria-expanded", "false");
    layer.append(btn);
    const paths = r.lines.map((l) => globePath(l, frame));
    return { r, paths, mid: midpoint(paths), km: radius ? routeLengthKm(r.lines, frame, radius) : 0, color: routeColor(r), style: lineStyle(r.kind, LINE_W), btn, runs: [] };
  });

  const off = new Set<RouteKind>();
  let hovered: Item | null = null;
  let open: Item | null = null;
  /* Years (timeline.ts): a route shows only in the years it exists, like pins. */
  register("routes", routes);
  const aliveNow = (r: RouteData) => {
    const y = currentYear();
    return y === null || activeAt(r, y);
  };
  const shown = (it: Item) => !off.has(it.r.kind) && aliveNow(it.r) && !(it.r.region && host.regionOff?.(it.r.region));

  /* ── Drawing ── */
  function draw(): void {
    const w = Math.max(1, stage.clientWidth);
    const h = Math.max(1, stage.clientHeight);
    const d = Math.min(window.devicePixelRatio || 1, 2);
    if (cv.width !== Math.round(w * d) || cv.height !== Math.round(h * d)) {
      cv.width = Math.round(w * d);
      cv.height = Math.round(h * d);
    }
    const g = cv.getContext("2d")!;
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, w, h);
    const span = host.span?.();
    for (const it of items) {
      it.runs = [];
      if (!shown(it)) continue;
      for (const path of it.paths) {
        let prevX: number | undefined;
        let cur: { x: number; y: number }[] = [];
        for (const p of path) {
          const s = host.project(p, prevX);
          prevX = s.x;
          if (!s.ok || !Number.isFinite(s.x) || !Number.isFinite(s.y)) {
            if (cur.length > 1) it.runs.push(cur);
            cur = [];
            continue;
          }
          cur.push({ x: s.x, y: s.y });
        }
        if (cur.length > 1) it.runs.push(cur);
      }
      // The flat map repeats sideways: a line near the edge (or across ±180°) shows on every copy in view.
      if (span) {
        const copies: { x: number; y: number }[][] = [];
        for (const run of it.runs) {
          let lo = Infinity;
          let hi = -Infinity;
          for (const q of run) {
            lo = Math.min(lo, q.x);
            hi = Math.max(hi, q.x);
          }
          for (const dx of wrapCopies(lo - 20, hi + 20, span, w)) copies.push(dx ? run.map((q) => ({ x: q.x + dx, y: q.y })) : run);
        }
        it.runs = copies;
      }
    }
    const lit = (it: Item) => it === hovered || it === open || it.btn === document.activeElement;
    const width = (it: Item) => it.style.width * (lit(it) ? 1.7 : 1);
    // Casings first, so where routes cross the colours sit on top of every casing.
    for (const it of items) strokeCasing(g, it.runs, it.style, width(it));
    for (const it of items) {
      strokeRuns(g, it.runs, it.style, width(it), it.color);
      if (it.style.arrows) drawArrows(g, it.runs, width(it), it.color);
    }
    // Keyboard handles at each route's midpoint.
    for (const it of items) {
      const s = it.mid && shown(it) ? host.project(it.mid) : null;
      const on = !!s && s.ok && s.x >= 0 && s.x <= w && s.y >= 0 && s.y <= h;
      if (it.btn.hidden === on) it.btn.hidden = !on;
      if (on) it.btn.style.transform = `translate(${Math.round(s!.x - 11)}px,${Math.round(s!.y - 11)}px)`;
    }
    if (open && !open.runs.length) close();
  }

  /** The route nearest a stage-local point, within reach of the pointer. */
  function hit(x: number, y: number): Item | null {
    const reach = coarse ? 14 : 8;
    let best: Item | null = null;
    let bestD = reach;
    for (const it of items)
      for (const run of it.runs)
        for (let i = 1; i < run.length; i++) {
          const dd = pointSegmentDistance(x, y, run[i - 1].x, run[i - 1].y, run[i].x, run[i].y);
          if (dd < bestD) {
            bestD = dd;
            best = it;
          }
        }
    return best;
  }

  /* ── The card ── */
  let opener: HTMLElement | null = null;
  function close(): void {
    if (!open) return;
    open.btn.setAttribute("aria-expanded", "false");
    open = null;
    card.hidden = true;
    draw();
  }
  function show(it: Item, from: HTMLElement | null): void {
    open?.btn.setAttribute("aria-expanded", "false");
    open = it;
    opener = from;
    it.btn.setAttribute("aria-expanded", "true");
    const r = it.r;
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => {
      const e = document.createElement(tag);
      if (text) e.textContent = text;
      if (cls) e.className = cls;
      return e;
    };
    const x = el("button", "×", "x");
    x.type = "button";
    x.setAttribute("aria-label", "Close");
    x.addEventListener("click", () => {
      const back = opener;
      close();
      back?.focus();
    });
    const parts: Node[] = [x, el("h3", r.name), el("p", kindText(r), "kind")];
    if (it.km > 0) {
      const dl = el("dl");
      dl.append(el("dt", "Length"), el("dd", `${formatLength(it.km, "km")} (${formatLength(it.km, "mi")})`));
      if (travel.length) {
        const dd = el("dd");
        dd.append(...travel.flatMap((t, i) => [...(i ? [el("br")] : []), document.createTextNode(`${t.label}: ${formatDuration(it.km / t.kmPerDay)}`)]));
        dl.append(el("dt", "Travel time"), dd);
      }
      parts.push(dl);
    }
    if (r.description) parts.push(el("p", r.description));
    const href = r.link ? safeLink(r.link) : null;
    if (href) {
      const a = el("a", "Open note");
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      parts.push(a);
    }
    card.replaceChildren(...parts);
    card.setAttribute("aria-label", r.name);
    card.hidden = false;
    hideTip();
    draw();
  }

  /* ── Pointer: hover shows the name, a click opens the card ── */
  const hideTip = () => {
    tip.hidden = true;
  };
  const gone = new AbortController();
  const on = { signal: gone.signal };
  const local = (e: PointerEvent) => {
    const r = stage.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const rulerOn = () => canvas.dataset.ruler === "on";
  canvas.addEventListener(
    "pointermove",
    (e) => {
      if (e.buttons || rulerOn() || e.pointerType === "touch") return;
      const p = local(e);
      const it = hit(p.x, p.y);
      if (it !== hovered) {
        hovered = it;
        canvas.style.cursor = it ? "pointer" : "";
        draw();
      }
      if (!it || it === open) return hideTip();
      tip.textContent = it.r.name;
      tip.hidden = false;
      const tw = tip.offsetWidth;
      tip.style.transform = `translate(${Math.round(Math.max(4, Math.min(p.x + 12, stage.clientWidth - tw - 4)))}px,${Math.round(Math.max(4, p.y - 30))}px)`;
    },
    on,
  );
  canvas.addEventListener(
    "pointerleave",
    () => {
      hideTip();
      if (hovered) {
        hovered = null;
        canvas.style.cursor = "";
        draw();
      }
    },
    on,
  );
  // On the stage, in the capture phase: this runs before the region card's own click handling on the canvas, which skips
  // a click that hit a route (data-route-hit) so only one card opens.
  const down = new Map<number, { x: number; y: number; t: number }>();
  let multi = false;
  stage.addEventListener(
    "pointerdown",
    (e) => {
      if (e.target !== canvas) return;
      delete canvas.dataset.routeHit;
      // Primary button only: a right-click's context menu eats its pointerup, and the stale entry would swallow the next click.
      if (e.button !== 0) return;
      if (down.size) multi = true;
      down.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now() });
      hideTip();
    },
    { capture: true, signal: gone.signal },
  );
  // Capture lost without a pointerup (focus loss, a system gesture): drop the press so the next click isn't swallowed.
  for (const type of ["pointercancel", "lostpointercapture"] as const)
    stage.addEventListener(
      type,
      (e) => {
        down.delete(e.pointerId);
        if (!down.size) multi = false;
      },
      { capture: true, signal: gone.signal },
    );
  stage.addEventListener(
    "pointerup",
    (e) => {
      const s = down.get(e.pointerId);
      down.delete(e.pointerId);
      if (e.target !== canvas || down.size) return;
      const wasMulti = multi;
      multi = false;
      if (!s || wasMulti || e.button > 0 || rulerOn()) return;
      if (Math.hypot(e.clientX - s.x, e.clientY - s.y) > 6 || performance.now() - s.t > 700) return;
      const p = local(e);
      const it = hit(p.x, p.y);
      if (it) {
        canvas.dataset.routeHit = "1";
        show(it, null);
      } else close();
    },
    { capture: true, signal: gone.signal },
  );
  // A pin's marker opening its card puts this one away.
  stage.addEventListener(
    "click",
    (e) => {
      if ((e.target as Element | null)?.closest?.(".wpin")) close();
    },
    { capture: true, signal: gone.signal },
  );
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || !open) return;
      const back = opener ?? (card.contains(document.activeElement) ? open.btn : null);
      close();
      back?.focus();
    },
    on,
  );
  // Wheel over the handles or the card's edge still zooms the map.
  layer.addEventListener(
    "wheel",
    (e) => {
      const fwd = new WheelEvent("wheel", { deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, clientX: e.clientX, clientY: e.clientY, cancelable: true, bubbles: false });
      canvas.dispatchEvent(fwd);
      if (fwd.defaultPrevented) e.preventDefault();
    },
    { passive: false, signal: gone.signal },
  );
  for (const it of items) {
    it.btn.addEventListener("click", () => (open === it ? close() : show(it, it.btn)));
    it.btn.addEventListener("focus", draw);
    it.btn.addEventListener("blur", draw);
  }

  /* ── Legend: one switch per kind, in the left stack ── */
  const counts = new Map<RouteKind, number>();
  for (const it of items) counts.set(it.r.kind, (counts.get(it.r.kind) ?? 0) + 1);
  const panel = document.createElement("div");
  panel.className = "wrl";
  const head = document.createElement("button");
  head.type = "button";
  head.className = "wrl-head";
  head.textContent = "Routes";
  const chips = document.createElement("div");
  chips.className = "wrl-chips";
  chips.id = "wrl-chips";
  head.setAttribute("aria-controls", chips.id);
  const fold = (o: boolean) => {
    head.setAttribute("aria-expanded", String(o));
    head.title = o ? "Hide the route filter" : "Show the route filter";
    chips.hidden = !o;
  };
  fold(stage.clientWidth >= 420);
  head.addEventListener("click", () => fold(head.getAttribute("aria-expanded") !== "true"));
  for (const k of ROUTE_KINDS) {
    const n = counts.get(k.id);
    if (!n) continue;
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "wrl-chip";
    chip.dataset.kind = k.id;
    chip.setAttribute("aria-pressed", "true");
    chip.setAttribute("aria-label", `${k.label}, ${n} ${n === 1 ? "route" : "routes"}`);
    const pill = document.createElement("span");
    pill.className = "wrl-pill";
    const label = document.createElement("span");
    label.textContent = k.label;
    const count = document.createElement("span");
    count.className = "n";
    count.textContent = String(n);
    pill.append(lineSample(k.id, k.color), label, count);
    chip.append(pill);
    chip.addEventListener("click", () => {
      const now = !off.has(k.id);
      if (now) off.add(k.id);
      else off.delete(k.id);
      chip.setAttribute("aria-pressed", String(!now));
      if (open && off.has(open.r.kind)) close();
      draw();
    });
    chips.append(chip);
  }
  panel.append(head, chips);
  for (const t of ["pointerdown", "wheel"] as const) panel.addEventListener(t, (e) => e.stopPropagation());
  leftStack(stage).append(panel);

  const stopYear = onYear(() => draw());
  draw();
  return {
    redraw: draw,
    destroy() {
      gone.abort();
      stopYear();
      register("routes", []);
      cv.remove();
      layer.remove();
      tip.remove();
      card.remove();
      panel.remove();
      style.remove();
      delete canvas.dataset.routeHit;
    },
  };
}
