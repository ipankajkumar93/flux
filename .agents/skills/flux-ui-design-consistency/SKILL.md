---
name: flux-ui-design-consistency
description: >-
  Enforce a single unified UI design language across Flux: consistent button
  variants and sizing, Refresh buttons (icon + text everywhere except compact
  input reloads), subtle gray count pills next to card titles, unique menu icon
  color tones, and uniform device status badges across all views.
---

# Flux UI Design Language & Consistency Standards

Keep every screen visually cohesive across light and dark modes (`src/app.css`, `src/lib/nav.ts`, `src/screens/*`, `src/components/*`).

## 1. Button Variants & Sizing
- Reuse the standard `.btn` classes instead of ad-hoc inline button styles:
  - **Primary actions**: `.btn.primary` (`var(--accent)`)
  - **Positive / safe bulk apply**: `.btn.good` (green)
  - **Impactful / disruptive actions (e.g., Reboot)**: `.btn.warn` (ember/amber)
  - **Destructive actions (e.g., Disconnect, Remove, Delete, Leave Mesh)**: `.btn.danger` (red)
  - **Secondary / neutral actions**: `.btn` (or `.btn.ghost`)
- Keep sibling action buttons at the same height/padding scale (`.btn` or `.btn.sm`) unless explicitly compact (e.g., `.btn.icon-only` inside input rows).

## 2. Refresh Buttons Everywhere
- All page, card, toolbar, and table Refresh buttons **must** pair `<Icon name="i-refresh" size={14} />` with visible `"Refresh"` text (e.g., `<button class="btn sm" ...><Icon name="i-refresh" size={14} /> Refresh</button>`).
- **Only exception**: compact inline reload icons embedded in input rows (such as Pairing PIN and Join Code regeneration inside `Beacons`) stay icon-only (`↻`) so input fields stay uncluttered.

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
