# Phase T: Plan-First blocks for the gated TO_DO items (2026-12-18)

CLAUDE.md rule 5: network/wireless/firewall/DHCP/auth/packaging work waits for your approval.
Reply per unit with **approve**, **approve with changes** (say which), or **skip**. Decisions marked **Q** need an answer.
Shared rules for every unit below: OpenWrt 25.12+ and apk only. Every ubus/UCI name is checked on a 25.12 rootfs container (U-TD8a harness) before it is used, and marked UNVERIFIED until then. Lockout-capable writes go through `applyWithVerifiedConfirm`/`startRollbackConfirm` + `mgmtGuard`. Secrets are write-only, stored 0600 and never returned to the UI. NetUI/NetGrip are reading material only. Each unit has a backup, a CHANGELOG entry and a suggested commit message.

Ungated units (running now, no approval needed): U-TD11 (DONE), U-TD9a/U-TD9b Access Map read-only, U-TD8a/U-TD8b real-OpenWrt tests.

## User decisions (2026-12-18), binding for every unit below
| # | Unit | Decision |
|---|---|---|
| 1 | U-TD1 probes after apply | APPROVED. Q1: budget 45 s default, 75 s on DFS channels; rollback timeout grows to match. |
| 2 | U-TD2 undo history | APPROVED. Q2: keep the cap 100 entries / 384 KB (halved under 1 MB free overlay). |
| 3 | U-TD3 advanced mode | SKIPPED FOR NOW, kept PENDING (do not start; ask again later). |
| 4 | U-TD4 login throttling | APPROVED, option (a) only: browser-side back-off. No router-side nftables meter. |
| 5 | U-TD5 Wi-Fi schedule | APPROVED, option B: Flux's own schedule per network name (SSID). |
| 6 | U-TD6 alerts | APPROVED U-TD6a only: core + ntfy + Telegram. U-TD6b email and U-TD6c MQTT/HA not approved yet. |
| 7 | U-TD7 survive firmware updates | APPROVED, order 7a → 7bw → 7c → 7b → 7d; WebCrypto download encryption OK. **Scope extended by the user:** preserve *everything Flux customises that OpenWrt does not keep for us*: Beacons/mesh data (roles, peers, keys, adopted/monitored APs), parental controls (people, pause, bedtime, bandwidth limits), Wi-Fi schedules, alerts settings + secrets, Access Map purposes, undo history, snapshots, and any UI data Flux stores on the router. Rule from now on: every Flux-owned piece of state lives under `/etc/config/flux` or `/etc/flux/` and is listed in one registry that the keep list and snapshots are built from (test fails if a new path is not registered). Browser-only data that must survive (e.g. Access Map purposes) moves to the router. |
| 8 | U-TD9c Access Map fixes | APPROVED now (write side); purposes move from browser storage to `flux.zone_purpose` with a one-time import of what the browser holds. |
| 9 | U-TD10 people: pause + bedtime | APPROVED. |
| 10 | U-TD12 VPN client + kill switch | APPROVED, WireGuard first; OpenVPN later (not approved yet). |
| 11 | U-TD13 adopt without join codes | APPROVED, Q13 trade-off accepted (first password trusts the LAN once). |

**Run order (decided 2026-12-18, safety nets first, data-protecting work early, data producers before the keep/heal/snapshot units that must cover them):**
1. U-TD7a inventory of all Flux-owned state + what sysupgrade keeps (read-only; produces the state registry) →
2. U-TD7c1 keep list (`/lib/upgrade/keep.d/flux` from the registry): protects existing Beacons/parental data right away →
3. U-TD1 health probes before confirm (safety net for every later write) →
4. U-TD2 undo history →
5. U-TD7bw firewall include + parental bandwidth migration →
6. U-TD10 people pause/bedtime (uses the include) →
7. U-TD9c Access Map fixes + purposes on the router →
8. U-TD4a login back-off (browser) →
9. U-TD5B Wi-Fi schedule per SSID →
10. U-TD7c2 heal after upgrade (reinstall + restore from the registry) →
11. U-TD7b snapshots (built from the registry) →
12. U-TD7d firmware screen →
13. U-TD12 WireGuard client + kill switch →
14. U-TD6a alerts ntfy + Telegram →
15. U-TD13 adopt without join codes.
Pending / not approved: U-TD3, U-TD6b, U-TD6c, OpenVPN in U-TD12.
Each unit: backup, tests, full DoD, CHANGELOG entry with suggested commit, STATE row updated before the next unit starts.

---

## U-TD1: Check the changed service after apply (item 1). Area: network/wireless/DHCP
- **Goal:** after `uci apply` with rollback, and before `uci confirm`, run health probes for the configs that changed. If a probe fails within its budget, don't confirm: rpcd rolls back by itself, same as when the router stops answering.
- **Files:** `src/lib/healthProbes.ts` (new: probe registry keyed by config: `wireless`, `network`, `dhcp`), `src/lib/confirm.ts` (one hook before `uciConfirm()` in both `applyWithVerifiedConfirm` and `keepRun`), the probe UI line in `ConfirmApply.svelte`, mock parity, tests.
- **ubus (read-only):**
  - wireless: `network.wireless status` (each enabled iface has an `ifname`, radio `up`) + `hostapd.<ifname> get_status` (`status == "ENABLED"`).
  - network: `network.interface.<name> status` (`up`, an address when proto ≠ none).
  - dhcp: `file.exec /etc/init.d/dnsmasq running` **or** `service list {name:"dnsmasq"}` (pick whichever the 25.12 container shows is reliable).
  - All UNVERIFIED until checked on the container. `hostapd.*` needs a new ACL read entry: justified, read-only.
- **Compat:** probes only check what the change was meant to switch on. Interfaces/SSIDs the user disabled are skipped. A radio missing from the board is "not applicable", not "failed".
- **Failure modes:** a radio takes 20–40 s after `wifi reload` (DFS takes longer) → probe budget per config. **Q1:** default 45 s, DFS channels 75 s; the rollback timeout grows to match.
- **Recovery:** unchanged rpcd rollback. The UI says which service failed ("Wi-Fi network 'Home' did not start") and that the old settings come back in N s.
- **Tests:** probe pass/fail/timeout per config, DFS budget, probe ACL denied counts as "unknown" (confirm continues and a warning is shown, so it can't block forever), concurrent LuCI edit unaffected. HIL: change an SSID to an invalid hostapd setting (e.g. WPA3 on a wpad-basic image) → rolls back.

## U-TD2: Per-change undo history (item 2). Area: packaging (new rpcd helper) + every lockout-capable config
- **Goal:** for every confirmed apply, record which configs it touched, their content before and after, who made it, from which page and when. Changes made outside Flux (LuCI, ssh) are recorded as their own entries. "Undo" shows a diff and restores through apply-with-rollback.
- **Files:** `openwrt/files/usr/libexec/rpcd/flux.history` (new, **ucode**: JSON-safe and no shell interpolation; ucode is already a dependency), ACL entries in `flux.json`, `src/lib/history.ts` (exists: check what it holds first, then extend or rename), hooks in `confirm.ts`/`uciTx.ts`, `src/screens/ChangeHistory.svelte` (new, System hub), Makefile install line, mock, tests.
- **Methods:** `begin {configs[]}` (snapshot the committed state into `/var/run/flux-history/pending`, 0600; if it differs from the last recorded state, first record an "outside Flux" entry), `record {page}` (after confirm; the user is taken from the rpcd session, not from the client), `list` (metadata only), `get {id}` (content: holds secrets, so no read-only ACL), `restore_stage {id}` (stages the old content into the uci delta; the UI then applies it with rollback).
- **Storage:** `/etc/flux/history/` = `index.json` + one blob per distinct config state, named by its sha256. Cap: 100 entries / 384 KB, halved when the overlay has less than 1 MB free (`df` read). Config files are read with an empty `uci -P` save dir, so nobody's staged changes leak in.
- **Failure modes:** flash wear (a blob is written only when its hash is new); a crash between begin and record (the pending entry is dropped at next begin); a restore that touches the management path (goes through `mgmtGuard` like any edit).
- **Recovery:** history never blocks an apply: a failing `begin`/`record` gives a warning, not an error.
- **Tests:** ucode helper via the U-TD8a container (begin/record/list/get, caps, outside-change detection, no staged leak); UI diff + restore with mock; ACL deny for get. **Q2:** keep the 100 entries / 384 KB cap?

## U-TD3: Advanced-mode gate (item 3). Area: auth-adjacent (UI only)
- **Finding:** Flux signs in as root, and root has `*` in `/etc/config/rpcd`, so **no rpcd ACL can hide these calls from Flux** (UNVERIFIED on 25.12: check `rpcd` login defaults on the container). An ACL-based boundary would need a non-root Flux login, which you declined on 2026-12-16.
- **So the gate is an accident guard, not a security boundary**, and the UI says so plainly.
- **Correction found 2026-12-18 (U-TD2, VERIFIED on the 25.12.6 container through uhttpd /ubus):** a root login was **denied** `flux.history` until the method was added to `acl.d/flux.json`, i.e. root sessions get only what the installed ACL files grant, not `*`. So an ACL-based boundary may be possible after all; re-check `/etc/config/rpcd` login defaults when U-TD3 is picked up again.
- **Plan:** `flux.ui.advanced` (0/1) in `/etc/config/flux`. Off: `nav.ts` drops the VLAN/Segments edit, Port features, (list to confirm) routes, the command palette and deep links resolve to "Advanced mode is off", and the screens' code chunks are never loaded. Turning it on needs a typed risk confirmation. Plain UCI write (not network-affecting).
- **Files:** `nav.ts`, `stores.ts` (flag), Administration toggle, tests (routes absent while off, deep link blocked, palette filtered).
- **Q3:** OK with a UI-only accident guard? Which screens count as advanced: Segments/VLAN edit, Port features, Dual WAN, IPv6 advanced, Firewall raw rules, Software remove?

## U-TD4: Login throttling (item 4). Area: auth
- **Step 1 (verify):** read rpcd `session.c` for 25.12 (`rpc_login`) and test 10 bad logins on the container. My recollection is that rpcd has no throttle: UNVERIFIED.
- **If none:** (a) client-side back-off in `Login.svelte` (1, 2, 4… s, max 30 s; it shows the wait). UX only, and it says so in a code comment. (b) Router-side: rpcd can't be wrapped. The only real option is an nftables meter on new TCP connections to the uhttpd port per source (e.g. > 30/min → drop for 60 s). That also slows normal page loads, so it's opt-in, with the limit set high.
- **Q4:** (a) only, or (a) + opt-in (b)?
- **Tests:** back-off timing, reset on success, survives reload (sessionStorage); (b) via the firewall packet test (U-TD8b).

## U-TD5: Wi-Fi schedule (item 5). Area: wireless
- **Option A (preferred if available):** a Flux UI on the official `wifischedule` package (`/etc/config/wifi_schedule`, cron, per radio). Installed on demand, like other optional packages. Availability on 25.12 is UNVERIFIED.
- **Option B:** Flux's own schedule, per SSID: `flux.wifisched_*` sections + `# flux-wifisched` cron lines calling `/usr/libexec/flux/wifi-sched` (new, pinned in ACL as a fixed command, no arguments from the UI). It toggles `wireless.<iface>.disabled` at runtime without committing (`ubus call network.wireless` down/up per iface is UNVERIFIED), so flash isn't written twice a day.
- **Guard:** saving a schedule that turns off the radio/SSID the browser is connected through is blocked unless a wired path exists (`mgmtGuard.assessWirelessRisk`). The schedule never applies to the mesh backhaul.
- **Q5:** A (radio-level, official package) or B (per SSID, own helper)?
- **Tests:** cron line round trip (existing crontab delta helpers), guard cases, mock, HIL: off/on at the scheduled minute.

## U-TD6: Alerts and MQTT / Home Assistant (item 6). Area: packaging (new helper, hotplug, cron, secrets)
- **Split:** U-TD6a core + ntfy + Telegram; U-TD6b email (needs `msmtp`, installed on demand); U-TD6c MQTT + HA discovery (needs `mosquitto-client-nossl/ssl`).
- **Events:** WAN down/up (extend the existing `99-flux-wan` hotplug), new device (dnsmasq `dhcp` hotplug events: the `/etc/hotplug.d/dhcp` add action is UNVERIFIED on 25.12), mesh node offline (cron every 5 min reading `/etc/flux/mesh-peers.json`). Each event type has an on/off switch, a quiet time and a rate limit (max 1 per type per 10 min).
- **Sender:** `/usr/libexec/flux/notify` (new, shell; reads the secrets file itself; HTTPS with `uclient-fetch` + `ca-bundle`; message text is JSON-encoded via jshn, never put into a shell string).
- **Secrets:** `/etc/flux/alerts.secret` 0600. ACL method `alerts.set_secret` is write-only; `alerts.get` returns `{configured: true}` only. "Send test" button.
- **Q6:** start with U-TD6a only?

## U-TD7: Survive firmware updates (item 7). Area: packaging + firewall
- **U-TD7a inventory:** grep paths written by `src/lib/*` and `openwrt/files*`, then verify every UNVERIFIED row of the TO_DO 7a table on the 25.12 container (`/etc/crontabs` in `sysupgrade -l`, apk keys, conffiles). Read-only work, but it decides the rest.
- **U-TD7bw parental bandwidth limits fix (row 7):** limits move from `/etc/nftables.d/flux-bw.nft` to `flux.bw_limit` sections (already in UCI) + one firewall `include` (`type script`, `path /usr/share/flux/fw-include.sh`), which rebuilds an own `table inet flux` on every firewall reload. Migration converts existing rules once, idempotently. Same include serves U-TD10. Firewall apply goes through rollback. Tests: migration, include output (via U-TD8b packet test), reload idempotence.
- **U-TD7b snapshots:** `flux.snapshot` helper (ucode): `create`, `list`, `get` (download), `delete`, `preview {id}` (diff), `restore_stage {id}`; manifest per TO_DO 7b; `/etc/flux/snapshots/` keep last 5, 1 MB cap, write only on hash change; schedule via `# flux-snapshot` cron; optional passphrase encryption of downloads (UNVERIFIED tool: `openssl` is not in base; the alternative is WebCrypto AES-GCM in the browser, **preferred**: no router dependency). Off-router push to a mesh peer is deferred to a later unit.
- **U-TD7c keep + heal:** `/lib/upgrade/keep.d/flux` (`/etc/flux/`), `/lib/upgrade/flux.sh` registering program files only during sysupgrade (not in backups); postinst cleans stale `/www/flux/assets/*`; `/etc/uci-defaults/95-flux-heal` + `/usr/libexec/flux/heal` (first boot: re-register exact version from the signed feed, reinstall missing packages from the manifest, retry with back-off on WAN-up, never block boot, writes `/etc/flux/heal-report.json` for the UI). Everything verified on the container: sysupgrade `-l`/backup content and `keep.d` behaviour.
- **U-TD7d firmware screen:** "Take snapshot + download" before flashing, list of packages that will be lost, owut/ASU request including Flux + packages where available.
- **Q7:** order U-TD7a → U-TD7bw → U-TD7c → U-TD7b → U-TD7d OK? WebCrypto for download encryption OK?

## U-TD9c: Access Map fixes (item 9, write side). Area: firewall
- After U-TD9a/b (read-only), "Fix" buttons turn a mismatch into the smallest firewall change (e.g. add a `lan` → `guest` REJECT rule, turn on `isolate`), with a diff and apply-with-rollback. Purpose tags are stored as `flux.zone_purpose` sections. **Q9:** approve the write side now or decide after seeing the read-only map?

## U-TD10: People: pause and bedtime (item 10). Area: firewall
- **Model:** `flux.person` sections (name, device MACs), `flux.pause` (person, until-epoch or "until resumed"), `flux.bedtime` (person, days, from–to).
- **Enforcement:** the U-TD7bw include builds `table inet flux` with a `forward` chain at priority `filter - 1`: `ether saddr {macs}` + `meta time/day/hour` matches → drop, plus reject of established flows (the chain sits before fw4's ct accept). DHCP/DNS to the router (input chain) and same-network traffic (not forwarded) stay allowed. A timed pause ends by itself through the time match, with no cron. `meta time`/`meta hour` support in the 25.12 kernel/nft is UNVERIFIED; checked in U-TD8b.
- **UI:** People screen (Parental hub): group devices, pause 1 h / until morning / until resumed, bedtime. Shows its known limits: hardware flow offloading bypasses it (a warning appears when `flow_offloading_hw` is on), DST change takes effect at the next firewall reload, IPv6 privacy addresses are covered because matching is by MAC.
- **Tests:** rule generation (pure), packet test (U-TD8b), mock, rollback on apply.

## U-TD12: VPN client with kill switch (item 12). Area: network + firewall
- **Builds on** `src/lib/vpn.ts` (WireGuard/OpenVPN import, PBR). Adds: per-device or all-device selection (pbr policies), kill switch = a fw4 rule `src lan, src_mac/ip ∈ selected, dest wan, REJECT` (devices can't leave via WAN when the tunnel is down), bypass list (IPs/networks; site names need `dnsmasq-full` nftset, detected at runtime), IPv6: a tunnel without IPv6 → reject IPv6 forward for the selected devices, a tunnel with IPv6 → route it.
- **Guard:** the admin's own device can't be put behind the kill switch without a confirm (`mgmtGuard`), because a broken tunnel would cut its internet (not its access to the router).
- **Tests:** rule generation, mock, packet test incl. IPv6 leak (U-TD8b), rollback.
- **Q12:** WireGuard only first (OpenVPN later)?

## U-TD13: "Ready to adopt" without join codes (item 13). Area: mesh + auth + network
- **Discovery:** the gateway lists `role=standalone` Flux routers from umdns + the neighbour table (LAN only), probing at most 16 at a time at low priority, rescanning every 10 min.
- **Adopt:** the user types the AP's root password (empty allowed). `flux.mesh adopt {ip, password}` signs in to the AP's `/ubus` **router-side** (`uclient-fetch` over HTTPS when the AP serves it, else HTTP on the LAN with a warning). The password is used once, never stored or logged. Then: generate the sync key, push settings, run key proof (AP proves it holds the key: HMAC(key, nonce‖ip)), pin the AP's HTTPS certificate fingerprint, and from then on talk to it over pinned HTTPS only.
- **Never remote:** "Prepare as access point" stays a step on the AP itself. Join codes stay as the fallback.
- **ACL:** the AP-side public ACL grows by `prove` + `cert` only (unauthenticated, no secrets out).
- **Tests:** wrong/empty password, key-proof failure, MAC-spoof attempt, pinned-cert mismatch, timeouts; HIL rows Gateway + Adopted AP / Monitored AP per Phase 7 scope.
- **Q13:** accept the first-password-trusts-the-LAN-once trade-off (as in TO_DO)?

---
**(Superseded by the run order in "User decisions" above.)** Original suggested order: U-TD7a → U-TD1 → U-TD2 → U-TD7bw → U-TD10 → U-TD3 → U-TD4 → U-TD5 → U-TD7c → U-TD7b → U-TD7d → U-TD12 → U-TD6a → U-TD13 → U-TD9c → U-TD6b/c.

---
# 2026-12-22: Plan-First blocks for the follow-ups the user asked for
Done without approval (ungated, tested): site copy, 800 KB budget recorded, **U-DST** bedtime after a DST/timezone change (tz-watch, VERIFIED in a 25.12.6 container), `editCrontab(edit, client)` (cron edits now land on the router they are meant for).

## U-SCHED-AP: Wi-Fi schedules on Adopted and Monitored APs. Area: wireless + mesh
- **Facts (verified in code):** every AP runs core `flux` (flux-mesh DEPENDS +flux), so it already has `wifi-sched.uc`, the `flux.wifisched` UCI type and the cron ACL. The Gateway already writes to APs through their signed-in session (`getBeaconClient(ip)`, as Parental does on Monitored APs). The schedule lib takes a `client` everywhere except the crontab, fixed above.
- **Adopted APs (mirror the Gateway):** a Gateway schedule gets "Also on adopted access points" (default on). On save/delete, Flux writes the same `flux.wifisched` sections (marked `origin 'gateway'`) to every signed-in Adopted AP whose SSIDs match, plus its cron line, through that AP's session. APs that are offline or not signed in are listed as "not updated" with Retry; the existing Adopted-AP sync (`syncAdoptedBeacons`) also re-pushes schedules, so a newly adopted AP picks them up. Removal on un-adopt: the AP's mirrored sections and cron line are deleted (an AP that leaves keeps no Gateway schedule).
- **Monitored APs (independent):** a router picker at the top of the Wi-Fi Schedule tab: "This router" + each signed-in Monitored AP. Picking an AP loads its own SSIDs and schedules through its session and saves there; same editor, same guards.
- **Clock:** before saving to an AP, Flux reads its time zone (`system` UCI) and clock (luci getUnixtime); a different zone or a clock off by >2 min shows a warning (the AP turns Wi-Fi off by its own clock).
- **Safety:** the management-path guard checks the SSID the browser uses on *that* AP too (an AP's Wi-Fi can carry the admin's session). Wi-Fi off never touches mesh backhaul or client links (existing helper rule). No change to sync_wifi or flux.mesh on the AP.
- **Tests:** mock-router per AP (mirror, offline AP, partial failure, un-adopt cleanup, monitored picker, TZ warning); container check: two 25.12.6 containers, Gateway mirrors to AP, AP cron line present, helper dry-run on the AP.
- **HIL rows:** Gateway+Adopted AP and Gateway+Monitored AP, before/during/after a schedule window, and after the AP leaves.
- **Q-A:** OK that Adopted APs follow the Gateway by default (toggle per schedule)?

## U-SNAP-MORE: Snapshot import, USB copy, mesh-peer copy. Area: packaging (rpcd + ACL) + restore of lockout-capable configs
- **Import (browser only, no backend change):** "Restore from file…" accepts a downloaded `.json` or `.enc.json` (passphrase asked, decrypted in the browser). Schema + size checked; model compared with this router (same warning + explicit OK as today); diff computed against the live configs; staged into the Changes Bar with the existing plan-first restore; apply keeps rollback + management guard. Nothing is written to the router until Apply.
- **USB copy:** new `flux.snapshot` methods `usb_targets` (mounted block devices under `/mnt` from `block info`, writable, not the overlay) and `copy_usb {id, mount}` (mount must be one of `usb_targets`; writes `<mount>/flux-snapshots/<id>.json` 0600, atomic, keeps last 5). ACL: admin only. UI: "Copy to USB" per snapshot when a target exists; and "Copy every new snapshot to USB" option (stored in `flux.snapshot_cfg`). UNVERIFIED until container check: `block info` output on 25.12.6.
- **Mesh-peer copy:** new `flux.snapshot` methods `put_peer {snapshot}` (store a peer's snapshot under `/etc/flux/snapshots/peers/<model-host>/`, size/count capped, 0600) and `list_peer`. The Gateway pushes its latest snapshot to each signed-in Adopted AP after it changes, and pulls each AP's latest snapshot; Firmware screen shows "Copies on other routers" with Restore. Only over the existing authenticated AP session; refused for Monitored APs unless the user turns it on per AP (they keep independent configs). Flash budget: peers cap 3 snapshots each / 1 MB total.
- **Tests:** browser import (plain, encrypted, wrong passphrase, other model, tampered JSON, too big); rpcd methods in a 25.12.6 container (path escape attempts, non-USB mount refused, caps, 0600); peer push/pull with two containers.
- **Q-B:** USB: copy only on request, or also an automatic copy of every new snapshot?

## User decisions (2026-12-22)
| Unit | Decision |
|---|---|
| U-SCHED-AP | APPROVED as planned. Q-A: Adopted APs follow Gateway schedules by default, toggle per schedule. |
| U-SNAP-MORE | APPROVED: import, USB, mesh-peer copy. Q-B: USB copy on request + opt-in "copy every new snapshot". |
| Next | Phase 6 (automated tests, coverage) then Phase 7 (HIL), as numbered in docs/ENGINEERING_BASELINE.md. |
| Budget | Keep 800 KB gzip total. |
| Package updates | Keep strict (2026-12-22): refuse add-on updates that also pull firmware-feed parts; the firmware update brings them. |
