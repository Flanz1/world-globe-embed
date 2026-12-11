# 2. Embed contract (the seam between the globe and the timeline)

> **Shared diagram.** This file is mirrored in both repositories. The source copy is
> [`world-globe-embed/docs/architecture/02-embed-contract.md`](https://github.com/Flanz1/world-globe-embed/blob/main/docs/architecture/02-embed-contract.md);
> the copy in [`fantasy-timeline`](https://github.com/Flanz1/fantasy-timeline) is kept identical. A change to one is a
> paired PR in both.

**How to read it.** This is everything that crosses between the two products or between them and the wiki that
embeds them: URL parameters, `postMessage` messages, and files that are hand-kept copies in both repositories. It is
written down here once; the code is the authority, and each row names the file. Nothing here is a shared library:
each side has its own copy of what it needs. The globe's admin-to-preview messages are listed at the end because they
use the same `wge-` prefix, but they never leave the globe's own origin.

```mermaid
sequenceDiagram
  autonumber
  participant W as Page around the embed<br/>(the wiki, or any host page)
  participant T as Timeline embed<br/>timeline.garmeley.com
  participant G as Globe embed<br/>editor.garmeley.com/v/{slot}/

  Note over W,T: The wiki frames the timeline (?embed)
  T->>W: wge-theme-request (to "*")
  W-->>T: wge-theme {theme, panel, text, accent}<br/>(the wiki's page colours, and any host page may send one)
  Note over T,G: The reader selects an event with a globe link
  T->>G: iframe src = baseUrl + g.params + event.globe params + year
  G->>T: wge-theme-request (to "*", parent = timeline)
  T-->>G: wge-theme {…} (the timeline's own theme,<br/>targetOrigin = the globe frame's origin)
  Note over T,G: A new theme from the page is forwarded<br/>to the globe frame the same way
  T->>W: ft-select {event} (to "*") — no listener anywhere
  Note over W,G: The wiki frames a globe directly
  G->>W: wge-theme-request (to "*")
  W-->>G: wge-theme {…} (the same, from the wiki)
```

## URL parameters the timeline sets on globe URLs

The timeline builds the address in
[`fantasy-timeline/src/view/links.ts` `globeUrl`](https://github.com/Flanz1/fantasy-timeline/blob/master/src/view/links.ts#L72):
`integrations.globe.baseUrl`, then every key of `integrations.globe.params`, then the event's own `globe` keys, then `year`.

| Param | Set from | Globe reads it in | Notes |
|---|---|---|---|
| `region`, `regions` | event `globe` (`GlobeRef`, [`src/core/types.ts`](https://github.com/Flanz1/fantasy-timeline/blob/master/src/core/types.ts)); arrays are comma-joined | [`src/viewer/boot.ts`](https://github.com/Flanz1/world-globe-embed/blob/main/src/viewer/boot.ts) (`parseRegionIds`) | — |
| `pins`, `routes` | event `globe` | [`src/shared/params.ts`](https://github.com/Flanz1/world-globe-embed/blob/main/src/shared/params.ts) | — |
| `lat`, `lon`, `zoom` | event `globe` | `params.ts` `applyParams` (clamped) | The timeline does not clamp; the globe drops out-of-range values silently. |
| `view` | event `globe` (`globe` / `flat`) | `params.ts` `parseView` | — |
| any other key | `integrations.globe.params` | whatever the globe reads (full list: [diagram 8](https://github.com/Flanz1/world-globe-embed/blob/main/docs/architecture/08-embed-page-load.md#url-parameters)) | Unvalidated pass-through; a typo is ignored. |
| `year` | `ref.year` if set, else the event start's year in `integrations.globe.year.calendar` | `startYear` → `parseDate` in [`src/shared/timeline.ts`](https://github.com/Flanz1/world-globe-embed/blob/main/src/shared/timeline.ts) | Always a signed integer from the timeline, and left out of the link beyond ±1,000,000 (the globe's `YEAR_MIN`/`YEAR_MAX`; it would drop such a year anyway). See "Dates" below. |

## Dates (two models)

- **Timeline:** every date resolves to an absolute day number in a calendar
  ([`src/core/calendar.ts`](https://github.com/Flanz1/fantasy-timeline/blob/master/src/core/calendar.ts), `yearOf(day)`).
  `globeUrl` turns the event start into one year number: `n` after the epoch, `-n` before (or `1 - n` when
  `integrations.globe.year.before` is `astronomical`).
- **Globe:** a date is one number, `year + month/100 + day/10000`
  ([`src/shared/timeline.ts` `dateOf`](https://github.com/Flanz1/world-globe-embed/blob/main/src/shared/timeline.ts)), in the
  slot's own calendar. The URL accepts `412`, `-40`, `412-3`, `412-3-14` and `412.0314`.
- **What crosses:** the year only. Month and day are dropped, and the two calendars are not reconciled. Decided
  (S3): this stays as documented; nothing is planned to change it.
- The globe reads `year` only from its URL. Keeping it in step means replacing the iframe address. A "set year"
  message is **not supported** (decided, S4): neither side builds one.

## Messages that cross origins

| Message | From → to | Target / check | Payload | Code |
|---|---|---|---|---|
| `wge-theme-request` | globe embed → parent | posted to `"*"` | `{type}` | [`src/viewer/boot.ts`](https://github.com/Flanz1/world-globe-embed/blob/main/src/viewer/boot.ts) |
| `wge-theme` | parent → globe embed | accepted only if `e.source === window.parent`, any origin; each field parsed | `{theme?: "dark"\|"light", panel?, text?, accent?}`; URL colours win | `boot.ts`, [`src/shared/embed-theme.ts` `parseThemeMessage`](https://github.com/Flanz1/world-globe-embed/blob/main/src/shared/embed-theme.ts) |
| `wge-theme-request` | timeline embed → parent | posted to `"*"` | `{type}` | [`fantasy-timeline/src/page/theme.ts`](https://github.com/Flanz1/fantasy-timeline/blob/master/src/page/theme.ts#L104) |
| `wge-theme` | parent → timeline embed | accepted only if `e.source === window.parent`, any origin; `type` checked, each field parsed | same as the globe's | [`fantasy-timeline/src/page/theme.ts`](https://github.com/Flanz1/fantasy-timeline/blob/master/src/page/theme.ts#L93), [`src/shared/embed-theme.ts` `parseThemeMessage`](https://github.com/Flanz1/fantasy-timeline/blob/master/src/shared/embed-theme.ts#L102) |
| `wge-theme` | timeline embed → its info-box globe | answers a `wge-theme-request` only from an info-box globe frame (`e.source` and `e.origin` both match it), and sends to every globe frame when a `wge-theme` comes from the page around it or the system colour scheme changes; posted to the frame's own origin (from its `src`, never `"*"`) | same as the globe's | [`fantasy-timeline/src/page/theme.ts`](https://github.com/Flanz1/fantasy-timeline/blob/master/src/page/theme.ts#L76) (`tellGlobes`, the request listener), [`src/shared/theme-forward.ts`](https://github.com/Flanz1/fantasy-timeline/blob/master/src/shared/theme-forward.ts) (`themeMessage`, `frameOrigin`) |
| `ft-select` | timeline embed → parent | posted to `"*"` | `{type, event: id \| null}` | [`fantasy-timeline/src/main.ts`](https://github.com/Flanz1/fantasy-timeline/blob/master/src/main.ts#L231) — no listener in either repo or the wiki script; this is intended: it is a documented outbound hook |
| host theme script (the wiki, or any host page) | page → embeds | **The wiki sends it** (its `wiki-theme` plugin, `.quartz-plugins/wiki-theme/src/client.ts` in `LoopSimon/Garmeley`, which we only read): `theme` is the mode showing, `panel` the page's `surface-container-low`, `text` `on-surface`, `accent` `primary`. It answers a `wge-theme-request` from any iframe on its page, remembers which windows asked and the origin each asked from, and sends to those only, addressed to that origin (never `"*"`), on `themechange`, when the reader picks an accent and after every in-page navigation. Any other host page may do the same | `wge-theme` | [`docs/wiki-theme.md`](https://github.com/Flanz1/world-globe-embed/blob/main/docs/wiki-theme.md) |

**Globe-internal (same origin, never crosses the seam):** `wge-preview`, `wge-region`, `wge-pins` (admin page →
preview iframe) and `wge-pins-wanted` (preview → admin page); both sides check `e.origin === location.origin` and
`e.source`. Their types, and those of `wge-theme` and `wge-theme-request`, are in
[`src/viewer/contract.ts`](https://github.com/Flanz1/world-globe-embed/blob/main/src/viewer/contract.ts). See the globe's
[diagram 9](https://github.com/Flanz1/world-globe-embed/blob/main/docs/architecture/09-map-editor.md).

## Hand-kept copies

These files, and four functions of the two Workers, exist in both repositories and are kept in step by hand. Each copy
has a header comment naming its counterpart, its intended differences and the other repository's commit it was "last
compared at" (a copy whose header names none is a warning in the drift check below). The globe's Worker is where these
functions came from; the timeline's are the copies. `scripts/playwright-version.mjs` went the other way: it came from
the timeline (fantasy-timeline#59).

**Drift check.** [`scripts/check-copies.mjs`](../../scripts/check-copies.mjs) compares each copy listed in
[`scripts/hand-kept-copies.json`](../../scripts/hand-kept-copies.json) with its twin on the other repository's default
branch, fetched from its public files. Comments and blank lines are left out, so only code counts (in a workflow the
comments are `#` lines, and a copy may be one step, by its name). Identical is fine; a
difference that the twin already had at the "last compared at" commit is a notice (the known differences); a twin that
changed since then, or a copy without that commit in its header, is a warning annotation. It never fails: paired PRs
land one after the other. The `copies.yml` workflow runs it on pull requests that touch a copy and weekly. The script is
itself a hand-kept copy, identical in both repositories; the list is each repository's own.

| Globe | Timeline | Known difference |
|---|---|---|
| [`worker/src/crypto.ts`](https://github.com/Flanz1/world-globe-embed/blob/main/worker/src/crypto.ts) | [`worker/src/crypto.ts`](https://github.com/Flanz1/fantasy-timeline/blob/master/worker/src/crypto.ts) | header wording only |
| [`scripts/check-copies.mjs`](https://github.com/Flanz1/world-globe-embed/blob/main/scripts/check-copies.mjs) | [`scripts/check-copies.mjs`](https://github.com/Flanz1/fantasy-timeline/blob/master/scripts/check-copies.mjs) | none (the list, `scripts/hand-kept-copies.json`, is each repository's own) |
| [`scripts/playwright-version.mjs`](https://github.com/Flanz1/world-globe-embed/blob/main/scripts/playwright-version.mjs) | [`scripts/playwright-version.mjs`](https://github.com/Flanz1/fantasy-timeline/blob/master/scripts/playwright-version.mjs) | `PACKAGES` and the plain-release message: the globe installs `playwright` alone, the timeline `@playwright/test` too. The e2e container's image tag comes from it in both |
| [`worker/src/ratelimit.ts`](https://github.com/Flanz1/world-globe-embed/blob/main/worker/src/ratelimit.ts) | [`worker/src/ratelimit.ts`](https://github.com/Flanz1/fantasy-timeline/blob/master/worker/src/ratelimit.ts) | header wording only; `GENERAL` is 900/min in both (the timeline's 300 was drift, raised to 900 in its paired PR) |
| [`scripts/lib/wiki-theme.mjs`](https://github.com/Flanz1/world-globe-embed/blob/main/scripts/lib/wiki-theme.mjs), [`.d.mts`](https://github.com/Flanz1/world-globe-embed/blob/main/scripts/lib/wiki-theme.d.mts) | [`scripts/lib/wiki-theme.mjs`](https://github.com/Flanz1/fantasy-timeline/blob/master/scripts/lib/wiki-theme.mjs), [`.d.mts`](https://github.com/Flanz1/fantasy-timeline/blob/master/scripts/lib/wiki-theme.d.mts) | none in the code (the timeline writes a stylesheet, so `renderModule` and `parseModule` are used only by its tests) |
| [`scripts/sync-wiki-theme.mjs`](https://github.com/Flanz1/world-globe-embed/blob/main/scripts/sync-wiki-theme.mjs) | [`scripts/sync-wiki-theme.mjs`](https://github.com/Flanz1/fantasy-timeline/blob/master/scripts/sync-wiki-theme.mjs) | the output: the globe writes `src/shared/wiki-theme.gen.ts`, the timeline `src/css/wiki-theme.gen.css` (its `scripts/lib/wiki-theme-css.mjs`) |
| [`.github/workflows/wiki-theme.yml`](https://github.com/Flanz1/world-globe-embed/blob/main/.github/workflows/wiki-theme.yml) | [`.github/workflows/wiki-theme.yml`](https://github.com/Flanz1/fantasy-timeline/blob/master/.github/workflows/wiki-theme.yml) | the output, `master` for `main`, and the checks it starts on the bot branch |
| the failure issue step in [`.github/workflows/deploy.yml`](https://github.com/Flanz1/world-globe-embed/blob/main/.github/workflows/deploy.yml) (the same in `process-maps.yml` and `wiki-theme.yml`) | the step of the same name in [`.github/workflows/deploy.yml`](https://github.com/Flanz1/fantasy-timeline/blob/master/.github/workflows/deploy.yml) (and `api.yml`) | none |
| [`src/shared/hct.ts`](https://github.com/Flanz1/world-globe-embed/blob/main/src/shared/hct.ts) | [`src/shared/hct.ts`](https://github.com/Flanz1/fantasy-timeline/blob/master/src/shared/hct.ts) | The colour scheme generator and default palette for the standalone apps. |
| [`src/shared/embed-theme.ts`](https://github.com/Flanz1/world-globe-embed/blob/main/src/shared/embed-theme.ts) | [`src/shared/embed-theme.ts`](https://github.com/Flanz1/fantasy-timeline/blob/master/src/shared/embed-theme.ts) | the globe copy adds the `DARK`/`LIGHT` defaults and `THEME_CSS` (the base-token CSS its page template inlines) |
| `returnAllowed` in [`worker/src/http.ts`](https://github.com/Flanz1/world-globe-embed/blob/main/worker/src/http.ts) | `returnAllowed` in [`worker/src/http.ts`](https://github.com/Flanz1/fantasy-timeline/blob/master/worker/src/http.ts) | the doc comment's wording; the URL list it reads (`ADMIN_URLS` / `SITE_URLS`) |
| `corsHeaders` in [`worker/src/http.ts`](https://github.com/Flanz1/world-globe-embed/blob/main/worker/src/http.ts) | `corsHeaders` in [`worker/src/http.ts`](https://github.com/Flanz1/fantasy-timeline/blob/master/worker/src/http.ts) | the URL list it reads (`ADMIN_URLS` / `SITE_URLS`) |
| `authCallback` in [`worker/src/auth.ts`](https://github.com/Flanz1/world-globe-embed/blob/main/worker/src/auth.ts) | `authCallback` in [`worker/src/auth.ts`](https://github.com/Flanz1/fantasy-timeline/blob/master/worker/src/auth.ts) | the User-Agent, the copy text. `text()`, `backTo`, `signedState`, `authRateLimited` and `logError` match (`logError` logs the error's name only in both since fantasy-timeline#50) |
| `refreshSession` in [`worker/src/auth.ts`](https://github.com/Flanz1/world-globe-embed/blob/main/worker/src/auth.ts) | `refreshSession` in [`worker/src/auth.ts`](https://github.com/Flanz1/fantasy-timeline/blob/master/worker/src/auth.ts) | doc comment wording |

The four theme tokens are shared by name: `--wge-bg`, `--wge-on`, `--wge-accent`, `--wge-on-accent`.

## Wiki theme

The wiki is a Quartz site (the public repository `LoopSimon/Garmeley`, which we only read). Its theme reaches the
embeds in two ways, strongest first (after colours pinned in the embed's own URL):

1. **Live, by message.** The wiki sends `wge-theme` to every globe and timeline iframe on its pages (table above), with
   the mode showing and its card colour, text colour and accent, so the embeds follow Quartz's own light/dark toggle
   and the accent a reader picks.
2. **Bundled defaults.** The embeds' default colours are generated from the wiki's `quartz/styles/custom.scss`, by role
   (`--background-primary`, `--text-normal`, `--interactive-accent`), and a daily workflow opens a pull request when
   they change, so a host that sends nothing still follows a redesign of the wiki
   ([`docs/wiki-theme.md`](https://github.com/Flanz1/world-globe-embed/blob/main/docs/wiki-theme.md)). The timeline
   runs the same generator, ported in [fantasy-timeline#67](https://github.com/Flanz1/fantasy-timeline/pull/67)
   (hand-kept copies, above), into its own stylesheet and pull request. They follow the reader's system light/dark
   setting.

The bundled panel keeps 7:1 text contrast with `surface-container-lowest` in light mode and `surface` in dark mode.
The live wiki sends `surface-container-low`.
Other hosts get only the defaults, and a host that lets readers override its own mode without sending a message shows
the embeds in the system mode.

Before Quartz, the wiki was an Obsidian Publish site whose `publish.js` sent `wge-theme` to both embeds (Marko decided
it should theme the timeline too, review finding S6); Quartz ignores `publish.js`, and the wiki's own plugin now does
the job. The messages are the contract for any host page. A globe inside a timeline's info box still asks the timeline,
which answers with its own theme.
