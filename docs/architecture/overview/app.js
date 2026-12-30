/**
 * The architecture overview page: every diagram in docs/architecture/, drawn from its .md file, zoomable and
 * interactive. The diagram list is the table in ../README.md and each diagram is the ```mermaid block of its file,
 * so nothing here repeats a diagram. Mermaid (window.mermaid) and Panzoom (window.Panzoom) come from index.html,
 * pinned to exact versions. scripts/check-diagrams.mjs drives `window.overview.checkAll()` in a browser.
 */
import { blocksHtml, esc, inline, labelFiles, labelLines, nodeDetails, nodeDiagrams, parseDoc, parseIndex, plain, REPO_URL, resolveLink } from "./md.js";

const $ = (id) => document.getElementById(id);
const html = document.documentElement;
const FONT = '"Roboto Flex", "Roboto", system-ui, sans-serif';
const THEME_KEY = "wge-arch-theme";
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const systemDark = matchMedia("(prefers-color-scheme: dark)");
const phone = matchMedia("(max-width: 839px)");

/* Material Symbols (outlined) as paths. */
const ICONS = {
  menu: "M3 18h18v-2H3v2zm0-5h18v-2H3v2zm0-7v2h18V6H3z",
  close: "M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z",
  add: "M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z",
  remove: "M19 13H5v-2h14v2z",
  fit: "M17 4h3c1.1 0 2 .9 2 2v2h-2V6h-3V4zM4 8V6h3V4H4c-1.1 0-2 .9-2 2v2h2zm16 8v2h-3v2h3c1.1 0 2-.9 2-2v-2h-2zM7 18H4v-2H2v2c0 1.1.9 2 2 2h3v-2zM18 8H6v8h12V8z",
  full: "M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z",
  fullExit: "M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z",
  search: "M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z",
  light: "M12 9c1.65 0 3 1.35 3 3s-1.35 3-3 3-3-1.35-3-3 1.35-3 3-3m0-2c-2.76 0-5 2.24-5 5s2.24 5 5 5 5-2.24 5-5-2.24-5-5-5zM2 13h2c.55 0 1-.45 1-1s-.45-1-1-1H2c-.55 0-1 .45-1 1s.45 1 1 1zm18 0h2c.55 0 1-.45 1-1s-.45-1-1-1h-2c-.55 0-1 .45-1 1s.45 1 1 1zM11 2v2c0 .55.45 1 1 1s1-.45 1-1V2c0-.55-.45-1-1-1s-1 .45-1 1zm0 18v2c0 .55.45 1 1 1s1-.45 1-1v-2c0-.55-.45-1-1-1s-1 .45-1 1zM5.99 4.58a.996.996 0 0 0-1.41 0 .996.996 0 0 0 0 1.41l1.06 1.06c.39.39 1.03.39 1.41 0s.39-1.03 0-1.41L5.99 4.58zm12.37 12.37a.996.996 0 0 0-1.41 0 .996.996 0 0 0 0 1.41l1.06 1.06c.39.39 1.03.39 1.41 0a.996.996 0 0 0 0-1.41l-1.06-1.06zm1.06-10.96a.996.996 0 0 0 0-1.41.996.996 0 0 0-1.41 0l-1.06 1.06c-.39.39-.39 1.03 0 1.41s1.03.39 1.41 0l1.06-1.06zM7.05 18.36a.996.996 0 0 0 0-1.41.996.996 0 0 0-1.41 0l-1.06 1.06c-.39.39-.39 1.03 0 1.41s1.03.39 1.41 0l1.06-1.06z",
  dark: "M9.37 5.51A7.35 7.35 0 0 0 9.1 7.5c0 4.08 3.32 7.4 7.4 7.4.68 0 1.35-.09 1.99-.27A7.014 7.014 0 0 1 12 19c-3.86 0-7-3.14-7-7 0-2.93 1.81-5.45 4.37-6.49zM12 3a9 9 0 1 0 9 9c0-.46-.04-.92-.1-1.36a5.389 5.389 0 0 1-4.4 2.26 5.403 5.403 0 0 1-3.14-9.8c-.44-.06-.9-.1-1.36-.1z",
  auto: "M12 22c5.52 0 10-4.48 10-10S17.52 2 12 2 2 6.48 2 12s4.48 10 10 10zm1-17.93c3.94.49 7 3.85 7 7.93s-3.05 7.44-7 7.93V4.07z",
  code: "M9.4 16.6 4.8 12l4.6-4.6L8 6l-6 6 6 6 1.4-1.4zm5.2 0 4.6-4.6-4.6-4.6L16 6l6 6-6 6-1.4-1.4z",
  open: "M19 19H5V5h7V3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14c1.1 0 2-.9 2-2v-7h-2v7zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7z",
  forward: "M12 4l-1.41 1.41L16.17 11H4v2h12.17l-5.58 5.59L12 20l8-8z",
};
const icon = (name) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${ICONS[name]}"/></svg>`;

/* ── State ── */
let index = [];
const docs = new Map();
const models = new Map();
const svgs = new Map(); // `${id}:${mode}` → SVG text: each diagram is drawn once per theme
let current = null; // { doc, model, svg, size: { w, h } }
let selected = null; // the node whose details are open
let renderSeq = 0;
let pz = null;
let wanted = null; // the diagram asked for last (shown, or still being drawn)

/* ── Theme ── */
const themeSetting = () => (html.dataset.theme === "light" || html.dataset.theme === "dark" ? html.dataset.theme : "system");
const mode = () => (themeSetting() === "system" ? (systemDark.matches ? "dark" : "light") : themeSetting());
const NEXT = { system: "light", light: "dark", dark: "system" };
const THEME_NAMES = { system: "the system setting", light: "light", dark: "dark" };
function paintThemeButton() {
  const t = themeSetting();
  const b = $("theme-btn");
  b.innerHTML = icon(t === "system" ? "auto" : t);
  const label = `Theme: ${THEME_NAMES[t]}. Switch to ${THEME_NAMES[NEXT[t]]}`;
  b.setAttribute("aria-label", label);
  b.title = label;
}
function setTheme(t) {
  if (t === "system") delete html.dataset.theme;
  else html.dataset.theme = t;
  try {
    if (t === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, t);
  } catch {
    /* storage blocked: the choice lasts until reload */
  }
  paintThemeButton();
  redrawForTheme();
}
/** Draws the diagram asked for last again in the new colours (also one still loading, so it isn't left in the old ones). */
function redrawForTheme() {
  if (wanted) void show(wanted, { keepView: true });
}

/** A colour role of the page, as Mermaid needs it (a hex value, not a var()). */
const role = (name) => getComputedStyle(html).getPropertyValue(name.startsWith("app-") ? `--${name}` : `--md-sys-color-${name}`).trim();

/** Mermaid's theme, from the page's M3 roles: boxes are tonal surfaces, sequence participants primary containers. */
function mermaidConfig() {
  const dark = mode() === "dark";
  return {
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    theme: "base",
    darkMode: dark,
    fontFamily: FONT,
    themeVariables: {
      darkMode: dark,
      fontFamily: FONT,
      fontSize: "15px",
      background: role("surface-container-lowest"),
      primaryColor: role("surface-container-high"),
      primaryTextColor: role("on-surface"),
      primaryBorderColor: role("outline"),
      secondaryColor: role("secondary-container"),
      secondaryTextColor: role("on-secondary-container"),
      secondaryBorderColor: role("outline"),
      tertiaryColor: role("surface-container"),
      tertiaryTextColor: role("on-surface"),
      tertiaryBorderColor: role("outline-variant"),
      mainBkg: role("surface-container-high"),
      nodeBorder: role("outline"),
      nodeTextColor: role("on-surface"),
      textColor: role("on-surface"),
      titleColor: role("on-surface-variant"),
      lineColor: role("on-surface-variant"),
      clusterBkg: role("surface-container-low"),
      clusterBorder: role("outline-variant"),
      edgeLabelBackground: role("surface-container-high"),
      actorBkg: role("primary-container"),
      actorBorder: role("primary-container"),
      actorTextColor: role("on-primary-container"),
      actorLineColor: role("outline-variant"),
      signalColor: role("on-surface-variant"),
      signalTextColor: role("on-surface"),
      labelBoxBkgColor: role("secondary-container"),
      labelBoxBorderColor: role("outline"),
      labelTextColor: role("on-secondary-container"),
      loopTextColor: role("on-surface-variant"),
      noteBkgColor: role("app-warn-container"),
      noteTextColor: role("app-on-warn-container"),
      noteBorderColor: role("app-warn-container"),
      activationBkgColor: role("primary-container"),
      activationBorderColor: role("primary"),
      sequenceNumberColor: role("surface-container-lowest"),
    },
    flowchart: { htmlLabels: true, useMaxWidth: false, curve: "basis", padding: 12, nodeSpacing: 36, rankSpacing: 56 },
    sequence: { useMaxWidth: false, mirrorActors: true, actorMargin: 56, boxMargin: 8, noteMargin: 12, messageMargin: 40 },
  };
}

/* ── Loading the files ── */
async function fetchText(path) {
  const res = await fetch(path, { cache: "no-cache" });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.text();
}
async function loadIndex() {
  index = parseIndex(await fetchText("../README.md"));
  if (!index.length) throw new Error("README.md lists no diagrams");
  // All files are small: read them at once, draw only the one shown.
  await Promise.all(
    index.map(async (d) => {
      const doc = parseDoc(await fetchText(`../${d.file}`), d.file);
      doc.n = d.n;
      doc.answers = d.answers;
      docs.set(d.id, doc);
    }),
  );
}

/** Nodes and edges as Mermaid parsed them (not from the SVG), so highlight and details never guess. */
async function modelOf(doc) {
  if (models.has(doc.id)) return models.get(doc.id);
  const d = await window.mermaid.mermaidAPI.getDiagramFromText(doc.mermaid);
  const db = d.db;
  const values = (x) => (x instanceof Map ? [...x.values()] : Object.values(x ?? {}));
  let m;
  if (db.getVertices) {
    const groups = db.getSubGraphs?.() ?? [];
    m = {
      kind: "flowchart",
      // An arrow may start or end at a subgraph: its id is then a vertex too, drawn as the subgraph's frame.
      nodes: values(db.getVertices()).map((v) => {
        const own = groups.find((g) => g.id === v.id);
        const inside = groups.filter((g) => g.nodes.includes(v.id)).map((g) => g.title ?? "");
        return { id: v.id, label: own ? own.title || v.id : (v.text ?? v.id), domId: v.domId, cluster: !!own, group: inside[0] ?? "", groups: inside };
      }),
      clusters: groups.map((g) => ({ id: g.id, title: g.title ?? "" })),
      edges: db.getEdges().map((e) => ({ id: e.id, from: e.start, to: e.end, label: e.text ?? "", dotted: e.stroke === "dotted" })),
    };
  } else if (db.getActors) {
    let k = 0;
    m = {
      kind: "sequence",
      nodes: values(db.getActors()).map((a) => ({ id: a.name, label: a.description || a.name, type: a.type })),
      edges: db
        .getMessages()
        .filter((x) => x.from && x.to && typeof x.message === "string")
        .map((x) => ({ id: `i${x.id}`, from: x.from, to: x.to, label: x.message, n: ++k })),
    };
  } else m = { kind: d.type, nodes: [], edges: [] };
  models.set(doc.id, m);
  return m;
}

async function svgOf(doc) {
  const key = `${doc.id}:${mode()}`;
  if (svgs.has(key)) return svgs.get(key);
  const mermaid = window.mermaid;
  mermaid.initialize(mermaidConfig());
  await mermaid.parse(doc.mermaid); // throws with Mermaid's own message on a syntax error
  const { svg } = await mermaid.render(`d${doc.n}-${++renderSeq}`, doc.mermaid);
  svgs.set(key, svg);
  return svg;
}

/* ── Showing a diagram ── */
function setStatus(kind, text) {
  const s = $("status");
  s.className = `status${kind === "error" ? " error" : ""}`;
  s.hidden = kind === "none";
  if (kind === "loading") s.innerHTML = '<div class="spinner" aria-hidden="true"></div><span class="sr-only">Drawing the diagram</span>';
  else if (kind === "error") s.innerHTML = `<p><strong>This diagram couldn't be drawn.</strong><br>${esc(text)}</p>`;
  else s.textContent = "";
}

function paintNav(id) {
  for (const a of $("nav").querySelectorAll("a")) {
    if (a.dataset.diagram === id) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
}

let showing = Promise.resolve();
/**
 * Shows diagram `id`: its text at once, then its SVG (drawn on first use per theme). `opts.view` restores a zoom and
 * pan; `opts.keepView` keeps the current one (a theme switch).
 */
function show(id, opts = {}) {
  wanted = id;
  showing = showing.then(() => showNow(id, opts)).catch((e) => console.error(e));
  return showing;
}
async function showNow(id, { view = null, keepView = false, focusTitle = false } = {}) {
  const doc = docs.get(id) ?? docs.get(index[0].id);
  const same = current?.doc === doc;
  const kept = keepView && same && pz ? { s: pz.getScale(), ...pz.getPan() } : null;
  closeSheet(false);
  paintNav(doc.id);
  document.title = `${doc.title} · Architecture`;
  $("eyebrow").textContent = `Diagram ${doc.n} of ${index.length}`;
  $("title").textContent = doc.title.replace(/^\d+\.\s*/, "");
  $("intro").innerHTML = inline(doc.intro, { file: doc.file });
  $("doc").innerHTML = blocksHtml(doc.blocks.filter((b) => b.kind !== "diagram"), { file: doc.file });
  $("source-link").href = `${REPO_URL}/blob/main/docs/architecture/${doc.file}`;
  $("source-link").innerHTML = `${icon("code")}<span>${esc(doc.file)}</span>`;
  $("source-link").setAttribute("aria-label", `${doc.file} on GitHub`);
  $("source").innerHTML = `Drawn from <a href="${esc(`${REPO_URL}/blob/main/docs/architecture/${doc.file}`)}" target="_blank" rel="noopener">docs/architecture/${esc(doc.file)}</a>. Change the diagram there; this page follows.`;
  $("viewport").setAttribute("aria-label", `Diagram: ${plain(doc.title)}`);
  $("search").value = "";
  $("search-count").textContent = "";
  matchAt = -1;
  matchQuery = "";
  if (focusTitle) $("title").focus({ preventScroll: false });

  const vp = $("viewport");
  vp.dataset.state = "loading";
  if (!same || !keepView) {
    $("stage").replaceChildren();
    setStatus("loading");
  }
  try {
    if (!doc.mermaid) throw new Error(`${doc.file} has no mermaid block.`);
    const [svgText, model] = await Promise.all([svgOf(doc), modelOf(doc)]);
    const stage = $("stage");
    stage.innerHTML = svgText;
    const svg = stage.querySelector("svg");
    const vb = svg.viewBox.baseVal;
    const size = { w: Math.ceil(vb?.width || svg.getBBox().width), h: Math.ceil(vb?.height || svg.getBBox().height) };
    svg.removeAttribute("style");
    svg.setAttribute("width", String(size.w));
    svg.setAttribute("height", String(size.h));
    svg.setAttribute("role", "group"); // not "img": that would hide the boxes (buttons) inside from screen readers
    svg.setAttribute("aria-label", `${plain(doc.title)}: ${model.nodes.length} ${model.kind === "sequence" ? "participants" : "boxes"}. Tab to a box for its connections; Enter opens its details.`);
    stage.style.width = `${size.w}px`;
    stage.style.height = `${size.h}px`;
    current = { doc, model, svg, size };
    bindNodes(svg, model);
    paintOwners(svg, model);
    setStatus("none");
    vp.dataset.state = "ready";
    vp.dataset.nodes = String(model.nodes.length);
    if (kept) place(kept.s, kept.x, kept.y);
    else if (view) place(view.s, view.x, view.y);
    else initialView();
  } catch (e) {
    current = { doc, model: null, svg: null, size: null, error: String(e?.message ?? e) };
    vp.dataset.state = "error";
    setStatus("error", current.error);
  }
}

/* ── Interactive nodes ── */
function bindNodes(svg, model) {
  const pre = svg.id;
  for (const n of model.nodes) {
    let els = [];
    if (model.kind === "flowchart") {
      const el = n.cluster ? svg.querySelector(`g.cluster#${CSS.escape(`${pre}-${n.id}`)}`) : svg.querySelector(`#${CSS.escape(`${pre}-${n.domId}`)}`);
      if (el) els = [el];
    } else if (model.kind === "sequence") {
      // Drawn at the top and the bottom: the top one first, so it is the one Tab reaches.
      els = [...svg.querySelectorAll(`rect.actor[name="${CSS.escape(n.id)}"]`)]
        .sort((a, b) => a.y.baseVal.value - b.y.baseVal.value)
        .map((r) => r.closest("g"))
        .filter(Boolean);
    }
    n.els = els;
    const name = labelLines(n.label)[0] ?? n.id;
    els.forEach((el, k) => {
      el.dataset.node = n.id;
      if (k > 0) return; // one Tab stop per node (sequence participants are drawn top and bottom)
      el.setAttribute("tabindex", "0");
      el.setAttribute("role", "button");
      el.setAttribute("aria-label", `${name}: details`);
    });
  }
  for (const e of model.edges) {
    e.els = [...svg.querySelectorAll(`[data-id="${CSS.escape(e.id)}"]`)].map((el) => (el.matches("g.label") ? (el.closest("g.edgeLabel") ?? el) : el));
  }
  if (model.kind !== "sequence") return;
  // A message's text (one element per line) is drawn just above its arrow, and its number on it: match them by height.
  const tops = model.edges.map((e) => (e.els.length ? Math.min(...e.els.map((el) => el.getBBox().y)) : NaN));
  const below = (y) => tops.findIndex((t) => t >= y - 2); // messages run downwards: the first arrow under the text
  for (const t of svg.querySelectorAll(".messageText")) model.edges[below(t.getBBox().y)]?.els.push(t);
  // The number's disc is a marker on a separate zero-width line at the arrow's start.
  for (const t of svg.querySelectorAll('.sequenceNumber, line[marker-start*="sequencenumber"]')) {
    const y = t.getBBox().y + t.getBBox().height / 2;
    let k = -1;
    tops.forEach((top, i) => Math.abs(top - y) < 16 && (k < 0 || Math.abs(top - y) < Math.abs(tops[k] - y)) && (k = i));
    model.edges[k]?.els.push(t);
  }
}

/* ── Who owns what: the colour of a box ── */
/** Owners in legend order: this repository, the sister repository, and everything else (services, people). */
const OWNERS = {
  globe: { name: "world-globe-embed" },
  timeline: { name: "fantasy-timeline" },
  ext: { name: "GitHub, Cloudflare, wiki, people" },
};
/** The owner a box's or group's own words name, or null when they name none. */
function ownerIn(text) {
  const t = plain(text ?? "");
  if (/timeline/i.test(t)) return "timeline";
  if (/globe|admin|embed|editor|viewer|\bsrc\/|worker\/|\.ts\b/i.test(t)) return "globe";
  if (/github|cloudflare|wiki|obsidian|reader|contributor|person|browser|google|\bkv\b|durable|jsdelivr/i.test(t)) return "ext";
  return null;
}
/** A box's owner: its group's when the group names one (so deploy.yml in fantasy-timeline is the timeline's), else its own words, else this repository. */
function ownerOf(n) {
  for (const g of n.groups ?? []) {
    const o = ownerIn(g);
    if (o) return o;
  }
  return ownerIn(n.label) ?? "globe";
}
/** Colours boxes, groups and activations by owner, rounds their corners, and fills the legend. */
function paintOwners(svg, model) {
  const seen = new Set();
  for (const n of model.nodes) {
    const o = n.cluster ? (ownerIn(n.label) ?? "globe") : ownerOf(n);
    seen.add(o);
    for (const el of n.els ?? []) el.classList.add(`own-${o}`);
  }
  for (const c of model.clusters ?? []) {
    const el = svg.querySelector(`g.cluster#${CSS.escape(`${svg.id}-${c.id}`)}`);
    const o = ownerIn(c.title);
    if (el && o) el.classList.add(`own-${o}`);
  }
  // Rounded shapes: boxes 12, groups 18, sequence participants 12. (Pills and cylinders keep their own outline.)
  const round = (el, r, force = false) => {
    if (!force && Number(el.getAttribute("rx") || 0) > 0) return;
    el.setAttribute("rx", String(r));
    el.setAttribute("ry", String(r));
  };
  for (const r of svg.querySelectorAll("g.node > rect.label-container, g.node > rect.basic")) round(r, 12);
  for (const r of svg.querySelectorAll("g.cluster > rect")) round(r, 18);
  for (const r of svg.querySelectorAll("rect.actor, rect.note")) round(r, 12, true);
  for (const r of svg.querySelectorAll('rect[class^="activation"]')) round(r, 3);
  // A sequence activation takes the colour of the participant whose lifeline it sits on.
  if (model.kind === "sequence") {
    const lanes = model.nodes.map((n) => {
      const r = n.els?.[0]?.querySelector("rect.actor");
      return r ? { x: r.x.baseVal.value + r.width.baseVal.value / 2, o: [...n.els[0].classList].find((c) => c.startsWith("own-")) } : null;
    }).filter(Boolean);
    for (const a of svg.querySelectorAll('rect[class^="activation"]')) {
      const x = a.x.baseVal.value + a.width.baseVal.value / 2;
      const lane = lanes.reduce((best, l) => (!best || Math.abs(l.x - x) < Math.abs(best.x - x) ? l : best), null);
      if (lane?.o) a.classList.add(lane.o);
    }
  }
  const legend = $("legend");
  legend.innerHTML = Object.keys(OWNERS)
    .filter((o) => seen.has(o))
    .map((o) => `<li class="own-chip own-${o}"><span class="dot" aria-hidden="true"></span>${esc(OWNERS[o].name)}</li>`)
    .join("");
  legend.hidden = !seen.size;
}

const nodeById = (id) => current?.model?.nodes.find((n) => n.id === id) ?? null;

/** Lights up a node, its edges and its neighbours, and dims the rest (null: nothing lit). */
function highlight(id) {
  const svg = current?.svg;
  if (!svg) return;
  for (const el of svg.querySelectorAll(".on")) el.classList.remove("on");
  svg.classList.toggle("hl", !!id);
  if (!id) return;
  const n = nodeById(id);
  if (!n) return;
  const lit = new Set([id]);
  for (const e of current.model.edges) {
    if (e.from !== id && e.to !== id) continue;
    for (const el of e.els) el.classList.add("on");
    lit.add(e.from).add(e.to);
  }
  for (const nid of lit) for (const el of nodeById(nid)?.els ?? []) el.classList.add("on");
}
const restHighlight = () => highlight(selected?.id ?? null);

/* ── Pan and zoom ── */
const vpSize = () => ({ w: $("viewport").clientWidth, h: $("viewport").clientHeight });
const clampScale = (s) => Math.min(6, Math.max(0.05, s));
/** Puts scale `s` and pan `x`, `y` (Panzoom's units: before scaling, about the stage's centre). */
function place(s, x, y, animate = false) {
  if (!pz) return;
  pz.zoom(clampScale(s), { animate: false, force: true });
  pz.pan(x, y, { animate: animate && !reducedMotion.matches, force: true });
  paintZoom();
}
/** Shows content point (px, py) at viewport point (vx, vy), at scale `s`. */
function placeAt(px, py, vx, vy, s, animate = true) {
  s = clampScale(s); // the pan is worked out for the scale that is actually used
  const { w, h } = current.size;
  // screen = c + s·(p − c + t), c the stage centre: for p on (vx, vy), t = (v − c)/s + c − p.
  place(s, (vx - w / 2) / s + w / 2 - px, (vy - h / 2) / s + h / 2 - py, animate);
}
/** Shows content point (px, py) at the viewport's centre, at scale `s`. */
function centreOn(px, py, s, animate = true) {
  const v = vpSize();
  placeAt(px, py, v.w / 2, v.h / 2, s, animate);
}
/** Moves the diagram so `el` is in the part of the viewport the details sheet leaves free (if it isn't already). */
function reveal(el) {
  if (!el || !current?.size) return;
  const v = $("viewport").getBoundingClientRect();
  const sheet = $("sheet");
  const free = { left: v.left, top: v.top, right: v.right, bottom: v.bottom };
  if (sheet.classList.contains("open")) {
    if (phone.matches) free.bottom = Math.min(free.bottom, innerHeight - sheet.offsetHeight);
    else free.right = Math.min(free.right, innerWidth - sheet.offsetWidth);
  }
  free.top = Math.max(free.top, $("topbar").getBoundingClientRect().bottom);
  if (free.right - free.left < 120 || free.bottom - free.top < 80) return;
  const r = el.getBoundingClientRect();
  if (r.left >= free.left && r.right <= free.right && r.top >= free.top && r.bottom <= free.bottom) return;
  const p = contentAt(r.left + r.width / 2 - v.left, r.top + r.height / 2 - v.top);
  placeAt(p.x, p.y, (free.left + free.right) / 2 - v.left, (free.top + free.bottom) / 2 - v.top, pz.getScale());
}
/** The content point under a viewport point. */
function contentAt(vx, vy) {
  const s = pz.getScale();
  const { x, y } = pz.getPan();
  const { w, h } = current.size;
  return { x: (vx - w / 2) / s + w / 2 - x, y: (vy - h / 2) / s + h / 2 - y };
}
/**
 * The part of the viewport a diagram is placed in: a 16 px margin, and below the zoom bar, so the bar (top right)
 * covers nothing when a diagram opens or is fitted, such as a sequence diagram's last participant.
 */
function freeArea() {
  const v = vpSize();
  const below = $("zoombar").getBoundingClientRect().bottom - $("viewport").getBoundingClientRect().top + 8;
  const top = Math.min(Math.max(16, below), v.h / 3);
  return { left: 16, top, right: v.w - 16, bottom: v.h - 16, w: Math.max(40, v.w - 32), h: Math.max(40, v.h - 16 - top) };
}
/** The smallest scale a diagram opens at: Mermaid's 15–16 px text is about 9 px at 60 %, still readable. */
const MIN_OPEN = 0.6;
function fit(animate = false) {
  if (!current?.size) return;
  const a = freeArea();
  const { w, h } = current.size;
  const s = clampScale(Math.min(a.w / w, a.h / h, 1.6));
  placeAt(w / 2, h / 2, (a.left + a.right) / 2, (a.top + a.bottom) / 2, s, animate);
}
/**
 * The view a diagram opens with: all of it ("Fit") when its text is still readable (MIN_OPEN). A diagram too wide for
 * that is fitted to the height instead (at most 100 %) and pans sideways; one too tall for that too opens at MIN_OPEN.
 * Along an axis it doesn't fit, it starts at its left or top edge, where its flow starts; along one it fits, centred.
 */
function initialView() {
  if (!current?.size) return;
  const a = freeArea();
  const { w, h } = current.size;
  if (Math.min(a.w / w, a.h / h, 1.6) >= MIN_OPEN) return fit();
  const s = clampScale(Math.max(MIN_OPEN, Math.min(a.h / h, 1)));
  const [px, vx] = w * s <= a.w ? [w / 2, (a.left + a.right) / 2] : [0, a.left];
  const [py, vy] = h * s <= a.h ? [h / 2, (a.top + a.bottom) / 2] : [0, a.top];
  placeAt(px, py, vx, vy, s, false);
}
function zoomBy(f) {
  if (!current?.size) return;
  const v = vpSize();
  const p = contentAt(v.w / 2, v.h / 2);
  centreOn(p.x, p.y, pz.getScale() * f, true);
}
function paintZoom() {
  if (pz) $("pct").textContent = `${Math.round(pz.getScale() * 100)}%`;
  saveViewSoon();
}

/* ── Address: #/<diagram>[~scale,x,y] ── */
function parseHash() {
  const h = decodeURIComponent(location.hash);
  const m = /^#\/([\w-]+)(?:~(-?[\d.]+),(-?[\d.]+),(-?[\d.]+))?$/.exec(h);
  const legacy = /^#d(\d\d)$/.exec(h);
  const key = m?.[1] ?? legacy?.[1] ?? "";
  const hit = index.find((d) => d.id === key || d.id.startsWith(`${key}-`));
  const view = m?.[2] ? { s: Number(m[2]), x: Number(m[3]), y: Number(m[4]) } : null;
  return { id: hit?.id ?? index[0].id, view: view && [view.s, view.x, view.y].every(Number.isFinite) ? view : null };
}
let saveTimer = 0;
function saveViewSoon() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    if (!current?.size || !pz) return;
    const { x, y } = pz.getPan();
    const hash = `#/${current.doc.id}~${pz.getScale().toFixed(3)},${x.toFixed(1)},${y.toFixed(1)}`;
    if (location.hash !== hash) history.replaceState(null, "", hash);
  }, 400);
}

/* ── Details sheet ── */
function fileLink(f, doc) {
  if (f.includes("/")) {
    const to = resolveLink(`../../${f}`, doc.file);
    return to.href ? `<a href="${esc(to.href)}" target="_blank" rel="noopener"><code>${esc(f)}</code></a>` : `<code>${esc(f)}</code>`;
  }
  // A bare file name: the link the diagram's text gives for it, if any.
  const all = [doc.intro, ...doc.blocks.flatMap((b) => (b.kind === "table" ? b.rows.flat() : b.kind === "list" ? b.items : [b.md ?? ""]))].join(" ");
  const m = [...all.matchAll(/\]\(([^()\s]+)\)/g)].map((x) => x[1]).find((u) => u.split("#")[0].endsWith(`/${f}`));
  const to = m ? resolveLink(m, doc.file) : null;
  return to?.href ? `<a href="${esc(to.href)}" target="_blank" rel="noopener"><code>${esc(f)}</code></a>` : `<code>${esc(f)}</code>`;
}

function openSheet(id, opener) {
  const n = nodeById(id);
  if (!n || !current) return;
  const { doc, model } = current;
  const lines = labelLines(n.label);
  const details = nodeDetails(doc, n);
  const goto = nodeDiagrams(doc, n, details).filter((d) => docs.has(d));
  const files = labelFiles(n.label);
  const name = (nid) => labelLines(nodeById(nid)?.label)[0] ?? nid;
  const conns = model.edges.filter((e) => e.from === id || e.to === id);
  const ctx = { file: doc.file };

  selected = { id, opener };
  for (const el of current.svg.querySelectorAll(".selected")) el.classList.remove("selected");
  for (const el of n.els) el.classList.add("selected");
  highlight(id);

  $("sheet-kind").textContent = model.kind === "sequence" ? "Participant" : n.cluster ? "Group" : n.group ? `Box in ${plain(n.group)}` : "Box";
  $("sheet-name").textContent = lines[0] ?? n.id;
  let body = "";
  if (lines.length > 1) body += lines.slice(1).map((l) => `<p class="sub">${esc(l)}</p>`).join("");
  if (goto.length)
    body += `<h3>Open the diagram</h3><div class="goto">${goto
      .map((d) => `<a class="tonal-btn state" href="#/${esc(d)}" data-diagram="${esc(d)}">${icon("forward")}<span>${esc(docs.get(d).title)}</span></a>`)
      .join("")}</div>`;
  if (files.length) body += `<h3>Files</h3><ul class="links-list">${files.map((f) => `<li>${fileLink(f, doc)}</li>`).join("")}</ul>`;
  if (conns.length)
    body += `<h3>Connections (${conns.length})</h3><ul class="conn">${conns
      .map((e) => {
        const out = e.from === id;
        const other = out ? e.to : e.from;
        const self = e.from === e.to;
        const dir = self ? "↻" : out ? "→" : "←";
        const who = self ? "itself" : `<button type="button" data-goto-node="${esc(other)}">${esc(name(other))}</button>`;
        const what = e.label ? `: ${inline(e.label.replace(/<br\s*\/?>/gi, " "), ctx)}` : "";
        return `<li><span class="dir" aria-label="${self ? "to itself" : out ? "to" : "from"}">${dir}</span><span>${e.n ? `${e.n}. ` : ""}${who}${what}</span></li>`;
      })
      .join("")}</ul>`;
  body += `<h3>In the text</h3>`;
  body += details.length
    ? details
        .map((d) => {
          const where = d.block.section ? `<p class="where">${esc(d.block.section)}</p>` : "";
          if (d.row) {
            const head = d.block.head;
            return `<div class="detail">${where}<dl>${d.row.map((c, i) => `<dt>${inline(head[i] ?? "", ctx)}</dt><dd>${inline(c, ctx)}</dd>`).join("")}</dl></div>`;
          }
          return `<div class="detail">${where}<p>${inline(d.block.md, ctx)}</p></div>`;
        })
        .join("")
    : `<p class="sub">The text of this diagram says nothing more about it. See <a href="${esc(`${REPO_URL}/blob/main/docs/architecture/${doc.file}`)}" target="_blank" rel="noopener">${esc(doc.file)}</a>.</p>`;
  $("sheet-body").innerHTML = body;

  const sheet = $("sheet");
  sheet.setAttribute("aria-modal", String(phone.matches));
  sheet.classList.add("open");
  if (phone.matches) $("scrim").classList.add("open");
  paintInert();
  reveal(n.els[0]);
  $("sheet-title").focus({ preventScroll: true });
}

function closeSheet(restoreFocus = true) {
  const sheet = $("sheet");
  if (!sheet.classList.contains("open") && !selected) return;
  sheet.classList.remove("open");
  $("scrim").classList.remove("open");
  const opener = selected?.opener;
  if (current?.svg) for (const el of current.svg.querySelectorAll(".selected")) el.classList.remove("selected");
  selected = null;
  highlight(null);
  paintInert();
  if (restoreFocus && opener?.isConnected) opener.focus({ preventScroll: true });
}

/* ── Search ── */
let matchAt = -1;
let matchQuery = "";
function search(q, keepIndex = false) {
  const svg = current?.svg;
  if (!svg) return [];
  for (const el of svg.querySelectorAll(".match")) el.classList.remove("match");
  const t = q.trim().toLowerCase();
  svg.classList.toggle("found", !!t);
  if (!keepIndex || t !== matchQuery || !t) matchAt = -1;
  matchQuery = t;
  if (!t) {
    $("search-count").textContent = "";
    return [];
  }
  const hits = current.model.nodes.filter((n) => plain(n.label).toLowerCase().includes(t) || n.id.toLowerCase() === t);
  if (!hits.length) matchAt = -1;
  for (const n of hits) for (const el of n.els) el.classList.add("match");
  $("search-count").textContent = hits.length ? `${hits.length} found` : "None found";
  return hits;
}
function nextMatch(back = false) {
  const hits = search($("search").value, true);
  if (!hits.length) return;
  matchAt = matchAt < 0 || matchAt >= hits.length ? (back ? hits.length - 1 : 0) : (matchAt + (back ? hits.length - 1 : 1)) % hits.length;
  const el = hits[matchAt].els[0];
  if (!el) return;
  const r = el.getBoundingClientRect();
  const v = $("viewport").getBoundingClientRect();
  const p = contentAt(r.left + r.width / 2 - v.left, r.top + r.height / 2 - v.top);
  centreOn(p.x, p.y, Math.max(pz.getScale(), 1));
  $("search-count").textContent = `${matchAt + 1} of ${hits.length}`;
}

/* ── Wiring ── */
function buildNav() {
  $("nav").innerHTML = index
    .map(
      (d) =>
        `<li><a class="state" href="#/${esc(d.id)}" data-diagram="${esc(d.id)}"><span class="num" aria-hidden="true">${d.n}</span><span class="t"><span>${esc(plain(d.title))}</span><small>${esc(plain(d.answers))}</small></span></a></li>`,
    )
    .join("");
}

function setDrawer(open) {
  const d = $("drawer");
  d.classList.toggle("open", open);
  $("menu-btn").setAttribute("aria-expanded", String(open));
  $("scrim").classList.toggle("open", open);
  paintInert();
  if (open) d.querySelector('[aria-current="page"]')?.focus();
}

/**
 * While a modal layer is open on a phone (the drawer, or the details as a bottom sheet), the page behind it can't be
 * reached with Tab or a screen reader. On a desktop the details sheet sits beside the diagram and nothing is inert.
 */
function paintInert() {
  const drawer = $("drawer").classList.contains("open");
  const sheet = phone.matches && $("sheet").classList.contains("open");
  $("topbar").inert = drawer || sheet;
  $("main").inert = drawer || sheet;
  $("drawer").inert = sheet;
}

/**
 * Full screen: the viewport covers the window (class "full") and, where the browser allows it, the whole document goes
 * full screen too. The document, not the viewport, so the details sheet (outside the viewport) still shows above it.
 */
let nativeFull = false;
function fullscreen(on) {
  const vp = $("viewport");
  const was = vp.classList.contains("full");
  const want = on ?? !was;
  if (want === was) return;
  vp.classList.toggle("full", want);
  document.body.classList.toggle("has-full", want);
  if (want && document.fullscreenEnabled && !document.fullscreenElement) {
    nativeFull = true;
    document.documentElement.requestFullscreen().catch(() => (nativeFull = false));
  } else if (!want && document.fullscreenElement) void document.exitFullscreen();
  afterFullscreen();
}
/** The browser left full screen by itself (Esc, or its own control): the viewport follows. */
function onFullscreenChange() {
  if (document.fullscreenElement || !nativeFull) return requestAnimationFrame(() => fit());
  nativeFull = false;
  if ($("viewport").classList.contains("full")) fullscreen(false);
}
function afterFullscreen() {
  const vp = $("viewport");
  const on = vp.classList.contains("full");
  const b = vp.querySelector('[data-act="full"]');
  b.innerHTML = icon(on ? "fullExit" : "full");
  b.setAttribute("aria-pressed", String(on));
  b.setAttribute("aria-label", on ? "Leave full screen" : "Full screen");
  requestAnimationFrame(() => fit());
}

function wire() {
  $("menu-btn").innerHTML = icon("menu");
  $("repo-link").innerHTML = icon("code");
  $("search-icon").outerHTML = icon("search");
  $("sheet-close").innerHTML = icon("close");
  const vp = $("viewport");
  for (const [act, name] of Object.entries({ in: "add", out: "remove", fit: "fit", full: "full" })) vp.querySelector(`[data-act="${act}"]`).innerHTML = icon(name);
  paintThemeButton();
  // Both stay in the layout and hide with visibility (CSS), so they can slide and fade in.
  $("sheet").hidden = false;
  $("scrim").hidden = false;

  $("theme-btn").addEventListener("click", () => setTheme(NEXT[themeSetting()]));
  systemDark.addEventListener("change", () => themeSetting() === "system" && redrawForTheme());
  // Crossing the phone width: the drawer is no longer modal on a desktop, and the sheet changes from bottom to side.
  phone.addEventListener("change", () => {
    if (!phone.matches) setDrawer(false);
    $("sheet").setAttribute("aria-modal", String(phone.matches));
    $("scrim").classList.toggle("open", phone.matches && $("sheet").classList.contains("open"));
    paintInert();
  });
  $("menu-btn").addEventListener("click", () => setDrawer(!$("drawer").classList.contains("open")));
  $("scrim").addEventListener("click", () => {
    setDrawer(false);
    closeSheet();
  });
  $("sheet-close").addEventListener("click", () => closeSheet());
  addEventListener("scroll", () => $("topbar").classList.toggle("scrolled", scrollY > 4), { passive: true });

  // Diagram links anywhere (nav, text, sheet) go through the address, so Back works.
  document.addEventListener("click", (e) => {
    const a = e.target.closest?.("a[data-diagram]");
    if (!a || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    setDrawer(false);
    const id = a.dataset.diagram;
    if (`#/${id}` !== location.hash) history.pushState(null, "", `#/${id}`);
    void show(id, { focusTitle: true });
  });
  addEventListener("popstate", () => {
    const { id, view } = parseHash();
    void show(id, { view });
  });

  $("sheet-body").addEventListener("click", (e) => {
    const b = e.target.closest("[data-goto-node]");
    if (!b) return;
    const id = b.dataset.gotoNode;
    openSheet(id, nodeById(id)?.els[0]);
  });

  // Pan and zoom (Panzoom moves the stage; the viewport takes the pointer).
  pz = window.Panzoom($("stage"), { canvas: true, maxScale: 6, minScale: 0.05, step: 0.25, animate: false, cursor: "grab", excludeClass: "panzoom-exclude" });
  $("zoombar").classList.add("panzoom-exclude");
  $("status").classList.add("panzoom-exclude");
  $("stage").addEventListener("panzoomchange", paintZoom);
  vp.addEventListener("wheel", (e) => {
    if (!current?.size) return;
    e.preventDefault();
    const r = vp.getBoundingClientRect();
    const p = contentAt(e.clientX - r.left, e.clientY - r.top);
    const s = clampScale(pz.getScale() * Math.exp(-Math.sign(e.deltaY) * Math.min(Math.abs(e.deltaY), 120) / 400));
    // Keep the point under the pointer where it is.
    const { w, h } = current.size;
    place(s, (e.clientX - r.left - w / 2) / s + w / 2 - p.x, (e.clientY - r.top - h / 2) / s + h / 2 - p.y);
  }, { passive: false });
  vp.addEventListener("dblclick", (e) => {
    if (!current?.size || e.target.closest(".zoombar")) return;
    const r = vp.getBoundingClientRect();
    const p = contentAt(e.clientX - r.left, e.clientY - r.top);
    centreOn(p.x, p.y, pz.getScale() * 1.8);
  });
  $("zoombar").addEventListener("click", (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "in") zoomBy(1.4);
    else if (act === "out") zoomBy(1 / 1.4);
    else if (act === "fit") fit(true);
    else if (act === "reset" && current?.size) {
      const v = vpSize();
      const p = contentAt(v.w / 2, v.h / 2);
      centreOn(p.x, p.y, 1);
    } else if (act === "full") fullscreen();
  });
  document.addEventListener("fullscreenchange", onFullscreenChange);

  // A click (not a drag) on a node opens its details.
  let down = null;
  vp.addEventListener("pointerdown", (e) => (down = { x: e.clientX, y: e.clientY }));
  vp.addEventListener("click", (e) => {
    const moved = down ? Math.hypot(e.clientX - down.x, e.clientY - down.y) : 0;
    down = null;
    if (moved > 6 || e.target.closest(".zoombar")) return;
    const el = e.target.closest?.("[data-node]");
    if (el) openSheet(el.dataset.node, el.closest("[tabindex]") ?? nodeById(el.dataset.node)?.els[0]);
  });
  vp.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    const el = e.target.closest?.("[data-node]");
    if (el) highlight(el.dataset.node);
  });
  vp.addEventListener("pointerout", (e) => {
    if (e.pointerType === "touch") return;
    if (e.target.closest?.("[data-node]") && !e.relatedTarget?.closest?.("[data-node]")) restHighlight();
  });
  vp.addEventListener("focusin", (e) => {
    const el = e.target.closest?.("[data-node]");
    if (el) highlight(el.dataset.node);
  });
  vp.addEventListener("focusout", () => requestAnimationFrame(() => !vp.contains(document.activeElement) && restHighlight()));

  // Keys on the diagram: arrows pan, + − zoom, 0 fits, 1 is actual size, F full screen; Enter on a box opens it.
  vp.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || !current?.size) return;
    const node = e.target.closest?.("[data-node]");
    if (node && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      openSheet(node.dataset.node, node);
      return;
    }
    if (e.target.closest(".zoombar")) return;
    const step = e.shiftKey ? 240 : 80;
    const s = pz.getScale();
    const pan = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
    if (pan) {
      e.preventDefault();
      const { x, y } = pz.getPan();
      place(s, x + pan[0] / s, y + pan[1] / s);
    } else if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      zoomBy(1.4);
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      zoomBy(1 / 1.4);
    } else if (e.key === "0") {
      e.preventDefault();
      fit(true);
    } else if (e.key === "1") {
      e.preventDefault();
      const v = vpSize();
      const p = contentAt(v.w / 2, v.h / 2);
      centreOn(p.x, p.y, 1);
    } else if (e.key === "f" || e.key === "F") {
      e.preventDefault();
      fullscreen();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if ($("sheet").classList.contains("open")) closeSheet();
    else if ($("drawer").classList.contains("open")) {
      setDrawer(false);
      $("menu-btn").focus();
    } else if ($("viewport").classList.contains("full")) fullscreen(false);
  });

  $("search").addEventListener("input", (e) => search(e.target.value));
  $("search").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      nextMatch(e.shiftKey);
    }
  });
  let lastW = innerWidth;
  addEventListener("resize", () => {
    if (Math.abs(innerWidth - lastW) > 40) {
      if ($("viewport").classList.contains("full")) fit();
      else initialView();
    }
    lastW = innerWidth;
  });
}

/* ── Start ── */
async function start() {
  wire();
  try {
    if (!window.mermaid || !window.Panzoom) throw new Error("Mermaid or Panzoom didn't load (they come from cdn.jsdelivr.net).");
    // Mermaid measures text as it draws: wait (briefly) for the font so boxes fit their labels.
    await Promise.race([document.fonts?.load(`400 15px "Roboto Flex"`), new Promise((r) => setTimeout(r, 2500))]).catch(() => {});
    await loadIndex();
    buildNav();
    const { id, view } = parseHash();
    await show(id, { view });
  } catch (e) {
    $("viewport").dataset.state = "error";
    setStatus("error", `${e?.message ?? e}. This page reads the diagram files next to it, so open it through a web server (not as a file:// page).`);
  }
}

/** For scripts/check-diagrams.mjs: draws every diagram in turn, as a person would open it, and reports each. */
window.overview = {
  ready: start(),
  async checkAll() {
    const out = [];
    for (const d of index) {
      await show(d.id);
      const m = current?.model;
      out.push({
        id: d.id,
        ok: !current?.error && !!current?.svg,
        error: current?.error ?? null,
        nodes: m?.nodes.length ?? 0,
        bound: m?.nodes.filter((n) => n.els?.length).length ?? 0,
        edges: m?.edges.length ?? 0,
        boundEdges: m?.edges.filter((e) => e.els?.length).length ?? 0,
        size: current?.size ?? null,
      });
    }
    return out;
  },
  show: (id) => show(id),
  openSheet: (id) => openSheet(id, nodeById(id)?.els[0]),
  highlight: (id) => highlight(id ?? current?.model?.nodes[0]?.id),
  setTheme,
};
