# 1. System context

> **Shared diagram.** This file is mirrored in both repositories. The source copy is
> [`world-globe-embed/docs/architecture/01-system-context.md`](https://github.com/Flanz1/world-globe-embed/blob/main/docs/architecture/01-system-context.md);
> the copy in [`fantasy-timeline`](https://github.com/Flanz1/fantasy-timeline) is kept identical. A change to one is a
> paired PR in both. Links are absolute so the two copies stay byte-identical.

**How to read it.** Boxes are things that run or hold data; arrows are who talks to whom, labelled with what goes
over them. Readers (left) only fetch static files and never sign in. People who edit sign in with GitHub on an admin
or timeline page; the matching Cloudflare Worker is the **only** thing that writes to its repository, and a push to
the default branch rebuilds and republishes that repository's GitHub Pages site. The one link between the two
products is the timeline's info box, which embeds a globe page by URL (see [diagram 2](02-embed-contract.md)).

```mermaid
flowchart LR
  reader(["Reader<br/>(no sign-in)"])
  editor(["Contributor<br/>(GitHub sign-in)"])

  subgraph wiki["wiki.garmeley.com - Quartz"]
    note["Wiki note"]
    wrepo[("Repo LoopSimon/Garmeley<br/>quartz/styles/custom.scss<br/>(read only for us)")]
  end

  subgraph globe["world-globe-embed"]
    gsite["Globe site - GitHub Pages<br/>editor.garmeley.com<br/>/v/{slot}/ embeds, /admin/, atlas"]
    gapi["Admin API - Cloudflare Worker<br/>world-globe-admin<br/>admin-api.garmeley.com"]
    grepo[("Repo Flanz1/world-globe-embed<br/>branch main")]
    gdeploy["deploy.yml<br/>(e2e, build, Pages)"]
  end

  subgraph tl["fantasy-timeline"]
    tsite["Timeline site - GitHub Pages<br/>timeline.garmeley.com"]
    tapi["Timeline API - Cloudflare Worker<br/>fantasy-timeline-api<br/>timeline-api.garmeley.com"]
    trepo[("Repo Flanz1/fantasy-timeline<br/>branch master")]
    tdeploy["deploy.yml<br/>(build, Pages)"]
  end

  reader --> note
  note -- "iframe /v/{slot}/?…" --> gsite
  note -- "iframe ?embed" --> tsite
  wrepo -. "theme colours: daily wiki-theme.yml<br/>sync pull request" .-> grepo
  wrepo -. "theme colours: daily wiki-theme.yml<br/>sync pull request" .-> trepo
  tsite -- "info box iframe:<br/>baseUrl + globe params + year" --> gsite
  tsite -. "ft-select (postMessage to parent)" .-> note

  editor --> gsite
  editor --> tsite
  gsite -- "HTTPS: /auth, /session, /gh/… proxy" --> gapi
  tsite -- "HTTPS: sign-in, save" --> tapi
  gapi -- "commit + fast-forward main<br/>(as the GitHub App)" --> grepo
  tapi -- "commit to master<br/>(as the GitHub App)" --> trepo
  grepo -- "push to main" --> gdeploy --> gsite
  trepo -- "push to master" --> tdeploy --> tsite
```

## What each box is, and where that is written down

| Box | Fact | Proof |
|---|---|---|
| Globe site | Static files on GitHub Pages at `editor.garmeley.com`: embeds `/v/{slot}/`, the admin page `/admin/`, the landing page and atlas | [`.github/workflows/deploy.yml`](https://github.com/Flanz1/world-globe-embed/blob/main/.github/workflows/deploy.yml), [`README.md`](https://github.com/Flanz1/world-globe-embed/blob/main/README.md) |
| Admin API | Cloudflare Worker `world-globe-admin` on `admin-api.garmeley.com`; also a KV namespace (`WAITING`), two rate limiters and one Durable Object (`EditingRoom`: presence + comments). Deployed by `admin-api.yml` | [`worker/wrangler.toml`](https://github.com/Flanz1/world-globe-embed/blob/main/worker/wrangler.toml), [`.github/workflows/admin-api.yml`](https://github.com/Flanz1/world-globe-embed/blob/main/.github/workflows/admin-api.yml) |
| Globe repo | `Flanz1/world-globe-embed`, branch `main`. Only the Worker (as the GitHub App) and the map-processing workflow write to it; `main` is protected | [`docs/admin-access.md`](https://github.com/Flanz1/world-globe-embed/blob/main/docs/admin-access.md) |
| Timeline site | Static files on GitHub Pages, target `timeline.garmeley.com` | [`fantasy-timeline/.github/workflows/deploy.yml`](https://github.com/Flanz1/fantasy-timeline/blob/master/.github/workflows/deploy.yml), [`fantasy-timeline/README.md`](https://github.com/Flanz1/fantasy-timeline/blob/master/README.md) |
| Timeline API | Cloudflare Worker `fantasy-timeline-api` on `timeline-api.garmeley.com`. Deployed by `api.yml` | [`fantasy-timeline/worker/wrangler.toml`](https://github.com/Flanz1/fantasy-timeline/blob/master/worker/wrangler.toml), [`fantasy-timeline/.github/workflows/api.yml`](https://github.com/Flanz1/fantasy-timeline/blob/master/.github/workflows/api.yml) |
| Timeline repo | `Flanz1/fantasy-timeline`, branch `master` | `REPO` / `BRANCH` in the timeline's `wrangler.toml` |
| Wiki | A Quartz site at `wiki.garmeley.com`, built from the public repository `LoopSimon/Garmeley` (not ours: we only read it); embeds both sites by `<iframe>`. Its theme, `quartz/styles/custom.scss`, is where both embeds' default colours come from | [`docs/wiki-theme.md`](https://github.com/Flanz1/world-globe-embed/blob/main/docs/wiki-theme.md), [`fantasy-timeline/README.md`](https://github.com/Flanz1/fantasy-timeline/blob/master/README.md) ("Wiki", "Embedding the timeline") |

## Arrows worth knowing

- **Timeline → globe** is a plain URL. The timeline's info box builds it in
  [`src/view/links.ts` `globeUrl`](https://github.com/Flanz1/fantasy-timeline/blob/master/src/view/links.ts#L72) and
  frames it sandboxed in [`src/view/infobox.ts`](https://github.com/Flanz1/fantasy-timeline/blob/master/src/view/infobox.ts#L161).
  The globe never calls the timeline. Details: [diagram 2](02-embed-contract.md).
- **Theme.** The wiki sends the embeds its theme as a `wge-theme` message (mode, card colour, text, accent) whenever
  one asks and when the reader changes mode or accent (diagram 2). A host that sends nothing gets the embeds' bundled
  defaults, which are generated from the wiki's `custom.scss`:
  [`wiki-theme.yml`](https://github.com/Flanz1/world-globe-embed/blob/main/.github/workflows/wiki-theme.yml)
  reads it daily and opens a pull request when the colours change
  ([`docs/wiki-theme.md`](https://github.com/Flanz1/world-globe-embed/blob/main/docs/wiki-theme.md)). The timeline's
  come from it the same way: its [`wiki-theme.yml`](https://github.com/Flanz1/fantasy-timeline/blob/master/.github/workflows/wiki-theme.yml)
  and generator are hand-kept copies, ported in [fantasy-timeline#67](https://github.com/Flanz1/fantasy-timeline/pull/67). The defaults
  follow the reader's system light/dark setting, so a host that lets readers override its own mode needs to send the
  message too. Colours pinned in an embed's URL win over both.
- **`ft-select`** is posted by the embedded timeline to whatever page holds it; nothing in either repository listens.
- **Writers.** Each Worker commits as its GitHub App; people's GitHub tokens never reach the browser. The push then
  runs the repository's `deploy.yml`. The globe also has `process-maps.yml` (commits processed map images) and
  `health.yml` (opens a "Content health" issue); see the globe's
  [diagram 3](https://github.com/Flanz1/world-globe-embed/blob/main/docs/architecture/03-runtimes-and-deploys.md).
