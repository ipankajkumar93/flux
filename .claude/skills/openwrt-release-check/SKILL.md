---
name: openwrt-release-check
description: >-
  Session-start OpenWrt release check and Plan-First protocol for Flux. Use once at the start of a
  session that will change code or router state, and when planning any network, wireless, firewall,
  DHCP, auth or packaging change. Compares the latest OpenWrt release against AUDIT/OPENWRT_NOTES.md,
  confirms the target device release, checks `uci changes`, and outputs the Plan-First block.
---

# OpenWrt release check + Plan First

Baseline rules live in `openwrt-ui-quality`. This skill covers only session start and planning.

## 1. Release check (cheap when nothing is new)
1. Check the latest OpenWrt release on the web (openwrt.org releases/notes, downloads.openwrt.org,
   tags in the web view of the source repo). Don't clone. No web access → say so and ask the user.
2. Compare with `AUDIT/OPENWRT_NOTES.md` (create it if missing). Nothing new → continue.
3. New release → read only its notes. Record changes that affect Flux (ubus/UCI schema, renamed
   options, packages, rpcd/uhttpd/netifd/fw4/wireless changes, security fixes) with date + version
   in OPENWRT_NOTES.md, and add the affected items to the backlog in `AUDIT/STATE.md`.
4. Supported: **25.12+ and apk only**. The UI shows "unsupported version" below 25.12.

## 2. Target device
If a device is involved: `ubus call system board` (release.version, target, board_name). Otherwise
ask the user. Don't assume. Before staging any UCI change on a device, check `uci changes` and
surface anyone else's pending edits (e.g. LuCI) instead of committing them.

## 3. Runtime detection (within 25.12+)
Detect at runtime, never by version string: available ubus objects/methods (`ubus -v list`,
`capabilities.ts`), the installed `wpad` variant (SAE/802.11r), optional packages.
Switch model: DSA (`config device`/`bridge-vlan`) or swconfig (`switch_vlan`), detected at runtime
(both are supported on 25.12). fw4/nftables is the only firewall.

## 4. Plan First (output before code)
Goal (smallest change) · files to change · ubus calls + UCI sections touched · compatibility note ·
failure modes · rollback/recovery (rollback timer, `uci revert`, failsafe) and how the UI detects
failure after apply · test plan (unit, mock, HIL rows).

**Approval gate:** wait for the user's explicit approval before editing on network, wireless,
firewall, DHCP, auth or packaging tasks, and whenever the task is ambiguous.
