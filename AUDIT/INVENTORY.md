# Flux inventory (Phase 0, 2026-12-14)

Built once. Later phases look things up here instead of re-scanning the repo. Generated tables
(backend calls, routes) are at the bottom. Regenerate them with the scripts named there.

## 1. Baseline metrics (as-is, no code changed)
| Check | Result |
|---|---|
| `npm run build:gz` | ✅ OK. 88 files, **1432.1 KB raw → 491.3 KB gzip**. Largest gz chunks: Shell 123.4 KB, Beacons 43.9 KB, index 34.1 KB, Segments 14.6 KB, CSS 14.0 KB |
| `tsc --noEmit` (current tsconfig: `strict` only) | ✅ 0 errors |
| `svelte-check` | ✅ 0 errors, 0 warnings, 359 files |
| tsc with the baseline's extra flags (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`) | ❌ **210 errors** (report only; Phase 1) |
| ESLint | ⚠️ not configured |
| `any` usage | 601 in `.ts` (excl. mock), 125 in `.svelte`. 0 `@ts-ignore`/`@ts-expect-error` |
| `npm test` (node:test via esbuild) | ✅ 272/272 |
| `npm audit` | 1 high (`vite` ≤6.4.3), 3 moderate (`@sveltejs/vite-plugin-svelte` ≤5.0.0, its inspector, `esbuild` ≤0.24.2). **All dev-time build tooling, nothing in the shipped bundle.** Every fix is a major upgrade (vite 8.4.3, plugin-svelte 7.3.3) → Phase 1 |
| Runtime dependencies | **0** (all 6 packages are devDependencies) |
| Packages with install scripts | `esbuild`, `fsevents` (both expected; neither touches git or hooks) |
| Components/screens > 300 lines | **26** (largest: `ApDetailPage` 2535, `Beacons` 1763, `NetworkMap` 1102, `SegmentWizard` 958, `Wireless` 924) → Phase 4 |

## 2. Architecture & state
- **Transport:** `src/lib/ubus.ts`: JSON-RPC to `POST /ubus`, batch calls, 15 s default timeout, reads retried once, writes never retried.
- **Session:** `session.login` with the null session, then `ubus_rpc_session` on every call. The session ID is stored in **sessionStorage** (`flux-session`, validated `^[0-9a-f]{32}$`), with a keep-alive timer. `PERMISSION_DENIED` is split into session expiry (→ `ReloginModal`) and a genuine ACL denial (session kept). `restoreSession` runs on load. The read-only role is detected from ACLs.
- **UCI writes:** stage → `uciTx` diff (secrets masked) → `applyPendingChanges` / `applyWithVerifiedConfirm` (rollback for `RISKY_CONFIGS` = network, wireless, firewall, dhcp, uhttpd, rpcd) → `confirm.ts` lifecycle (settle time, consecutive probes, Keep / Revert, NO_DATA = already rolled back). Concurrent LuCI edits are detected via `uci changes`.
- **Management guard:** `mgmtGuard.ts` (`assessLanRisk`, `assessWirelessRisk`).
- **State:** Svelte stores in `src/lib/stores.ts`, `capabilities.ts`, `confirm.ts` (`confirmState`), `nodeNames.ts`, `screenCache.ts` (last-session snapshot, cleared on logout), `unsaved.ts`.
- **Mock:** `src/lib/mockUbus.ts`, gated by `MOCK_ENABLED` (`VITE_MOCK` / dev). Verified absent from the production bundle.
- **Plugins:** `public/plugins/*` (ping, mesh) mounted by `PluginHost.svelte`. They render template-string HTML through a manual `esc()`.

## 3. rpcd ACLs (`openwrt/files/usr/share/rpcd/acl.d/`)
| Role / file | Grants |
|---|---|
| `flux` (flux.json) | 21 read / 14 write ubus objects, no wildcard methods. UCI read+write on 24 named configs (no `rpcd`/`luci`). 32 file-read and 68 file-write entries, incl. **59 `exec` entries, each pinned to fixed arguments** (init.d reloads, apk, sysupgrade -b/-r, firstboot -y, reboot, ping/traceroute/nslookup with `[!-]*`, tailscale, wg, nlbw, vnstat, etherwake) |
| `flux-readonly` (flux.json) | 16 read ubus objects, UCI read `system` only, no file access, no writes |
| `flux-segments.json` | segment-specific grants (not expanded here) |
| `flux-mesh-public.json` (files-mesh) | mesh pairing endpoints (not expanded here; Phase 2 mesh review) |

## 4. Packaging (apk)
- `openwrt/Makefile` (release CI, PKG_VERSION 0.1.0): `flux` (uhttpd, uhttpd-mod-ubus, rpcd, rpcd-mod-file, rpcd-mod-luci, ucode, ucode-mod-fs, ucode-mod-rtnl), `flux-full` (+iwinfo, rpcsys, px5g, cgi-io, etherwake), `flux-mesh` (+usteer, umdns). Each has a postrm.
- `openwrt/upstream/Makefile`: **draft** for the official feed (PKG_VERSION 0.1.9, pinned tarball, prebuilt dist).
- uci-defaults: `90-flux` (sets `uhttpd.main.ubus_prefix=/ubus`, reloads uhttpd, enables the connectivity probe), `91-flux-https`, `92-flux-mesh`.
- rpcd helpers: `flux.clients`, `flux.monitor` (core); `flux.mesh`, `flux.ap` (mesh).
- **LuCI fallback:** Flux lives at `/www/flux/` plus `/www/flux-home.html`. LuCI stays at `/cgi-bin/luci`.

## 5. Critical-path test coverage (characterization)
The baseline asks for characterization tests on 7 paths. All 7 already have **behaviour** tests that call the real lib functions against a mock router, so no duplicates were added:
| Path | Existing tests |
|---|---|
| Login (admin vs read-only) | `ubus-auth-tx.test.ts:55`, `ubus-safety-failures.test.ts:22`, `ubus-contract.test.ts:18` |
| Session expiry | `ubus-safety-failures.test.ts:63,87`, `ubus-auth-tx.test.ts:136` |
| Interface edit (LAN/WAN) | `network-lan-wan.test.ts:137,175,539,579,613` |
| Wireless edit | `wireless-mesh-ap.test.ts:60,427,506` |
| Firewall rule / port forward | `security-devices-vpn.test.ts:61`, `ubus-auth-tx.test.ts:286` |
| DHCP static lease | `security-devices-vpn.test.ts:22`, `security-hardening.test.ts:201` (rollback + confirm) |
| Save / apply / rollback | `ubus-safety-failures.test.ts:173,206,240`, `ubus-contract.test.ts:135,239,273`, `security-hardening.test.ts:111,354,371,462` |
Gap: no recorded ubus **contract fixtures per release** beyond `ubus-auth-tx.test.ts:81` (25.12 interface dump + uci changes).

## 6. Red flags (listed, not fixed)
| # | Severity | Where | Finding |
|---|---|---|---|
| R1 | **FIXED (U-R1)**: moved to URL fragment; plain-HTTP hand-off kept on purpose | `src/lib/confirm.ts:336-347`, `src/lib/ubus.ts:23-38` | The live rpcd session ID travels in a URL (`?flux_sid=`) when the LAN IP or scheme changes. It is stripped with `replaceState`, but it's the full admin session (the code comment says "one-time", which is wrong), possibly over plain HTTP, and it can land in browser history. Baseline: no tokens in URLs |
| R2 | Medium | `openwrt/files/usr/share/rpcd/acl.d/flux.json` | Open-ended exec args: `tailscale set *` (any flag, e.g. exit-node/ssh), `apk add [!-]*` / `apk del [!-]*` (any package, incl. removing rpcd/uhttpd/luci), `ether-wake -i *` |
| R3 | Medium | `public/plugins/mesh/mesh.js`, `public/plugins/ping/ping.js` | HTML built with template strings + `innerHTML`. Safety relies on a manual `esc()` at every interpolation (attacker-controlled names/IPs) |
| R4 | Medium | 42 `file.exec` call sites (`src/lib/*`) | AGENTS.md prefers native ubus over `file.exec`. Several have ubus equivalents (`rc.init` for init.d reload/restart, `system.reboot`). ACL-pinned, so not a vulnerability; a consistency/least-privilege item |
| R5 | Medium | `src/screens/Beacons.svelte:155-254,918,1729`, `src/screens/AccessPoint.svelte:32-47` | Hardcoded `192.168.1.x` defaults/fallbacks instead of values derived from the router's LAN |
| R6 | Low | `openwrt/files-mesh/usr/libexec/rpcd/flux.mesh:424`, `etc/uci-defaults/92-flux-mesh:46` | **opkg** fallback branches (pre-25.12) |
| R7 | Low — **DECIDED: keep** (both DSA and swconfig supported; baseline updated) | `src/lib/vlanAdapters.ts`, `segmentsModel`, `SegmentPortMap.svelte:40`, `Lan.svelte:720` | **swconfig** support path. 25.12 still ships swconfig targets, so it is not pre-25.12 only. **Decision needed** before removal |
| R8 | Low, **FIXED (U-R8)**: opt-in for new installs | `openwrt/files/etc/uci-defaults/90-flux:19-26` | The router pings **1.1.1.1** every 5 min **by default** (connectivity probe). A third-party contact the owner didn't opt into |
| R9 | Info | — | No login-time OpenWrt version gate (the baseline wants an "unsupported version" message below 25.12). Only `update.ts:94` checks for apk |
| R10 | Info | `openwrt/Makefile` 0.1.0 vs `openwrt/upstream/Makefile` 0.1.9 | Version drift between the two Makefiles |
Not found: `{@html}`, `eval`/`new Function`, console logging of secrets (0 `console.log/debug` in src), hardcoded credentials, mock code in the production bundle, stub "fake success" paths, `@ts-ignore`.

---
## Generated: routes (screen | lines | LuCI breadcrumb | configs)
Regenerate: `node AUDIT/tools/inventory.mjs .` (backend calls); routes table via the snippet in AUDIT/tools/README.md.
| Screen | Lines | LuCI equivalent (from its LuciMap) | Configs |
|---|---|---|---|
| AccessPoint | 561 | Network → Interfaces → lan & Devices → br-lan → Configure; Network → Interfaces → lan → DHCP Server & System → Startup | /etc/config/network, /etc/config/dhcp · /etc/init.d/*, /etc/config/wireless |
| Administration | 418 | System → System (General Settings & Time Synchronization); System → Administration (Router Password & SSH Access) | /etc/config/system, /etc/config/dropbear, /etc/config/uhttpd |
| Beacons | 1763 | Network → Wireless (flux-mesh rpcd); Network → Interfaces & Network → DHCP | network, flux.mesh status / preview_join / join, /etc/config/network / dhcp |
| ChannelScanner | 202 | Network → Wireless → [Selected Radio] → Edit → General Setup (channel) / Scan | /etc/config/wireless (wifi-device) |
| ConfigHealth | 538 | Network → Firewall; Network → Wireless | /etc/config/firewall, /etc/config/wireless, /etc/config/dhcp |
| Ddns | 127 | Services → Dynamic DNS | /etc/config/ddns |
| Devices | 798 | Network → DHCP → Leases; Network → Firewall → Traffic Rules | /etc/config/dhcp, /etc/config/firewall |
| Diagnostics | 172 | Network → Diagnostics |  |
| Dmz | 123 | Network → Firewall → Port Forwards (DMZ) | /etc/config/firewall |
| Doctor | 99 | Status → Overview (or Network → Interfaces / Wireless / Firewall) |  |
| DualWan | 98 | Network → MultiWAN Manager → Interface / Member / Policy / Rule (status: Status → MultiWAN Manager) | /etc/config/mwan3 |
| ExtendWifi | 91 | Network → Wireless → [Radio] → [Client SSID] → Edit; Network → Interfaces → wwan & Network → Firewall → General Settings (Zones: wan) | /etc/config/wireless, /etc/config/network · /etc/config/firewall |
| Firewall | 476 | Network → Firewall → General Settings (Zones); Network → Firewall → Traffic Rules | /etc/config/firewall |
| Firmware | 257 | System → Backup / Flash Firmware | /etc/sysupgrade.conf |
| GuestNetwork | 305 | Network → Wireless → [Radio] → [Guest SSID] → Edit; Network → Interfaces → guest / Devices → br-guest | /etc/config/wireless, /etc/config/network · /etc/config/dhcp, /etc/config/firewall |
| Hub | 54 | **none** |  |
| IotNetwork | 488 | Network → Wireless → [Radio] → [IoT SSID] → Edit; Network → Interfaces → iot / Devices → br-iot | /etc/config/wireless, /etc/config/network · /etc/config/dhcp, /etc/config/firewall |
| Ipv6 | 113 | Network → Interfaces → wan6 → Edit; Network → Interfaces → lan → Edit → DHCP Server → IPv6 Settings | /etc/config/network, /etc/config/dhcp |
| Lan | 819 | Network → Interfaces → lan → Edit → General Settings; Network → Interfaces → lan → Edit → DHCP Server | /etc/config/network, /etc/config/dhcp, netifd (network.interface.*) |
| Leds | 572 | System → LED Configuration | /etc/config/system |
| Mesh | 34 | Network → Wireless → [Radio] → [SSID] → Edit → WLAN roaming; Network → Usteer (luci-app-usteer) | /etc/config/wireless, /etc/config/usteer |
| NetworkMap | 1102 | Status → Overview (edit via Network → Interfaces / Wireless / Switch) |  |
| NetworkProtection | 131 | Services → Adblock; Services → banIP | /etc/config/adblock, /etc/config/banip, /etc/config/https-dns-proxy |
| ParentalControls | 624 | Network → Firewall → Traffic Rules; Status → Firewall (inet fw4 chain flux_bw_forward) | /etc/config/firewall, /etc/config/flux · /etc/nftables.d/flux-bw.nft, /etc/config/firewall on that AP |
| Placeholder | 21 | **none** |  |
| PortForwarding | 323 | Network → Firewall → Port Forwards | /etc/config/firewall |
| Qos | 112 | Network → SQM QoS | /etc/config/sqm |
| Segments | 600 | Network → Interfaces & Interfaces → Devices → br-lan → Bridge VLAN filtering; Network → Wireless & Network → Firewall → General Settings (Zones) / Traffic Rules | /etc/config/network · /etc/config/dhcp, /etc/config/wireless · /etc/config/firewall |
| Services | 250 | System → Startup → Initscripts; System → Scheduled Tasks | /etc/init.d/*, /etc/crontabs/root |
| SetupWizard | 318 | System → System; System → Administration → Router Password | /etc/config/system, /etc/config/network, /etc/config/wireless |
| Software | 770 | System → Software | /etc/apk/* |
| SpeedUptime | 626 | Status → System Log (netifd hotplug); System → Startup / Scheduled Tasks | /etc/hotplug.d/iface/99-flux-wan, /etc/config/flux · /etc/crontabs/root |
| SystemLog | 209 | Status → System Log; Status → System Log → Kernel Log | /proc/net/arp |
| Tailscale | 155 | Services → Tailscale (luci-app-tailscale-community) · System → Startup (tailscale) | /etc/config/tailscale · tailscale CLI |
| TrafficMonitor | 350 | Status → Realtime Graphs → Bandwidth |  |
| Upnp | 118 | Services → UPnP IGD & PCP | /etc/config/upnpd |
| UsageHistory | 266 | Status → Traffic Monitor → Graphs (vnstat, luci-app-vnstat2) · Services → Bandwidth Monitor (nlbwmon) | /etc/config/vnstat · /etc/config/nlbwmon |
| UsbApps | 178 | System → Mount Points; Services → Network Shares | /etc/config/fstab, /etc/config/ksmbd · /etc/config/samba4, /etc/config/minidlna |
| Vpn | 314 | Network → Interfaces → wg0 → Edit (Peers tab); Network → Firewall → General Settings (Zones) / Traffic Rules | /etc/config/network, /etc/config/firewall, /etc/config/openvpn |
| Wan | 337 | Network → Interfaces → ${cfg.iface || ; Network → Interfaces → Devices → [WAN device] → Configure | /etc/config/network |
| Wireless | 924 | Network → Wireless → [Each Radio] → [SSID] → Edit; Network → Wireless → [Selected Radio] → [SSID] → Edit | /etc/config/wireless (wifi-iface), /etc/config/wireless (wifi-device) |

## Generated: backend calls (key | count | first file:line)
Regenerate: `node AUDIT/tools/inventory.mjs .`


### ubus object.method (81)
| Key | Uses | Locations |
|---|---|---|
| `file.exec` | 42 | src/lib/audit.ts:1147, src/lib/bandwidth.ts:132, src/lib/ddns.ts:88, … |
| `file.read` | 19 | src/lib/ddns.ts:56, src/lib/firmware.ts:114, src/lib/monitor.ts:357, … |
| `file.stat` | 3 | src/lib/capabilities.ts:58, src/lib/system.ts:227, src/screens/Administration.svelte:66 |
| `file.write` | 9 | src/lib/bandwidth.ts:128, src/lib/firmware.ts:120, src/lib/monitor.ts:424, … |
| `flux.clients.get` | 6 | src/lib/fleet.ts:299, src/lib/fleet.ts:500, src/lib/fleet.ts:755, … |
| `flux.mesh.check_gateway` | 1 | src/components/MeshMembershipBanner.svelte:20 |
| `flux.mesh.info` | 2 | src/lib/audit.ts:727, src/screens/Beacons.svelte:473 |
| `flux.mesh.leave` | 2 | src/components/MeshMembershipBanner.svelte:31, src/screens/Beacons.svelte:350 |
| `flux.mesh.nodes` | 5 | src/lib/audit.ts:789, src/lib/fleet.ts:298, src/lib/fleet.ts:751, … |
| `flux.mesh.preview_join` | 1 | src/screens/Beacons.svelte:729 |
| `flux.mesh.remove_node` | 1 | src/lib/meshSync.ts:389 |
| `flux.mesh.rotate_pin` | 1 | src/screens/Beacons.svelte:655 |
| `flux.mesh.save_snapshot` | 1 | src/lib/apMode.ts:239 |
| `flux.mesh.set_mode` | 2 | src/components/ApDetailPage.svelte:1110, src/components/ApDetailPage.svelte:1145 |
| `flux.mesh.set_role` | 1 | src/screens/Beacons.svelte:687 |
| `flux.mesh.status` | 17 | src/components/ApDetailPage.svelte:291, src/components/ApDetailPage.svelte:706, src/components/MeshMembershipBanner.svelte:33, … |
| `flux.monitor.capabilities` | 1 | src/lib/monitor.ts:281 |
| `flux.monitor.clear_history` | 1 | src/lib/monitor.ts:490 |
| `flux.monitor.probe_now` | 1 | src/lib/monitor.ts:430 |
| `flux.monitor.speed_job` | 1 | src/lib/monitor.ts:440 |
| `flux.monitor.status` | 2 | src/lib/monitor.ts:282, src/screens/NetworkMap.svelte:265 |
| `hostapd.${ifname}.del_client` | 1 | src/lib/net.ts:433 |
| `hostapd.${w.ifname}.get_clients` | 2 | src/lib/fleet.ts:550, src/lib/fleet.ts:811 |
| `hostapd..get_clients` | 1 | src/lib/net.ts:396 |
| `iwinfo.assoclist` | 1 | src/lib/net.ts:410 |
| `iwinfo.countrylist` | 1 | src/lib/wireless.ts:169 |
| `iwinfo.devices` | 1 | src/lib/segments.ts:141 |
| `iwinfo.freqlist` | 1 | src/lib/wireless.ts:103 |
| `iwinfo.htmodes` | 1 | src/lib/wireless.ts:141 |
| `iwinfo.hwmodes` | 1 | src/lib/wireless.ts:142 |
| `iwinfo.info` | 2 | src/lib/wireless.ts:140, src/lib/wireless.ts:637 |
| `iwinfo.scan` | 2 | src/lib/repeater.ts:47, src/screens/ChannelScanner.svelte:44 |
| `iwinfo.txpowerlist` | 1 | src/lib/wireless.ts:139 |
| `log.read` | 1 | src/lib/net.ts:656 |
| `luci-rpc.getBoardJSON` | 3 | src/lib/apMode.ts:55, src/lib/segments.ts:130, src/lib/system.ts:407 |
| `luci-rpc.getDHCPLeases` | 5 | src/lib/fleet.ts:502, src/lib/fleet.ts:757, src/lib/lan.ts:261, … |
| `luci-rpc.getHostHints` | 4 | src/lib/fleet.ts:501, src/lib/fleet.ts:756, src/lib/net.ts:458, … |
| `luci-rpc.getNetworkDevices` | 2 | src/lib/segments.ts:131, src/lib/system.ts:603 |
| `luci-rpc.getWirelessDevices` | 4 | src/lib/net.ts:309, src/lib/net.ts:330, src/lib/segments.ts:136, … |
| `luci.getLEDs` | 1 | src/lib/system.ts:398 |
| `luci.getLocaltime` | 1 | src/lib/system.ts:114 |
| `luci.getSwconfigFeatures` | 1 | src/lib/segments.ts:189 |
| `luci.getSwconfigPortState` | 1 | src/lib/segments.ts:190 |
| `luci.getUnixtime` | 1 | src/lib/system.ts:111 |
| `luci.setLocaltime` | 1 | src/lib/system.ts:126 |
| `luci.setPassword` | 1 | src/lib/system.ts:30 |
| `network.device.status` | 9 | src/lib/fleet.ts:300, src/lib/fleet.ts:499, src/lib/fleet.ts:750, … |
| `network.interface.${ifaceName}.down` | 1 | src/lib/vpn.ts:195 |
| `network.interface.${ifaceName}.up` | 1 | src/lib/vpn.ts:196 |
| `network.interface.${ifn}.up` | 1 | src/lib/vpn.ts:271 |
| `network.interface.${name}.down` | 1 | src/lib/lan.ts:366 |
| `network.interface.${name}.up` | 1 | src/lib/lan.ts:367 |
| `network.interface.${target}.down` | 1 | src/lib/wan.ts:193 |
| `network.interface.${target}.up` | 1 | src/lib/wan.ts:194 |
| `network.interface.dump` | 24 | src/lib/apMode.ts:57, src/lib/audit.ts:726, src/lib/controlPlacement.ts:79, … |
| `network.reload` | 2 | src/lib/segments.ts:401, src/lib/timeSync.ts:255 |
| `network.wireless.status` | 4 | src/lib/net.ts:308, src/lib/net.ts:327, src/lib/segments.ts:135, … |
| `rc.init` | 15 | src/lib/audit.ts:983, src/lib/audit.ts:984, src/lib/audit.ts:985, … |
| `rc.list` | 3 | src/lib/apMode.ts:56, src/lib/audit.ts:728, src/lib/history.ts:143 |
| `rpc-sys.factory` | 1 | src/lib/firmware.ts:139 |
| `rpc-sys.upgrade_clean` | 1 | src/lib/firmware.ts:42 |
| `rpc-sys.upgrade_start` | 1 | src/lib/firmware.ts:38 |
| `rpc-sys.upgrade_test` | 1 | src/lib/firmware.ts:32 |
| `session.access` | 6 | src/components/Shell.svelte:122, src/lib/confirm.ts:127, src/lib/firmware.ts:125, … |
| `session.destroy` | 1 | src/lib/ubus.ts:448 |
| `session.login` | 1 | src/lib/ubus.ts:425 |
| `system.board` | 5 | src/lib/audit.ts:786, src/lib/fleet.ts:498, src/lib/net.ts:79, … |
| `system.info` | 5 | src/components/ApDetailPage.svelte:273, src/lib/audit.ts:725, src/lib/net.ts:94, … |
| `system.reboot` | 3 | src/lib/firmware.ts:107, src/lib/firmware.ts:195, src/lib/system.ts:38 |
| `uci.add` | 1 | src/lib/ubus.ts:710 |
| `uci.apply` | 3 | src/lib/ubus.ts:750, src/lib/ubus.ts:775, src/screens/Beacons.svelte:836 |
| `uci.changes` | 3 | src/lib/segments.ts:137, src/lib/timeSync.ts:193, src/lib/timeSync.ts:210 |
| `uci.commit` | 1 | src/lib/ubus.ts:746 |
| `uci.confirm` | 1 | src/lib/ubus.ts:797 |
| `uci.delete` | 1 | src/lib/ubus.ts:715 |
| `uci.get` | 85 | src/lib/apMode.ts:52, src/lib/apMode.ts:53, src/lib/apMode.ts:54, … |
| `uci.order` | 1 | src/lib/ubus.ts:723 |
| `uci.rename` | 1 | src/lib/ubus.ts:720 |
| `uci.revert` | 4 | src/lib/ubus.ts:618, src/lib/ubus.ts:631, src/lib/ubus.ts:730, … |
| `uci.rollback` | 1 | src/lib/ubus.ts:800 |
| `uci.set` | 2 | src/lib/ubus.ts:707, src/screens/Beacons.svelte:835 |


### UCI configs (21)
| Key | Uses | Locations |
|---|---|---|
| `adblock` | 1 | src/lib/protection.ts:17 |
| `adguardhome` | 2 | src/lib/protection.ts:51, src/lib/protection.ts:55 |
| `banip` | 1 | src/lib/protection.ts:18 |
| `ddns` | 4 | src/lib/ddns.ts:66, src/lib/ddns.ts:92, src/lib/ddns.ts:121, … |
| `dhcp` | 47 | src/lib/apMode.ts:53, src/lib/apMode.ts:288, src/lib/apMode.ts:344, … |
| `dropbear` | 2 | src/lib/system.ts:153, src/lib/system.ts:197 |
| `firewall` | 77 | src/lib/audit.ts:720, src/lib/audit.ts:1026, src/lib/audit.ts:1031, … |
| `flux` | 8 | src/lib/audit.ts:724, src/lib/bandwidth.ts:90, src/lib/bandwidth.ts:166, … |
| `ksmbd` | 1 | src/lib/usb.ts:17 |
| `minidlna` | 3 | src/lib/usb.ts:75, src/lib/usb.ts:110, src/lib/usb.ts:111 |
| `mwan3` | 10 | src/lib/dualwan.ts:44, src/lib/dualwan.ts:84, src/lib/dualwan.ts:88, … |
| `network` | 105 | src/lib/apMode.ts:52, src/lib/apMode.ts:254, src/lib/apMode.ts:256, … |
| `openvpn` | 4 | src/lib/vpn.ts:111, src/lib/vpn.ts:228, src/lib/vpn.ts:232, … |
| `pbr` | 3 | src/lib/vpn.ts:123, src/lib/vpn.ts:291, src/lib/vpn.ts:297 |
| `samba4` | 1 | src/lib/usb.ts:18 |
| `sqm` | 7 | src/lib/audit.ts:723, src/lib/audit.ts:1095, src/lib/audit.ts:1097, … |
| `system` | 23 | src/lib/audit.ts:722, src/lib/system.ts:9, src/lib/system.ts:26, … |
| `uhttpd` | 8 | src/lib/audit.ts:721, src/lib/audit.ts:1089, src/lib/system.ts:212, … |
| `upnpd` | 4 | src/lib/upnp.ts:51, src/lib/upnp.ts:70, src/lib/upnp.ts:73, … |
| `vnstat` | 5 | src/lib/history.ts:144, src/lib/history.ts:232, src/lib/history.ts:235, … |
| `wireless` | 75 | src/lib/apMode.ts:54, src/lib/apMode.ts:226, src/lib/apMode.ts:227, … |


### file.* ops (literal paths) (37)
| Key | Uses | Locations |
|---|---|---|
| `file.exec /bin/dmesg` | 1 | src/screens/SystemLog.svelte:45 |
| `file.exec /bin/umount` | 1 | src/lib/usb.ts:120 |
| `file.exec /etc/init.d/cron` | 6 | src/lib/monitor.ts:425, src/lib/monitor.ts:426, src/lib/services.ts:217, … |
| `file.exec /etc/init.d/ddns` | 1 | src/lib/ddns.ts:88 |
| `file.exec /etc/init.d/firewall` | 3 | src/lib/audit.ts:1147, src/lib/bandwidth.ts:132, src/lib/ubus.ts:1140 |
| `file.exec /etc/init.d/minidlna` | 2 | src/lib/usb.ts:113, src/lib/usb.ts:114 |
| `file.exec /etc/init.d/miniupnpd` | 2 | src/lib/upnp.ts:89, src/lib/upnp.ts:90 |
| `file.exec /etc/init.d/mwan3` | 1 | src/lib/dualwan.ts:124 |
| `file.exec /etc/init.d/sqm` | 1 | src/lib/qos.ts:140 |
| `file.exec /etc/init.d/uhttpd` | 2 | src/lib/system.ts:245, src/lib/system.ts:815 |
| `file.exec /sbin/firstboot` | 1 | src/lib/firmware.ts:153 |
| `file.exec /sbin/reboot` | 3 | src/lib/firmware.ts:108, src/lib/firmware.ts:196, src/lib/system.ts:40 |
| `file.exec /usr/bin/tailscale` | 1 | src/screens/Tailscale.svelte:52 |
| `file.exec /usr/bin/wg` | 1 | src/lib/vpn.ts:55 |
| `file.exec /usr/sbin/tailscale` | 1 | src/screens/Tailscale.svelte:51 |
| `file.exec dmesg` | 1 | src/screens/SystemLog.svelte:46 |
| `file.exec ping` | 1 | src/lib/wan.ts:199 |
| `file.exec rm` | 1 | src/lib/firmware.ts:71 |
| `file.exec sysupgrade` | 2 | src/lib/firmware.ts:65, src/lib/firmware.ts:102 |
| `file.exec wg` | 1 | src/lib/vpn.ts:56 |
| `file.read /etc/adblock/adblock.allowlist` | 1 | src/lib/protection.ts:75 |
| `file.read /etc/adblock/adblock.blacklist` | 1 | src/lib/protection.ts:76 |
| `file.read /etc/dropbear/authorized_keys` | 1 | src/lib/system.ts:159 |
| `file.read /etc/sysupgrade.conf` | 1 | src/lib/firmware.ts:114 |
| `file.read /proc/mounts` | 1 | src/lib/usb.ts:40 |
| `file.read /proc/net/arp` | 2 | src/lib/net.ts:439, src/screens/SystemLog.svelte:58 |
| `file.read /proc/stat` | 1 | src/lib/net.ts:144 |
| `file.read /proc/sys/net/netfilter/nf_conntrack_count` | 1 | src/lib/net.ts:519 |
| `file.read /proc/sys/net/netfilter/nf_conntrack_max` | 1 | src/lib/net.ts:520 |
| `flux.monitor thermal` (replaces `file.read /sys/class/thermal/thermal_zone0/temp`, denied by rpcd's symlink-resolved ACL check; U-R-thermal) | 1 | src/lib/net.ts |
| `file.read /usr/share/ddns/list` | 1 | src/lib/ddns.ts:56 |
| `file.stat /lib/libustream-ssl.so` | 1 | src/lib/system.ts:227 |
| `file.stat /www/cgi-bin/luci` | 1 | src/screens/Administration.svelte:66 |
| `file.write /etc/adblock/adblock.allowlist` | 1 | src/lib/protection.ts:82 |
| `file.write /etc/adblock/adblock.blacklist` | 1 | src/lib/protection.ts:83 |
| `file.write /etc/dropbear/authorized_keys` | 1 | src/lib/system.ts:193 |
| `file.write /etc/sysupgrade.conf` | 1 | src/lib/firmware.ts:120 |
