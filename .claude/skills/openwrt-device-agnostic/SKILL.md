---
name: openwrt-device-agnostic
description: >-
  Device-agnostic OpenWrt + LuCI engineering standard. Use whenever designing, building,
  or modifying UI screens, hardware discovery, network/wireless/LED/USB logic, or backend
  UCI/ubus calls to ensure everything targets standard OpenWrt + LuCI backend APIs and
  never hardcodes vendor, board, SoC, or router-model assumptions.
---

# Device-Agnostic OpenWrt & LuCI Design

Flux must work identically on **any hardware target supported by OpenWrt** (`x86_64`, ARM, MIPS, SoC routers, single-board computers, VMs) using OpenWrt's standard backend (`ubus` / `rpcd` / UCI) and LuCI feature model — **never device-specific hacks**.

## 1. Never Hardcode Hardware or Vendor Assumptions
- **No model / board-name branching**: Never switch behavior, features, port counts, or radio capabilities based on `board_name`, `model`, OEM brand, or SoC chipset (e.g. MediaTek/Qualcomm/Broadcom).
- **Discover network devices & switch ports dynamically**:
  - Read board/network topology from `luci-rpc.getBoardJSON`, `luci-rpc.getNetworkDevices`, `network.device.status`, `network.interface.dump`, and `/etc/config/network`.
  - Never assume hardcoded port names (`lan1..lan4`, `eth0`, `wan`) or fixed bridge names exist on every target. Handle arbitrary DSA port names, single-port VMs (`eth0` only), or USB Ethernet adapters gracefully.
- **Discover Wi-Fi radios & bands dynamically**:
  - Read radios and capabilities from `uci` (`wireless` `wifi-device`/`wifi-iface`), `network.wireless.status`, and `iwinfo` (`devices`, `info`, `freqlist`, `countrylist`).
  - Never assume two radios (`2.4` + `5 GHz`), specific `radio0`/`radio1` indices, or wireless hardware even exists (e.g. wired-only routers and x86 targets have `0` radios — render clean empty states without errors).
- **Discover LEDs, USB, thermal & sensors dynamically**:
  - Read `/etc/config/system` (`config led`) dynamically; never assume specific sysfs paths or LED counts.
  - Treat thermal sensors (`/sys/class/thermal/...`), `conntrack`, `hw_flow_offloading`, USB storage, and optional services as **optional runtime probes** (`capabilities.ts`).

## 2. Target OpenWrt + LuCI Backend Semantics Only
- Every UI capability must map to standard OpenWrt `ubus` RPCs, `rpcd` ACLs, and canonical UCI options used by LuCI (`/etc/config/network`, `wireless`, `dhcp`, `firewall`, `system`, `dropbear`, `uhttpd`, etc.).
- Detect optional packages and subsystems at runtime (`ubus list`, `file.stat`, `rc.list`, `apk`/`opkg` probe) rather than assuming an OEM firmware bundle.
- Surface missing optional subsystems (`sqm-scripts`, `ddns-scripts`, `mwan3`, `miniupnpd-nftables`, `adblock`, `banip`, `pbr`, `tailscale`, `wireguard-tools`, `ksmbd-server`, `minidlna`) with clean capability-gated install/status guidance.

## 3. Verification Matrix Across Generic Profiles
Before shipping features touching hardware/ports/radios/services, verify behavior mentally and via contract tests across diverse OpenWrt topologies:
1. **Zero-radio wired / x86 VM** (single or dual NICs, no `iwinfo` / `hostapd.*`).
2. **Single-radio vs dual/tri-band Wi-Fi** (including `6 GHz` / `SAE` requirements).
3. **Custom DSA bridge ports & non-standard WAN port/VLAN** (`wan.10`, PPPoE, USB tethering).
4. **Minimal core install (`flux`) vs full (`flux-full`) vs absent optional packages**.
