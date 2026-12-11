# Design guide

How the admin page, the map and pin editors, the public pages and the embed should look and behave. New UI follows
these rules; the design review checks plans and PRs against them.

The rules shared with the timeline and the wiki (palette and roles, type, buttons, touch, focus, contrast, motion, how
an embed gets its theme, how to check a change) are in [design-core.md](design-core.md). This guide adds what is specific
to the globe editor, the admin page and the embed; read both.

## Principles
- **Calm and familiar.** One look across tabs: the same feature has the same name, control and place everywhere.
- **The embed stays simple.** No settings in `/v/<slot>/`; only the small corner buttons (lock, ruler, view, grid,
  fullscreen) and the legend. Slot settings live on the slot settings page (`#maps/slot/<slug>`), saved with
  *Save to slot*; *Preview* is only for base maps. The embed's UI colours come from the URL (`theme`, `accent`,
  `panel`, `text`), the page around it or the bundled defaults, never from a control.
- **Always live.** No static image exports of maps: an embed must keep following the map.
- **Works at 375 px.** Nothing on the admin page scrolls sideways at phone width.

## Colours and type
The palette, the role list, where things sit (page, bars, cards, dialogs, menus), the type scale and the contrast rules
are in [design-core.md](design-core.md). Specific to the editor and admin page:
- Every UI colour uses a role token from `src/admin/css/tokens.css` `:root`. Values come from `schemeFromSeed()` in
  `src/shared/hct.ts`; the default is the Rosé Pine `DEFAULT_SCHEME` (seed #d06c67, light primary `#9d4441`). Never
  hard-code a UI colour or add a `var()` fallback. The old names (`--bg --fg --muted --card --line --accent --err --ok
  --warn`) are aliases for one release only: don't use them in new rules.
- Themes: light/dark follow the system; `[data-theme=light|dark]` on `<html>` overrides it. Each account picks its
  own accent seed (header swatch menu) and mode (sun/moon button; System in the menu), saved per account via the
  Worker `/prefs` (#135). The swatch menu lists **nine presets** (`PRESETS` in `src/shared/theme-prefs.ts`: Rosé Pine,
  the default, then Gold, Sea, Moss, Ember, Rose, Violet, Slate, Sand) and *Custom…*. Map, pin and base map colours are
  never themed; the embed's UI follows its own theme (see Embed).
- Map/canvas backgrounds use `--app-map-bg` (#14120f) in both themes. Map, pin and base map colours are data.
- The 12 px hint is `.small`. Contrast: `tests/theme.test.ts` checks every on-colour of the default and of every
  preset, light and dark, and that no UI colour is hard-coded outside the theme block.

## Spacing and shape
- Radius: 16 px cards, 12 px nested boxes (map cards, folders, panels), 8 px text fields, thumbnails and menus,
  28 px dialogs, buttons are pills; the editor page has no radius. Gaps are in [design-core.md](design-core.md).

## Buttons
- **Filled** (plain `<button>`, primary): one per view, the main action (Save, Upload, New map, Place a pin).
- **Tonal** (`.tonal`, secondary-container; primary-container inside map cards): Edit-type actions on an item.
- **Outlined** (`.ghost`): the default for everything else.
- **Text** (`.text`): low emphasis: More…, Recently deleted…, and all folder-head actions.
- **Danger**: `ghost danger` (error text) in rows; filled `danger` only in the confirm dialog.
- Sizes: 40 px; 32 px in card rows, folder heads and the editor; 28 px `.tiny`. State layers and the focus ring:
  [design-core.md](design-core.md).
- **Pressed toggles** (tools, Snap, Grid, layer buttons) use `aria-pressed`, `secondary-container` and a tick, never
  the primary fill. The editor's drawing tools are one connected segmented button.
- **Button rows** in the admin page and editor sit flush left on one line. When there's no room, the row scrolls
  sideways inside itself; buttons never wrap their text and never push the page wider (#119). The generated public
  pages are the exception: their card actions wrap (see [Public pages](#public-pages)).
- Rows with many actions keep the 2–3 common ones visible and put the rest in **More…** (a menu button, keyboard
  operable, Delete last and separated).
- Labels: verb first, sentence case. A trailing `…` means it opens a dialog or menu. `+ X` adds a thing to the list.
- **Copy embed code** copies straight away (slot cards, atlas). **Embed code…** opens the dialog (map cards, pins).
  Both names are allowed, by that rule.

## Names (use exactly these)
Map, base map, part, colour folder, pin, route, folder / subfolder, slot, embed code, *Suggest changes*,
*Recently deleted*, *Save to slot*, *Collapse all* / *Expand all*.
- A **map** is what a person draws and files: borders (its parts), pins and routes, in one editor and one folder tree.
  A **base map** is the image of the world the map is drawn on (the Base maps tab, *Upload base map…*, Warp).
  Never say *region* to a person; say *borders* or *parts* when the drawn outline itself is meant, and *base map*
  whenever the image is meant, so the two are never confused.
- Code, files and addresses keep the old names: a map is a `region` file (`content/regions/`, `?region=`,
  `properties.region`, permission ids, the `#regions` hash) and a base map is a `map` file (`content/maps/`, the
  `map` field, the `#maps` hash). Only what a person reads changes.

## Folder trees
The Maps tab is a list (List or Grid view) beside a detail pane, using the full width. Collapsible folders with an
arrow and a count, *Collapse all* above the tree (#121, #123, #124). Sort by Name is the default.
- Rows are compact: an outline thumbnail of the map in its own colour (dots for a map of pins only), the name, badges
  and the part count. A checkbox shows on hover, keyboard focus or long-press; ticking one opens the selection bar
  (Move to…, Recolour, Combine…, Edit together, Delete, Done). There are no *Select maps* or *Combine maps…* buttons.
- *Recently deleted…* lives in the Maps ⋮ menu.
- The detail pane has three states: nothing picked (an overview of the slot: counts, what needs a look, the latest
  saves), a map (its thumbnail, *Edit map* first, its facts) or a folder (its actions as a two-column grid, Delete
  last, and its maps). At 860 px and below it is a bottom sheet (Close and Esc close it).
- Pins have no tree of their own: they belong to a map and are listed in the map editor's Pins tab.

### Keys (Maps tab)
Code: `src/admin/maps-keys.ts`; the list a person reads: `src/admin/shortcuts-help.ts`.
| Key | Does |
|---|---|
| `/` | Focus *Search maps* and select its text |
| `N` | New map (with several slots, opens the slot menu) |
| `↑` `↓` | Previous / next visible row in List view |
| `→` `←` | Folder: open / close. `←` on a map or a closed folder goes up to its folder; `→` on an open folder goes to its first child |
| arrows in Grid view | `←` `→` by one tile, `↑` `↓` by a row |
| `Home` `End` | First / last visible row or tile |
| `Space` | Tick or untick the focused map; on a folder, its maps |
| `Enter` | Open the map in the editor |
| `Esc` | Leave the ticks, then return the pane to the overview |
| `Delete` | The selection bar's *Delete…* when maps are ticked, else the map in focus, else the picked map; always through its confirm dialog; nothing when the person may not delete, or on a folder |
| `?` | The *Keyboard shortcuts* dialog (also in the ⋮ menu) |

- A key never fires while the focus is in an input, textarea, select or contenteditable, while a dialog, menu or popup
  is open, with Ctrl / Alt / Meta held, on another tab or on the editor page (`#regions/<id>/edit`). `/` and `?` never
  type into anything.
- List keys act only while the focus is on a row, folder or tile, so they never take page scrolling from elsewhere.
  Arrows move focus only: they don't pick (picking changes the address and loads the pane).
- The list is one Tab stop (a roving tabindex; checkboxes and folder arrows leave the Tab order). Focus stays on the
  same row when the list is drawn again. The focus ring is the global one.
- Buttons that have a key name it in their tooltip and carry `aria-keyshortcuts`. The ⋮ menu has *Keyboard
  shortcuts…* on a fine pointer. Touch screens are unchanged.
- Jump-to (Ctrl+K) is not built; a Ctrl / Alt / Meta combination is left to the browser.

## Touch
On `(pointer: coarse)` every control has a 44 px hit area (admin, editor, embed). **One exception: the editor's tool
palette uses 40 px.** The four tool-group buttons above it (860 px and below), the pin-kind chips (a 36 px chip with a
44 px hit area) and every other editor control keep the general 44 px.

## Embed
- One `.rstack` panel column holds every "what's shown" panel: the legend (layers inside it), then pin filters.
  Background `var(--wge-panel)`; the ruler panel uses it too (#169).
- Colours: every embed UI colour is a `--wge-*` token from `src/shared/embed-theme.ts` (`--wge-panel`, `--wge-solid`
  for cards and tooltips, `--wge-chip` for labels, `--wge-on`, `--wge-muted`, `--wge-hover`, `--wge-line`,
  `--wge-accent`, `--wge-on-accent`, `--wge-pressed`, `--wge-off`). Never hard-code one. The embed does not use the
  editor's palette: its dark and light defaults are the wiki's Rosé Pine colours (dark = main, light = Dawn),
  generated from the wiki's stylesheet ([wiki-theme.md](wiki-theme.md)); they replace the old gold-on-brown look.
  Where a colour comes from, strongest first (URL, a host's `wge-theme` message, these defaults) and why a host-less
  panel can differ from a live one: [design-core.md](design-core.md#embeds-and-theme). `?theme=auto` (default) follows
  `prefers-color-scheme` until the page sends a `wge-theme` message; the wiki does. Things drawn on the map (pins, ruler
  line, highlight) keep their own colours.
- Placement: left edge, vertically centred at ≥768 px; top-left on phones. When the embed is under 480 px wide or
  360 px tall the legend starts folded to a chip (its title and row count, 44 px touch size); a tap opens it as a
  panel that scrolls inside itself, and a tap outside closes it.
- Bottom-right is for the reader corner buttons only, with the hint above the buttons.
- Top-right is the locator inset (a 48–96 px globe on a `--wge-panel` card, the corner buttons' radius), informative and
  `pointer-events:none` while the view is locked; the ruler panel sits below it, and the legend column and map labels
  keep clear of it. It hides when the embed is under 320×240 or the buttons leave no room.
- Map labels: min 12 px, even-pixel size steps, tilt ≤ 70 deg. On a clash shrink one step, then slide (≤ 110 px),
  then fade. Labels avoid the legend column, corner buttons and pins (#162). Not done yet: clamp globe label centres
  inside the visible disc.

## Editor
- A routed page (`#regions/<id>/edit`) that fills the window: no dialog frame and no 16 px full-screen radius. Back
  (the button or the browser's) returns to the Maps list with the map picked.
- Top bar: Back, the map's name, a *Saved* / *Unsaved changes* chip, who else has it open, Undo, Redo, Preview, Save
  and ⋮ (Embed code…, History, Help, Discard changes). No light/dark button in the editor: that is an account
  setting in the admin header.
- Tools in four named groups, two columns, with Select first: **Draw** (Polygon, Freehand, Fill, Part),
  **Reshape** (Cut, Split, Combine, Extend, Border), **Tidy** (Simplify, Smooth), **Place** (Pin, Route, Comment).
  Tools have icon and a short name (Part, Combine, Border). A tool that needs something first (a part, a picked part or
  two parts, a saved map) is dimmed with `aria-disabled`, not `disabled`: its reason is its tooltip and description, and
  choosing it shows the reason in the hint bar. The palette is one toolbar (one Tab stop; arrows, Home and End move
  between the tools, dimmed ones too). At 860 px and below it is four group buttons over one row of tools, Select first in
  each; choosing a tool from the keyboard switches to its group. The group buttons are a radio group named *Tool groups*
  (one Tab stop; the arrows move and choose), not tabs: they show part of the one toolbar, not a panel of their own.
  Pressed = tonal fill and bold name, never colour alone.
- On the map: Snap, Coast, Grid and Other maps at the top right; mode chips (e.g. Freehand *Open line*, #175), the
  *Layer order* bar and the Simplify / Combine panels at the top left; a hint bar at the bottom centre naming the tool
  and the next step (light on dark in both themes, with its own fixed colours; on a map 640 px wide or less it sits above the
  minimap); zoom controls bottom right; the globe minimap bottom left (*Centre on map*, *Bigger globe*).
- Forward/Back for parts live only on the map's *Layer order* bar (top left while a part is selected) and `]` / `[`;
  the bar stays while *Other maps* is open, and that panel opens below it.
- Pin, Route and Comment use a shared popover at 768/1440 px and a bottom sheet at 375 px.
- Inspector (`sheet.ts`): docked beside the map (it can be narrowed or folded to an icon strip), a bottom sheet
  (peek / half / full) at 860 px and below.
  - Every tab shows its icon and name: **Map**, **Parts**, **Pins**, **Routes**, **Legend**. Pins and Routes are
    always there; empty, they say how to add the first one. "Layers" means only the stacking order of parts.
  - **Map**: a plain form: Name, Id as one quiet line, Description, Dates, then *Appearance* as one grouped
    block of rows: Fill, Part labels, National borders, label left and control right, at most one short help line.
  - **Parts**: a toolbar that doesn't scroll (counts, Collapse all, + Colour, ?), then the colour folders. A part row
    is always one line: number badge, label field, small state icons (locked, label hidden, contested) with text
    alternatives; selecting a part never changes the list's height. A click on the row selects (Shift/Ctrl picks
    several); moving the keyboard into a row's label field selects that part too.
  - The dock, at the bottom of the Parts tab while a part is selected: its badge and name, colour menu (and Map menu
    editing together), Centre, Contested, Lock, Delete and the *Label shown in embed* switch. With several parts
    picked, the menus change all of them and the buttons act on the selected one. On the sheet the four buttons go
    icon-only and share a line with the switch; at peek the dock and the toolbar are hidden.
  - Footer line under the dock: short statistics (full sentence as the tooltip) and an overlaps chip ("2 overlaps")
    that only appears when there are overlaps and opens the list above it.
  - **Pins** and **Routes**: the map's own pins or routes (icon, name, kind) with a search field and a Select mode
    (bulk Move / Delete). Other pins of the slot draw dimmed (45%) under the *Show other pins* switch.
  - **Legend**: Legend title, then foldable sections with a count and their own *+ Group* button (Map groups, This
    map's own switch). A group card's header holds its name, count, a *Shown when the embed opens*
    switch (named, with the full wording as its tooltip) and a ⋯ menu (Move up, Move down, Delete group).
  - Help text: one short hint or a *?* button; the detail lives in ⋮ → Help.
- Counts on icon buttons are a small pill at the top right.
- Opened from the Health tab on a gap or sliver, the editor is centred on it with a dashed marker and a bar at the map's top-left (what it is, *Snap to neighbour*, *Hide marker*); the other maps involved are shown as outlines.

## Admin
- Shell: one top bar, then a navigation rail on the left (Maps, Base maps, Health, Users, in that order; icon in a
  pill over a short name, the selected one filled and bold) and a 4-item bottom bar in the same order at 720 px and
  below, hidden while the selection bar is up. Maps opens first, for everyone.
- Top bar: logo and title (title visually hidden under 600 px), the save chip, sun/moon, accent swatch and the Account
  avatar menu (repo/user and Sign out), all at every width.
- The save chip always shows the save state: saved (tick), saving / deploying (spinner, wording differs), failed
  ("!" on the error container, says what failed); never colour alone. The branch is an outlined tag beside its words
  when it isn't the default branch. The chip opens the Activity · Deploys · Checks popup (a bottom sheet on phones); a
  failed deploy opens it on Deploys. Under 600 px the chip shows only its icon; its words stay for screen readers and
  as its tooltip.
- Width: list screens (Maps) use the full width beside the rail; form screens (Base maps, Health, Users, slot
  settings) keep a readable centred column of about 960 px.
- Addresses (the URL hash; tabs keep the old code names): `#regions` the Maps list, `#regions/<id>` a map picked,
  `#regions/<id>/edit` that map in the editor, `#maps` slots and base maps, `#maps/slot/<slug>` a slot's settings,
  `#health`, `#users`. Every place can be reloaded, bookmarked and reached with Back; an old `#pins` opens Maps.
  `src/admin/router.ts` parses them; a screen follows its part with `onRoute`.
- Card heads: title (with a count pill where it lists things) on the left, the card's main button on the right: Slots
  "+ Slot…", Base maps "+ Upload base map…", Health "Check again", People "+ Add person…". Adding a slot, uploading a
  base map and adding a person are dialogs, not inline forms.
- Users: *Asked for access* sits above People when someone is waiting.
- Sign-in and Waiting for access: one centred card, 440 px at most.
- Top error banner (`role="alert"`, dismissible) only for errors with no inline home; field errors sit next to the
  field.
- Under 600 px, rows use the shared **More…** menu (`src/admin/more-menu.ts`); don't copy it.
- Reversible draft edits (e.g. removing a user before Save) need no confirm; the sticky Save/Undo bar shows only
  while there are unsaved changes.
- Selection bar: count and Done on the first row, actions scroll below it; the page gets bottom padding so
  nothing hides behind the bar.

## Public pages
The home page (`/`, the gallery: one card per slot with a lazy live globe, *Open*, *Copy embed code*, *Browse the
atlas*) and the atlas (`v/<slot>/atlas/`: tiles with *Load live view* and *Copy embed code*) are generated at build time
(`scripts/lib/landing.ts`, `atlas.ts`, `public-style.ts`). They use the admin page's role tokens in light and dark by
system setting and the same `.btn` buttons (32 px, 40 px for `.big`, 44 px on touch), but they are not app screens:
- **Card actions wrap.** A card's action row (`.row`) wraps onto more lines when it runs out of room. The one-line,
  scroll-inside rule for button rows applies to the admin page and the editor only. Button text still never wraps, and
  nothing scrolls the page sideways at 375 px.
- With reduced motion enabled, scrolling and opening folders happen without animation.
- Newly copied iframe code follows the wiki's embed conventions. Existing notes keep their inline styles.
  See [Embedding in the wiki](manual.md#embedding-in-the-wiki).

## Forms and dialogs
- Label above the input (`label` grid). Inputs shrink rather than overflow.
- Dialogs: title and Close in the header; the main action in a footer that stays visible (`.dlg-foot`), primary on the
  right. Escape closes. Focus goes to the first field and back to the opener on close.

## States
Every list or panel has: an **empty state** (what it is plus the button to start, in the `.empty` box), a
**loading** state, an **error** shown next to the thing that failed (`.error`, `role="alert"` when it needs action),
and **disabled** controls with a title explaining why.

**Feedback:** the snackbar is for success plus Undo only, shown for 5 s, paused on hover or focus, and it sits above
the bulk bar when that's open. Errors stay inline next to the thing that failed (the only exception is the Admin top
banner for errors with no inline home).

## Accessibility
- Semantic elements first: `button` for actions, `a` for navigation, `fieldset`/`legend` for groups, `dialog` for
  dialogs, `role="tab"` tabs.
- Everything reachable by keyboard with a visible focus ring (`:focus-visible`, 2 px accent outline), including the
  editor and pin canvases.
- Icon-only buttons have `aria-label` and `title`. Live status text uses `aria-live="polite"`.
- **Motion.** Respect reduced motion in CSS and JavaScript. This includes camera moves, scrolling, card
  transitions, disclosure arrows and status indicators. Keep status text available when animation stops.

## Checking a UI change
Screenshots before and after in the PR at 375 px (mobile) and 1440 px (desktop) in the primary theme. When touching
responsive layout or theme tokens add 768 px (tablet), **1024 px** (the layouts between the 860 px sheet breakpoint and
a wide desktop: docked inspector, full-width Maps list) and both light and dark. Check touch targets, local scrolling,
visible focus and reduced motion at each. No element wider than the screen at 375 px. For embeds also check no host
message, the wiki, and explicit URL overrides, changing mode and accent after load
([design-core.md](design-core.md#checking-a-change)).

Tests: `tests/theme.test.ts` (every on-colour of the default and each preset, no hard-coded UI colours),
`tests/embed-theme.test.ts` (URL and message parsing, text readable on both built-in panels) and
`tests/wiki-theme.test.ts` (the generated colours). A change that lets small text use a mixed `--wge-*` colour adds a case
for it on the final panel colour. Editor changes must pass full CI including e2e on the PR.
