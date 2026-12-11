# Design core

The rules the globe editor and embed (editor.garmeley.com), the timeline (timeline.garmeley.com) and the wiki
(wiki.garmeley.com) share, so the three read as one. This file is the source. The app guides link here and keep only
what is specific to their app: this repository's [design guide](design-guide.md), the timeline's
[design guide](https://github.com/Flanz1/fantasy-timeline/blob/master/docs/design-guide.md) and the wiki's own
`.docs/design-guide.md` in [LoopSimon/Garmeley](https://github.com/LoopSimon/Garmeley) (we only read that one; it
adopts this file when its owner chooses). Where an app guide names an exception to a rule here, the exception holds
for that app only.

## Principles
- **Calm and familiar.** The same feature has the same name, control and place everywhere it exists (Undo, Redo,
  More…, the save chip, the sun/moon button, the corner buttons).
- **Embeds stay simple.** No settings inside an embed. Its colours come from the URL, the page around it or the
  bundled defaults, never from a control (see "Embeds and theme").
- **Always live.** Maps and timelines are embedded, never pasted in as images.
- **Works at 375 px.** No page scrolls sideways at phone width; a wide table or button row scrolls inside itself.

## Colour
- **Palette.** Rosé Pine, light = Dawn, dark = main, mapped onto Material You (M3) roles built in our own CSS (never
  @material/web). The editor's `DEFAULT_SCHEME` (`src/shared/hct.ts`, seed `#d06c67`) is the source; the timeline's
  `tokens.css` and the wiki's `custom.scss` copy it by hand. The seed is not a role value: the light `primary` is
  `#9d4441`, the dark `#e6aaa8`.
- **Roles.** `--md-sys-color-primary`, `on-primary`, `primary-container`, `on-primary-container`,
  `secondary(-container)`, `on-secondary(-container)`, `surface`, `surface-container-lowest|low|(none)|high|highest`,
  `on-surface`, `on-surface-variant`, `outline`, `outline-variant`, `inverse-surface`, `inverse-on-surface`,
  `error(-container)`, `on-error(-container)`, plus the project roles `--app-warn(-container)`,
  `--app-on-warn(-container)` and `--app-ok`. Never hard-code a UI colour and never add a `var()` fallback. Older names
  (`--bg --fg --accent …`, the wiki's `--bg1 --tx1 --ax1 …`) are aliases only: not in new rules.
- **Where things sit.** Page `surface`; header, toolbar and menus `surface-container`; cards and the timeline's info
  box `surface-container-low` with an `outline-variant` hairline; items inside cards `surface-container-high`; dialogs
  and floating panels `surface-container-high`. Selected or pressed = `secondary-container` plus a tick, bold or
  outline, never the primary fill and never colour alone.
- **Data colours are never themed:** maps, pins, event/era/track/category colours, images and syntax highlighting.
  Text on a data colour is near-black or white, whichever reads better. Map and globe frames use `--app-map-bg`
  (`#14120f`) in both themes.
- **Modes.** Light and dark follow the system; an attribute on `<html>` overrides it (`data-theme` on the editor and
  timeline, Quartz's `saved-theme` on the wiki). The System option clears the mode override.
- **Accent.** The shared accent picker offers nine presets, Rosé Pine (the default), Gold, Sea, Moss, Ember,
  Rose, Violet, Slate and Sand, plus *Custom…*, which opens the system colour picker. The editor stores
  preferences per account (Worker `/prefs`). The timeline and wiki store preferences in the current browser.
- Native controls follow the accent (`accent-color`).

## Type, space and shape
- System UI font. Text 15 px; buttons and labels 13–14 px weight 500; hints 12 px; card titles 16 px, dialog titles
  20 px, weight 600. The wiki's article text is the exception, 17 px / 1.6 / at most 72 characters a line, for sustained
  reading.
- Gaps: 4 px inside a control group, 6–8 px between buttons, 10–12 px between rows, 16 px between cards.
- Radius: 16 px cards, 12 px nested boxes, 8 px text fields, thumbnails and menus, 28 px dialogs, buttons are pills.
  The editor page, the timeline page and its info box have no radius.

## Buttons and labels
- **Filled** (primary): one per view, the main action. **Tonal**: Edit-type actions on an item. **Outlined**: the
  default. **Text**: low emphasis (More…, Cancel). **Danger**: `ghost danger` in rows, filled only in the confirm
  dialog.
- Sizes 40 px; 32 px in dense bars and rows; 28 px `.tiny`. State layers: hover 8%, focus and pressed 10% of the
  content colour, plus the focus ring.
- Pressed toggles use `aria-pressed`, `secondary-container` and a tick. Icon-only buttons have `aria-label` and
  `title`; a key is named in the tooltip and in `aria-keyshortcuts`.
- Rows with many actions keep the 2–3 common ones visible and put the rest in **More…**, with the destructive item last
  and separated.
- Labels: verb first, sentence case. A trailing `…` opens a dialog or menu; `+ X` adds a thing.
- **Button rows in the apps** (admin, editor, timeline) sit on one line and scroll inside themselves when short of
  room; button text never wraps. This does not apply to the public pages generated at build time, the gallery on the
  home page and the atlas, whose card actions wrap onto more lines ([design-guide.md](design-guide.md#public-pages)).

## Touch
On `(pointer: coarse)` every control has a 44 px hit area. The one exception is the editor's tool palette, 40 px; the
tool-group buttons above it, the pin-kind chips and everything else keep 44 px
([design-guide.md](design-guide.md#touch)).

## Focus, contrast and motion
- Everything is reachable by keyboard with a visible `:focus-visible` ring, 2 px in the accent, including canvases.
- Meet WCAG AA with 4.5:1 for normal text and 3:1 for large text (at least 18 pt regular or 14 pt bold),
  essential icons and state outlines. Always include a non-colour cue for state.
- Colours mixed from other colours (the embed's `--wge-muted`, `--wge-off`, `--wge-line`, the panel's 80% mix) are not
  AA by construction. Before small text uses one, a test measures it on the final colour it sits on, in both modes, with
  and without a host message. Otherwise small text uses `--wge-on`.
- Motion is small and quick; nothing is needed to understand a state. With `prefers-reduced-motion: reduce`
  transitions, animations and smooth scrolling are off and the code that animates checks the query itself (timeline
  view moves, globe and flat-map camera moves). Every new animation ships with its reduced-motion rule.

## Embeds and theme
Both embeds build their UI from four base tokens, `--wge-bg` (panel), `--wge-on` (text), `--wge-accent` and
`--wge-on-accent`, and mix the rest from them. Where each one comes from, strongest first:
1. **The URL.** `theme=dark|light` pins the mode; `accent`, `panel` and `text` pin single colours.
2. **The page around the embed**, by a `wge-theme` message `{ theme, panel, text, accent }`, which the embed requests
   with `wge-theme-request`. The wiki sends it: `panel` = `surface-container-low`, `text` = `on-surface`, `accent` =
   `primary`, when an embed asks, on a mode or accent change and after every in-page navigation. Another host may send
   it too. With `theme=` pinned only `accent` is taken from it.
3. **Bundled defaults**, when the host sends nothing: `prefers-color-scheme` with the colours generated from the
   wiki's stylesheet ([wiki-theme.md](wiki-theme.md)).

The generated panel is the wiki's page `surface`, while the live message sends `surface-container-low`. A host-less
embed therefore sits one step lighter or darker than a live one. Keep the two in step, or record the reason, whenever
the sync changes.

## Checking a change
- Compare **375, 768, 1024 and 1440 px** in light and dark when a change touches layout or theme tokens (1024 is
  inside the wiki's 800–1199 px layout, which the other three miss). Check touch targets, local scrolling, focus and
  reduced motion.
- For embeds, check the same page with no host, inside the wiki, and with URL overrides; change mode and accent after
  load; confirm data colours stay fixed and text contrast on the final panel colour.
- Theme tests must cover every role pair and, for embeds, the mixed colours that small text uses. No element is wider
  than the screen at 375 px.
