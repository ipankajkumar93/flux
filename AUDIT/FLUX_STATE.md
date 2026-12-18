# Flux-owned state and firmware updates (U-TD7a, 2026-12-18)

**Source of truth:** `src/lib/fluxState.ts` (`FLUX_STATE`, `keepList()`), enforced by `tests/flux-state.test.ts`:
a new `/etc/flux/*` path, a Flux file in `/etc/{nftables.d,umdns,apk}`, or a `flux-*` browser key that is not
registered fails the suite. Keep list (U-TD7c1), heal (U-TD7c2) and snapshots (U-TD7b) are built from it.
User decision 2026-12-18: preserve everything Flux customises (Beacons/mesh, parental, Wi-Fi schedules, alerts,
purposes, history…); new Flux state lives under `/etc/config/flux` or `/etc/flux/`.

## Verification (OpenWrt 25.12.6 x86_64 rootfs, container `flux-plugins`, `sysupgrade -l`)
| What | Result |
|---|---|
| `/etc/config/*` (incl. `flux`, firewall rules holding parental pause/block) | KEPT (base-files keep.d `/etc/config/`) |
| `/etc/crontabs/root` (Flux cron lines) | KEPT (base-files keep.d `/etc/crontabs/`) → TO_DO 7a row 8 resolved |
| `/etc/nftables.d/flux-bw.nft` | **KEPT** (firewall4 keep.d `/etc/nftables.d/`) → TO_DO 7a row 7 said "Lost": corrected. U-TD7bw is still useful (rules rebuilt from UCI on every reload, roll back with the change). |
| `/etc/flux/` (mesh-peers, mesh-removed, pre-adopt/, wan-history, speed-history) | **LOST** |
| `/etc/umdns/flux.json` | **LOST** |
| `/etc/apk/repositories.d/flux.list`, `/etc/apk/keys/flux.pem` | **LOST** → TO_DO 7a row 9 resolved; heal needs both |
| `/etc/sysupgrade.conf` (edited on the Firmware screen) | **not listed** on this rootfs → added to the Flux keep list (harmless if OpenWrt also keeps it) |
| `/etc/openvpn/*.ovpn` | KEPT (openvpn keep.d) → row 12 resolved for OpenVPN |
| `/etc/adblock/adblock.{allowlist,blocklist}` | KEPT (package conffiles) → row 12 resolved for adblock; tailscale state still UNVERIFIED |
| vnstat / nlbwmon databases | in RAM (`/var` → `/tmp`; `/var/lib/vnstat`, `/var/lib/nlbwmon`) → lost on **every reboot**, not only updates (row 13 resolved; moving them to flash/USB is a separate feature, not in an approved unit) |
| Flux package files (`/www/flux`, rpcd helpers, ACLs, hotplug) | LOST unless the new image or owut/ASU includes the package (rows 1–4; heal = U-TD7c2) |
| Browser storage (`flux-theme`, `flux-beacon-*`, caches, session) | not touched by a router update; only Access Map purposes are a user setting → move to the router in U-TD9c |

## Flux keep list (`keepList()`, to install as `/lib/upgrade/keep.d/flux` in U-TD7c1)
/etc/flux/ (whole folder, so future Flux data is kept too) · /etc/umdns/flux.json · /etc/apk/repositories.d/flux.list ·
/etc/apk/keys/flux.pem ·
/etc/sysupgrade.conf

Note: a flash **without** "keep settings" (or a factory reset) wipes all of it; only an off-router snapshot (U-TD7b download) helps then.
