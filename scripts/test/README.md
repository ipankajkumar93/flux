# Tests against a real OpenWRT image

These scripts check Flux against a real OpenWRT root filesystem running in
docker (procd, ubusd, rpcd, uhttpd, fw4 — the real services, not a mock). They
are run by hand before a release; CI does not run them.

## One-time setup

```sh
docker pull ghcr.io/openwrt/rootfs:x86_64-25.12.7
npm i --no-save playwright-core && npx playwright-core install chromium
```

## Run everything

```sh
scripts/test/run.sh                 # container "flux-test" on port 18080 (25.12.7 apk)
scripts/test/run.sh mybox 18090     # or pick a name and port
docker rm -f flux-test              # when done
```

`run.sh` builds the app, boots a fresh router, and runs three suites. It exits
non-zero if any check fails and leaves the container running so you can look
(`http://127.0.0.1:18080/flux/`, login `ut` / `test1234`).

| Suite | What it does |
|---|---|
| `plugin-checks.sh` | Installs the rpcd helpers, ACL files, uci-defaults and the Makefile's DEPENDS, then checks with the real ubusd + rpcd: `list` == registered methods, every method granted by an ACL and no ACL grant for a missing method, read methods answer JSON in time, bad input refused without side effects, rpcd not blocked during a helper call, uci-defaults idempotent. Lines marked KNOWN are recorded defects (AUDIT/TECH_DEBT.md). Standalone: `docker run -d --name flux-plugins --privileged ghcr.io/openwrt/rootfs:x86_64-25.12.7 /sbin/init && sleep 10 && scripts/test/plugin-checks.sh flux-plugins` (needs network for `apk add`). |
| `fw-checks.sh` | Firewall packet test: one network namespace per test device (lan, kid, guest, iot, internet) on veth pairs, fw4 loads `fw-fixture.uci` (the shape Flux writes), netcat TCP probes check every line of `fw-expect.txt`, then a control pass with no ruleset proves each block came from the firewall. `tests/access-map-packets.test.ts` (in `npm test`) runs the Access Map model on the same two files. Also syntax-checks the nft `meta hour/day/time` matches planned for people pause/bedtime. Restores the container's firewall afterwards. The container uses the host's kernel. |
| `default-route-checks.sh` | On its own container (command at the top of the file, not part of `run.sh`): a tunnel that carries all traffic goes down; the real netifd loses the internet route, and `default-route.uc` with its hotplug script puts it back. |
| `uplink-bw-checks.sh` | On its own container (command at the top of the file, not part of `run.sh`): the Wi-Fi uplink recovery (`uplink-revive.uc`, its hotplug script) against a fake `ubus`, and the speed limit rules loaded by nft, with a packet from a test device whose IPv6 address must be learned. |
| `erase-checks.sh` | On its own container (command at the top of the file): `flux.mesh leave` with `erase` leaves the Gateway's Wi-Fi password in no file of the router |
| `roam-names-checks.sh` | On its own container (command at the top of the file): `roam-names.uc` restarts usteer when it has no name for a running access point, and only then, against stand-ins for usteer and hostapd on ubus |
| `roam-leftover-checks.sh` | On its own container (as `ap-nets-checks.sh`): `roam-leftover.uc` with a real bridge and real frames, a stand-in for hostapd: a device that walked away is forgotten, its way in another bridge removed, its return announced over the lane, and nothing else touched |
| `lib-checks.cjs` | Calls the app's own library code (`src/lib`, bundled for Node via `lib-entry.ts`) against the router's `/ubus`, then reads the result back with `uci`, `fw4`, `mwan3`. Covers Extend Wi-Fi config + rollback, WireGuard client, Dual WAN, IPv6 relay, SMB sharing, input validators. |
| `ui-validation.cjs` | Drives the real UI in headless Chromium: LAN, WAN and port-forward forms refuse bad input; the Extend Wi-Fi screen reports a failed scan cleanly. |
| `ui-checks.cjs` | UI regressions: session restore, scheduled reboot file, time zone, config backup download, failed-save isolation, USB sharing guard, DDNS provider, Network Doctor, logout. Runs last: it removes `dhcp.lan` to force a failed save and restarts rpcd. |

## The self-update check

```sh
scripts/test/update-check.sh        # container "flux-update" on port 18081
```

Packages the current code as version 0.0.1, installs it on a fresh 25.12+ router
with the **live signed feed** configured, then clicks **Check for updates → Update
now** in a browser (`ui-update.cjs`) and verifies the router and the page both
end up on the feed's version. Needs internet. It tests core + mesh over HTTP;
with `flux-full` installed the HTTPS redirect is on, so browse over HTTPS
(`SCHEME=https`, publish port 443). `ui-update.cjs` also has `nofeed` and
`current` modes.

## Other scripts

- `router-boot.sh <name> <port> [image]` — just boot and seed a router with the
  current `dist/` (what `run.sh` uses). Handy for poking at a screen by hand.
- `router-prep.sh`, `router-seed.sh` — run inside the container by
  `router-boot.sh`: networking so the host can reach it, then packages and
  synthetic state (two fake radios, a second WAN, an IPv6 WAN, a tmpfs "drive").
- `build-apk.sh <version> <outdir>` — build the real `.apk` packages with the
  OpenWrt 25.12 SDK, the way the release workflow does. Run it before pushing a
  change to `openwrt/Makefile` or the package payload, then `apk add` the result
  in a booted router.
- `feed-install-apk.sh` — run inside a prepared 25.12+ router after a release to
  prove the published signed feed installs on a stock image:
  `docker cp scripts/test/feed-install-apk.sh <name>:/root/ && docker exec <name> sh /root/feed-install-apk.sh`
- `../acl-probe.sh <name>` — the rpcd ACL allow/deny suite. It logs in with an
  empty root password, so run it on a router whose root password is unset
  (`docker exec <name> passwd -d root`).

## What this cannot cover

The container has no Wi-Fi hardware and one real uplink. Scanning and joining a
network, roaming, mesh between two routers, mwan3 failover between two live
connections, and IPv6 relay with a real ISP prefix still need a physical router
(`ROUTER=<ip> npm run dev`).

Things worth knowing when adding checks:

- netifd bridges the container's `eth0` into `br-lan` on first boot and drops
  docker's address; `router-prep.sh` turns `eth0` into a static `wan` instead.
- `docker cp` into the container's `/tmp` is lost (tmpfs); copy into `/root`.
- A DMZ rule sends all inbound WAN traffic elsewhere, which here includes your
  own connection to the test router. Remove it with `docker exec`.
- An install script that reloads rpcd (`flux`, `flux-mesh`) makes
  uhttpd drop or hang the reply to the call that started it; judge the result
  by reading state back, never by waiting on that call.
- All packaged files carry the SDK's fixed build date and `apk` overwrites in
  place, so `index.html` keeps the same ETag across versions unless the
  install script touches it (which `90-flux` does).
- `apk upgrade <name>` does nothing for a package installed from a local
  `.apk` file (pinned in `/etc/apk/world`); `apk add --upgrade <name>` works.
- `grep -c` exits 1 on a zero count; the suites append `; true` to every command.
