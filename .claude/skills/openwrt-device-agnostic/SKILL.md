---
name: openwrt-device-agnostic
description: >-
  Device-agnostic hardware discovery for Flux. Use when code deals with ports, switches/DSA,
  bridges/VLANs, Wi-Fi radios/bands, LEDs, USB, thermal sensors or optional packages, so it uses
  standard OpenWrt + LuCI APIs at runtime and never hardcodes vendor, board, SoC or model assumptions.
---

# Device-agnostic OpenWrt design

Baseline: `openwrt-ui-quality` (no hardcoded IPs/ifnames, 25.12+ only). This skill covers hardware discovery.

## 1. Never branch on hardware identity
No behavior, feature, port count or radio capability keyed on `board_name`, `model`, brand or SoC.

## 2. Discover at runtime
- **Ports/devices:** `luci-rpc.getBoardJSON`, `luci-rpc.getNetworkDevices`, `network.device.status`,
  `network.interface.dump`, `/etc/config/network`. No assumed `lan1..lan4`/`eth0`/`wan`/bridge names.
  Handle arbitrary DSA ports, single-NIC VMs and USB Ethernet.
- **Radios:** UCI `wifi-device`/`wifi-iface`, `network.wireless.status`, `iwinfo` (`devices`, `info`,
  `freqlist`, `countrylist`). No assumed radio count or `radio0`/`radio1` indices. 0 radios renders a clean empty state.
- **LEDs/USB/thermal/conntrack/offload:** optional probes via `src/lib/capabilities.ts`. LEDs come from `/etc/config/system`.
- **Optional packages** (sqm-scripts, ddns-scripts, mwan3, miniupnpd-nftables, adblock, banip, pbr,
  tailscale, wireguard-tools, ksmbd-server, minidlna): detect via `ubus list` / `file.stat` / `rc.list` /
  the apk package list. Show capability-gated install/status (`NotInstalled.svelte`).

## 3. Test profiles (contract tests + mock fixtures)
1. Wired-only / x86 VM, 0 radios. 2. Single-radio vs dual/tri-band (6 GHz/SAE). 3. Custom DSA ports,
non-standard WAN (`wan.10`, PPPoE, USB tethering). 4. Minimal `flux` vs `flux-full` vs absent optional packages.
