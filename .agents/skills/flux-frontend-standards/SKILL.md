---
name: flux-frontend-standards
description: >-
  Front-end engineering, state integrity, CSP/offline security, accessibility,
  footprint budget, and LuCI coexistence standards for Flux (src/screens/*, src/components/*, CSS).
  Use whenever creating, editing, or reviewing UI components, screens, forms, or styles.
---

# Flux Front-End & LuCI Coexistence Standards

Follow `AGENTS.md` §5–§6 on every Svelte/CSS/UI change.

## 1. Honest Async State & Confirmation Lifecycle
- **Never show success prematurely**: only report success after the backend confirms AND the UI re-reads and verifies the resulting router state matches.
- Every async operation must explicitly handle **loading**, **success**, **error**, and **timeout** states — zero silent failures.
- Keep lifecycle states visibly distinct: `staged`, `applied-pending-confirm`, `confirmed`, `rolled back`, and `failed`.
- Every destructive action needs a confirmation dialog explaining the concrete impact in plain language.
- Gate Apply/Save buttons accurately: disabled when validation fails or nothing is dirty (while cleanly supporting toggles/mutations).

## 2. Router-Safe Security & Offline Static Bundle
- **Zero external network requests**: no CDN scripts, external fonts, or third-party analytics (routers may be completely offline).
- **Strict CSP**: no inline `<script>` tags in HTML templates, no `eval` / `new Function`.
- **Untrusted router data**: always treat SSIDs, hostnames, and DHCP client names as attacker-controlled strings — rely on safe text interpolation and never inject raw unescaped strings into `{@html ...}` or HTML strings.
- Warn when running over plain HTTP; support HTTPS cleanly (`uhttpd`).
- Mask secret/PSK fields by default (`PasswordInput.svelte`).

## 3. Constrained-Hardware Footprint & Accessibility
- Keep the gzipped static bundle minimal (`npm run build:gz`), avoiding heavy runtime dependencies. Output must run statically from `/www/flux/`.
- Design **mobile-first** with keyboard navigation, visible focus states, semantic labels (`<label for=...>`), ARIA attributes, sufficient color contrast, and non-color-only status indicators.
- Keep user-facing copy structured cleanly for an i18n layer rather than scattering unextractable concatenation.

## 4. Full LuCI Feature Parity & Coexistence
- **LuCI Functional & Backend Parity**: Support every feature LuCI provides and talk to the OpenWrt backend (`ubus` / `rpcd` / UCI) to achieve the exact same underlying router behavior LuCI implements (without sacrificing rollback, validation, or least-privilege ACL safety).
- **Neat, User-Friendly Presentation**: Translate LuCI's low-level forms into clean, approachable UI — use plain-language labels, inline `<Help>` explanations, sensible defaults, and collapsed advanced sections (`<details class="adv">`) so any user can understand the setting and use it confidently without losing full capability.
- Keep Flux URLs, routes, assets, and config paths separate from LuCI (`/flux/` vs `/cgi-bin/luci`). Uninstalling Flux must leave LuCI untouched.
- Ensure every page, tab, and sub-tab includes `<LuciMap>` at the bottom (`src/components/LuciMap.svelte`) mapping its settings accurately to the corresponding LuCI menus and `/etc/config/*` paths so users can verify every change directly in LuCI.
- Respect `$session.readOnly` (`flux-readonly` ACL) across all write controls.

## 5. Mock UI Demo Parity & Comprehensive Tests (`src/lib/mockUbus.ts` + `tests/*.test.ts`)
- **Mandatory on every feature/UI/backend change**: Whenever adding or modifying a screen, tab, capability probe, `ubus` call, `uci` section/option, `file.read`/`file.exec` path, or UI control:
  1. **Update `src/lib/mockUbus.ts`** with realistic OpenWrt 25.12+ fixtures and stateful read/write handlers so `npm run dev` and `npm run build:demo` (deployed as the static GitHub Pages mock UI at `/demo/`) support every flow with zero errors or empty/broken screens.
  2. **Write comprehensive test cases in `tests/*.test.ts`** covering the new feature's state, validation, rendering helpers, edge cases, and failure paths, and run `npm test`.
- Keep `MOCK_ENABLED` gated behind `import.meta.env.VITE_MOCK === 'true' || (import.meta.env.DEV && import.meta.env.VITE_MOCK !== 'false')` so `npm run build` / `.apk` router packages keep tree-shaking `mockUbus.ts` out.
