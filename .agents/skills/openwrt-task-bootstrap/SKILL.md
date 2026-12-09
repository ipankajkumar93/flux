---
name: openwrt-task-bootstrap
description: >-
  Mandatory startup checklist and planning protocol for EVERY OpenWrt / Flux task.
  Use immediately at the beginning of every session or task before writing code or
  touching router state: determines target OpenWrt release, checks release notes,
  detects pending UCI changes, writes a Compatibility note, and outputs a Plan First
  proposal.
---

# OpenWrt Task Bootstrap (Mandatory First Step)

Run this workflow at the start of **every task** before modifying code or router config.

## 1. Re-read Core Non-Negotiables
Confirm compliance with `AGENTS.md` §0–§2:
- Act as lead OpenWrt engineer + lead front-end engineer. Correctness and recoverability outrank speed and features.
- **No unverified claims**: label anything not run, read from installed schema/source (`ubus -v list`, `/usr/share/rpcd/acl.d/`, `/etc/config/*`), or checked in official target-release docs as `UNVERIFIED`.
- **Never invent** a `ubus` object, method, parameter, UCI section, or UCI option. If unconfirmed on the target release, stop and say so.
- **Never touch LuCI files/configs** or default `uhttpd` settings beyond what Flux strictly requires.
- **Ask first** if ambiguous or outside documented scope.

## 2. Determine Target OpenWrt Release & Compatibility Note
1. Determine target release via `ubus call system board` (`release.version`, `release.target`, `board_name`) when connected to a target; otherwise **ask the user** — never assume.
2. Check current stable and previous stable series on `openwrt.org` (releases page, `notes-<ver>`, `changelog-<ver>`, "Known issues").
   - If web access is unavailable or blocked, explicitly tell the user and ask them to paste the relevant release notes. Do not rely on memory.
   - Re-verify the Dec 2026 baseline every time (`25.12.x` uses `apk`; `24.10.x` reached EOL Sept 2026).
3. Inspect release notes for breaking changes, deprecations, renamed UCI options/packages, `rpcd`/`ubus`/`uhttpd`, `netifd`/`wireless`, firewall (`fw4`), and package manager changes.
4. Plan runtime feature detection (never version-string hardcoding):
   - Package manager: `apk` vs `opkg`
   - Firewall: `fw4` / nftables only (no `iptables` assumptions)
   - Network model: DSA (`config device` + `config bridge-vlan`) vs legacy swconfig (`switch_vlan`)
   - Wireless: installed `wpad` variant (`sae` / WPA3, `802.11r`, etc.)
   - Available RPCs via `ubus list` / `ubus -v list`

## 3. Check Concurrent Staged State
Before planning UCI edits, inspect `uci changes` (via `ubus` or router CLI if live) to ensure pending LuCI edits from another session won't be silently committed or overwritten.

## 4. Mandatory Plan-First Output (Before Any Code)
Present a concise plan containing all 7 items from `AGENTS.md` §9.1:
1. **Goal** (smallest change that solves the task — no drive-by refactors)
2. **Files to change**
3. **ubus calls & UCI sections touched**
4. **Compatibility note** (supported releases, relevant release-note impacts, runtime feature-detection strategy)
5. **Failure modes** (what can go wrong)
6. **Rollback & recovery plan** (apply-with-rollback timer, `uci revert`, failsafe mode, post-apply failure detection)
7. **Test & mock plan** (`src/lib/mockUbus.ts` parity update, comprehensive feature/edge-case tests in `tests/*.test.ts`, contract, target VM/container, failure paths, manual checklist)

> **Approval gate**: Stop and wait for explicit user approval before editing code on risky tasks covering **network, wireless, firewall, authentication, or packaging**.
