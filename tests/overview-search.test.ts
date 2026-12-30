/**
 * Architecture overview page search result cycling (docs/architecture/overview/app.js):
 * pressing Enter and Shift+Enter in the search box cycles forward and backward through all matches instead of resetting
 * to match 1 on every press.
 */
import { afterAll, describe, expect, it } from "vitest";

class FakeEl extends EventTarget {
  id: string;
  innerHTML = "";
  textContent = "";
  value = "";
  title = "";
  hidden = false;
  inert = false;
  clientWidth = 800;
  clientHeight = 600;
  offsetWidth = 300;
  offsetHeight = 300;
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  style: Record<string, string> = {};
  viewBox = { baseVal: { width: 600, height: 400 } };
  href = "";
  className = "";
  tabIndex = 0;
  classes = new Set<string>();
  classList = {
    add: (...cs: string[]) => cs.forEach((c) => this.classes.add(c)),
    remove: (...cs: string[]) => cs.forEach((c) => this.classes.delete(c)),
    toggle: (c: string, on?: boolean) => (on === undefined ? (this.classes.has(c) ? this.classes.delete(c) : this.classes.add(c)) : on ? this.classes.add(c) : this.classes.delete(c)),
    contains: (c: string) => this.classes.has(c),
  };
  rect = { left: 100, top: 100, right: 200, bottom: 140, width: 100, height: 40 };
  nodes: FakeEl[] = [];
  constructor(id: string) {
    super();
    this.id = id;
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
  removeAttribute(k: string) {
    delete this.attrs[k];
  }
  getAttribute(k: string) {
    return this.attrs[k] ?? null;
  }
  replaceChildren() {}
  append() {}
  scrollIntoView() {}
  querySelector(sel: string): FakeEl | null {
    if (sel === "svg") return this.nodes[0] ?? null;
    if (sel.startsWith("[data-act=")) return new FakeEl(sel);
    const idMatch = /^\[id="([^"]+)"\]$/.exec(sel) ?? /^#([\w-]+)$/.exec(sel);
    if (idMatch) return this.nodes.find((n) => n.id === idMatch[1]) ?? null;
    return null;
  }
  querySelectorAll(sel: string): FakeEl[] {
    if (sel === ".match" || sel === ".on" || sel === ".selected") return this.nodes.filter((n) => n.classes.has(sel.slice(1)));
    if (sel === "g.node, g.cluster") return this.nodes;
    const prefix = /^\[id\^="([^"]+)"\]$/.exec(sel);
    if (prefix) return this.nodes.filter((n) => n.id.startsWith(prefix[1]));
    return [];
  }
  getBoundingClientRect() {
    return this.rect;
  }
  getBBox() {
    return { x: 0, y: 0, width: 600, height: 400 };
  }
  focus() {}
  set outerHTML(_v: string) {}
}

const g = globalThis as Record<string, unknown>;
const saved = {
  window: g.window,
  document: g.document,
  location: g.location,
  history: g.history,
  matchMedia: g.matchMedia,
  addEventListener: g.addEventListener,
  fetch: g.fetch,
  requestAnimationFrame: g.requestAnimationFrame,
  innerWidth: g.innerWidth,
  innerHeight: g.innerHeight,
  scrollY: g.scrollY,
  localStorage: g.localStorage,
  getComputedStyle: g.getComputedStyle,
  CSS: g.CSS,
};

const els = new Map<string, FakeEl>();
const getEl = (id: string) => {
  let e = els.get(id);
  if (!e) els.set(id, (e = new FakeEl(id)));
  return e;
};

const svgEl = new FakeEl("svg");
svgEl.attrs.viewBox = "0 0 600 400";
const nodeEls = ["api1", "api2", "api3"].map((id, i) => {
  const n = new FakeEl(`svg-flowchart-${id}-${i}`);
  n.attrs.id = `svg-flowchart-${id}-${i}`;
  n.rect = { left: 100 + i * 120, top: 100, right: 200 + i * 120, bottom: 140, width: 100, height: 40 };
  return n;
});
svgEl.nodes = nodeEls;

const stageEl = getEl("stage");
Object.defineProperty(stageEl, "innerHTML", {
  get: () => "<svg></svg>",
  set: () => {
    stageEl.nodes = [svgEl];
  },
});

const win = Object.assign(new EventTarget(), {
  setTimeout,
  clearTimeout,
  mermaid: {
    initialize() {},
    parse: async () => true,
    render: async () => ({ svg: "<svg></svg>" }),
    mermaidAPI: {
      getDiagramFromText: async () => ({
        type: "flowchart-v2",
        db: {
          getVertices: () =>
            new Map([
              ["api1", { id: "api1", text: "Admin API one", domId: "flowchart-api1-0" }],
              ["api2", { id: "api2", text: "Admin API two", domId: "flowchart-api2-1" }],
              ["api3", { id: "api3", text: "Admin API three", domId: "flowchart-api3-2" }],
            ]),
          getSubGraphs: () => [],
          getEdges: () => [],
        },
      }),
    },
  },
  Panzoom: () => {
    let scale = 1;
    let pan = { x: 0, y: 0 };
    return {
      zoom: (s: number) => (scale = s),
      pan: (x: number, y: number) => (pan = { x, y }),
      getScale: () => scale,
      getPan: () => pan,
    };
  },
});

const README = `| # | File | Answers |\n| - | - | - |\n| 1 | [01-test.md](01-test.md) | Test |\n| 2 | [02-other.md](02-other.md) | Other |\n`;
const DOC = `# 1. Test\n\nIntro text long enough for the overview page to render cleanly.\n\n\`\`\`mermaid\nflowchart LR\n  api1[Admin API one]\n  api2[Admin API two]\n  api3[Admin API three]\n  api1 --> api2 --> api3\n\`\`\`\n`;
const DOC2 = `# 2. Other\n\nSecond diagram intro text long enough for the overview page to render cleanly.\n\n\`\`\`mermaid\nflowchart LR\n  api1[Admin API one]\n  api2[Admin API two]\n  api3[Admin API three]\n  api1 --> api2 --> api3\n\`\`\`\n`;

g.window = win;
g.addEventListener = win.addEventListener.bind(win);
g.location = { hash: "", pathname: "/docs/architecture/overview/", href: "http://localhost/docs/architecture/overview/" };
g.history = { replaceState() {}, pushState() {} };
g.innerWidth = 1200;
g.innerHeight = 800;
g.scrollY = 0;
g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
g.getComputedStyle = () => ({ getPropertyValue: () => "#ffffff" });
g.CSS = { escape: (s: string) => s };
g.matchMedia = () => ({ matches: false, addEventListener() {} });
g.requestAnimationFrame = (cb: () => void) => (cb(), 1);
g.document = Object.assign(new EventTarget(), {
  documentElement: new FakeEl("html"),
  body: new FakeEl("body"),
  getElementById: getEl,
  querySelectorAll: () => [],
  fonts: { load: async () => [] },
});
g.fetch = async (url: string) => {
  const body = url.endsWith("README.md") ? README : url.endsWith("02-other.md") ? DOC2 : DOC;
  return new Response(body, { status: 200 });
};

afterAll(() => Object.assign(g, saved));

describe("overview search cycling (app.js)", () => {
  it("steps forward on Enter and backward on Shift+Enter across all matches", async () => {
    const appUrl = new URL("../docs/architecture/overview/app.js", import.meta.url).href;
    await import(appUrl);
    await (win as unknown as { overview: { ready: Promise<void> } }).overview.ready;
    expect(getEl("viewport").dataset.state, getEl("status").innerHTML).toBe("ready");

    const searchInput = getEl("search");
    const count = getEl("search-count");
    searchInput.value = "api";
    searchInput.dispatchEvent(new Event("input"));
    expect(count.textContent).toBe("3 found");

    const pressEnter = (shiftKey = false) => {
      const e = Object.assign(new Event("keydown", { cancelable: true }), { key: "Enter", shiftKey });
      searchInput.dispatchEvent(e);
    };

    pressEnter(false);
    expect(count.textContent).toBe("1 of 3");
    pressEnter(false);
    expect(count.textContent).toBe("2 of 3");
    pressEnter(false);
    expect(count.textContent).toBe("3 of 3");
    pressEnter(false);
    expect(count.textContent).toBe("1 of 3");

    // Backward wrap with Shift+Enter.
    pressEnter(true);
    expect(count.textContent).toBe("3 of 3");
    pressEnter(true);
    expect(count.textContent).toBe("2 of 3");

    // Typing a new query resets matchAt so Shift+Enter starts at the last match.
    searchInput.dispatchEvent(new Event("input"));
    expect(count.textContent).toBe("3 found");
    pressEnter(true);
    expect(count.textContent).toBe("3 of 3");

    // Changing the input value without an input event still resets matchAt instead of reusing the prior query's index.
    searchInput.value = "admin";
    pressEnter(false);
    expect(count.textContent).toBe("1 of 3");
    pressEnter(false);
    expect(count.textContent).toBe("2 of 3");

    // Switching diagrams resets matchAt so searching on the new diagram starts at match 1.
    await (win as unknown as { overview: { show: (id: string) => Promise<void> } }).overview.show("02-other");
    searchInput.value = "admin";
    pressEnter(false);
    expect(count.textContent).toBe("1 of 3");
    pressEnter(false);
    expect(count.textContent).toBe("2 of 3");

    // An unmatched query resets matchAt so returning to a matching query starts at match 1.
    searchInput.value = "no-such-node";
    pressEnter(false);
    expect(count.textContent).toBe("None found");
    searchInput.value = "admin";
    pressEnter(false);
    expect(count.textContent).toBe("1 of 3");
  });
});
