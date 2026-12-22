---
name: openwrt-ubus-safety
description: >-
  Rules for Flux backend code that talks to the router: ubus calls and sessions, UCI
  read/stage/commit/apply, apply-with-rollback and management-path protection, validation rules,
  rpcd shell helpers, and the rpcd ACL (openwrt/files/usr/share/rpcd/acl.d/flux.json). Use when
  editing src/lib/* backend modules, openwrt/ rpcd scripts, or ACLs.
---

# ubus / UCI / ACL safety

Baseline: `openwrt-ui-quality` (security checklist in `references/security.md`, shared modules in
`references/architecture.md`). This skill adds only backend mechanics.

## 1. Calls
- Native ubus/UCI (`uci`, `network.interface`, `network.wireless`, `iwinfo`, `system`, `rc`) over
  `file.exec`. Never shell strings from input. No `exec` or wildcard ACLs.
- Every call goes through `src/lib/ubus.ts`. Treat replies as untrusted: missing fields,
  `UBUS_STATUS_*` codes, timeouts, partial batch failures.
- Session: `session login`, then `ubus_rpc_session` on every call. `PERMISSION_DENIED` → re-auth, not retry.
- Never invent an object, method, parameter, section or option. Confirm on 25.12+ or mark `UNVERIFIED` and stop.

## 2. UCI lifecycle: stage → check → validate → commit → apply
- `uci changes` before staging. Surface other sessions' (LuCI's) pending edits via
  `uciTx.getExternalConflictWarning`. Never commit them silently.
- Re-read the section immediately before a read-modify-write.
- Validate with `src/lib/validate.ts` before staging. Enforce router-protecting rules in the lib,
  not only in the UI.
- Reload only the affected service (`network`, `wireless`, `firewall`, `dnsmasq`), never a blanket restart.

## 3. Anti-lockout (configs in `uciTx.RISKY_CONFIGS`: network, wireless, firewall, dhcp, uhttpd, rpcd)
1. Show the before/after diff (`fetchPendingDiffs`) before applying.
2. Apply via `applyPendingChanges` (`uci apply` with `rollback: true` + timeout). Call `uci confirm`
   only after contact is re-established (`confirm.ts`). Verify parameter names on the target release.
3. `mgmtGuard.ts`: block zero-management states. Extra-confirm LAN IP changes, removing the last LAN,
   changing the management zone, disabling the admin's radio/SSID, and bridge/VLAN ports in use.
4. The UI detects failure after apply (probe) and shows rolled back / failed honestly.

## 4. ACLs
- `flux.json` holds both `flux` and `flux-readonly`. Add only what is used, and justify each grant.
  Readonly never gets credential configs (wireless keys, PPPoE, WireGuard private keys).
- Verify with `scripts/acl-probe.sh <container>` (allow + deny).

## 5. Mock parity
Every new or changed ubus method, UCI section/option or `file.*` path gets matching stateful
behavior in `src/lib/mockUbus.ts` and `tests/helpers/mockRouter.ts`, with real error codes (`flux-testing`).
