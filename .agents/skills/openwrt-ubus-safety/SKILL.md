---
name: openwrt-ubus-safety
description: >-
  OpenWrt ubus, rpcd ACL, UCI staging, anti-lockout rollback, and validation rules.
  Use whenever modifying backend RPC modules (src/lib/*), ubus session/error handling,
  UCI config read/write logic, validation rules, or openwrt/files/usr/share/rpcd/acl.d/flux.json.
---

# OpenWrt Backend, UCI & Anti-Lockout Safety

Apply these rules (`AGENTS.md` §3–§5) to every change touching router state or `ubus` calls.

## 1. Transport, Staging & Service Reloads
- Use native `ubus`/UCI calls (`uci`, `network`, `network.interface`, `network.wireless`, `iwinfo`, `system`, `rc`) instead of `file.exec`.
- Never build shell strings from user input or request generic `exec` / wildcard ACLs.
- Follow **Stage → Check Concurrent Edits → Validate → Commit → Apply** strictly:
  - Call `uci changes` before staging; surface third-party (e.g. LuCI) pending edits instead of silently committing them.
  - Re-read target UCI sections immediately before read-modify-write.
  - Reload only affected services (`network`, `wireless`, `firewall`, `dnsmasq`), never blanket restarts.
- Treat every `ubus` reply as untrusted: handle missing fields, `UBUS_STATUS_*` codes, timeouts, and partial failures.
- Authenticate via `session login` and send `ubus_rpc_session` on all calls (`00000000000000000000000000000000` is strictly for login). On `UBUS_STATUS_PERMISSION_DENIED`, trigger re-authentication rather than blind retries (`src/lib/ubus.ts`).

## 2. Strict Validation (UI + Backend Rules)
Validate before staging or applying (`src/lib/validate.ts`):
- UCI section names: `[a-z0-9_]` only.
- Interface / device names: max 15 chars (`IFNAMSIZ`).
- VLAN ID: integer `1–4094`; prevent duplicate VLAN IDs / overlapping subnets.
- SSID: `1–32` UTF-8 bytes; avoid breaking duplicates.
- WPA PSK: `8–63` printable ASCII chars or `64` hex chars.
- IPv4 / IPv6 / CIDR / netmask / MAC: valid syntax and subnet consistency.

## 3. Mandatory Anti-Lockout & Rollback
For **any** change to `network`, `wireless`, `firewall`, `dhcp`, `uhttpd`, or `rpcd`:
1. Use apply-with-rollback (`uci apply` with `rollback: true` + timeout) and call `uci confirm` only after re-establishing contact (`src/lib/confirm.ts`). Verify exact parameter names on the target release.
2. Detect the active management path (interface/IP/zone/radio carrying the current session).
3. Block zero-management states (e.g., deleting all LAN access) and require explicit extra confirmation before changing LAN IP, removing the last LAN interface, switching the management zone, disabling the active management radio/SSID, or modifying bridge/VLAN ports in use.
4. Surface a before/after UCI diff of staged changes prior to apply.

## 4. Least-Privilege `rpcd` ACLs & Secrets
- Maintain strict allow-lists in `openwrt/files/usr/share/rpcd/acl.d/flux.json` for both `flux` and `flux-readonly` (dashboards/status/logs only; no credential configs like `wireless` keys, PPPoE passwords, or WireGuard private keys).
- Never log or expose passwords, PSKs, or `ubus_rpc_session` tokens. Mask PSKs by default.
- Verify any ACL change with `scripts/acl-probe.sh <container>` (allow + deny probes) on target OpenWrt rootfs images.

## 5. Mandatory Mock Parity & Comprehensive Tests
- Whenever adding or changing backend capabilities (`src/lib/*`, `ubus` methods, `uci` sections/options, or `file.*` paths), **always update `src/lib/mockUbus.ts`** so the mock demo stays stateful and complete.
- **Always write comprehensive test cases in `tests/*.test.ts`** (using `tests/helpers/mockRouter.ts`) covering normal paths, validation boundaries, `ubus` errors/timeouts, rollback, and concurrent staged changes, and verify via `npm test`.
