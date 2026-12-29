<div align="center">

<a href="https://ipankajkumar93.github.io/flux/"><picture><source media="(prefers-color-scheme: dark)" srcset="site/logo-dark.svg"><img src="site/logo.svg" alt="Flux" width="280"></picture></a>

### A modern, offline-first web UI for OpenWrt 25.12+

Plain-language workflows, visual network & VLAN maps, multi-router **Beacons** fleet control, and anti-lockout auto-rollback over standard OpenWrt `ubus` / `rpcd` / UCI — running alongside LuCI without touching it.

[![Website](https://img.shields.io/badge/website-ipankajkumar93.github.io%2Fflux-0fb5c4)](https://ipankajkumar93.github.io/flux/)
[![Live Demo](https://img.shields.io/badge/live%20demo-try%20mock%20UI-17b26a)](https://ipankajkumar93.github.io/flux/demo/)
![OpenWrt](https://img.shields.io/badge/OpenWrt-25.12%2B%20apk-00B5E2)
![License](https://img.shields.io/badge/license-GPL--3.0--or--later-blue)

<a href="https://ipankajkumar93.github.io/flux/demo/"><img src="site/screenshots/dark/network-map.png" alt="Flux — Network Map" width="860"></a>

</div>

---

- **Try the UI without a router:** [Open Live Interactive Mock Demo](https://ipankajkumar93.github.io/flux/demo/) *(sign in with any username/password)*
- **Download packages:** [GitHub Releases (`.apk`)](https://github.com/ipankajkumar93/flux/releases)

---

## Install on OpenWrt 25.12+ (`apk`)

Run on your router via SSH (or **LuCI → System → Custom Commands**). One command installs **Flux + Flux Mesh** together (UI, HTTPS, the WAN outage probe (off until you turn it on in Speed & Uptime), `usteer` roaming, and `umdns` discovery) without touching LuCI at `/cgi-bin/luci`.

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

- **Overview & Devices:** Network Map, physical link speeds (`100M`, `1GbE`, `2.5GbE`, `10GbE`), expandable Beacons topology hub, per-AP multi-select device filters, unified connected-clients drawer, static DHCP leases, per-device blocking, Wake-on-LAN, and `⌘K` search across pages, tabs and cards.
- **Wi-Fi, Beacons & Mesh:** Multi-band / All-Bands SSID management (`802.11r` fast roaming on by default, WPA2/WPA3/OWE/6 GHz), guest & IoT network wizards, channel congestion scanner with automatic channel choice (suggest only, or switch at night), AP/Repeater mode switcher, Wi-Fi QR codes, multi-router **Beacons** powered by `flux-mesh` (`usteer` + `umdns`), and **Wireless Backhaul**: Adopted APs that work without a network cable and pick the best 5 GHz router on the way to the Gateway by themselves (2.4 GHz only as a last resort). Set up over the cable, from the Gateway.
- **Network, VLANs & WAN:** WAN (`DHCP`/`PPPoE`/`Static`/VLAN), Dual-WAN (`mwan3`), DDNS, IPv6, LAN/DHCP/DNS (`dnsmasq` + static hosts/CNAMEs), interface controls, DSA `bridge-vlan`, and isolated VLAN + Wi-Fi **Network Segments**.
- **Security & Traffic:** Live throughput chart, `vnstat2` + `nlbwmon` history, CAKE SQM QoS, **Packet Steering** across CPU cores, `fw4` zones/rules & hardware offloading, port forwarding, DMZ, UPnP, Adblock/BanIP, and weekly Parental Controls with per-AP attribution, by device or by **person**.
- **VPN:** WireGuard server (browser keygen, QR + `.conf`), WireGuard/OpenVPN clients, policy routing (`pbr`), and Tailscale.
- **System, Health & Fleet Updates:** Proactive **Config Health** audits & Bell notifications, **LED Configuration** (Night Mode, triggers, `netdev` interval/modes + LuCI Device picker), an **internet status light** on a router LED, with a colour of your choice for each state, phone **Alerts** (ntfy, Telegram), settings **Snapshots** with copies on USB and other routers, USB SMB/DLNA, Startup Services & Cron, Network Doctor, Ping/Traceroute/DNS, Firmware sysupgrade & backups, fleet-wide **Software** manager (`apk` updates across Gateway + Beacons), System/Kernel logs, and read-only (`flux-readonly`) support.
- **Safety & Footprint:** Timed anti-lockout auto-rollback (`uci apply` + `uci confirm`), management-subnet/radio warnings, pending LuCI change detection, `Where to verify in LuCI` breadcrumbs on every screen, and a lightweight code-split static bundle built for low-storage routers.

---

## Beacons & Multi-AP Fleet

Add extra OpenWrt routers to your home network from the **Beacons** screen and manage the entire fleet directly from your **Gateway**:

- **Pairing with a one-time key:** The Gateway makes an encrypted join code together with a random 20-character one-time key, new for every code, valid for 10 minutes and never stored. Joining also includes automatic clock sync and pre-plug LAN IP/subnet conflict resolution before connecting cables.
- **Choose Adopted AP or Monitored AP:**
  - **Adopted AP** *(green pill)* — Converts the router into a Wired Access Point, copies all Gateway Main LAN Wi-Fi SSIDs, country, timezone, Gateway `sysntpd` clock, `usteer` steering/roaming rules, and `802.11r` fast roaming, and automatically pushes future Main Wi-Fi updates (`Sync now` flags any out-of-sync node).
  - **Monitored AP** *(amber pill)* — Joins the Gateway's network inventory without overwriting the router's own Wi-Fi, DHCP, or firewall config, with optional Gateway clock & Wi-Fi country sync.
  - **Gateway** *(blue pill)* — Displays consistent **Gateway** (blue), **Adopted AP** (green), and **Monitored AP** (amber) pills across Overview Topology, Devices multi-select filters, Parental Controls, Device Drawer, Config Health, and Fleet Updates.
- **Manage Any Beacon In Place (`flux.ap` Proxy):** Click **Manage** on any beacon (or select it in Overview Topology) to inspect and configure its **Overview, Clients, Wi-Fi, LAN & WAN, Firewall, VPN, Updates & Software, Admin** (hostname, password, and 1-click *Sync password with Gateway*), and **Logs & Clock** through the Gateway's hardened `flux.ap` relay — plus **Reboot** and safe **Disconnect / Remove** (with optional non-conflicting pre-Adopt settings restore).
- **Config Health & Fleet Updates:** **Diagnostics & Logs → Config Health** audits your Gateway and every Beacon for risky exposures, offloading/SQM conflicts, clock/country drift, and Wi-Fi drift with 1-click fixes, while **System & Admin → Software** checks `_flux._tcp` versions across the fleet and upgrades **selected Beacons first, Gateway last** cleanly without losing `/etc/config/*` settings.

---

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="site/screenshots/dark/login.png" alt="Flux Sign-In"><br><b>Sign-In.</b> Clean offline-first login over OpenWrt <code>ubus</code> session authentication.</td>
    <td width="50%"><img src="site/screenshots/dark/network-map.png" alt="Overview — Network Map"><br><b>Network Map.</b> Public + WAN IP status cards, active Sessions, and color-coded 100M/1G/2.5G/10G physical ports.</td>
  </tr>
  <tr>
    <td width="50%"><img src="site/screenshots/dark/topology-devices.png" alt="Topology, This Router &amp; Connected Devices"><br><b>Topology &amp; Connected Devices.</b> Live 5 GHz / 2.4 GHz / Wired topology, double-NAT aware router info, and connected devices.</td>
    <td width="50%"><img src="site/screenshots/dark/wireless.png" alt="Main Wi-Fi"><br><b>Main Wi-Fi.</b> Multi-band / All-Bands SSIDs, operating frequency mode, channel, width, and WPA2/WPA3 security.</td>
  </tr>
  <tr>
    <td width="50%"><img src="site/screenshots/dark/devices.png" alt="Devices"><br><b>Devices.</b> Static leases, Parental/Limited/Blocked badges, Wi-Fi kick, and Wake-on-LAN.</td>
    <td width="50%"><img src="site/screenshots/dark/device-drawer.png" alt="Device Controls Drawer"><br><b>Device Controls Drawer.</b> Per-device bandwidth limits, overnight schedule, Pause Internet, and Block Internet.</td>
  </tr>
  <tr>
    <td width="50%"><img src="site/screenshots/dark/guest-wifi.png" alt="Guest Wi-Fi"><br><b>Guest Wi-Fi.</b> Master toggle, isolated 2.4 &amp; 5 GHz SSIDs, client isolation, and QR sharing.</td>
    <td width="50%"><img src="site/screenshots/dark/iot-wifi.png" alt="IoT Wi-Fi"><br><b>IoT Wi-Fi.</b> Dedicated 2.4 GHz smart-home network (5 GHz optional off) with one-way LAN access.</td>
  </tr>
  <tr>
    <td width="50%"><img src="site/screenshots/dark/channel-scanner.png" alt="Channel Scanner"><br><b>Channel Scanner.</b> Automatic channel choice (suggest or switch), nearby congestion chart and 1-click clearest channel.</td>
    <td width="50%"><img src="site/screenshots/dark/operation-mode.png" alt="Operation Mode"><br><b>Operation Mode.</b> Guided switching between Gateway, Wired AP, and Wireless AP / Bridge.</td>
  </tr>
  <tr>
    <td width="50%"><img src="site/screenshots/dark/wifi-schedule.png" alt="Wi-Fi Schedule"><br><b>Wi-Fi Schedule.</b> Turn Wi-Fi networks off during quiet hours, overnight schedules included, per router; client links and mesh backhaul stay up.</td>
    <td width="50%"><img src="site/screenshots/dark/access-map.png" alt="Access Map"><br><b>Access Map.</b> Read-only matrix of what each network can reach, worked out from the firewall settings, with per-zone isolation checks.</td>
  </tr>
</table>

<details>
<summary><b>More screenshots in tab order (Mesh, WAN, LAN, Segments, Speed, QoS, Parental, VPN, Doctor, Software, LEDs, Setup, Beacons, Change History, Wireless Backhaul, Usage, Alerts, Snapshots &amp; more)</b></summary>

<table>
  <tr>
    <td width="50%"><img src="site/screenshots/dark/mesh.png" alt="Mesh Wi-Fi"><br><b>Mesh Wi-Fi.</b> Standalone/controller status, 802.11r/k/v roaming, and mesh node setup.</td>
    <td width="50%"><img src="site/screenshots/dark/wan.png" alt="Internet WAN"><br><b>Internet (WAN).</b> Public + interface IP, subnet, gateway, DNS, connectivity test, and VLAN/PPPoE settings.</td>
  </tr>
  <tr>
    <td width="50%"><img src="site/screenshots/dark/lan.png" alt="Local Network IP &amp; DHCP"><br><b>Local Network (LAN).</b> Subnet, DHCP From/To pool range, lease time, and Option 6 custom DNS.</td>
    <td width="50%"><img src="site/screenshots/dark/dns-local-names.png" alt="DNS &amp; Local Names"><br><b>DNS &amp; Local Names.</b> Cloudflare, Quad9, Google &amp; AdGuard presets, rebind protection, and local hosts.</td>
  </tr>
  <tr>
    <td width="50%"><img src="site/screenshots/dark/segments.png" alt="Network Segments"><br><b>Network Segments.</b> Isolated Guest, IoT, Kids, Camera &amp; Server VLAN templates with DSA port mapping.</td>
    <td width="50%"><img src="site/screenshots/dark/speed-uptime.png" alt="Speed &amp; Uptime"><br><b>Speed &amp; Uptime.</b> WAN availability log and speed tests (<code>speedtest-netperf</code> / <code>iperf3</code>).</td>
  </tr>
  <tr>
    <td width="50%"><img src="site/screenshots/dark/qos.png" alt="Smart Queue QoS"><br><b>QoS (Smart Queue).</b> CAKE SQM download/upload shaping to eliminate bufferbloat.</td>
    <td width="50%"><img src="site/screenshots/dark/parental.png" alt="Parental Controls"><br><b>Parental Controls.</b> Simultaneous Pause Internet, Block Internet, weekly schedules, and bandwidth limits.</td>
  </tr>
  <tr>
    <td width="50%"><img src="site/screenshots/dark/vpn.png" alt="VPN"><br><b>VPN.</b> WireGuard server/client setup, OpenVPN, policy routing, and Tailscale.</td>
    <td width="50%"><img src="site/screenshots/dark/doctor.png" alt="Network Doctor"><br><b>Network Doctor.</b> Instant read-only diagnostics for WAN, CGNAT, memory, Wi-Fi, and logs.</td>
  </tr>
  <tr>
    <td width="50%"><img src="site/screenshots/dark/software.png" alt="Software"><br><b>Software.</b> Flux self-updates, 1-click Feature Apps, and OpenWrt <code>apk</code> package management.</td>
    <td width="50%"><img src="site/screenshots/dark/leds.png" alt="LED Configuration"><br><b>LED Configuration.</b> Internet status light, all LEDs on/off, netdev triggers, and LuCI-style device picker.</td>
  </tr>
  <tr>
    <td width="50%"><img src="site/screenshots/dark/wizard.png" alt="Guided Setup Wizard"><br><b>Guided Setup Wizard.</b> 4-step router onboarding for hostname, timezone, WAN, and Wi-Fi.</td>
    <td width="50%"><img src="site/screenshots/dark/beacons.png" alt="Beacons"><br><b>Beacons.</b> Every access point from the Gateway: Adopted and Monitored APs, sync and update status, and per-router management.</td>
  </tr>
  <tr>
    <td width="50%"><img src="site/screenshots/dark/change-history.png" alt="Change History"><br><b>Change History.</b> Every confirmed change made in Flux plus edits spotted from LuCI or SSH, with diffs and one-click Undo under rollback safety.</td>
    <td width="50%"><img src="site/screenshots/dark/wireless-backhaul.png" alt="Wireless Backhaul"><br><b>Wireless Backhaul.</b> Run Adopted APs without a network cable; band, signal and speed of each link.</td>
  </tr>
  <tr>
    <td width="50%"><img src="site/screenshots/dark/join-code.png" alt="Join code for a new router"><br><b>Add a Router.</b> Encrypted join code and a separate one-time key, valid for 10 minutes.</td>
    <td width="50%"><img src="site/screenshots/dark/access-point-sign-in.png" alt="Sign in to access points"><br><b>Access Point Sign-In.</b> One window signs in to several access points; the password goes only to the routers you tick.</td>
  </tr>
  <tr>
    <td width="50%"><img src="site/screenshots/dark/search.png" alt="Search"><br><b>Search.</b> <code>⌘K</code> finds pages, tabs and single cards.</td>
    <td width="50%"><img src="site/screenshots/dark/people.png" alt="Parental Controls by person"><br><b>People.</b> Group a person's devices to pause them all at once or set one bedtime.</td>
  </tr>
  <tr>
    <td width="50%"><img src="site/screenshots/dark/usage-history.png" alt="Usage History"><br><b>Usage History.</b> Daily, weekly, monthly and yearly internet use, kept across reboots if you want.</td>
    <td width="50%"><img src="site/screenshots/dark/packet-steering.png" alt="Packet Steering"><br><b>Packet Steering.</b> How the router shares network work between its CPU cores.</td>
  </tr>
  <tr>
    <td width="50%"><img src="site/screenshots/dark/config-health.png" alt="Config Health"><br><b>Config Health.</b> Security and settings checks for the Gateway and every access point, with one-click fixes.</td>
    <td width="50%"><img src="site/screenshots/dark/snapshots.png" alt="Snapshots"><br><b>Snapshots.</b> Save and restore settings, with copies on a USB drive and on other routers.</td>
  </tr>
  <tr>
    <td width="50%"><img src="site/screenshots/dark/alerts.png" alt="Alerts"><br><b>Alerts.</b> ntfy or Telegram messages when the internet drops, a device joins or an access point goes offline.</td>
    <td width="50%"><img src="site/screenshots/dark/package-updates.png" alt="Package updates"><br><b>Package Updates.</b> Newer add-on packages for every managed router, updated one by one or together.</td>
  </tr>
</table>

</details>

---

## Local Development, Mock Demo & Package Builds

```sh
npm install
npm run dev                      # Interactive UI with mock router at http://localhost:5173
ROUTER=192.168.1.1 npm run dev   # Proxy /ubus to a live OpenWrt router
npm run dev:lan                  # The same, reachable from your phone (anyone on the LAN can open it)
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
