/**
 * Inline boot script. It is compiled to a tiny IIFE and inlined into every
 * slot page, so it runs before first paint without any extra request.
 *
 * Its jobs: apply query-param overrides, size the LQIP poster so it lines up
 * with the 3D globe (or the flat map), start fetching the 1024px texture (and
 * the region, with ?region=), then (after first paint) create the WebGL context
 * and dynamically import the Three.js viewer, or import the small 2D viewer for
 * view=flat.
 */
import { applyParams, diameterFraction, distanceForZoom, posterVars } from "../shared/params.ts";
import { REGION_ID, flatFit, mergeRegions, parseRegionData, parseRegionIds, underFill, type RegionData } from "../shared/region.ts";
import { cleanTravel } from "../shared/measure.ts";
import { parseTimeline, startYear } from "../shared/timeline.ts";
import { eraAt, eraGroup } from "../shared/eras.ts";
import type { ViewerConfig } from "../shared/types.ts";
import { parseThemeMessage, themeParams, themeVars, type ThemeColours } from "../shared/embed-theme.ts";
import type { BootData, FlatStartContext, RegionContext, StartContext, ThemeMessage, ThemeRequestMessage, Unchecked, ViewMode } from "./contract.ts";
import { fetchPins, insetShown, pinsFileWanted, preloadList, routesShown } from "./features.ts";

const data = JSON.parse(document.getElementById("wge-data")!.textContent!) as BootData;
const cfg: ViewerConfig = applyParams(data.cfg, location.search);
const q = new URLSearchParams(location.search);
const root = document.documentElement;
const $ = (id: string) => document.getElementById(id)!;

/* ── UI colours (see src/shared/embed-theme.ts) ── */
{
  const fromUrl = themeParams(location.search);
  // ?theme=dark|light pins the mode; otherwise follow the reader's setting until the page says otherwise.
  root.dataset.wgeTheme = fromUrl.theme ?? "auto";
  // ?theme=auto (or page/system) leaves the mode to the page, like no ?theme= at all.
  const pinned = fromUrl.theme === "dark" || fromUrl.theme === "light";
  const paint = (c: ThemeColours) => {
    for (const [k, v] of Object.entries(themeVars(c))) root.style.setProperty(k, v);
  };
  paint(fromUrl.colours);
  if (window.parent !== window) {
    // The page around the embed (an Obsidian publish.js, docs/obsidian-theme.md) may send its theme, from any origin:
    // only colours are taken from it, each checked, and whatever the URL pins wins.
    window.addEventListener("message", (e: MessageEvent<Unchecked<ThemeMessage> | null>) => {
      if (e.source !== window.parent) return;
      const m = parseThemeMessage(e.data);
      if (!m) return;
      if (m.theme && !pinned) root.dataset.wgeTheme = m.theme;
      // With the mode pinned by the URL, the page's panel and text colours (made for its own mode) would clash: take only its accent.
      const page: ThemeColours = pinned ? { accent: m.colours.accent } : m.colours;
      const c: ThemeColours = { ...page, ...fromUrl.colours };
      // Drop colours the page no longer sends (e.g. after it switched theme).
      for (const k of ["--wge-bg", "--wge-on", "--wge-accent", "--wge-on-accent"]) root.style.removeProperty(k);
      paint(c);
    });
    // Ask once in case the page's script ran before this embed loaded.
    try {
      window.parent.postMessage({ type: "wge-theme-request" } satisfies ThemeRequestMessage, "*");
    } catch {
      /* no parent to ask */
    }
  }
}
// The slot's default view (cfg.view), or ?view= when given. Pages built without the flat viewer always show the globe.
const view: ViewMode = cfg.view === "flat" && data.flat ? "flat" : "globe";

/** A small, unobtrusive note in the corner (never a broken page). */
function note(text: string): void {
  const p = document.createElement("p");
  p.className = "rnote";
  p.textContent = text;
  document.body.append(p);
}

// Preview page (used by the admin page): every map is inlined, pick one with ?map=<id>.
if (data.maps) {
  const ids = Object.keys(data.maps);
  const want = q.get("map") ?? "";
  const m = want ? data.maps[want] : data.maps[ids[0]];
  if (!m) {
    const p = document.createElement("p");
    p.className = "note";
    p.textContent = "This map isn't published yet. It shows up here once the deploy has finished.";
    $("stage").replaceChildren(p);
    $("ui").hidden = true;
    throw new Error("map not deployed");
  }
  {
    cfg.textures = m.textures;
    cfg.tiles = m.tiles;
    cfg.title = m.name;
    cfg.aspect = m.aspect;
    document.title = `${m.name} (preview)`;
    // Only the admin page's own preview takes the radius from the URL; embeds get it from the slot.
    const r = Number(q.get("radius"));
    if (q.has("radius") && Number.isFinite(r)) cfg.radius = r;
    if (q.has("travel")) {
      try {
        cfg.travel = cleanTravel(JSON.parse(q.get("travel")!));
      } catch {
        cfg.travel = [];
      }
    }
    root.style.setProperty("--lqip", `url("${m.lqip}")`);
  }
}

/* ── Year (?year=, else the slot timeline's): null means dates are ignored (see src/shared/timeline.ts) ── */
cfg.timeline = parseTimeline(cfg.timeline) ?? undefined;
cfg.year = startYear(cfg.timeline, q.get("year"));

/* ── Region (?region=<id>) ── */
let region: RegionContext | null = null;
const preview = !!data.maps;
// ?regions=a,b,c stacks several regions of the slot (the last on top); not in the admin preview, which shows one region.
const stacked = !preview && q.has("regions") ? parseRegionIds(q.get("regions")) : null;
const asked = stacked ? (stacked[0] ?? "") : q.get("region");
const inIndex = (id: string) => (data.regions && Object.prototype.hasOwnProperty.call(data.regions, id) ? data.regions[id] : undefined);
// ?region=<id> of a region with eras: the era of its group active at the start year (the slider swaps them later).
const eras =
  asked && !stacked && !preview && data.regions
    ? eraGroup((id) => {
        const e = inIndex(id);
        return e && { from: e.f, to: e.t, eraOf: e.e };
      }, Object.keys(data.regions), asked)
    : [];
const regionId = asked !== null && eras.length && cfg.year != null ? (eraAt(eras, cfg.year) ?? asked) : asked;
if (regionId !== null) {
  const entry = inIndex(regionId);
  // region=<id>: the region's own underlays go below it (under=0 leaves them out).
  const under = !stacked && !preview && entry?.u && q.get("under") !== "0" ? entry.u.filter((e) => e.id !== regionId && inIndex(e.id)) : [];
  // A region shows its own pins and those of the regions in its layers (they go with their layer switches); stacked regions
  // (?regions=a,b) each show their own. Unless the embed code says otherwise (?pins=0 turns them off).
  // A region's pins are named `region:<id>` so a region called "city" can't select every city.
  const ownPins = preview
    ? []
    : stacked
      ? stacked.filter((id) => inIndex(id)?.rp?.includes(id))
      : (entry?.rp ?? []).filter((id) => id === regionId || under.some((e) => e.id === id));
  if (ownPins.length && !q.has("pins")) {
    cfg.pins = ownPins.map((id) => `region:${id}`).join(",");
    // The legend words of the maps whose pins show, each from the index entry that lists it.
    const words = Object.fromEntries((stacked ? ownPins.map((id) => [id, inIndex(id)?.pl?.[id]] as const) : ownPins.map((id) => [id, entry?.pl?.[id]] as const)).filter(([, l]) => !!l));
    if (Object.keys(words).length) cfg.pinWords = words as NonNullable<typeof cfg.pinWords>;
  }
  const ids = stacked ? stacked.filter(inIndex) : [...under.map((e) => e.id), regionId];
  // Stacked regions bring their own underlays (under=0 leaves them out): each goes just below its region, cut to it. Their ids are `<id>@<region>`, as one underlay can serve several regions.
  const stackPlan: { id: string; host?: string; label?: string; on?: boolean; clip?: boolean; fill?: number }[] = stacked
    ? ids.flatMap((id) => {
        const e = inIndex(id);
        const us = q.get("under") !== "0" && e?.u ? e.u.filter((u) => u.id !== id && inIndex(u.id)) : [];
        // A group of one is named after the group; a bigger one has no single name here, so its regions are named by themselves.
        const single = new Map((e?.lg ?? []).flatMap((g) => (g.ids.length === 1 ? [[g.ids[0], g.n] as const] : [])));
        return [...us.map((u, i) => ({ id: u.id, host: id, label: u.label ?? single.get(u.id), on: u.on ?? i === 0, clip: e?.uc !== false, fill: underFill(u.fill) })), { id }];
      })
    : [];
  const stackUnder = stackPlan.filter((s) => s.host);
  const underId = (s: { id: string; host?: string }) => `${s.id}@${s.host}`;
  if ((stacked ? ids.length > 0 : REGION_ID.test(regionId) && (entry || preview))) {
    const given = (k: string) => {
      const v = q.get(k);
      return v != null && v.trim() !== "" && Number.isFinite(Number(v));
    };
    const explicit = { lat: given("lat"), lon: given("lon"), zoom: given("zoom") };
    const label = q.get("label");
    const previewLayers: NonNullable<RegionContext["layers"]> = { names: {}, title: "", hidden: [] };
    let subscribe: RegionContext["subscribe"];
    let eraCtx: RegionContext["eras"];
    let regionData: Promise<RegionData | null>;
    if (preview) {
      // The admin page sends the region it's editing; only same-origin messages from the parent count.
      const subs: ((r: RegionData, centre: boolean, focus: number) => void)[] = [];
      let first: (r: RegionData) => void = () => {};
      let resolved = false;
      let pending: { r: RegionData; centre: boolean; focus: number } | null = null;
      let seq = 0;
      regionData = new Promise((res) => (first = res));
      // The edited region's underlays (RegionMessage.under), kept between messages.
      let under: { regions: RegionData[]; clip: boolean } = { regions: [], clip: true };
      window.addEventListener("message", (e: MessageEvent) => {
        if (e.origin !== location.origin || e.source !== window.parent || e.data?.type !== "wge-region") return;
        const own = parseRegionData(e.data.region);
        if (!own) return;
        const u = e.data.under;
        if (u && typeof u === "object") {
          under = { regions: (Array.isArray(u.regions) ? u.regions.slice(0, 16) : []).map((x: unknown) => parseRegionData(x)).filter((x: RegionData | null): x is RegionData => !!x), clip: u.clip !== false };
          const names: Record<string, string> = {};
          if (u.names && typeof u.names === "object") for (const [k, v] of Object.entries(u.names)) if (typeof v === "string") names[k] = v.slice(0, 60);
          previewLayers.names = names;
          previewLayers.own = u.own === true;
          previewLayers.title = "";
          previewLayers.groups = Array.isArray(u.groups)
            ? u.groups.slice(0, 8).flatMap((g: { n?: unknown; ids?: unknown }) => (typeof g?.n === "string" && Array.isArray(g.ids) ? [{ n: g.n.slice(0, 40), ids: g.ids.filter((x: unknown): x is string => typeof x === "string").slice(0, 16) }] : []))
            : [];
          previewLayers.rev = (previewLayers.rev ?? 0) + 1;
          previewLayers.hidden = Array.isArray(u.hidden) ? u.hidden.filter((x: unknown): x is string => typeof x === "string") : [];
        }
        const r = under.regions.length ? mergeRegions([...under.regions, own], under.clip, true) : own;
        const f = e.data.focus;
        const focus = typeof f === "number" && Number.isInteger(f) && f >= 0 && f < 1000 ? f : -1;
        const centre = e.data.centre === true;
        seq++;
        if (!resolved) {
          resolved = true;
          first(r);
        } else if (!subs.length) {
          pending = { r, centre, focus };
        }
        for (const cb of subs) cb(r, centre, focus);
      });
      subscribe = (cb) => {
        subs.push(cb);
        if (pending) {
          const p = pending;
          const at = seq;
          pending = null;
          void regionData.then(() => {
            if (seq === at) cb(p.r, p.centre, p.focus);
          });
        }
      };
    } else {
      // Starts now, in parallel with the first texture. Each file is fetched once (era swaps reuse shared underlays).
      const files = new Map<string, Promise<unknown>>();
      const fillOf = (id: string) => underFill(under.find((e) => e.id === id)?.fill);
      const load = (id: string, fill: number | undefined): Promise<RegionData | null> => {
        let f = files.get(id);
        if (!f) {
          f = fetch(`${data.root ?? "../../"}regions/${id}.json`)
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null);
          files.set(id, f);
          // A failed fetch isn't kept, so the next era swap tries again.
          const mine = f;
          void f.then((j) => {
            if (j === null && files.get(id) === mine) files.delete(id);
          });
        }
        return f.then((j) => {
          const r = parseRegionData(j);
          if (!r || r.id !== id || r.slot !== cfg.slug) return null;
          // An underlay can have its own fill (UnderEntry.fill), so it stands out.
          return fill === undefined ? r : { ...r, fillOpacity: fill };
        });
      };
      if (eras.length) {
        // Another era of the group, with its own underlays, loaded when the slider reaches it (once).
        const subs: ((r: RegionData, centre: boolean, focus: number) => void)[] = [];
        const bundles = new Map<string, Promise<RegionData | null>>();
        const underOf = (id: string) => (q.get("under") !== "0" ? (inIndex(id)?.u ?? []).filter((u) => u.id !== id && inIndex(u.id)) : []);
        const bundle = (id: string): Promise<RegionData | null> => {
          const us = underOf(id);
          return us.length
            ? Promise.all([...us.map((u) => load(u.id, underFill(u.fill))), load(id, undefined)]).then((all) => {
                if (all[all.length - 1] === null) return null;
                return mergeRegions(all.filter((r): r is RegionData => !!r), inIndex(id)?.uc !== false, true);
              })
            : load(id, undefined);
        };
        subscribe = (cb) => void subs.push(cb);
        eraCtx = {
          list: eras,
          shown: regionId,
          load(id) {
            let b = bundles.get(id);
            if (!b) {
              const mine = (b = bundle(id));
              bundles.set(id, mine);
              void mine.then((r) => {
                if (!r && bundles.get(id) === mine) bundles.delete(id);
              });
            }
            return b;
          },
          show(id, r) {
            const e = inIndex(id);
            const us = underOf(id);
            if (region)
              region.layers = us.length
                ? { names: { ...Object.fromEntries(us.map((u) => [u.id, u.label ?? ""])), [id]: e?.ul ?? "" }, title: "", ...(e?.lg?.length ? { groups: e.lg } : {}), own: e?.ot === true, hidden: us.filter((u, i) => (u.on === undefined ? i > 0 : !u.on)).map((u) => u.id) }
                : undefined;
            for (const cb of subs) cb(r, false, -1);
          },
        };
      }
      regionData =
        stacked && stackUnder.length
          ? Promise.all(stackPlan.map((s) => load(s.id, undefined).then((r) => (r && s.host ? { ...r, id: underId(s), underOf: s.host, underClipped: s.clip, ...(s.fill !== undefined ? { fillOpacity: s.fill } : {}) } : r)))).then((all) => {
              // An underlay without its region isn't shown.
              const found = all.filter((r): r is RegionData => !!r && (!r.underOf || all.some((h) => h?.id === r.underOf)));
              return found.length ? mergeRegions(found) : null;
            })
          : ids.length > 1
          ? Promise.all(ids.map((id) => load(id, fillOf(id)))).then((all) => {
              const found = all.filter((r): r is RegionData => !!r);
              // The region itself must be there; without it the underlays alone aren't what was asked for.
              if (under.length && all[all.length - 1] === null) return null;
              return found.length ? mergeRegions(found, under.length > 0 && entry?.uc !== false, under.length > 0) : null;
            })
          : load(ids[0], fillOf(ids[0]));
    }
    const entries = ids.map(inIndex).filter((e) => !!e);
    region = {
      id: ids.join(","),
      data: regionData,
      subscribe,
      ...(eraCtx ? { eras: eraCtx } : {}),
      label: label === "1" ? true : label === "0" ? false : null,
      key: q.get("key") !== "0",
      dim: q.get("dim") === "1",
      toggle: q.get("toggle") !== "0",
      lock: q.get("lock") !== "0",
      explicit,
      // Stacked regions (?regions=) are framed once they've loaded; until then the poster faces the first (or the union, flat). A region with underlays is framed by itself, from the index.
      fitted: (ids.length === 1 || under.length > 0) && !!entry,
      ...(preview ? { layers: previewLayers } : {}),
      ...(stacked && stackUnder.length
        ? {
            layers: {
              names: {
                ...Object.fromEntries(ids.flatMap((id) => (inIndex(id)?.ul ? [[id, inIndex(id)!.ul!]] : []))),
                ...Object.fromEntries(stackUnder.map((s) => [underId(s), s.label ?? ""])),
              },
              title: "",
              own: true,
              hidden: stackUnder.filter((s) => !s.on).map(underId),
            },
          }
        : ids.length > 1
        ? {
            layers: {
              names: under.length
                ? { ...Object.fromEntries(under.map((e) => [e.id, e.label ?? ""])), [regionId]: entry?.ul ?? "" }
                : {},
              title: "",
              ...(under.length && entry?.lg?.length ? { groups: entry.lg } : {}),
              own: !under.length || entry?.ot === true,
              hidden: under.length ? under.filter((e, i) => (e.on === undefined ? i > 0 : !e.on)).map((e) => e.id) : [],
            },
          }
        : {}),
      bounds: entries.length > 1 && !under.length ? [Math.min(...entries.map((e) => e!.b[0])), Math.min(...entries.map((e) => e!.b[1])), Math.max(...entries.map((e) => e!.b[2])), Math.max(...entries.map((e) => e!.b[3]))] : entry?.b,
    };
    // Region embeds start still, so the region stays in view.
    if (!q.has("rotate")) cfg.rotate = false;
    if (entry && view === "globe") {
      // (With several regions this is the first one's view; the viewer re-frames once they've loaded.)
      if (!explicit.lon) cfg.lon = entry.c[0];
      if (!explicit.lat) cfg.lat = entry.c[1];
      if (!explicit.zoom) cfg.zoom = entry.z;
    }
  } else {
    note("Map not found");
  }
}

root.style.setProperty("--bg", cfg.bg);
root.style.setProperty("--pole", cfg.pole);
if (view === "flat") {
  // The poster is the LQIP cropped exactly like the flat renderer will crop the real map.
  root.classList.add("flatview");
  const aspect = cfg.aspect ?? 2;
  const vw = Math.max(1, innerWidth);
  const vh = Math.max(1, innerHeight);
  const v = flatFit(region?.bounds ?? [-180, -90, 180, 90], aspect, vw, vh);
  if (region && region.explicit.lon) v.cx = cfg.lon;
  if (region && region.explicit.lat) v.cy = cfg.lat;
  const k = v.k * (region?.explicit.zoom ? cfg.zoom : 1);
  const ky = (2 / aspect) * k;
  root.style.setProperty("--fw", `${360 * k}px`);
  root.style.setProperty("--fh", `${180 * ky}px`);
  root.style.setProperty("--fx", `${vw / 2 - (v.cx + 180) * k}px`);
  root.style.setProperty("--fy", `${vh / 2 - (90 - v.cy) * ky}px`);
} else {
  root.style.setProperty("--k", String(diameterFraction(distanceForZoom(cfg.zoom))));
  // Centre the poster on the view's longitude (it shows half the map) and fit it inside the padded band.
  for (const [k, v] of Object.entries(posterVars(cfg))) root.style.setProperty(k, v);
}

/* ── Controls: the lock button shows on every region embed, even with controls=0 ── */
$("ui").hidden = !cfg.controls && !region;
for (const id of ["btn-grid", "btn-fs"]) $(id).hidden = !cfg.controls;
if (region) $("btn-lock").hidden = false;
// Globe/flat switch: on every embed that has both viewers. The admin preview has its own switch beside the iframe.
if (data.flat && (region || !data.maps)) {
  const vb = $("btn-view") as HTMLButtonElement;
  vb.hidden = !cfg.controls;
  vb.dataset.view = view;
  const other = view === "flat" ? "Show globe" : "Show flat map";
  vb.setAttribute("aria-label", other);
  vb.addEventListener("click", () => {
    const u = new URL(location.href);
    u.searchParams.set("view", view === "flat" ? "globe" : "flat");
    location.replace(u.href);
  });
}

if (!cfg.textures.length) throw new Error("no map");

// Pins start loading now, alongside the region and the first texture, rather than after the viewer's JS and first decode.
const firstPins = pinsFileWanted(location.search, cfg.pins, cfg.slug) ? fetchPins(data.root ?? "../../", cfg.slug) : undefined;

// Preload the chosen viewer's chunks only (the flat view must never fetch Three.js), plus the optional parts this embed
// shows: the region UI, pins (the admin preview gets them by message), routes and the locator inset. Plain embeds skip them.
const features = { region: !!region, pins: !!firstPins || preview, routes: routesShown(location.search, cfg), inset: insetShown(location.search, !!region, cfg.slug) };
for (const href of preloadList(data, view, features)) {
  const l = document.createElement("link");
  l.rel = "modulepreload";
  l.href = href;
  document.head.append(l);
}

// The preload <link> in <head> has already started this request; fetch() reuses it.
const firstTexture: Promise<Blob> = fetch(cfg.textures[0].url).then((r) => {
  if (!r.ok) throw new Error(`texture ${r.status}`);
  return r.blob();
});
firstTexture.catch(() => {});

function fallback(): void {
  // No WebGL (or the viewer failed to load): show the flat map instead.
  const img = document.createElement("img");
  const t = cfg.textures;
  img.src = (t.find((x) => x.w === 2048) ?? t[t.length - 1]).url;
  img.alt = cfg.title;
  img.className = "flat";
  $("stage").replaceChildren(img);
  $("ui").hidden = true;
  root.dataset.state = "fallback";
}

function go(): void {
  const canvas = $("globe") as HTMLCanvasElement;
  if (view === "flat") {
    const ctx: FlatStartContext = { cfg, canvas, firstTexture, region, firstPins };
    import(/* @vite-ignore */ data.flat!)
      .then((m: { start: (c: FlatStartContext) => Promise<void> }) => m.start(ctx))
      .catch(fallback);
    return;
  }
  let gl: WebGL2RenderingContext | null;
  try {
    gl = canvas.getContext("webgl2", { antialias: true, alpha: true, premultipliedAlpha: true });
  } catch {
    gl = null;
  }
  if (!gl) return fallback();
  const ctx: StartContext = { cfg, canvas, gl, firstTexture, region, firstPins };
  import(/* @vite-ignore */ data.globe)
    .then((m: { start: (c: StartContext) => Promise<void> }) => m.start(ctx))
    .catch(fallback);
}

// Wait for first paint, then load the heavy part.
requestAnimationFrame(() => setTimeout(go, 0));

/* ── One-time "drag to move" hint: touch screens only, once per page load, ~3 s, gone at the first touch ── */
function dragHint(): void {
  if (!cfg.controls || !matchMedia("(pointer:coarse)").matches || innerHeight < 240) return;
  const lockBtn = document.getElementById("btn-lock");
  if (lockBtn && !lockBtn.hidden && lockBtn.getAttribute("aria-pressed") === "true") return; // locked: the page scrolls, the map doesn't move
  const chip = document.createElement("div");
  chip.id = "hint";
  chip.setAttribute("aria-hidden", "true");
  chip.textContent = "Drag to move · pinch to zoom";
  document.body.append(chip);
  let timer = 0;
  const off = () => {
    clearTimeout(timer);
    for (const t of ["pointerdown", "touchstart", "wheel", "keydown"]) removeEventListener(t, off, true);
    chip.classList.remove("on");
    setTimeout(() => chip.remove(), 450);
  };
  for (const t of ["pointerdown", "touchstart", "wheel", "keydown"]) addEventListener(t, off, { capture: true, passive: true });
  requestAnimationFrame(() => chip.classList.add("on"));
  timer = window.setTimeout(off, 3000);
}
setTimeout(dragHint, 1200);

// Esc hides a tooltip that is showing; it comes back on the next hover or focus move.
const ui = $("ui");
addEventListener("keydown", (e) => {
  if (e.key === "Escape") ui.classList.add("notip");
});
for (const t of ["pointermove", "focusin"]) ui.addEventListener(t, () => ui.classList.remove("notip"));
