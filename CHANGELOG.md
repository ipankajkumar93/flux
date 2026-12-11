# Changelog

All notable changes to Flux will be documented here under `[Unreleased]` and promoted on each tagged release.

## [Unreleased]

### Fixed
- **Session expiry with several requests in flight** no longer signs the user out and drops unsaved edits; concurrent denials share one session probe and show the re-login dialog.
- **"Keep" after a rollback** no longer reports success. Keep now confirms with the router first; if the router has nothing left to confirm (it already rolled back) the screen reloads the router's real settings instead of marking them saved. A failed confirm request keeps the countdown running so Keep can be retried.
- **Rollback countdown** follows the wall clock, so a throttled background tab cannot show time the router no longer has.
- **Rollback timer margin**: the router's rollback timer is now `ROLLBACK_MARGIN_S` (20 s) longer than the countdown shown in the UI, so a Keep that lands at the last second is not undone. Router-side recovery after a lockout takes up to 20 s longer.
- **Revert scope**: a rollback only reverts the configs that flow applied, not edits another session (e.g. LuCI) has staged. A failing staged edit only reverts its own burst of edits, not changes another screen left pending.
- **Pending-change checks fail closed**: if `uci changes` cannot be read, Flux now warns or refuses instead of assuming nothing is pending.
- **ChangesBar apply** now uses a rollback window for `dhcp`, `uhttpd` and `rpcd` too, and reverts only the configs it applied.
- **HTTPS redirect**: turning it on needs an `https://` page and an HTTPS listener, and applies with a rollback window.
- **SSH**: authorized keys are written before the password-login setting changes, a failed key write aborts the save, and password login cannot be turned off without a key.
- **DHCP pool** on LANs wider than /24 keeps its real address block; an explicit `0` is no longer shown as the default.
- **Batch ubus calls** match replies by id only; a missing or whole-batch error reply is now an error. A non-JSON `/ubus` reply is no longer reported as "router unreachable". IPv4/CIDR validation rejects leading zeros.

### Known Limitations
- A timed-out `uci apply` (with rollback) is reported as "outcome unknown"; the router undoes it by itself if it did apply.
- Pending-edit detection compares by config file, so Flux staging in the same file as a LuCI edit hides it.
- A DHCP pool that crosses a /24 boundary on a wide LAN cannot be edited with the last-octet fields.
- Not yet covered by a rollback window: dual-WAN, VPN, IPv6, QoS, DDNS, UPnP and USB applies.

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
