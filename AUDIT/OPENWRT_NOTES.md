# OpenWrt release notes affecting Flux

Compare against this file at session start (`openwrt-release-check`). Newest entry last.

## 2026-12-14: 25.12.6 (baseline entry)
- **Source read:** https://downloads.openwrt.org/ (HTTP 200).
- **Current stable:** OpenWrt **25.12.6**, released 2026-10-18 (archive lists 25.12.0–25.12.5).
- **Old stable:** 24.10.8, released 2026-07-24, "considered outdated but will still receive limited
  security and bug fixes for some time". No EOL date on that page. Flux supports 25.12+ only.
- **Newer:** no 26.x and no RC listed. Only development snapshots.
- **Release notes / Known issues for 25.12.6: NOT READ.** openwrt.org serves a bot-protection page
  (Anubis) to automated fetches. **Action for the user:** paste the rpcd, ubus, uhttpd, rpcd-mod-luci,
  netifd, wireless/hostapd, firewall4, dnsmasq/odhcpd, apk and "Known issues" items from
  https://openwrt.org/releases/25.12/notes-25.12.6, and they will be recorded here.
- **Verified API facts recorded this session** (openwrt-25.12 `libs/rpcd-mod-luci/src/luci.c`):
  - `luci-rpc.getHostHints` → per MAC `{ ipaddrs[], ip6addrs[], name? }`.
  - `luci-rpc.getDHCPLeases` → `{ dhcp_leases[], dhcp6_leases[] }`. IPv6 entries carry `ip6addr`,
    `ip6addrs[]` (with `/prefix`), `hostname?`, `duid?`, `iaid?`, `expires`, and `macaddr` **only when
    it can be derived from the DUID**.
  - These methods live in the C plugin (rpcd-mod-luci), not in `share/rpcd/ucode/luci`.
- **Backlog impact:** none known until the release notes are read.
