# Flux design language

(Moved from `.agents/skills/flux-ui-design-consistency`; single source of truth for visual consistency.)
Keep every screen visually cohesive across light and dark modes (`src/app.css`, `src/lib/nav.ts`, `src/screens/*`, `src/components/*`).

## 1. Button Variants & Sizing
- Reuse the standard `.btn` classes instead of ad-hoc inline button styles:
  - **Primary actions**: `.btn.primary` (`var(--accent)`)
  - **Positive / safe bulk apply**: `.btn.good` (green)
  - **Impactful / disruptive actions (e.g., Reboot)**: `.btn.warn` (ember/amber)
  - **Destructive actions (e.g., Disconnect, Remove, Delete, Leave Mesh)**: `.btn.danger` (red)
  - **Kick / Wake a device**: `.btn.kick` (soft red) and `.btn.wake` (soft green), the same everywhere (user 2026-12-29)
  - **Secondary / neutral actions**: `.btn` (or `.btn.ghost`)
- Keep sibling action buttons at the same height/padding scale (`.btn` or `.btn.sm`) unless explicitly compact (e.g., `.btn.icon-only` inside input rows).

## 2. Refresh Buttons Everywhere
- All page, card, toolbar, and table Refresh buttons **must** pair `<Icon name="i-refresh" size={14} />` with visible `"Refresh"` text (e.g., `<button class="btn sm" ...><Icon name="i-refresh" size={14} /> Refresh</button>`).
- **Only exception**: compact inline reload icons embedded in input rows (such as Pairing PIN and Join Code regeneration inside `Beacons`) stay icon-only (`↻`) so input fields stay uncluttered.

## 2b. Icons on Action Buttons (user decision 2026-12-29)
- The same action always shows the same icon before its words (`size={14}`): Refresh / Rescan / Check for updates `i-refresh`, Restart / Reboot `i-restart`, Start `i-play` (next to Restart), Stop `i-stop`, Edit `i-edit`, Remove / Delete `i-trash`, Leave mesh `i-logout`. `tests/button-icons.test.ts` checks it.
- Stop is `btn danger`. Dialog buttons (Cancel / confirm) stay without icons.

## 2c. Every Tab Is in the Address (user decision 2026-12-29)
- Every tab and sub tab that changes the view is part of the URL, so Back, Forward, reload and bookmarks return to the
  exact view. Read the open tab from `$subPath` with `pickTab`/`bandSlugs`/`ssidIndex` (`src/lib/subTabs.ts`) in a
  `$derived`, switch with `goSub([...])` (`src/lib/stores.ts`). No own `$state` copy, no `onclick={() => (tab = x)}`.
- The first tab has no part of its own (`goSub([])`); clicking the open tab is no step. Data that a tab loads hangs on
  an effect of the tab, not on the click. `{ replace: true }` only when the address must be corrected.
- The id of a page, tab or sub tab IS its name in the URL, and that is its label: `overview`, `main-wi-fi`,
  `active-leases`. No separate internal ids and no mapping. A new or renamed entry gets the id of its label.
- Never in the URL: network names, device names, secrets. Not tabs: value pickers (`role="group"`) and dialog steps.
- Edits that are lost on a tab switch: `tabs: true` on the page's `UnsavedGuard`. `tests/sub-tabs.test.ts` checks the rule.

## 3. Count Pills Next to Card Titles
- Render section and card counts in a subtle grayed-out badge right beside the card heading (`<h2>Title <span class="cnt-pill">{count}</span></h2>`) instead of placing bare unstyled numbers off to the far right of `.panel-h`.

## 4. Color Tokens & Icon Consistency
- Every top-level sidebar item in `src/lib/nav.ts` must have its own distinct `NavTone` color and matching tinted background/border so no two sidebar items share the same tone.
- Maintain consistent light-mode icon foreground + tinted background styling across both light and dark themes (only darken container surfaces like `.logo` in dark mode when explicitly calibrated for contrast).
- When drawing SVG text inside `.topo` (e.g., count pills on topology nodes), always assign a dedicated class overriding `.topo text { fill: var(--ink-dim) }` so white numerals never flip black in light mode.

## 5. Uniform Device Metadata & State Badges
- Wherever devices are listed or inspected (`Overview`, `Devices`, `Parental Controls`, `DeviceDrawer`), surface consistent pills for:
  - **Node / AP**: which Gateway or Beacon the client is attached to (`Gateway` = blue `.ap-gw` / `.st-gw`, `Adopted AP` = green `.ap-adopt` / `.st-ok`, `Monitored AP` = amber/yellow `.ap-monitor` / `.st-sched`)
  - **Connection**: link type/band + signal (e.g., `Wireless (-60 dBm)`, `Wired`)
  - **Policy / Enforcement state**: `Internet paused`, `Blocked`, `Parental controls`, and `Speed limit` (`rx/tx`)

## 6. Messages in a Page or Card (user decision 2026-12-28)
- Every important message uses `src/components/Notice.svelte`: text on the left (what is wrong in bold, then why), optional `btn sm` buttons on the right (`action` snippet, never `primary`), no icon. `tone`: `warn` (default), `crit`, `good`, `info`. Only the words, the button and its action differ. No other banner styles.
- A sign-in to access points is always asked for with `ApSignInNote.svelte`: one notice per page or card, "Sign in to all (n)". Rows never have their own sign-in button.
- What the note says is not said again (user decision 2026-12-30): a list beside it has no rows for the access points it names, only for those with something else to say (up to date, failed, offline), and is not drawn when none is left. Tables with more about each router (Beacons, Software) keep the row, without a `Not signed in` chip.
- Not notices: field validation errors (under the field), full-page load failures with Retry (`LoadFailed`), toasts.
- Toasts are filled completely with their status colour (`--toast-good/crit/warn/info`, white text and icon), same in light and dark (user decision 2026-12-29).

## 7. Lists of Name + State
- States start in one column: put `grid-template-columns: fit-content(…) minmax(0, 1fr)` on the list and `subgrid` on the rows, so the longest name moves all states together. Never let a chip simply follow a name of varying length.

## 8. Private Values (user decision 2026-12-29)
- The eye button in the top bar hides private values everywhere. What is private is listed ONLY in `src/lib/privacyList.ts`;
  its header says how to add something. A new feature that shows a name, address, account or key: check that the list covers it
  and add an example to `tests/privacy.test.ts`. A value shown shortened needs `data-private-always`, a picture `data-private-content`,
  a device count or uptime `<PrivateNumbers text={…} />`.

## 9. Time Fields (user decision 2026-12-29)
- `input[type=time]` is at least 150 px wide (rule in `src/app.css`): Firefox puts no gap between "10:30 PM" and its clock button and covers the text in a narrower field. Never set a smaller width or `min-width: 0` on one.
- Two times in a row: put the word "to" and the second field in one `<span class="time-to">`, so they wrap together. `e2e/time-fields.spec.ts` checks both.
- **Times, days, months and schedules are chosen, never typed (user decision 2026-12-30).** A time is `TimePick.svelte` (hour and
  minute lists; never `input[type=time]`, browsers let people type in it), everything else a list or day buttons; a repeating schedule is `SchedulePicker.svelte` (`src/lib/cronPick.ts`). Never a text field, also not "for experts". The lists offer only what
  exists (no 31 February). The save function refuses everything else again, because a page can be changed in the browser (`tests/hil/lib/tamper.ts`).

## 10. Every Wi-Fi Page Lists Only Its Own Networks (user decision 2026-12-30)
- Main Wi-Fi: main networks only (unified, per band, band tabs). Guest, IoT and segment networks appear on their own pages. The page of a network comes from `wifiOwner()` (`src/lib/wifiOwner.ts`), never from its name; a network no page knows stays on Main Wi-Fi.
- Adopted AP: "Managed by Gateway" on every Wi-Fi page, and below it the networks of that page, to read only. Wi-Fi Schedule is the last of these four tabs: it lists the networks of all of them.

## 11. Loading Looks the Same Everywhere (rule of the user, 2027-01-02)
Holds for everything Flux shows now and everything added later: page, tab, sub tab, card, part of a card, table, dialog, wizard step, side window, menu, plugin.
- **Whatever waits for the router says "Loading…", with `src/components/Loading.svelte` and nothing else.** No own grey bars, spinners or "Reading…" lines.
- **Never an empty card.** A card shown while loading has the size and place of the card that comes next, and "Loading…" in it. Is the size not known: only the
  words, no card. Does nothing come (feature not there): no card either, and no space kept for it.
- A card that may appear later also says so: a component that shows nothing until its answer is there (`{#if data}`) needs the loading branch too.
- A page or tab: `<Loading />`. It draws the cards that come next and remembers their sizes per address (`src/lib/loadingShape.ts`).
  A part of a card or a window: `<Loading at="its-name" inline />`; one line in a text: `<Loading at="its-name" line label={…} />`.
  A plugin: `api.showLoading(container, 'its-name')`.
- Put it beside what it replaces (same parent), so it can measure that; not inside a wrapper of its own.
- Something already on the screen stays there while it is read again (Refresh): no `<Loading>` over known data. Loading ends in content, an empty state or an error,
  never in an endless "Loading…".
- A new page, or one with another layout: `npm run shapes` measures the sizes for the first visit.
- Checked by `tests/loading-shape.test.ts` (no other loading look in the code) and `e2e/loading.spec.ts` (opens every page of the navigation with a slow router, so a
  new page is covered by itself). A new dialog, side window or wizard step that loads: add it to that file.
