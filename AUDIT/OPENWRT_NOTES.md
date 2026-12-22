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

## 2026-12-21: 25.12.7 (verified from user-pasted official release notes)
- **Source read:** official `https://openwrt.org/releases/25.12/notes-25.12.7` pasted verbatim by user (replaces earlier search-summary note).
- **Critical security fixes directly affecting Flux / default routers:**
  - **`uhttpd` (`/ubus`, enabled by default):**
    - `GHSA-788h-w5m4-j5xv` (**Critical, CVSS 9.8**, unauth): heap corruption in `/ubus` `list` method → demonstrated RCE as root on `25.12.6`.
    - `GHSA-p2hf-3hpj-hfpc` (**High, CVSS 7.5**, unauth): DoS exhausting all CGI/Lua/ucode script slots; new option `max_requests_per_source` (default `ceil(max_requests/2)`, `0` disables).
    - `GHSA-8m22-f4hp-hpp4` (**Low, CVSS 3.7**, unauth): heap over-read in `/ubus` `list` with non-string parameter.
    - New self-signed certs use **ECC P-384** (was P-256).
  - **`ddns-scripts` (optional, Flux supports it):** `GHSA-69pg-g68q-w734` (**Critical, CVSS 9.0**): crafted DNS TXT record → RCE as root.
  - **`pbr` (optional, Flux supports it):** `GHSA-m288-p5wf-f8fq` (**High, CVSS 8.8**): delegated LuCI user RCE via interface device name; fixed in `pbr 1.2.4`.
  - **`usteer` (installed by `flux-mesh`):** `GHSA-3367-p84m-h68p` (**Moderate, CVSS 6.5**): single unauth LAN UDP packet → ~4 GiB OOB copy crash.
  - **`iwinfo` (used by `rpcd` & Flux Wi-Fi/Channel Scanner):** `GHSA-43f3-wqwg-9588` (**Moderate, CVSS 5.7**): Wi-Fi scan with ≥324 networks → stack buffer overflow in `rpcd`.
  - **`ustream-ssl` / `uclient-fetch` (used by Flux `notify`, `adopt`, `update`):** `GHSA-w2jm-pvcf-5gwp` (**Moderate, CVSS 5.9**): sent HTTP request (credentials/headers/POST) before aborting on TLS hostname mismatch.
  - **`procd`:** `GHSA-prm4-4v9v-r56r` (**High, CVSS 7.0**) & `GHSA-mj72-jhc6-x82j` (**Moderate, CVSS 6.7**): hotplug sandbox escapes to root.
  - **`hostapd` / `wpa_supplicant`:** fixes unauth cross-radio disconnect bypass (even with PMF/802.11w), advisories `2026-2`–`2026-5` (RADIUS, encrypted 802.11s AMPE, WPA3-H2E SAE commit, PMKSA reuse), 64-char PSK 1-byte overflow in ucode auth handler, crash on config reload (e.g. TX power change), and BSS-TM / `"Unexpected Link measurement report"` noise with `usteer`.
  - **`dropbear` 2026.95:** `CVE-2026-146431` (ECDSA enabled by default again with P-384 host key), **`/etc/dropbear/authorized_keys` group/world-writable permission check restored** (check Flux SSH key writes preserve `0600`).
  - **`dnsmasq` 2.93 backports:** `CVE-2026-93007` (TCP DoS), `CVE-2026-93008` (split-DNS CNAME cache poisoning), SAD DNS, plus optional `dnsmasq-full` DNSSEC/DHCPv6 CVEs.
  - **`odhcpd`:** `GHSA-qpq7-cgh5-85q3` (High 7.1, DNR option) & `GHSA-87q4-p8hw-cwp8` (Low 3.1).
  - **`busybox`:** `CVE-2026-88833` (`udhcpc` crash), `tar` symlink/hardlink traversal (`CVE-2026-26157`, `26158`, `108119`), `nslookup`/`awk` OOB reads, DHCP option 119.
  - **`Mbed TLS` 3.6.8**, **`OpenSSL` 3.5.10**, **`musl` `CVE-2026-107891`**, **`zlib` 1.3.2**, **`ca-certificates` 20261130** (drops emSign ECC Root CA - G3), **`linux` 6.12.122**, **`mac80211` 6.18.67**, **`libubox` `GHSA-r59q-rcp6-w5j2`**.
  - **Other optional packages Flux surfaces:** `miniupnpd` (`CVE-2026-5720`), `luci-app-mwan3` (RO interface toggle), `OpenVPN` 2.7.10, `curl` 8.23.0.
- **Direct Flux wins & compatibility notes:**
  - **`px5g-mbedtls` IPv4 SAN fix:** self-signed HTTPS certs generated for IP access (`flux-full` / `91-flux-https` / `U-TD13` pinned HTTPS) now encode IPv4 SANs properly.
  - **`ucode` FD leak fix (`#24598`, `#27149`):** fixes `"No file descriptors available"` on firewall reloads and `rpcd` FD leaks on every reload.
  - **`uclient-fetch` GitHub header fix:** large HTTP response headers from `github.com` work again (helps Flux update checks / install script).
  - **`cronloglevel` default is now `7`** (normal logging) — matches earlier noisy `crond` err-level log complaints on `25.12.6`.
  - **`mt76` / `mt7915`:** 4-way handshake stall fixed; MediaTek **MT7530/MT7531** VLAN-aware bridge PVID fix (`#18576`); MediaTek bridged PPE accounting UAF fix; **airoha** RX ring fix.
  - **`sysupgrade -o`** keeps changed package conffiles again; old `type 'bridge'` + `option device` interfaces preserved.
  - **Known issues:** `Zyxel EX5601-T0` WAN renamed `eth1` → `wan`; `SQM CAKE MQ` (`cake_mq`) throughput issue (`#22344`).
- **Action items for Flux (to verify/check):**
  1. Re-run `flux-plugins` tests against `ghcr.io/openwrt/rootfs:x86_64-25.12.7` once published (especially `acl-probe.sh` and `uhttpd /ubus` with `max_requests_per_source`).
  2. Check Flux's SSH `authorized_keys` writer sets `0600` (since `dropbear` 2026.95 enforces permissions again).
  3. Revisit `flux-full` / `91-flux-https` cert note on `25.12.7` (`px5g-mbedtls` IPv4 SAN fix + ECC P-384).
  4. Verify `uhttpd.main.max_requests_per_source` doesn't throttle Flux's parallel `/ubus` calls on page load (default is `ceil(max_requests/2)` — usually `ceil(3/2) = 2` on stock `max_requests=3`).
  5. Note `cronloglevel=7` fix in `ConfigHealth` / `Doctor` if still relevant.
- **Action items checked 2026-12-22 (all VERIFIED on `ghcr.io/openwrt/rootfs:x86_64-25.12.7`):**
  1. `scripts/test/plugin-checks.sh` on 25.12.7: **PASSED**, 50 checks (3 pre-existing KNOWN defects, TECH_DEBT U-TD8a). Test-script image defaults bumped to 25.12.7 (SDK `ghcr.io/openwrt/sdk:x86_64-25.12.7` exists). `acl-probe.sh` not re-run.
  2. `authorized_keys` is written with `mode: 0o600` (`src/lib/system.ts`): satisfies dropbear 2026.95's restored permission check. No change.
  3. HTTPS: Flux never generates certs (uhttpd + px5g do); `91-flux-https` only turns on the redirect. P-384 and the IPv4 SAN fix need no Flux change.
  4. `max_requests_per_source` (`-W`, default ceil(max_requests/2)): **does not apply to `/ubus`**: 6 parallel 2-second `/ubus` calls from one address finished together in 2 s, with the default and with `0`. Flux uses no CGI except cgi-io uploads/downloads (one at a time). No change.
  5. Flux never sets `cronloglevel`. No change.
  6. `/ubus` `list` (the patched method) answers Flux's `[session, pattern]` calls as before (`*`, exact name, `prefix.*`).
  7. SQM: Flux creates queues with `qdisc cake`, never `cake_mq`, so known issue #22344 does not affect Flux-made queues.
- **Done in U-PKG-UPDATES (2026-12-22):** package updates per router (add-ons only) and an on-request latest-release check. Was: warn when installed optional packages have security updates (Flux's update check only covers flux/flux-full/flux-mesh; ddns-scripts, pbr < 1.2.4 and usteer had advisories), and warn when the router runs an OpenWrt release older than the latest.
