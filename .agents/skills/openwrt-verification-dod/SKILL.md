---
name: openwrt-verification-dod
description: >-
  Testing, OpenWrt apk/opkg packaging rules, Definition of Done checklist, and honest
  VERIFIED vs UNVERIFIED reporting. Use before completing ANY task, before editing
  openwrt/* packaging files, or when writing final verification summaries.
---

# OpenWrt Verification, Packaging & Definition of Done

Before declaring any task complete, execute all applicable checks (`AGENTS.md` §7–§9).

## 1. Local Typecheck & Bundle Build
Run in the workspace root (`/home/pankaj/Downloads/flux`):
```sh
npm run check && npm run build:gz && npm run build:demo
```
- Only report passing results if run **after your final edit** with zero errors.
- Remember: `openwrt/files/www/flux/` ships plain `dist/*` files (no `*.gz` inside `.apk` packages per `openwrt/README.md`), and `npm run build:demo` verifies the static GitHub Pages mock UI compiles cleanly with `VITE_MOCK=true`.

## 2. OpenWrt Packaging & Coexistence Checks (When Modifying `openwrt/`)
- Support clean install & clean uninstall under `apk` (`OpenWrt 25.12+` and newer) — never instruct users to copy files manually.
- Install strictly into Flux's own paths; never overwrite LuCI or core system files.
- Keep `etc/uci-defaults/*` scripts idempotent (`90-flux`, `91-flux-https`, `92-flux-mesh`).

## 3. Definition of Done (7-Point Audit)
Every item must be completed or **explicitly reported as not done (`UNVERIFIED`)**:
1. **Unit tests** for validation and state logic.
2. **Contract tests** against recorded `ubus` responses from each supported OpenWrt release.
3. **Throwaway target integration test** (OpenWrt x86 VM/QEMU or rootfs container — never first on a production router), including `scripts/acl-probe.sh` when ACLs or RPCs change.
4. **Failure-path tests**: `ubus` error, timeout, expired session (`UBUS_STATUS_PERMISSION_DENIED`), rollback triggered, and concurrent LuCI staged edit (`uci changes`).
5. **Manual anti-lockout checklist** for network/wireless/firewall edits: UI remains reachable after apply AND auto-rollback restores connectivity when unconfirmed.
6. **Regression check**: explicitly list existing flows re-tested.
7. **Docs / changelog updated**, stating minimum OpenWrt release and known limitations.

## 4. Final Reporting Rules (`AGENTS.md` §1.1 & §9.3–4)
- Explicitly separate **`VERIFIED`** items (with exact command/source observed) from **`UNVERIFIED`** items (not executed/not available in this environment).
- **Never write "should work"** for untested code, commands, or target-release behavior.
- Document residual risks and any out-of-scope bugs/risks discovered **without silently fixing out-of-scope code**.
