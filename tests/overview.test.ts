/**
 * The architecture overview page's reading of the diagram files (docs/architecture/overview/md.js): every diagram
 * the README lists has a title, a "How to read it" text and one Mermaid block; links resolve; the text it finds for a
 * node is the right row; nothing from a file reaches the page unescaped. That the diagrams also render (no Mermaid
 * parse errors) is scripts/check-diagrams.mjs, in a browser.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { blocksHtml, esc, inline, labelFiles, NODE_DIAGRAMS, nodeDetails, nodeDiagrams, parseDoc, parseIndex, resolveLink } from "../docs/architecture/overview/md.js";

const DIR = new URL("../docs/architecture/", import.meta.url);
const read = (f: string) => readFileSync(new URL(f, DIR), "utf8");
const index = parseIndex(read("README.md"));
const docs = new Map(index.map((d) => [d.id, parseDoc(read(d.file), d.file)]));
/** Mermaid node ids in a flowchart: `id[`, `id(`, `id{` at the start of a statement. */
const flowIds = (code: string) => new Set([...code.matchAll(/^\s*([A-Za-z][\w-]*)\s*[[({]/gm)].map((m) => m[1]));

describe("the diagram list (README.md)", () => {
  it("lists every NN-*.md file once, in order", () => {
    const files = readdirSync(DIR).filter((f) => /^\d\d-.*\.md$/.test(f)).sort();
    expect(index.map((d) => d.file)).toEqual(files);
    expect(index.map((d) => d.n)).toEqual(files.map((_, i) => i + 1));
    for (const d of index) expect(d.title.length, d.file).toBeGreaterThan(2);
  });
});

describe("each diagram file", () => {
  it.each(index.map((d) => [d.file, d.id]))("%s has a title, a How-to-read text and one Mermaid block", (file, id) => {
    const doc = docs.get(id)!;
    expect(doc.title).toMatch(/^\d+\. /);
    expect(doc.intro.length).toBeGreaterThan(40);
    expect(doc.mermaid).toMatch(/^(flowchart|graph|sequenceDiagram)\b/);
    expect(read(file).match(/```mermaid/g)).toHaveLength(1);
    expect(doc.blocks.filter((b) => b.kind === "diagram")).toHaveLength(1);
  });

  it("every link in the text resolves to a diagram the README lists, or to a URL", () => {
    for (const doc of docs.values()) {
      const html = blocksHtml(doc.blocks, { file: doc.file }) + inline(doc.intro, { file: doc.file });
      for (const m of html.matchAll(/data-diagram="([^"]+)"/g)) expect(docs.has(m[1]), `${doc.file} → ${m[1]}`).toBe(true);
      for (const m of html.matchAll(/href="([^"#][^"]*)"/g)) expect(m[1], doc.file).toMatch(/^(https:\/\/|mailto:)/);
    }
  });
});

describe("links", () => {
  it("opens other diagrams in the page and repository paths on GitHub", () => {
    expect(resolveLink("05-content-data-flow.md", "01-system-context.md")).toEqual({ diagram: "05-content-data-flow", hash: "" });
    expect(resolveLink("02-embed-contract.md#hand-kept-copies", "06-sign-in.md")).toEqual({ diagram: "02-embed-contract", hash: "#hand-kept-copies" });
    expect(resolveLink("https://github.com/Flanz1/world-globe-embed/blob/main/docs/architecture/03-runtimes-and-deploys.md", "01-system-context.md")).toEqual({
      diagram: "03-runtimes-and-deploys",
      hash: "",
    });
    expect(resolveLink("../../worker/src/auth.ts", "06-sign-in.md")).toEqual({ href: "https://github.com/Flanz1/world-globe-embed/blob/main/worker/src/auth.ts" });
    expect(resolveLink("../../src/admin/main.ts#L42", "06-sign-in.md")).toEqual({ href: "https://github.com/Flanz1/world-globe-embed/blob/main/src/admin/main.ts#L42" });
    expect(resolveLink("../../src/shared/", "04-folder-dependencies.md")).toEqual({ href: "https://github.com/Flanz1/world-globe-embed/tree/main/src/shared/" });
    expect(resolveLink("#code", "06-sign-in.md")).toEqual({ href: "https://github.com/Flanz1/world-globe-embed/blob/main/docs/architecture/06-sign-in.md#code" });
    expect(resolveLink("https://github.com/Flanz1/fantasy-timeline/blob/master/src/view/links.ts#L72", "01-system-context.md")).toEqual({
      href: "https://github.com/Flanz1/fantasy-timeline/blob/master/src/view/links.ts#L72",
    });
  });
});

describe("inline Markdown", () => {
  it("escapes text and keeps only safe links", () => {
    expect(inline("a <script>x</script> & `<b>`", {})).toBe("a &lt;script&gt;x&lt;/script&gt; &amp; <code>&lt;b&gt;</code>");
    expect(inline("[x](javascript:alert(1)) [y](data:text/html,1) [z](//evil.example/a)", {})).toBe("x y z");
    expect(resolveLink(String.raw`/\[::1`, "01-system-context.md")).toEqual({ href: null }); // not parseable as a URL
    expect(inline('[y]("onclick=1)', {})).not.toMatch(/"onclick/);
    expect(inline("**bold** and *it* line<br/>two", {})).toBe("<strong>bold</strong> and <em>it</em> line<br>two");
    expect(inline("[`src/view/links.ts` `globeUrl`](https://example.com/a)", {})).toBe(
      '<a href="https://example.com/a" target="_blank" rel="noopener"><code>src/view/links.ts</code> <code>globeUrl</code></a>',
    );
    expect(esc(`"'<>&`)).toBe("&quot;&#39;&lt;&gt;&amp;");
  });
});

describe("what the text says about a node", () => {
  it("finds a system-context box's row", () => {
    const doc = docs.get("01-system-context")!;
    const [first] = nodeDetails(doc, { id: "gapi", label: "Admin API - Cloudflare Worker<br/>world-globe-admin" });
    expect(first.row?.[0]).toBe("Admin API");
    expect(nodeDetails(doc, { id: "grepo", label: "Repo Flanz1/world-globe-embed<br/>branch main" })[0]?.row?.[0]).toBe("Globe repo");
  });

  it("finds the code rows for a sequence actor from the files its label names", () => {
    const doc = docs.get("06-sign-in")!;
    const label = "Admin API<br/>worker/src/handler.ts → auth.ts, session.ts";
    expect(labelFiles(label)).toEqual(expect.arrayContaining(["worker/src/handler.ts", "auth.ts", "session.ts"]));
    const rows = nodeDetails(doc, { id: "A", label }).map((d) => d.row?.[0]);
    expect(rows.some((r) => !!r && ["`authLogin`", "`authCallback`", "`refreshSession`"].every((f) => r.includes(f))), JSON.stringify(rows)).toBe(true);
  });

  it("links the system-context boxes to their detailed diagrams, which all exist", () => {
    for (const [id, nodes] of Object.entries(NODE_DIAGRAMS)) {
      const doc = docs.get(id)!;
      const ids = flowIds(doc.mermaid!);
      for (const [node, targets] of Object.entries(nodes)) {
        expect(ids.has(node), `${id}: node ${node}`).toBe(true);
        for (const t of targets) expect(docs.has(t), `${id}.${node} → ${t}`).toBe(true);
      }
    }
    const doc = docs.get("01-system-context")!;
    expect(nodeDiagrams(doc, { id: "gapi", label: "Admin API" })).toEqual(expect.arrayContaining(["06-sign-in", "07-save"]));
  });
});
