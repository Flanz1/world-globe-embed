# Architecture diagrams

Find the diagram for the part you care about, then follow its links into the files. Each diagram is a Mermaid block
in its own Markdown file (GitHub draws it), with a short "how to read it" and a table of the files it names. They
draw the code as it is; a PR that moves a boundary updates its diagram in the same change.

| # | Diagram | Answers |
|---|---|---|
| 1 | [System context](01-system-context.md) | What runs where, who writes to the repositories, how the wiki and fantasy-timeline fit in. *Shared with fantasy-timeline.* |
| 2 | [Embed contract](02-embed-contract.md) | Everything that crosses between the globe, the timeline and the wiki: URL params, `year`, messages, copied files. *Shared with fantasy-timeline.* |
| 3 | [Runtimes and deploys](03-runtimes-and-deploys.md) | The four runtimes, which `src/shared` files each uses, and the GitHub Actions workflows. |
| 4 | [Folder dependencies](04-folder-dependencies.md) | Which folder may import which, and the allowed exceptions. |
| 5 | [Content data flow](05-content-data-flow.md) | From `content/` to the reader, and from an admin save back to `content/`. |
| 6 | [Sign-in](06-sign-in.md) | GitHub OAuth through the Admin API to a session token. |
| 7 | [Save](07-save.md) | Building a commit in the browser, the Worker's checks, and conflicts. |
| 8 | [Embed page load](08-embed-page-load.md) | Boot script, viewer, textures, region, pins; and the embed's URL parameters. |
| 9 | [Map editor internals](09-map-editor.md) | `openEditor`'s state, tools, canvas, preview frame and live editing. |

**Overview page.** [`overview/index.html`](overview/index.html) shows every diagram, zoomable (drag, wheel or pinch,
keys, full screen), in the Material You colours of the globe pages, light or dark. Pointing at a box lights up its
arrows and neighbours; clicking it opens its details: what this diagram's text says about it, its files on GitHub,
and the diagrams it opens (diagram 1's boxes open their detailed diagrams). It has no copy of any diagram: it reads
this table for the list and each file's `mermaid` block, prose and tables, so a diagram is changed only in its `.md`
file. Serve the `docs/architecture/` folder over HTTP (for example `npx vite docs/architecture` or
`python -m http.server -d docs/architecture`) and open `/overview/`. A private copy is also served
([review.md, "Private copy of the overview page"](review.md#private-copy-of-the-overview-page)).

**Diagram check.** [`scripts/check-diagrams.mjs`](../../scripts/check-diagrams.mjs) draws every diagram through that
page in a headless browser and fails on a Mermaid syntax error, a page error or a box it can't make interactive;
[`diagrams.yml`](../../.github/workflows/diagrams.yml) runs it on pull requests that touch this folder.

**Review.** [review.md](review.md) is the architecture review these diagrams came from: ranked findings, the split
plans, and open questions.

**Shared diagrams 1 and 2.** This repository holds the source copy; fantasy-timeline keeps an identical copy in its
own `docs/architecture/`. A change to either is a paired PR in both repositories.

Related: [architecture.md](../architecture.md) (prose overview), [modules.md](../modules.md) (one line per file),
[worker-api.md](../worker-api.md), [admin-access.md](../admin-access.md), [content-model.md](../content-model.md).
