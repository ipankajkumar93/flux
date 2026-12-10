<div align="center">

<a href="https://ipankajkumar93.github.io/flux/"><picture><source media="(prefers-color-scheme: dark)" srcset="site/logo-dark.svg"><img src="site/logo.svg" alt="Flux" width="280"></picture></a>

### A modern, offline-first web UI for OpenWrt 25.12+

Plain-language workflows, visual network & VLAN maps, and anti-lockout auto-rollback over standard OpenWrt `ubus` / `rpcd` / UCI — running alongside LuCI without touching it.

[![Website](https://img.shields.io/badge/website-ipankajkumar93.github.io%2Fflux-0fb5c4)](https://ipankajkumar93.github.io/flux/)
[![Live Demo](https://img.shields.io/badge/live%20demo-try%20mock%20UI-17b26a)](https://ipankajkumar93.github.io/flux/demo/)
![OpenWrt](https://img.shields.io/badge/OpenWrt-25.12%2B%20apk-00B5E2)
![License](https://img.shields.io/badge/license-GPL--3.0--or--later-blue)

<a href="https://ipankajkumar93.github.io/flux/demo/"><img src="docs/screenshots/network-map.png" alt="Flux — Network Map" width="860"></a>

</div>

---

- **Try the UI without a router:** [Open Live Interactive Mock Demo](https://ipankajkumar93.github.io/flux/demo/) *(sign in with any username/password)*
- **Download packages:** [GitHub Releases (`.apk`)](https://github.com/ipankajkumar93/flux/releases)

---

## Install on OpenWrt 25.12+ (`apk`)

Run on your router via SSH (or **LuCI → System → Custom Commands**). One command installs **Flux + Flux Mesh** together (UI, HTTPS, WAN probes, `usteer` roaming, and `umdns` discovery) without touching LuCI at `/cgi-bin/luci`.

### One-line install (recommended)

```sh
wget -qO- https://ipankajkumar93.github.io/flux/install.sh | sh
```

### Manual signed feed install

```sh
mkdir -p /etc/apk/keys /etc/apk/repositories.d
wget -O /etc/apk/keys/flux.pem https://ipankajkumar93.github.io/flux/keys/flux.pem
echo 'https://ipankajkumar93.github.io/flux/apk/packages.adb' > /etc/apk/repositories.d/flux.list
apk update && apk add --upgrade flux-full flux-mesh
```

### Offline `.apk` install

Download `flux-*.apk`, `flux-full-*.apk`, and `flux-mesh-*.apk` from [Releases](https://github.com/ipankajkumar93/flux/releases) and install on the router (`PKGARCH:=all` — works on every architecture):

```sh
apk add ./flux-*.apk ./flux-full-*.apk ./flux-mesh-*.apk
```

Open **`https://<router-ip>/flux/`** and sign in with your router `root` password.

### Upgrade & Complete Uninstall

- **Browser upgrade:** **System & Diagnostics → Software → Check for updates → Update now**
- **CLI upgrade (idempotent, preserves router config):** `apk update && apk add --upgrade flux-full flux-mesh`
- **Complete uninstall (removes Flux + Flux Mesh files, ACLs, `/etc/umdns/flux.json`, and `/etc/config/flux` entries; preserves unrelated OpenWrt configs & LuCI):**
  ```sh
  apk del flux flux-full flux-mesh
  ```

---

## What Flux Includes

- **Overview & Devices:** Network Map, physical link speeds (`100M`, `1GbE`, `2.5GbE`, `10GbE`), connected clients drawer, static DHCP leases, per-device blocking, Wake-on-LAN, and `⌘K` command palette.
- **Wi-Fi, Beacons & Mesh:** Multi-band / All-Bands SSID management (802.11r fast roaming on by default, WPA2/WPA3/OWE/6 GHz), guest network wizard, channel congestion scanner, AP/Repeater mode switcher, Wi-Fi QR codes, and unified `flux-mesh` (`usteer` + `umdns`).
- **Network, VLANs & WAN:** WAN (`DHCP`/`PPPoE`/`Static`/VLAN), Dual-WAN (`mwan3`), DDNS, IPv6, LAN/DHCP/DNS (`dnsmasq` + static hosts/CNAMEs), interface controls, DSA `bridge-vlan`, and isolated VLAN + Wi-Fi **Network Segments**.
- **Security & Traffic:** Live throughput chart, `vnstat2` + `nlbwmon` history, CAKE SQM QoS, `fw4` zones/rules & hardware offloading, port forwarding, DMZ, UPnP, Adblock/BanIP, and weekly Parental Controls.
- **VPN:** WireGuard server (browser keygen, QR + `.conf`), WireGuard/OpenVPN clients, policy routing (`pbr`), and Tailscale.
- **System & Diagnostics:** **LED Configuration** (Night Mode, triggers, `netdev` interval/modes + LuCI Device picker), USB SMB/DLNA, Startup Services & Cron, Network Doctor, Ping/Traceroute/DNS, Firmware sysupgrade & backups, Software manager (`apk`), System/Kernel logs, and read-only (`flux-readonly`) support.
- **Safety & Footprint:** Timed anti-lockout auto-rollback (`uci apply` + `uci confirm`), management-subnet/radio warnings, pending LuCI change detection, `Where to verify in LuCI` breadcrumbs on every screen, and **276.5 KB gzipped** (`765.5 KB` raw) across all code-split screens.

---

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/login.png" alt="Flux Sign-In"><br><b>Sign-In.</b> Clean offline-first login over OpenWrt <code>ubus</code> session authentication.</td>
    <td width="50%"><img src="docs/screenshots/network-map.png" alt="Overview — Network Map"><br><b>Network Map.</b> Public + WAN IP status cards, active Sessions, and color-coded 100M/1G/2.5G/10G physical ports.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/topology-devices.png" alt="Topology, This Router &amp; Connected Devices"><br><b>Topology &amp; Connected Devices.</b> Live 5 GHz / 2.4 GHz / Wired topology, double-NAT aware router info, and connected devices.</td>
    <td width="50%"><img src="docs/screenshots/wireless.png" alt="Main Wi-Fi"><br><b>Main Wi-Fi.</b> Multi-band / All-Bands SSIDs, operating frequency mode, channel, width, and WPA2/WPA3 security.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/devices.png" alt="Devices"><br><b>Devices.</b> Static leases, Parental/Limited/Blocked badges, Wi-Fi kick, and Wake-on-LAN.</td>
    <td width="50%"><img src="docs/screenshots/device-drawer.png" alt="Device Controls Drawer"><br><b>Device Controls Drawer.</b> Per-device bandwidth limits, overnight schedule, Pause Internet, and Block Internet.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/guest-wifi.png" alt="Guest Wi-Fi"><br><b>Guest Wi-Fi.</b> Master toggle, isolated 2.4 &amp; 5 GHz SSIDs, client isolation, and QR sharing.</td>
    <td width="50%"><img src="docs/screenshots/iot-wifi.png" alt="IoT Wi-Fi"><br><b>IoT Wi-Fi.</b> Dedicated 2.4 GHz smart-home network (5 GHz optional off) with one-way LAN access.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/channel-scanner.png" alt="Channel Scanner"><br><b>Channel Scanner.</b> Nearby congestion chart and 1-click clearest channel selection.</td>
    <td width="50%"><img src="docs/screenshots/operation-mode.png" alt="Operation Mode"><br><b>Operation Mode.</b> Guided switching between Gateway, Wired AP, and Wireless AP / Bridge.</td>
  </tr>
</table>

<details>
<summary><b>More screenshots in tab order (Mesh, WAN, LAN, Segments, Speed, QoS, Parental, VPN, Doctor, Software, LEDs &amp; Setup)</b></summary>

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/mesh.png" alt="Mesh Wi-Fi"><br><b>Mesh Wi-Fi.</b> Standalone/controller status, 802.11r/k/v roaming, and mesh node setup.</td>
    <td width="50%"><img src="docs/screenshots/wan.png" alt="Internet WAN"><br><b>Internet (WAN).</b> Public + interface IP, subnet, gateway, DNS, connectivity test, and VLAN/PPPoE settings.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/lan.png" alt="Local Network IP &amp; DHCP"><br><b>Local Network (LAN).</b> Subnet, DHCP From/To pool range, lease time, and Option 6 custom DNS.</td>
    <td width="50%"><img src="docs/screenshots/dns-local-names.png" alt="DNS &amp; Local Names"><br><b>DNS &amp; Local Names.</b> Cloudflare, Quad9, Google &amp; AdGuard presets, rebind protection, and local hosts.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/segments.png" alt="Network Segments"><br><b>Network Segments.</b> Isolated Guest, IoT, Kids, Camera &amp; Server VLAN templates with DSA port mapping.</td>
    <td width="50%"><img src="docs/screenshots/speed-uptime.png" alt="Speed &amp; Uptime"><br><b>Speed &amp; Uptime.</b> WAN availability log and speed tests (<code>speedtest-netperf</code> / <code>iperf3</code>).</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/qos.png" alt="Smart Queue QoS"><br><b>QoS (Smart Queue).</b> CAKE SQM download/upload shaping to eliminate bufferbloat.</td>
    <td width="50%"><img src="docs/screenshots/parental.png" alt="Parental Controls"><br><b>Parental Controls.</b> Simultaneous Pause Internet, Block Internet, weekly schedules, and bandwidth limits.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/vpn.png" alt="VPN"><br><b>VPN.</b> WireGuard server/client setup, OpenVPN, policy routing, and Tailscale.</td>
    <td width="50%"><img src="docs/screenshots/doctor.png" alt="Network Doctor"><br><b>Network Doctor.</b> Instant read-only diagnostics for WAN, CGNAT, memory, Wi-Fi, and logs.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/software.png" alt="Software"><br><b>Software.</b> Flux self-updates, 1-click Feature Apps, and OpenWrt <code>apk</code> package management.</td>
    <td width="50%"><img src="docs/screenshots/leds.png" alt="LED Configuration"><br><b>LED Configuration.</b> Turn all LEDs on/off, netdev triggers, and LuCI-style device picker.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/wizard.png" alt="Guided Setup Wizard"><br><b>Guided Setup Wizard.</b> 4-step router onboarding for hostname, timezone, WAN, and Wi-Fi.</td>
    <td width="50%"></td>
  </tr>
</table>

</details>

---

## Local Development, Mock Demo & Package Builds

```sh
npm install
npm run dev                      # Interactive UI with mock router at http://localhost:5173
ROUTER=192.168.1.1 npm run dev   # Proxy /ubus to a live OpenWrt router
npm run check                    # Svelte + TypeScript checks
npm test                         # Unit, 25.12 contract & failure-path tests
npm run build                    # Build plain dist/ for OpenWrt packaging
npm run build:demo               # Build static mock UI demo into dist-demo/

# Build OpenWrt 25.12+ (.apk) packages locally via Docker SDK (run `npm run build` first):
./scripts/test/build-apk.sh 0.1.0 /tmp/flux-apk
```

See [`openwrt/README.md`](openwrt/README.md), [`keys/README.md`](keys/README.md), and [`scripts/test/README.md`](scripts/test/README.md) for packaging and release details.

---

## Credits

Maintained by **Pankaj Kumar** · <https://pankaj.xyz> · Originally created by **Krish Paul** (<https://github.com/bidhata/untangled>) · Licensed **GPL-3.0-or-later**<br>
Source: <https://github.com/ipankajkumar93/flux> · Issues: <https://github.com/ipankajkumar93/flux/issues>
