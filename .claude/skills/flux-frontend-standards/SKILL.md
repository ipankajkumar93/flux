---
name: flux-frontend-standards
description: >-
  Flux UI rules for Svelte screens, components, forms and CSS (src/screens/*, src/components/*,
  src/app.css): async/confirm states, responsive + WCAG 2.2 AA, design tokens and the Flux design
  language (buttons, Refresh, count pills, nav tones, status badges), i18n, CSP/offline, LuCI
  parity and <LuciMap>. Use when creating, editing, restyling or reviewing any UI.
---

# Flux front-end standards

## 0. Load before you build (mandatory for every UI change)
1. Read `references/design-language.md` before writing the first line of markup or CSS.
2. New screen, new component or a redesign: also invoke the `frontend-design:frontend-design` skill
   for layout/hierarchy, then express its ideas only with Flux tokens, classes and components (§3).
3. Before calling it done, screenshot at 320, 375, 1024 and 1440 px, light and dark (demo build +
   headless check). Compare alignment with neighbouring panels, tabs and headers; check
   `details.adv summary` spacing (it spreads its children: group label + pill in one element).
4. Report which skills were loaded and which widths were checked.

Baseline: `openwrt-ui-quality` (security, architecture, scope, DoD). Visual rules:
`references/design-language.md`.

## 1. Honest state
- Every async action has loading / success / error / timeout states. No silent failures, no endless spinners.
- **Loading: always `Loading.svelte`, never an empty card** (page, tab, card, dialog, side window, menu; old and new). `references/design-language.md` §11.
- Show success only after the backend confirms **and** the re-read state matches.
- Keep `staged`, `applied-pending-confirm`, `confirmed`, `rolled back` and `failed` visibly distinct (`ConfirmApply`, `ChangesBar`).
- Destructive actions: a confirmation that states the concrete consequence in plain language.
- Disable Apply/Save when the form is invalid or nothing changed. Respect `$session.readOnly` on every write control.
- Empty states for lists/tables (0 radios, 0 clients, package not installed).

## 2. Layout & accessibility
- Mobile-first, from **320px** up (check 320/375/768/1024/1440). No horizontal scroll. Mobile-friendly tables.
- Touch targets ≥44px. Keyboard reachable, visible focus, real `<label for>`, ARIA where needed.
- WCAG 2.2 AA contrast in light **and** dark. Never color-only status. Respect `prefers-reduced-motion`.
- Large lists (leases, logs, conntrack): paginate or virtualize. Clean up timers/polls on unmount.

## 3. Tokens, components, strings
- Colors, spacing and sizes come from `src/app.css` custom properties and `.btn` variants. No raw hex or ad-hoc px.
- Compose from `src/components/` (`Modal`, `Help`, `PasswordInput`, `LuciMap`, `NotInstalled`, `PortRack`…).
  Extract repeated markup into a component. Keep components ≤~300 lines and move logic into `src/lib`.
- New user-facing strings go through `src/lib/i18n.ts` keys. Use the same label for the same concept app-wide
  ("Router address", "Subnet mask"…).

## 4. Safety & footprint
- Router data only via text interpolation (never `{@html}`). No external requests. CSP-safe. Secrets masked by default.
- Warn on plain HTTP. Stay within the gzip budget (`npm run build:gz`). No heavy dependencies.

## 5. LuCI parity & coexistence
- Same backend behavior LuCI uses. Present it in plain language with `<Help>` and advanced settings in `<details class="adv">`.
- `<LuciMap>` at the bottom of every page/tab, mapping to the LuCI menu + `/etc/config/*` paths.
- Flux paths stay separate (`/flux/` vs `/cgi-bin/luci`). Uninstalling leaves LuCI untouched.
