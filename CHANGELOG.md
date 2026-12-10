# Changelog

All notable changes to Flux will be documented here under `[Unreleased]` and promoted on each tagged release.

## [Unreleased]

### Changed
- **Console UI** (inspired by UniFi's console patterns): dark-first theme with a matching light theme (a saved light choice is respected), 44px top bar, 52px icon rail with tooltips (the phone drawer keeps its labels), flat hairline panels, medium-weight type, and colour reserved for meaning (status text, download blue, upload purple). Inter (Latin subset, 48 KB, SIL OFL) is bundled locally; no network fonts.
- **Dashboard**: the six summary cards became one gateway summary column (router, link counts, system rows, Internet block, Speed Test and Network Doctor shortcuts, Wi-Fi / Devices / Security), with the same data and destinations.
- **Accessibility**: WCAG AA text contrast fixed across both themes (status text, placeholders, buttons, sign-in panel).
- **Website**: same palette, simpler feature list and comparison table; gallery screenshots regenerated from the demo build.

### Added
- **Internet Activity graph** on the dashboard: Live (samples the existing 5 s WAN poll while the page is open), 24h and 7d from `vnstat` 5-minute and hourly series (the same `vnstat --json` call Usage History uses; no new ACL entries), hover readout, and a WAN health bar from the `flux.monitor` outage log.

### Fixed
Found by running Flux against OpenWrt 25.12.6 (x86/64) rootfs containers; ACL and clock fixes also checked on 24.10.5.
- **Revert / rollback no longer comes back.** rpcd's `uci rollback` (and its own timer) restores the old files *and* puts the rolled-back edits back into the session's staging area. Flux now discards them after Revert now or an expired countdown, so the screen re-reads the router's real values and the next Apply cannot silently re-apply a reverted change (previously it did, with a warning blaming "LuCI or another session").
- **Router clock** in Administration: uses `luci.getUnixtime` (25.12) and falls back to `luci.getLocaltime` (24.10); 25.12 removed the old name, so the clock never showed.
- **rpcd ACL**: `file.stat` is gated by the `list` permission, not `stat`, and rpcd also checks the symlink target, so tool detection was refused for every login limited to the `flux` group. Grants now use `list`, plus `/bin/busybox` for BusyBox applets (`ping`, `nslookup`, `dmesg`, `traceroute`). Added read-only `service list` and `/www/cgi-bin/luci`. No new write or exec grants.
- **Routers without Wi-Fi** (common on x86): Wireless, Guest, IoT and Channel Scanner show a neutral "no Wi-Fi radios" panel instead of a red read error; Network Doctor reports "wired only" instead of a warning; the dashboard shows "Not available" instead of "0/0 radios".
- **Services**: scripts with no background process (e.g. `firewall`, `boot`) show "No background task" instead of "Stopped", offer Restart, and no longer count against "running".
- **Network Doctor** ignores the two routine BusyBox messages logged at error level on every router (`crond … started`, `passwd: password … changed`).
- **LAN** and **Port Forwarding** show what will change (before → after) before anything is committed; port forward add / edit / pause / remove now use the rollback timer, and ✕ asks before removing.
- **"Open LuCI" link**: LuCI answers `HEAD` with 403 even when installed, so the link never appeared and a 403 was logged; Flux now checks for `/www/cgi-bin/luci` over ubus.
- **Dashboard**: long firmware names end with "…" (with the full name on hover) instead of being cut at the start; devices with an unknown connection type are counted under "Other"; dropdown arrows no longer overlap the selected text.

### Known Limitations
- Wi-Fi, VLAN/bridge, USB, firmware flashing, backup/restore and package installs were not exercised in the containers (no radios; netifd could not create `br-lan` inside the container).
- 24h / 7d graphs need `vnstat` 2.x monitoring the WAN interface; without it the graph offers a link to set up usage history. The Live view resets on page reload.
- No latency line yet: the only latency source is the `flux.monitor` probe, which records outage events, so it is not polled from the page.

## [0.1.0] - 2026-12-07

### Supported OpenWrt Release
- **Minimum & Primary Target**: **OpenWrt 25.12.x** and newer (`apk` package manager, `fw4`/nftables, `rpcd`/`uhttpd`, DSA + `swconfig`).

### Highlights
- **Overview & Devices**: Network Map with physical link speeds (`100M`, `1GbE`, `2.5GbE`, `10GbE`), Devices drawer, static DHCP leases, per-device internet blocking, Wi-Fi kick, Wake-on-LAN, and `⌘K` command palette.
- **Wi-Fi, Mesh & Segments**: Multi-band / All-Bands SSID management, Guest Network, Channel Scanner, Access Point / Repeater modes, `flux-mesh` (`dawn` + `umdns`), and isolated VLAN + Wi-Fi **Network Segments**.
- **WAN, LAN & Traffic**: WAN (`DHCP` / `PPPoE` / `Static` / VLAN), Dual-WAN (`mwan3`), DDNS, IPv6, LAN/DHCP/DNS, interface controls, live throughput monitor, `vnstat2`/`nlbwmon` history, and CAKE SQM QoS.
- **Security & VPN**: `fw4` zone matrix & flow offloading, traffic rules, port forwarding, DMZ, UPnP, Adblock/BanIP, weekly parental schedules, WireGuard server/client/QR, OpenVPN, policy routing (`pbr`), and Tailscale.
- **System, LEDs & Safety**: Full **LED Configuration** (Night Mode, triggers, `netdev` interval/modes, LuCI-style Device selector), USB SMB/DLNA, Services/Cron, Software (`apk` + self-updater), Firmware/Backup, Diagnostics, `flux-readonly` support, external LuCI conflict checks, and timed anti-lockout auto-rollback.
- **Packaging & Demo**: OpenWrt 25.12 `.apk` SDK pipeline (`flux`, `flux-full`, `flux-mesh` with clean `postrm` uninstall), one-line `install.sh`, and static GitHub Pages mock UI demo (`/demo/`).

### Known Limitations
- Multi-router mesh roaming, multi-WAN failover, and live radio/switch edge cases vary by hardware driver and should be validated on target `25.12+` routers alongside `scripts/test/` containers.
