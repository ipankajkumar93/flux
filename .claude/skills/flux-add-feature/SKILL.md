---
name: flux-add-feature
description: >-
  Recipe for adding a new Flux page, tab, screen or end-to-end feature (e.g. a WireGuard page,
  a new service settings screen, a new LuCI-equivalent feature). Use when the task creates new
  UI plus backend calls, not for small edits to existing screens.
---

# Adding a feature or page

New code must fully meet `openwrt-ui-quality`. Steps, in order:

1. **Plan** with `openwrt-release-check` (Plan First; approval gate for network/wireless/firewall/DHCP/auth).
2. **Find LuCI's equivalent.** Use the same ubus/rpcd/UCI backend LuCI uses, verified on 25.12+.
   List each object.method / config.section.option. Mark anything unconfirmed `UNVERIFIED` and stop.
3. **Backend module** in `src/lib/<area>.ts`, built only on `ubus.ts` / `uciTx.ts` / `validate.ts` /
   `capabilities.ts` (`references/architecture.md`). Pure helpers with tests. Lockout-capable →
   rollback + `mgmtGuard`. Optional package → capability-gate it and render `NotInstalled`.
4. **ACL:** add only the methods/configs used to `flux.json`. Decide what `flux-readonly` may see
   (never secrets). Verify with `scripts/acl-probe.sh` (`flux-testing`).
5. **Screen** in `src/screens/`, composed from shared components (`flux-frontend-standards`):
   plain-language labels, `<Help>`, advanced settings collapsed, `<LuciMap>` at the bottom,
   `$session.readOnly` respected, i18n keys, every async state, ≤~300 lines (split it into components).
   Everything that waits shows `<Loading>` in the size of what comes, never an empty card (design language §11); then `npm run shapes`.
6. **Navigation:** add the entry in `src/lib/nav.ts` with a unique `NavTone`.
7. **Mock parity:** realistic 25.12 fixtures + stateful handlers in `src/lib/mockUbus.ts`, so
   `npm run dev` / `build:demo` work end-to-end.
8. **Tests:** unit + failure paths + edge cases (`flux-testing`). Then the hardware test
   sheet: rows, cases and a `proof()` test per case (order in `flux-testing`), also for pure UI features. Then `npm run sheet`: the user reads `AUDIT/TEST-SHEET.xlsx`.
9. **Done:** `openwrt-ui-quality/references/definition-of-done.md`.
