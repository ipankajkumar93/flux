# Changelog

All notable changes to Flux will be documented here under `[Unreleased]` and promoted on each tagged release.

## [Unreleased]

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
