/**
 * The overview page's reading of the diagram files (no DOM, so tests/overview.test.ts runs it in Node).
 *
 * The NN-*.md files in docs/architecture/ are the only source: the page fetches them, and this module finds their
 * title, "How to read it" paragraph, Mermaid block and the prose and tables around it, renders that Markdown (the
 * small subset the files use), rewrites their links (repository paths open on GitHub, links to another diagram open
 * it in the page) and finds what the text says about one node of a diagram.
 */

/** Where repository paths open. Diagram files link code relative to themselves (../../src/…). */
export const REPO_URL = "https://github.com/Flanz1/world-globe-embed";
const BLOB = `${REPO_URL}/blob/main/`;
const TREE = `${REPO_URL}/tree/main/`;
/** A link to a diagram file, relative (05-content-data-flow.md) or as an absolute GitHub URL to this repository's copy. */
const DIAGRAM_FILE = /^(?:https:\/\/github\.com\/Flanz1\/world-globe-embed\/blob\/main\/docs\/architecture\/)?((\d\d)-[a-z0-9-]+)\.md(#[\w-]*)?$/;

/**
 * Which diagram the boxes of a diagram stand for, by Mermaid node id: the system context's boxes open their detailed
 * diagrams (as the first overview page did). Diagram ids are the file names without ".md".
 */
export const NODE_DIAGRAMS = {
  "01-system-context": {
    reader: ["08-embed-page-load"],
    note: ["02-embed-contract"],
    gsite: ["08-embed-page-load", "09-map-editor", "04-folder-dependencies"],
    gapi: ["06-sign-in", "07-save"],
    grepo: ["05-content-data-flow"],
    gdeploy: ["03-runtimes-and-deploys"],
    tsite: ["02-embed-contract"],
    editor: ["09-map-editor", "07-save"],
  },
};

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** Text made safe to put into HTML (also inside attribute values). */
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

/**
 * Where a link in diagram file `file` goes: `{ diagram: "05-content-data-flow", hash }` for another diagram, else
 * `{ href }` (repository paths become GitHub URLs; in-file anchors open the file on GitHub at that heading).
 */
export function resolveLink(url, file) {
  const d = DIAGRAM_FILE.exec(url);
  if (d) return { diagram: d[1], hash: d[3] ?? "" };
  if (/^(https?:|mailto:)/i.test(url)) return { href: url };
  // Any other scheme (javascript:, data:, …) is never a link.
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("//")) return { href: null };
  if (url.startsWith("#")) return { href: `${BLOB}docs/architecture/${file}${url}` };
  let u;
  try {
    u = new URL(url, `https://repo.invalid/docs/architecture/${file}`);
  } catch {
    return { href: null }; // not a URL at all: shown as text
  }
  if (u.host !== "repo.invalid") return { href: null };
  const path = u.pathname.replace(/^\//, "");
  return { href: (path.endsWith("/") || path === "" ? TREE : BLOB) + path + u.hash };
}

/**
 * Inline Markdown as HTML: `code`, [links](…), **bold**, *italic* and <br/>; everything else is escaped text.
 * `ctx.file` is the diagram file the text comes from (for relative links).
 */
export function inline(md, ctx = {}) {
  const re = /`([^`]+)`|\[((?:[^[\]]|\[[^\]]*\])+)\]\(([^()\s]+(?:\([^()\s]*\))?)\)|\*\*(.+?)\*\*|(?<![*\w])\*([^*\s][^*]*?)\*(?![*\w])|<br\s*\/?>/g;
  let out = "";
  let last = 0;
  for (let m; (m = re.exec(md)); ) {
    out += esc(md.slice(last, m.index));
    last = re.lastIndex;
    if (m[1] !== undefined) out += `<code>${esc(m[1])}</code>`;
    else if (m[2] !== undefined) {
      const to = resolveLink(m[3], ctx.file ?? "");
      const text = inline(m[2], ctx);
      out += to.diagram
        ? `<a href="#/${esc(to.diagram)}" data-diagram="${esc(to.diagram)}">${text}</a>`
        : to.href
          ? `<a href="${esc(to.href)}" target="_blank" rel="noopener">${text}</a>`
          : text;
    } else if (m[4] !== undefined) out += `<strong>${inline(m[4], ctx)}</strong>`;
    else if (m[5] !== undefined) out += `<em>${inline(m[5], ctx)}</em>`;
    else out += "<br>";
  }
  return out + esc(md.slice(last));
}

/** Markdown reduced to its words: no link targets, code ticks, emphasis or tags. */
export const plain = (md) =>
  String(md)
    .replace(/\[((?:[^[\]]|\[[^\]]*\])+)\]\([^)]*\)/g, "$1")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/[`*]/g, "")
    .replace(/\s+/g, " ")
    .trim();

const cells = (row) =>
  row
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim());

/**
 * One diagram file: its title, the "How to read it" text, the Mermaid source and the rest as blocks in reading order.
 * Blocks: `{ kind: "h", level, md }`, `{ kind: "p" | "quote", md }`, `{ kind: "list", items: md[] }`,
 * `{ kind: "table", head: md[], rows: md[][] }`, `{ kind: "diagram" }` where the Mermaid block was, `{ kind: "code", text }`.
 * Each block also carries the heading it sits under (`section`).
 */
export function parseDoc(text, file) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let title = "";
  let mermaid = null;
  let intro = "";
  let section = "";
  let para = null;
  let quote = null;
  let list = null;
  const flush = () => {
    if (para) {
      const md = para.join(" ");
      const read = /^\*\*How to read it\.\*\*\s*/.exec(md);
      if (read && !intro) intro = md.slice(read[0].length);
      else blocks.push({ kind: "p", md, section });
    }
    if (quote) blocks.push({ kind: "quote", md: quote.join(" "), section });
    if (list) blocks.push({ kind: "list", items: list, section });
    para = quote = list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^```(\w*)\s*$/.exec(line);
    if (fence) {
      flush();
      const body = [];
      while (++i < lines.length && !/^```\s*$/.test(lines[i])) body.push(lines[i]);
      if (fence[1] === "mermaid" && mermaid === null) {
        mermaid = body.join("\n");
        blocks.push({ kind: "diagram", section });
      } else blocks.push({ kind: "code", text: body.join("\n"), section });
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      if (h[1].length === 1 && !title) title = h[2].trim();
      else {
        section = plain(h[2]);
        blocks.push({ kind: "h", level: h[1].length, md: h[2].trim(), section });
      }
      continue;
    }
    if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      flush();
      const head = cells(line);
      const rows = [];
      i++;
      while (i + 1 < lines.length && /^\s*\|/.test(lines[i + 1])) rows.push(cells(lines[++i]));
      blocks.push({ kind: "table", head, rows, section });
      continue;
    }
    if (/^\s*$/.test(line)) {
      flush();
      continue;
    }
    const q = /^>\s?(.*)$/.exec(line);
    if (q) {
      if (!quote) flush();
      (quote ??= []).push(q[1]);
      continue;
    }
    const li = /^\s*[-*]\s+(.*)$/.exec(line) ?? /^\s*\d+\.\s+(.*)$/.exec(line);
    if (li) {
      if (para || quote) flush();
      (list ??= []).push(li[1]);
      continue;
    }
    if (list && /^\s+\S/.test(line)) {
      list[list.length - 1] += " " + line.trim();
      continue;
    }
    if (quote || list) flush();
    (para ??= []).push(line.trim());
  }
  flush();
  return { file, id: file.replace(/\.md$/, ""), title, intro, mermaid, blocks };
}

/**
 * The diagram list: the table in docs/architecture/README.md ("| # | Diagram | Answers |"), in its order.
 * Returns `[{ id, file, n, title, answers }]`.
 */
export function parseIndex(readme) {
  const out = [];
  for (const b of parseDoc(readme, "README.md").blocks) {
    if (b.kind !== "table") continue;
    for (const row of b.rows) {
      const link = /\[([^\]]+)\]\(((\d\d)-[a-z0-9-]+)\.md\)/.exec(row[1] ?? "");
      if (link) out.push({ id: link[2], file: `${link[2]}.md`, n: Number(link[3]), title: link[1], answers: row[2] ?? "" });
    }
    if (out.length) break;
  }
  return out;
}

/** A node's label as lines of plain text (Mermaid labels use <br/> and the odd tag). */
export const labelLines = (label) =>
  String(label ?? "")
    .split(/<br\s*\/?>/i)
    .map((l) => plain(l))
    .filter(Boolean);

/** Repository paths and file names a label names: `src/admin/main.ts`, `worker/src/`, `deploy.yml`, `auth.ts`. */
export function labelFiles(label) {
  const found = new Set();
  for (const m of plain(String(label ?? "").replace(/<br\s*\/?>/gi, " ")).matchAll(/(?:[\w.-]+\/)+(?:[\w.-]+\.(?:ts|mjs|js|json|ya?ml|toml|md|css|html))?|[\w.-]+\.(?:ts|mjs|js|json|ya?ml|toml|css|html)\b/g)) {
    const f = m[0].replace(/[.,;:]+$/, "");
    if (f.length > 3 && !/^(https?:|\d)/.test(f) && !/\.(com|org|io)\//.test(f)) found.add(f);
  }
  return [...found];
}

const norm = (s) =>
  plain(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}/._ -]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * What diagram `doc` says about one of its nodes, best first: table rows whose first cell names the node, then
 * blocks that name a file in its label, then blocks that use its name. `node` is `{ id, label }`.
 * Returns `[{ score, block, row? }]` (at most `max`).
 */
export function nodeDetails(doc, node, max = 8) {
  const lines = labelLines(node.label);
  const head = norm(lines[0] ?? node.id);
  const id = norm(node.id);
  const files = labelFiles(node.label).map((f) => f.toLowerCase());
  const nameRe = head.length >= 4 ? new RegExp(`(^|[^\\p{L}\\p{N}])${head.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\p{L}\\p{N}]|$)`, "u") : null;
  const scoreText = (md) => {
    const t = plain(md).toLowerCase();
    let s = 0;
    if (files.some((f) => t.includes(f))) s = Math.max(s, 2);
    if (nameRe?.test(norm(md))) s = Math.max(s, 1);
    return s;
  };
  const hits = [];
  doc.blocks.forEach((block, order) => {
    if (block.kind === "table") {
      block.rows.forEach((row, r) => {
        const first = norm(row[0] ?? "");
        const named = first.length >= 2 && (first === id || first === head || head.startsWith(first + " ") || first.startsWith(head + " ") || (head.length >= 4 && first.startsWith(head)));
        const s = named ? 3 : scoreText(row.join(" "));
        if (s) hits.push({ score: s, block, row, order: order + r / 1000 });
      });
    } else if (block.kind === "p" || block.kind === "list") {
      const items = block.kind === "list" ? block.items : [block.md];
      items.forEach((md, k) => {
        const s = scoreText(md);
        if (s) hits.push({ score: s, block: { kind: "p", md, section: block.section }, order: order + k / 1000 });
      });
    }
  });
  hits.sort((a, b) => b.score - a.score || a.order - b.order);
  return hits.slice(0, max).map(({ score, block, row }) => (row ? { score, block, row } : { score, block }));
}

/** Diagram ids a node stands for: the NODE_DIAGRAMS entry, then any diagram its details link to (not itself). */
export function nodeDiagrams(doc, node, details = nodeDetails(doc, node)) {
  const out = [...(NODE_DIAGRAMS[doc.id]?.[node.id] ?? [])];
  for (const d of details) {
    const md = d.row ? d.row.join(" ") : d.block.md;
    for (const m of md.matchAll(/\]\(([^()\s]+)\)/g)) {
      const to = resolveLink(m[1], doc.file);
      if (to.diagram && to.diagram !== doc.id && !out.includes(to.diagram)) out.push(to.diagram);
    }
  }
  return out;
}

/** Blocks as HTML (the page shows the file's text under its diagram). Headings start at `h3`. */
export function blocksHtml(blocks, ctx) {
  return blocks
    .map((b) => {
      if (b.kind === "h") {
        const level = Math.min(6, b.level + 1);
        return `<h${level} id="${esc(ctx.file.replace(/\.md$/, ""))}--${esc(slug(b.md))}">${inline(b.md, ctx)}</h${level}>`;
      }
      if (b.kind === "p") return `<p>${inline(b.md, ctx)}</p>`;
      if (b.kind === "quote") return `<blockquote>${inline(b.md, ctx)}</blockquote>`;
      if (b.kind === "list") return `<ul>${b.items.map((i) => `<li>${inline(i, ctx)}</li>`).join("")}</ul>`;
      if (b.kind === "code") return `<pre><code>${esc(b.text)}</code></pre>`;
      if (b.kind === "table")
        return `<div class="table-wrap" tabindex="0"><table><thead><tr>${b.head.map((h) => `<th scope="col">${inline(h, ctx)}</th>`).join("")}</tr></thead><tbody>${b.rows
          .map((r) => `<tr>${r.map((c) => `<td>${inline(c, ctx)}</td>`).join("")}</tr>`)
          .join("")}</tbody></table></div>`;
      return "";
    })
    .join("\n");
}

/** A heading as GitHub makes its anchor. */
export const slug = (md) =>
  plain(md)
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .trim()
    .replace(/ /g, "-");
