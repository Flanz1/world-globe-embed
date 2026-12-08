/**
 * The editor's tool palette (DOM only; the grouping and the reasons are in tool-groups.ts).
 *
 * Wide screens: a rail two columns wide. Select first on its own, then four groups (Draw, Reshape, Tidy, Place), each with a
 * small text heading. Phones and tablets (where the rail sits over the bottom sheet): a row of four group buttons, then the
 * tools of the chosen group, with Select always first, so nothing scrolls sideways. The group buttons are a radio group
 * ("Tool groups"): exactly one is chosen, the arrow keys move and choose, one Tab stop. Not tabs: what they switch is a
 * part of the one toolbar (Select stays in every group), not a panel of its own.
 *
 * The rail is one toolbar: one Tab stop, the arrow keys, Home and End move between the tools (tool-groups.ts `arrowTarget`).
 * A tool that needs something first is dimmed with `aria-disabled` (not `disabled`, so it keeps its place in the toolbar and
 * can explain itself): the reason is its tooltip and its description, and choosing it shows the reason through `refuse`
 * instead of doing nothing. The buttons, their `data-tool` / `data-act` and their click handlers are the editor's own.
 */
import { h } from "../dom.ts";
import { GROUPS, TOOL_ORDER, arrowTarget, dimTitle, groupOf, sameFacts, toolWhy, type GroupKey, type ToolFacts, type ToolKey } from "./tool-groups.ts";

/** The short name under a tool's icon where it differs from the button's own text (the full name stays its accessible name). */
const SHORT: Partial<Record<ToolKey, string>> = {
  part: "Part", cut: "Cut", split: "Split", combine: "Combine", extend: "Extend", border: "Border", simplify: "Simplify", smooth: "Smooth",
};

const COMMENT_TIP = "Comments: click the map to leave a comment at that spot, click a numbered marker to read it";
const COMMENT_OFF = "Comments are not available here.";

export interface Palette {
  /** The palette: the group tabs (phones and tablets only) over the toolbar. The editor places it. */
  el: HTMLElement;
  /** The toolbar (`.ed-rail`) that holds the tools. */
  rail: HTMLElement;
  /** Called with the editor's facts every frame and the tool that is current: only a change touches the DOM. */
  sync: (facts: ToolFacts, active: ToolKey) => void;
  /** Phones and tablets: show one group at a time under the group buttons. `focused` is what had the focus before the
   * editor moved the palette (moving it drops the focus): it gets it back, or the toolbar's Tab stop does if it is hidden now. */
  setPhone: (on: boolean, focused?: Element | null) => void;
  /** Why the tool can't be used now ("" when it can). */
  why: (tool: ToolKey) => string;
  /** Runs `go` unless the tool is dimmed, in which case it says why. For shortcut keys. */
  run: (tool: ToolKey, go: () => void) => void;
  /** The comment tool can be used now (comments.ts got a saved map): its reason goes. Setting `disabled` again brings one back. */
  commentReady: () => void;
  dispose: () => void;
}

interface Entry {
  key: ToolKey;
  btn: HTMLButtonElement;
  name: string;
  keyName: string;
  base: string;
  why: string;
  note: HTMLElement;
}

export function createPalette(o: {
  /** The tool buttons, as the editor built them (icon and name inside, `data-tool` / `data-act`, a click handler). */
  tools: Record<ToolKey, HTMLButtonElement>;
  /** A dimmed tool was chosen: say why (the hint bar), by name. */
  refuse: (name: string, why: string) => void;
}): Palette {
  const rail = h("div", { className: "ed-rail", role: "toolbar", ariaLabel: "Tools" });
  rail.setAttribute("aria-orientation", "vertical");
  const entries = new Map<ToolKey, Entry>();
  const notes = h("div", { hidden: true });
  // A comment tool that sets `disabled` itself (comments.ts: no saved map) is turned into a dimmed one that still answers.
  let commentWhy = "";
  const stray: MutationObserver[] = [];
  /** The tool that is the toolbar's one Tab stop: the one the focus last was on, else the current tool. */
  let stop: ToolKey = "select";
  let lastFacts: ToolFacts = { parts: 0, selected: false, picked: 0, saved: true };
  let lastActive: ToolKey = "select";
  let initial = true;

  for (const key of TOOL_ORDER) {
    const btn = o.tools[key];
    btn.classList.remove("ghost", "icon-only");
    btn.classList.add("ed-rb");
    const short = SHORT[key];
    if (short) {
      let lbl = btn.querySelector(".ed-lbl");
      if (!lbl) btn.append((lbl = h("span", { className: "ed-lbl" })));
      lbl.textContent = short;
    }
    const note = h("span", { id: `ed-why-${key}`, hidden: true });
    notes.append(note);
    const own = btn.disabled;
    // What the tool does, in its own words: the tooltip while it can be used, and what the Help dialog lists.
    btn.dataset.tip = own ? COMMENT_TIP : btn.title;
    entries.set(key, {
      key,
      btn,
      name: (btn.querySelector(".ed-lbl")?.textContent ?? btn.textContent ?? "").trim() || key,
      keyName: /\(([^)]{1,14})\)/.exec(btn.title)?.[1] ?? "",
      base: own ? COMMENT_TIP : btn.title,
      why: "",
      note,
    });
    if (key === "comment") {
      const mo = new MutationObserver(() => {
        // Only comments.ts setting `disabled` again matters (our own removal below is dropped with takeRecords).
        if (!btn.hasAttribute("disabled")) return;
        commentWhy = btn.title || COMMENT_OFF;
        btn.removeAttribute("disabled");
        mo.takeRecords();
        // comments.ts rewrites its own title each time it sets `disabled`: put the dimmed one back.
        apply(entries.get("comment")!, commentWhy, true);
      });
      mo.observe(btn, { attributes: true, attributeFilter: ["disabled"] });
      stray.push(mo);
      if (own) {
        commentWhy = btn.title || COMMENT_OFF;
        btn.removeAttribute("disabled");
        mo.takeRecords();
      }
    }
  }

  // Select on its own, then the four named groups. Groups are `role=group` with their heading as the name.
  const sections = new Map<GroupKey, HTMLElement>();
  rail.append(entries.get("select")!.btn);
  for (const g of GROUPS) {
    const id = `ed-tgroup-${g.key}`;
    const sec = h(
      "div",
      { className: "ed-tgroup", role: "group", dataset: { group: g.key } },
      h("span", { className: "ed-gh", id, textContent: g.title }),
      h("div", { className: "ed-gtools" }, ...g.tools.map((k) => entries.get(k)!.btn)),
    );
    sec.setAttribute("aria-labelledby", id);
    sec.style.setProperty("--n", String(g.tools.length));
    sections.set(g.key, sec);
    rail.append(sec);
  }

  // The group buttons (phones and tablets): a row of four, under the sheet's handle. One is chosen: a radio group.
  let group: GroupKey = "draw";
  let phone = false;
  const tabs = new Map<GroupKey, HTMLButtonElement>();
  const tabRow = h("div", { className: "ed-gtabs", role: "radiogroup", ariaLabel: "Tool groups" });
  for (const g of GROUPS) {
    const t = h("button", { type: "button", className: "ed-gtab", role: "radio", textContent: g.title, dataset: { group: g.key }, onclick: () => pick(g.key) });
    tabs.set(g.key, t);
    tabRow.append(t);
  }
  tabRow.addEventListener("keydown", (e) => {
    // The editor's own arrow keys nudge the selected part: focus on a group button never does.
    if (e.key.startsWith("Arrow")) e.stopPropagation();
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const i = GROUPS.findIndex((g) => g.key === group);
    const n = GROUPS.length;
    // As in any radio group: the arrows move and choose, wrapping at the ends; Home and End go to the first and last.
    const to = /^Arrow(Right|Down)$/.test(e.key) ? (i + 1) % n : /^Arrow(Left|Up)$/.test(e.key) ? (i + n - 1) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    e.stopPropagation();
    pick(GROUPS[to].key);
    tabs.get(GROUPS[to].key)!.focus();
  });
  // The hint bar is not announced (it changes with the pointer): a reason is said here, once, when a dimmed tool is chosen.
  const live = h("div", { className: "visually-hidden", role: "status", ariaLive: "polite" });
  const el = h("div", { className: "ed-palette" }, tabRow, rail, notes, live);
  let liveTimer = 0;
  const say = (en: Entry): void => {
    live.textContent = "";
    window.clearTimeout(liveTimer);
    liveTimer = window.setTimeout(() => (live.textContent = `${en.name}: ${en.why}`), 40);
    o.refuse(en.name, en.why);
  };

  const visible = (): Entry[] => TOOL_ORDER.map((k) => entries.get(k)!).filter((e) => !e.btn.closest("[hidden]"));
  /** Shows the chosen group (phones) and moves the Tab stops. `focused`: what had the focus in the palette before, if anything. */
  function paint(focused: Element | null = el.contains(document.activeElement) ? document.activeElement : null): void {
    for (const [k, sec] of sections) sec.hidden = phone && k !== group;
    for (const [k, t] of tabs) {
      t.setAttribute("aria-checked", String(k === group));
      t.tabIndex = k === group ? 0 : -1;
    }
    const vis = visible();
    if (!vis.some((e) => e.key === stop)) stop = vis.find((e) => e.key === lastActive)?.key ?? vis[0]?.key ?? "select";
    for (const e of entries.values()) e.btn.tabIndex = e.key === stop ? 0 : -1;
    // The focus was in the palette: keep it there. On a button that is hidden now (another group, or the group buttons on a
    // wide screen) it would fall to the page, so the toolbar's Tab stop takes it. Focus elsewhere (the map, the inspector) stays.
    if (focused instanceof HTMLElement) {
      const gone = !el.contains(focused) || focused.getClientRects().length === 0;
      const to = gone ? entries.get(stop)!.btn : focused;
      if (document.activeElement !== to) to.focus({ preventScroll: true });
    }
  }
  function pick(g: GroupKey): void {
    if (g === group) return;
    group = g;
    paint();
  }

  function apply(e: Entry, why: string, force = false): void {
    if (why === e.why && !force) return;
    e.why = why;
    e.note.textContent = why;
    if (why) {
      e.btn.setAttribute("aria-disabled", "true");
      e.btn.setAttribute("aria-describedby", e.note.id);
      e.btn.title = dimTitle(e.name, e.keyName, why);
    } else {
      e.btn.removeAttribute("aria-disabled");
      e.btn.removeAttribute("aria-describedby");
      e.btn.title = e.base;
    }
  }
  const whyOf = (k: ToolKey, f: ToolFacts): string => (k === "comment" ? commentWhy : toolWhy(k, f));

  function sync(f: ToolFacts, active: ToolKey): void {
    const factsChanged = !sameFacts(f, lastFacts);
    const activeChanged = active !== lastActive || initial;
    if (factsChanged) lastFacts = { ...f };
    if (!factsChanged && !activeChanged) return;
    lastActive = active;
    for (const e of entries.values()) apply(e, whyOf(e.key, lastFacts));
    if (activeChanged) {
      // Choosing a tool, from the keyboard or from code, brings its group forward on a phone; the toolbar's Tab stop follows it.
      const g = groupOf(active);
      if (g) group = g;
      if (!rail.contains(document.activeElement)) stop = active;
      initial = false;
      paint();
    }
  }
  rail.addEventListener("focusin", (e) => {
    const k = TOOL_ORDER.find((t) => entries.get(t)!.btn === (e.target as Element).closest("button"));
    if (!k || k === stop) return;
    stop = k;
    paint();
  });
  rail.addEventListener("keydown", (e) => {
    if (e.key.startsWith("Arrow")) e.stopPropagation();
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (!/^(Arrow(Left|Right|Up|Down)|Home|End)$/.test(e.key)) return;
    const vis = visible();
    const from = vis.findIndex((x) => x.btn === (e.target as Element).closest("button"));
    if (from < 0) return;
    const to = arrowTarget(
      vis.map((x) => {
        const r = x.btn.getBoundingClientRect();
        return { x: r.left, y: r.top, w: r.width, h: r.height };
      }),
      from,
      e.key,
    );
    // The editor's own arrow keys move the selected part: inside the toolbar they move between tools.
    e.preventDefault();
    e.stopPropagation();
    if (to >= 0 && to !== from) vis[to].btn.focus();
  });
  // A dimmed tool answers instead of acting. Capture phase: before the tool's own click handler, which never runs.
  rail.addEventListener(
    "click",
    (e) => {
      const b = (e.target as Element).closest("button");
      const en = b && [...entries.values()].find((x) => x.btn === b);
      if (!en?.why) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      say(en);
    },
    true,
  );

  return {
    el,
    rail,
    sync,
    setPhone: (on, focused) => {
      if (on === phone) return;
      phone = on;
      rail.setAttribute("aria-orientation", on ? "horizontal" : "vertical");
      const g = groupOf(lastActive);
      if (on && g) group = g;
      paint(focused);
    },
    why: (k) => entries.get(k)!.why,
    run: (k, go) => {
      const en = entries.get(k)!;
      if (en.why) say(en);
      else go();
    },
    commentReady: () => {
      commentWhy = "";
      apply(entries.get("comment")!, "");
    },
    dispose: () => {
      window.clearTimeout(liveTimer);
      for (const mo of stray) mo.disconnect();
    },
  };
}
