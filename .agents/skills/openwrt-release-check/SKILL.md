---
name: openwrt-release-check
description: >-
  Session-start OpenWrt release check and Plan-First protocol for Flux. Use once at the start of a
  session that will change code or router state, and when planning any network, wireless, firewall,
  DHCP, auth or packaging change. Compares the latest OpenWrt release against AUDIT/OPENWRT_NOTES.md,
  confirms the target device release, checks `uci changes`, and outputs the Plan-First block.
---

Pointer: read and follow `.claude/skills/openwrt-release-check/SKILL.md` (single source of truth). No git, ever.
