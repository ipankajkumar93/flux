---
name: openwrt-verification-dod
description: >-
  Testing, OpenWrt apk/opkg packaging rules, Definition of Done checklist, and honest
  VERIFIED vs UNVERIFIED reporting. Use before completing ANY task, before editing
  openwrt/* packaging files, or when writing final verification summaries.
---

# OpenWrt Verification, Packaging & Definition of Done

Before declaring any task complete, execute all applicable checks (`AGENTS.md` §7–§9).

## 1. Local Typecheck, Tests & Bundle Build
Run in the workspace root:
```sh
npm run check && npm test && npm run build:gz && npm run build:demo
```
- Only report passing results if run **after your final edit** with zero errors.
- Remember: `openwrt/files/www/flux/` ships plain `dist/*` files (no `*.gz` inside `.apk` packages per `openwrt/README.md`), and `npm run build:demo` verifies the static GitHub Pages mock UI compiles cleanly with `VITE_MOCK=true`.

## 2. Mandatory Mock UI Parity & Comprehensive Test Coverage (UI or Backend)
Whenever **any** new feature or behavior change is added (in the UI, `src/lib/*`, `ubus`/`uci`/ACL logic, or plugins):
1. **Update Mock UI (`src/lib/mockUbus.ts`)**: Add realistic OpenWrt 25.12+ fixtures and stateful read/write handlers for all touched `uci` configs/sections/options, `ubus` methods, `file.*` paths, and edge states so `npm run dev` and `npm run build:demo` (GitHub Pages `/demo/`) reflect the feature end-to-end with zero errors.
2. **Write Comprehensive Test Cases (`tests/*.test.ts`)**: Add thorough unit, contract, and failure-path tests covering the new scenario (happy path, boundary/edge cases, validation errors, `ubus` failures/timeouts/rollback, and cross-screen/shared state consistency) using `tests/helpers/mockRouter.ts`, and verify the full `npm test` suite passes.

## 3. OpenWrt Packaging & Coexistence Checks (When Modifying `openwrt/`)
- Support clean install & clean uninstall under `apk` (`OpenWrt 25.12+` and newer) — never instruct users to copy files manually.
- Install strictly into Flux's own paths; never overwrite LuCI or core system files.
- Keep `etc/uci-defaults/*` scripts idempotent (`90-flux`, `91-flux-https`, `92-flux-mesh`).

## 4. Definition of Done (8-Point Audit)
Every item must be completed or **explicitly reported as not done (`UNVERIFIED`)**:
1. **Mock UI (`src/lib/mockUbus.ts`) updated** for every new/changed UI or backend feature.
2. **Comprehensive unit tests** (`tests/*.test.ts` via `npm test`) for validation, state logic, and all new feature scenarios/edge cases.
3. **Contract tests** against recorded `ubus` responses from each supported OpenWrt release.
4. **Throwaway target integration test** (OpenWrt x86 VM/QEMU or rootfs container — never first on a production router), including `scripts/acl-probe.sh` when ACLs or RPCs change.
5. **Failure-path tests**: `ubus` error, timeout, expired session (`UBUS_STATUS_PERMISSION_DENIED`), rollback triggered, and concurrent LuCI staged edit (`uci changes`).
6. **Manual anti-lockout checklist** for network/wireless/firewall edits: UI remains reachable after apply AND auto-rollback restores connectivity when unconfirmed.
7. **Regression check**: explicitly list existing flows re-tested.
8. **Docs / changelog updated**, stating minimum OpenWrt release and known limitations.

## 5. Final Reporting Rules (`AGENTS.md` §1.1 & §9.3–4)
- Explicitly separate **`VERIFIED`** items (with exact command/source observed) from **`UNVERIFIED`** items (not executed/not available in this environment).
- **Never write "should work"** for untested code, commands, or target-release behavior.
- Document residual risks and any out-of-scope bugs/risks discovered **without silently fixing out-of-scope code**.
