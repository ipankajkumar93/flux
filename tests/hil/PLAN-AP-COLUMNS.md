# Phase 7: Adopted AP and Monitored AP columns, execution plan

Written 2026-12-23. Source data: `tests/hil/coverage.md` (Adopted AP 20 tested / 301 untested;
Monitored AP 17 / 366), `coverage-map.json`, `matrix.yaml`, every `tests/hil/*.hil.ts`.
R1 = 192.168.1.1 (Gateway). R2 = 192.168.1.2 (the AP).

## 0. How the AP columns run

- **`HIL_COLUMN`** (new, `tests/hil/lib/dut.ts`): `adopted` or `monitored` re-runs a parameterised s0
  row on R2 (`DUT` = R2, `PEER` = R1 as client / ping target). Unset or `gw` = R1, exactly as before.
  Each re-run reports under its own row id: `rowId('A1')` is `A1`, `A1-ADP` or `A1-MON`. A Gateway pass
  never counts for an AP column. A `beforeAll(expectColumn)` fails at once when R2 is not in the
  claimed mode. An unknown value throws.
- **Grep by row id, never by the old tag alone.** `@s0w`, `@w` and `@a` also match specs that are
  NOT parameterised. With `HIL_COLUMN=adopted`, each parameterised title ends its id in `-ADP `, so
  `--grep " (SL1|A6)-ADP "` selects only those rows.
- **Non-`@mutate` rows also run at 375 px** (the mobile project). Add `--project desktop` only for
  mutating batches; `@mutate` rows are desktop-only anyway.
- **Coverage:** add each new id to `matrix.yaml` (status `todo`, then the real status). Then add
  `"adopted:<ID>"` / `"monitored:<ID>"` to `coverage-map.json` (section 4) and run
  `python3 -I scripts/hil/coverage.py`.

## 1. Switching R2's mode with existing specs

| Step | Command | Precondition (asserted by the spec) | State it leaves |
|---|---|---|---|
| R1 → Gateway | `npm run hil -- --grep "S1a "` | R1 `flux.mesh.role=standalone` | R1 controller (PIN, usteer, 802.11r). **Skip when R1 is already controller.** Needed again only after `S3-GW`. |
| R2 → Wired AP | `npm run hil -- --grep "S1c R2"` | none; it is re-run safe | R2 lan static .2 gw/dns R1, wan off, DHCP off, firewall + odhcpd stopped. Already true after any leave with pre-Adopt reset. |
| **Into Adopted** | `npm run hil -- --grep "S1d"` then `--grep "S1e"` | R2 standalone, nothing staged | R2 `agent/adopt`, R1's SSIDs/key/802.11r/usteer/country/NTP. S1e proves clients join R2 and get a lease from R1. |
| alt. Into Adopted | `npm run hil -- --grep "J1 "` | R2 standalone | Same, via the join code. |
| **Out of Adopted (Leave Mesh, priority)** | `npm run hil -- --grep "S3-AP"` | R2 `agent` | R2 standalone. network/dhcp/firewall/wireless/system byte-exact vs `~/flux-hil-backups/2026-12-22-pre-adopt/192.168.1.2.wiredap.uci`. R1 nodes clean. |
| alt. Out of Adopted | `npm run hil -- --grep "S3 Remove"` | R2 `agent` | Same, removed from the Gateway (HW-6 sign-in path). |
| **Into Monitored** | `npm run hil -- --grep "@m1"` | R2 standalone | R2 `agent/monitor`, its own config kept (only a missing country filled). Writes `.results/m1-ntp-before.json`. |
| alt. Into Monitored | `npm run hil -- --grep "J2 "` | R2 standalone | Same, via the join code. |
| **Out of Monitored** | `npm run hil -- --grep "@m3"` | R2 `monitor` | R2 standalone, own config as during monitoring, NTP back (HW-11). |
| After leave sweep | `npm run hil -- --grep "@s0 192\.168\.1\.2"` | R2 standalone | Read-only: every route opens clean on R2 (the "after leave" stage). |

Ordering trap (fixed 2026-12-23, test-side): M2-W renames R2's 2.4 GHz SSID to `FluxHIL-R2`; it now puts
R2's `wireless` back byte-exact itself at the end of the row (and in the file's afterAll if it failed half-way),
so M3 and a later `S3`/`S3-AP` pre-Adopt byte-exact check see R2's own Wi-Fi. Every Monitored-AP Wi-Fi row
(W1/W4/W5/W4-DEL/W13/W13a/W14-MON, MESH-MON) also restores R2's `wireless` byte-exact in its afterAll.
Still run the Adopted column first: fewest mode changes.

## 2. Run order (fewest mode changes: 4)

Every batch runs with R2 in the stated mode. Within a mode: read-only first, then config writes, then
radio and on-air changes, then lockout-capable ones (each has its own rollback). Commands are exact
(Playwright `--grep` is a JS RegExp: plain `|`, the spaces around ids are intentional).

### Phase A: R2 Adopted AP

```sh
export HIL_COLUMN=adopted
# A0 switch in (skip when `uci get flux.mesh.mode` on R2 is already adopt)
npm run hil -- --grep "S1d|S1e"
# A1 read-only (W16-ADP self-skips: Extend is Gateway-only on an Adopted AP)
npm run hil -- --grep " (SL1|A6|A8|A8b|PR-LINK|W12|W16)-ADP |LAN-LOCK-ADP|ND1-ADP|W-LOCK-ADP|MESH-LOCK-ADP"
# A1b read-only, new 2026-12-23 (SW1-SW3-ADP: R2's own add-on list, no fleet; DV-ADP desktop table only)
npm run hil -- --grep " (W9|FB2b|SW1-SW3)-ADP |WAN-ADP|CH-ADP|DV-ADP"
# A2 config writes, each ends byte-exact
npm run hil -- --project desktop --grep " (A3|A4|A4-CRON|A4-PRESET|A5|A10|A1|A1b|A2|A12|A13|FB1|W6|SU1|SU2|SU3|AM2|RT1|PK-CURL)-ADP |IF1-ADP"
# A2b config writes, new 2026-12-23 (D rows in file order, D-RESTORE last; afterAll puts R2's dhcp back
# byte-exact). AL2-ADP removes R2's default route at runtime for 90 s (self-restoring; LAN stays up).
npm run hil -- --project desktop --grep " (D2|D2b|D3|D4|D5|D-RESTORE|FB2a|SW4)-ADP |AL2-ADP"
# A3 radio / on air (W11-ADP and W3b-ADP self-skip: SSID level and country are the Gateway's)
npm run hil -- --project desktop --grep "W-RADIO-ADP|CH24-ADP| (W9b|W10|W11|W3b)-ADP "
# A4 lockout-capable, each with its own rollback (L4-ADP self-skips)
npm run hil -- --project desktop --grep " (A11|A14|L4-RB|L4)-ADP "
# A5 nothing left behind; Gateway-only panels intact
npm run hil -- --grep "S2-P"
# A6 Leave Mesh (priority), then the after-leave sweep on R2
npm run hil -- --grep "S3-AP"
npm run hil -- --grep "@s0 192\.168\.1\.2"
```

### Phase M: R2 Monitored AP

```sh
export HIL_COLUMN=monitored
npm run hil -- --grep "@m1"                                   # M0 switch in
npm run hil -- --grep " (SL1|A6|A8|A8b|PR-LINK|W12|W16)-MON |M2 |M2-GW"   # M1 read-only
npm run hil -- --grep " (W9|FB2b|SW1-SW3)-MON |MESH-MON-RO|OPMODE-MON"      # M1b read-only, new (OPMODE-MON never applies)
npm run hil -- --project desktop --grep " (A3|A4|A4-CRON|A4-PRESET|A5|A10|A1|A1b|A2|A12|A13|FB1|W6|SU1|SU2|SU3|AM2|RT1|PK-CURL)-MON "  # M2
npm run hil -- --project desktop --grep " (D2|D2b|D3|D4|D5|D-RESTORE|FB2a|SW4)-MON "   # M2b config writes, new
npm run hil -- --project desktop --grep " (W9b|W10|W11|W3b)-MON "   # M3 radio: W11/W3b DO run (R2 owns its SSIDs)
# M3b R2's own Wi-Fi, new: SSID edit/add/hide/delete, All Bands, radio, steering; each restores R2's wireless byte-exact
npm run hil -- --project desktop --grep " (W1|W4|W5|W4-DEL|W14|W13|W13a)-MON |MESH-MON "
npm run hil -- --project desktop --grep " (A11|A14|L4-RB|L4)-MON "  # M4 lockout-capable
# M4b networking rows, new 2026-12-24 (U-HIL-MON-NET; not run yet). Read-only first, then the writes:
npm run hil -- --project desktop --grep " (N4|ND1|IF1)-MON |CH-MON"
npm run hil -- --project desktop --grep " (W7-RB|W7|W7-DEL|W8|N2|AL2|WZ5|VPN3)-MON "
npm run hil -- --project desktop --grep " (DV2|DV3|DV5|PC2|L3)-MON "   # M4b Devices / People / Local names on R2
npm run hil -- --project desktop --grep " LD2-MON "   # M4c R2 DHCP confirm/Cancel, on then off (user go-ahead 2026-12-24)
npm run hil -- --project desktop --grep " (FZ1|FZ1m|F1|F2|F4|F5)-MON "  # M4b R2's own firewall (needs fw4 running; each byte-exact)
npm run hil -- --grep "M2-W"                                  # M5: renames R2's 2.4 GHz SSID, then restores it byte-exact
npm run hil -- --grep "@m3"                                   # M6 leave
npm run hil -- --grep "@s0 192\.168\.1\.2"                  #    after-leave sweep
```

Rows parameterised 2026-12-24 (U-HIL-MON-NET, status `todo`; the Adopted column skips them: Managed by
Gateway, or its own -ADP row):
- **W7-RB-MON / W7-MON / W7-DEL-MON** (s0-writes-guest): Guest create on R2 through apply-with-rollback; unconfirmed = byte-exact rollback; kept = UCI as on R1, fw4/dnsmasq on R2 logged and checked when loaded, R1 joins pinned to R2's guest BSSID, guest cannot reach R2's LAN/guest address or a LAN host (internet logged); delete = byte-exact.
- **W8-MON** (s0-iot): IoT Local-only on R2: UCI as on R1, fw4 checks when loaded, R1 client gets R2's IoT lease (when dnsmasq runs), no internet / R2 LAN / LAN host; Internet on = forwarding rule only (no WAN on a Wired AP, logged); delete byte-exact.
- **VPN3-MON** (s0-vpn-wireguard): wireguard-tools via R2's Software + HW-34 restart notice (R2 back on its address, route via R1, 2.4 GHz on air); R2 connects out to a runtime test server on R1; split tunnel; Remove byte-exact; uninstall byte-exact. VPN0-VPN2 skip on APs (server on an AP: product question).
- **N2-MON** (s0-ipv6): form = R2's dhcp.lan / wan6; "Hand out IPv6" never changed (Server/Relay would send RAs onto R1's LAN); WAN IPv6 on/off with rollback, lan never restarts, RA on br-lan as before; network + dhcp equivalent, afterAll byte-exact.
- **N4-MON** (s0-wan-live): "Internet via LAN", Gateway row = R2's route (R1), no Reconnect, Test internet = R2 ping, Look up = R2's public IP. Read-only.
- **IF1-MON** (s0-ifaces): lan Restart refused, Stop asks + Cancel, lan never restarts; wan/wan6 rows logged for IF2. Read-only.
- **ND1-MON** (s0-doctor): "Internet comes through the LAN from 192.168.1.1 (access point)", no double NAT, no WAN-down critical, logged error shown. Read-only.
- **AL2-MON** (s0-alerts-wan): Telegram stored in R2's 0600 secret only, then removed; ntfy to the laptop; probe on via "Speed & Uptime ›"; 90 s runtime default-route removal → "down" then "back"; flux + crontab + secret as before.
- **WZ5-MON** (w-wizard-fields): R2's wizard: Show password ×2, country swapped and back (regdomain), WPA2 → hostapd, R1 joins pinned (no DHCP); R2 network/dhcp/firewall and R1 untouched.
- **CH-MON** (s2-adopted-sys): R2's own card "Monitored AP"; no Adopted-only or 802.11r rule; DNS-rebinding iff rebind_protection '0'; HTTP iff no redirect; no "on Gateway & Sync" fixes. Read-only.

PR-LINK-MON expects nothing special: Network Segments is a normal page on a Monitored AP. The
Monitored-only new specs of section 3b are written (M1b, M3b above); OPMODE-MON is read-only: the
rollback-only mode switch still needs the user's approval.

## 3. Per column, per screen

Legend: **(a)** existing spec re-run unchanged against R2; **(b)** existing spec that needed a small
parameterisation (DONE = written in this unit); **(c)** legitimately N/A on that mode, verified as
hidden/managed instead of tested; **(d)** needs a new spec.

### 3a. Adopted AP (301 untested)

**(c) N/A on an Adopted AP, verified, not tested.** Every page in `src/lib/nav.ts`
`GATEWAY_ONLY_PAGES` (guest, iot, extend, apmode, segments, dualwan, ddns, qos, portfwd, dmz, upnp,
firewall, aiprotect) renders `ManagedByGateway` (`src/components/LazyScreen.svelte:69`). S2-P
(pass) already checks the panel, the reason and the link to R1 on R2, and that R1 never shows it. In
coverage.md these screens already have no Adopted controls (`-`). Also N/A: Main Wi-Fi > All Bands (not
rendered when managed), Add/Delete SSID (asserted absent by W-LOCK-ADP), Mesh Wi-Fi roaming /
steering (asserted locked by MESH-LOCK-ADP).

| Screen (untested) | (a)/(b) existing | (c) | (d) new |
|---|---|---|---|
| Administration (26) | (b) DONE `s0-writes-admin` A1/A1b/A2/A11/A12, `s0-admin-access` A13/A14 | Reboot router = X row (user go-ahead only) | **A-PW-ADP**: Change password / New / Confirm / Show password on R2. Credential change: J3-style temporary password, user approval needed |
| Alerts (13) | (b) DONE `s0-writes-alerts` A10 | | **AL2-ADP** WRITTEN (s2-adopted-sys): "Internet goes down" on an AP. Runtime `ip route del default` on R2 for 90 s (no UCI), ntfy listener as AL2. Also asserts what "An access point goes offline" / "A new device joins" mean on an AP (UNVERIFIED) |
| Devices: All / Online / Offline / Static IP / Parental / Limited / Blocked (8 each) | none parameterisable: DV2/DV3/DV5 assume R1's DHCP | | **DV-ADP** WRITTEN read-only (s2-adopted-devices): pills on R2 = `iw station dump` on R2 (a client held on R2: `probeWifiHeld` cannot pin a BSSID, so either add a pin option to lib/wifiClient or set R1's 2.4 radio down meanwhile); CSV/JSON = the list; Search; Add static device opened + cancelled. Needs a product decision first: should an AP offer Add static / Block at all (see bugs) |
| Active Leases (2) | | | Make static: product decision (bug candidate). Search: covered by LAN-LOCK-ADP once R2 lists any lease |
| IP & DHCP (4) | (b) DONE `s0-lan-ip` L4-RB (unconfirmed change rolls back; R2 still adopted) | L4 (kept move) skipped on AP columns | **LAN-LOCK-ADP** DONE (DHCP locked + Managed by Gateway). A kept address change (**LAN-MOVE-ADP**) needs user approval: it moves R2 off the address the Gateway manages it at |
| Interfaces (3) | | | **IF1-ADP** DONE (lan protected). **IF2-ADP** (Start/Stop on the disabled wan/wan6): decide first whether Flux should offer them on an AP |
| Ports & Routes (6) | (b) DONE `s0-routes` RT1 (via R1); (b) DONE PR-LINK (lands on Managed by Gateway) | | `?unnamed` route fields are an a11y gap (already listed in coverage.md) |
| DNS & Local Names (19) | (b) DONE `s0-writes-dns` D2-D5 + D-RESTORE: GW→DUT, the DNS client AP→PEER. R1 queries R2's dnsmasq at 192.168.1.2. Big file: 206 lines | | Product decision first: clients of an Adopted AP use the Gateway's DNS (lease from R1), so these settings reach only R2's own lookups (bug candidate) |
| IPv6 (3) | `s0-ipv6` N2 assumes wan6 + odhcpd | | **IPV6-ADP** after a product decision: wan6 is disabled and odhcpd stopped on a Wired AP, yet the page is offered |
| Connection & VLAN (2) | `s0-wan-live` N4 has Reconnect (not on an AP) | | **WAN-ADP** WRITTEN (s2-adopted-sys): Test internet = R2 `ping 1.1.1.1`; Look up = R1's public IP (`curl` on R1) |
| Main Wi-Fi + 2.4/5 GHz (20 each) | (b) DONE `s0-writes-wifi-adv` W10 (R1 is the client), W12 (asserts the locked name) | W11 / W3b skip (SSID level + country locked) | **W-LOCK-ADP**, **W-RADIO-ADP** DONE |
| Channel Scanner (5) | (b) DONE `s0-wifi-scan` W9b (5 GHz; restores R2's own channel) | | **CH24-ADP** DONE |
| Mesh Wi-Fi (2) | | | **MESH-LOCK-ADP** DONE |
| Wi-Fi Schedule (1) | (b) DONE `s0-wifisched` W6 (R2's SSID; no mirror checkbox) | | |
| Speed & Uptime (9) | (b) DONE `s0-speed` SU1-SU3, `s0-pkg-curl` PK-CURL | | |
| Services & Tasks (16) | (b) DONE `s0-services` A4/A4-CRON, `s0-misc-gw` A4-PRESET | | |
| System Log (4) | (b) DONE `s0-syslog` SL1 | | |
| LED Config (1) | (b) DONE `s0-leds` A3 | | |
| Change History (2) | (b) DONE `s0-history` A5 | | |
| Diagnostics (15) | (b) DONE `s0-diag` A8/A8b (ping R1, first hop R1, no NAT note on an AP) | | |
| Network Doctor (1) | | | **ND1-ADP** DONE |
| Firmware & Backup (14) | (b) DONE `s0-backup` A6, `s0-snapshots` FB1. (b) DONE `s0-firmware-more` FB2a/FB2b: GW→DUT, FB2c skipped on AP columns | Factory reset / Upload & verify / Restore from file = X rows | |
| Software (16) | (b) DONE `s0-software` SW1-SW3 + SW4 (no Router picker / fleet rows on an AP: asserted; SW5 GW only): GW→DUT, AP→PEER (SW1 reads both routers) | Install buttons beyond curl: same code path as SW4, so mark N/A-by-equivalence only if the user agrees | |
| Access Map (2) | (b) DONE `s0-accessmap-purpose` AM2 | | Bug candidate: zones of a stopped firewall |
| Config Health (2) | `s0-config-health` A9 is fleet-wide from R1 | | **CH-ADP** WRITTEN (s2-adopted-sys): Rescan on R2 = R2's own findings; Manage opens R1? (UNVERIFIED what Manage does on an AP) |
| Parental Controls > People (1) | | | Product decision first: rules on R2 are fw4 rules and R2's firewall is stopped (bug candidate) |
| WireGuard & OpenVPN (9) | `s0-vpn-wireguard` assumes R1's firewall zones | | Product decision first (same reason) |
| Setup Wizard (10) | WZ-ADOPTED (pass) covers Country locked + Wi-Fi Managed by Gateway. Map `select:Country / region` and the step-3 fields to `adopted:WZ-ADOPTED` in coverage-map | | **WZ-PW-ADP**: admin password fields, user approval (credential) |

### 3b. Monitored AP (366 untested)

A Monitored AP is its own router to Flux: nothing is Managed by Gateway (M2 asserts that). In this
lab, R2 is also a **Wired AP** (its firewall and odhcpd are stopped by `apMode.ts:225`).

| Group | Plan |
|---|---|
| Everything in 3a marked (b) DONE | Re-run with `HIL_COLUMN=monitored` (`-MON` ids). W11-MON and W3b-MON run here; W16-MON runs (Extend is not Gateway-only for a Monitored AP) |
| Main Wi-Fi (incl. All Bands 9, Add/Delete SSID, Radio) | (b) DONE (2026-12-23; + Share QR / Show password on the All Bands row in W14-MON): `s0-writes-wifi` W1 (W2/W3 assume R1's 5 GHz STA uplink and do not apply to R2), `s0-writes-wifi-ssid` W4/W5/W4-DEL, `s0-wifi-allbands` W14, `s0-wifi-radio` W13 (drop the uplink-follow assertions on R2). All: GW→DUT, AP→PEER (R1 is the probe client), pinned to R2's BSSID |
| Mesh Wi-Fi: Band Steering, Roaming assistant, dBm, Seamless roaming (4) | (d) WRITTEN **MESH-MON-RO** + **MESH-MON** (m2-monitored-mesh): editable on R2. Each toggle → R2's usteer uci + `ubus call usteer get_config`; R1 untouched; byte-exact |
| Firewall & Offload (21), DMZ (3), Port Forwarding (1) | (b) DONE 2026-12-24 (U-HIL-MON-FW), not run yet. Needs R2's fw4 running with stock lan/wan zones (asserted, never started by the rows). Every row: GW→DUT, R1 is the lan host, R2 SSH + Flux checked BEFORE each Keep (a cut management path → no Keep → rpcd rolls back), lan input/forward and defaults policies never touched, R2 `firewall` byte-exact at the end (`uci export`), nothing staged. No internet-side claims: R2's wan has no device. Adopted column skips them (Managed by Gateway, S2-P) |
| ↳ FZ1-MON (`s0-fwzones`) | wan incoming/forward → uci + `input_wan`/`forward_wan` jump targets; wan outgoing DROP → `output_wan` jump drop_to_wan while R2 stays online (uplink is lan); lan NAT on/off → `srcnat_lan` masquerade; zone forwarding wan→lan add/remove → `forward_wan` "Accept wan to lan forwarding"; byte-exact |
| ↳ FZ1m-MON (`s0-fwzones-mobile`, 375 px) | lan / wan NAT switches → `srcnat_lan` / `srcnat_wan` masquerade in R2's ruleset; wan NAT off leaves R2 online; equivalent, then restored and asserted byte-exact |
| ↳ F1-MON (`s0-writes-firewall`) | Open access wan:8080 → R1:80 tcp: uci redirect (src wan, DNAT) + `dstnat_wan` `dport 8080 … dnat ip to 192.168.1.1:80`; delete → gone; byte-exact. No outside curl. F3 stays Gateway-only (skips) |
| ↳ F2-MON (`s0-writes-fwrules`) | rule lan→wan icmp src R1 DROP: uci + nft comment; R2 itself still pings; Disable → gone from nft; Edit rename; Delete → byte-exact. No routed-traffic claim |
| ↳ F4-MON (`s0-writes-fwrules`) | Enable DMZ → R1: `firewall.dmz` (DMZ, src wan, dest lan, proto all, DNAT, dest_ip R1) + `dstnat_wan` `dnat ip to 192.168.1.1`; Turn off → gone; byte-exact. No outside curl |
| ↳ F5-MON (`s0-writes-fwdefaults`) | drop invalid / SYN-flood / software offload flipped → R2 uci + R2 ruleset; R2 online; back; then restored byte-exact (Flux replaces the stock `syn_flood` alias). Flux applies defaults without a rollback timer |
| Guest Wi-Fi (1), IoT Wi-Fi (4), Protection & Adblock (3) | Decision needed (bug candidate 4): W7/W8 nft checks need R2's firewall; mark N/A-by-role for a Wired Monitored AP or verify a warning. Do not start R2's firewall to make them pass |
| Operation Mode (13) | (d) WRITTEN read-only part **OPMODE-MON** (m2-monitored-opmode); still open: switching R2's mode while monitored is lockout-capable. Read-only check of the form state vs R2's uci, plus one rollback-only (NOT confirmed) switch, user approval |
| Software (22) | same as 3a (SW1-SW4 parameterisation); the extra Install buttons are the packages R2 lacks |
| Speed & Uptime (10) | SU1-SU3-MON; the two `?unnamed` checkboxes are the known a11y gap |
| Devices list (DV2-MON) | (b) DONE `s0-devices-list`, updated for HW-57 (U-MON-DHCPOFF): R2 has DHCP off, so All / Online / Offline / Static IP show no static-address actions and the Gateway link (`lib/staticOnGateway.ts`); CSV/JSON = listed rows; search; R2 /etc/config unchanged. Adopted skips (DV-ADP) |
| Devices row (DV3-MON) | (b) DONE `s0-devices-row`: device = R1's 2.4 GHz radio held on R2's own SSID (the laptop sits behind R1 and an agent hides upstream wired clients). Wireless/Wired pills, no AP / Node bar; Rename → R2 dhcp host; HW-57: row + drawer show the Gateway link, no Reserve / Static IP / Delete static IP; WoL = one frame out of R2 br-lan; clearing the name → R2 dhcp byte-exact; lease from R1 |
| Devices views (DV5-MON) | (b) DONE `s0-devices-views`: client from R1 held on R2's 2.4 GHz SSID; 2.4 / 5 / Wireless pills = R2's own stations (an agent reads no other node), no AP / Node bar; status views vs R2 dhcp / firewall, each with the Gateway link and no Add static device (HW-57); R2 /etc/config unchanged |
| Parental People (PC2-MON) | (b) DONE `s0-parental-people` (PC3 GW only), HW-57: client held on R2; "Parental rules are set on the Gateway." notice + Gateway link on both tabs; the client's Pause / Block / schedule / limit disabled in Parental Controls and in the Devices drawer (U-MON-DHCPOFF-2); no flux person / pause, no firewall or nft rule; R2 flux + firewall byte-exact. Adopted skips (Gateway-only page) |
| IP & DHCP, Hand out addresses (LD2-MON) | (b) DONE `s0-lan-dhcp` (LD1/LD3 GW only): starts off (= R2 uci, client leased by R1); HW-57 confirm: Cancel → still off, nothing staged/written; Turn on DHCP + Apply + Keep → R2 ignore cleared + lan dhcp-range (no client probed: two servers); off → ignore=1, lease from R1 again, R2 network + dhcp byte-exact. User go-ahead given 2026-12-24. Adopted skips (LAN-LOCK-ADP) |
| DNS & Local Names, Local hostname (L3-MON / L3-ADP) | (b) DONE `s0-writes-lan` (L1/L2 GW only): name in R2 dhcp, `nslookup <name> 192.168.1.2` from R1 answers it, removed → R2 dhcp byte-exact; R2's dnsmasq is not stopped on AP columns |
| everything else | same as 3a (b)/(d), with `-MON` ids |

## 4. New spec files

### Written (Adopted column)

| File | Rows | Backend checks |
|---|---|---|
| `tests/hil/s2-adopted-wifi.hil.ts` (`@adpwifi`) | W-LOCK-ADP | R2 ssid/key = R1 (uci); every SSID-level control disabled with that value; radio fields enabled; no Add/Delete SSID or All Bands; md5 of R2 `/etc/config/wireless` unchanged; nothing staged |
| | W-RADIO-ADP | Revert writes nothing; txpower 20 → uci + `iw ... txpower 20.00 dBm`; radio0 disabled → `phy0-ap0` gone + R1's pinned scan no longer sees R2's BSSID; on → R1 joins R2's BSSID, lease from R1; 5 GHz ch 36 / 80 MHz → uci + `iw` 5180 MHz width 80 + hostapd channel; after each: R2 wifi-iface sections and R1 wireless unchanged, R2 profile_rev unchanged; end R2 + R1 wireless byte-exact |
| | CH24-ADP | Use clearest kept → R2 radio0 channel N in uci and `iw` (2407+5N MHz); back via Main Wi-Fi → byte-exact |
| | MESH-LOCK-ADP | roaming/steering inputs and dBm levels disabled, "Set on the Gateway (R1)"; md5 of wireless/usteer/flux unchanged |
| `tests/hil/s2-adopted-lan.hil.ts` (`@adplan`) | LAN-LOCK-ADP | `dhcp.lan.ignore=1`, no `dhcp-range=set:lan` in dnsmasq; DHCP switch off + disabled + Managed by Gateway; Router address = R2; Active Leases count = `luci-rpc getDHCPLeases` on R2 (FINDING logged if any) |
| | IF1-ADP | lan Restart refused (toast), Stop asks then Cancel; lan uptime not reset; netifd states logged |
| | ND1-ADP | default route via R1; Doctor: "Internet comes through the LAN from 192.168.1.1 (access point)", no double-NAT row; `logger -p daemon.err` mark appears |
| both files | `afterEach` (lan) / `afterAll` (wifi) | nothing staged, R2 `/etc/config` unchanged / wireless restored |

### Written 2026-12-23 (not run yet: status `todo`)

| File | Rows | Backend checks |
|---|---|---|
| `s2-adopted-sys.hil.ts` (`@adpsys`) | WAN-ADP, AL2-ADP, CH-ADP | R2 default route / ping / `uclient-fetch api.ipify.org` vs the live panel; ntfy listener (laptop) gets Send test, then down/up from R2 during a runtime-only default-route removal (self-restoring); Config Health DHCP/RA + HTTP findings vs R2 uci, no DNS-rebind rule; flux.alerts + secret back, /etc/config unchanged |
| `s2-adopted-devices.hil.ts` (`@adpdev`) | DV-ADP | `iw station dump` on R2's AP vifs vs Online rows + Wireless pill; header count = rows; CSV/JSON = rows; Search; Add static opened + cancelled; /etc/config unchanged |
| `m2-monitored-mesh.hil.ts` (`@monmesh`) | MESH-MON-RO, MESH-MON | R2 usteer uci + `ubus call usteer get_config` (band steering, min_snr per dBm level), `flux.mesh status` roaming + FT in R2 hostapd; R1 /etc/config untouched; R2 usteer/wireless/roaming_pref byte-exact |
| `m2-monitored-opmode.hil.ts` (`@monopmode`) | OPMODE-MON (read-only part) | form = R2 network.lan / dhcp.lan.ignore / bridge ports / firewall+odhcpd boot state; Disable dialog cancelled; DNS chip edit enables/disables Update; nothing applied, /etc/config unchanged |
| parameterised | D2/D2b/D3/D4/D5/D-RESTORE, FB2a/FB2b (FB2c GW only), SW1-SW3/SW4 (SW5 GW only), W1 (W2/W3 GW only), W4/W5/W4-DEL/W9, W14, W13/W13a | as their s0 rows with DUT/PEER; SSID/radio rows skip on Adopted (W-LOCK-ADP / W-RADIO-ADP); AP columns restore R2 dhcp / wireless / apk world byte-exact |

### Still to write (user approval needed)

| File | Rows | Backend checks |
|---|---|---|
| `s2-adopted-pw.hil.ts` | A-PW-ADP, WZ-PW-ADP | `/etc/shadow` set then removed (J3 pattern); blank login works again |
| `m2-monitored-opmode.hil.ts` | OPMODE-MON-RB | an unconfirmed switch rolls back byte-exact; still monitored |
| `s0-lan-ip` | LAN-MOVE-ADP | kept address change moves R2 off the address the Gateway manages it at |

### Matrix rows to add (status `todo` until run)

```yaml
  - { id: W-LOCK-ADP, stage: s2, feature: Main Wi-Fi on the Adopted AP - SSID settings locked to the Gateway's, radio fields editable, spec: s2-adopted-wifi, status: todo }
  - { id: W-RADIO-ADP, stage: s2, feature: Adopted AP radio power / on-off / 5 GHz channel + width reach R2 only, spec: s2-adopted-wifi, status: todo }
  - { id: CH24-ADP, stage: s2, feature: Adopted AP Channel Scanner 2.4 GHz Rescan + Use clearest, spec: s2-adopted-wifi, status: todo }
  - { id: MESH-LOCK-ADP, stage: s2, feature: Adopted AP Mesh Wi-Fi roaming / steering locked, spec: s2-adopted-wifi, status: todo }
  - { id: LAN-LOCK-ADP, stage: s2, feature: Adopted AP IP & DHCP - DHCP locked, leases = R2's own, spec: s2-adopted-lan, status: todo }
  - { id: IF1-ADP, stage: s2, feature: Adopted AP Interfaces - lan protected, spec: s2-adopted-lan, status: todo }
  - { id: ND1-ADP, stage: s2, feature: Adopted AP Network Doctor, spec: s2-adopted-lan, status: todo }
  - { id: WAN-ADP, stage: s2, feature: Adopted AP Internet via LAN - Test internet + Look up vs R2, spec: s2-adopted-sys, status: todo }
  - { id: AL2-ADP, stage: s2, feature: Adopted AP Alerts - internet down/up reported from R2 (runtime route removal), spec: s2-adopted-sys, status: todo }
  - { id: CH-ADP, stage: s2, feature: Adopted AP Config Health Rescan + Manage, spec: s2-adopted-sys, status: todo }
  - { id: DV-ADP, stage: s2, feature: Adopted AP Devices - stations, counts, exports, search, read-only, spec: s2-adopted-devices, status: todo }
  - { id: MESH-MON-RO, stage: m2, feature: Monitored AP Mesh Wi-Fi - not in the mesh, own steering shown, spec: m2-monitored-mesh, status: todo }
  - { id: MESH-MON, stage: m2, feature: Monitored AP Mesh Wi-Fi - steering / assistant / roaming reach R2 only, spec: m2-monitored-mesh, status: todo }
  - { id: OPMODE-MON, stage: m2, feature: Monitored AP Operation Mode - form = R2 uci, nothing applied, spec: m2-monitored-opmode, status: todo }
  # parameterised re-runs (same spec as the Gateway row; one -ADP and one -MON row each):
  # SL1 A6 A8 A8b PR-LINK W12 W16 A3 A4 A4-CRON A4-PRESET A5 A10 A1 A1b A2 A11 A12 A13 A14 FB1 W6
  # SU1 SU2 SU3 AM2 RT1 PK-CURL W9b W10 L4-RB D2 D2b D3 D4 D5 D-RESTORE FB2a FB2b SW1-SW3 SW4 W9
  # (+ W11 W3b W1 W4 W5 W4-DEL W14 W13 W13a for -MON only)
```

### coverage-map.json additions (after the rows have a status)

Add next to the existing `gw:` ids in each screen's regex, e.g. under `"Administration"`:
`"^field:Hostname$": [..., "adopted:A1-ADP", "monitored:A1-MON"]`. Same pattern for every
parameterised row. The new rows map like this: Main Wi-Fi (all SSID-level regexes) → `adopted:W-LOCK-ADP`;
`Transmit power|Width|Mode|Channel|Revert|Apply|?unnamed()` → `adopted:W-RADIO-ADP`; Channel Scanner
`Rescan|Use clearest|Scanning` → `adopted:CH24-ADP` + `adopted:W9b-ADP`; Mesh Wi-Fi
`dBm|Seamless roaming` → `adopted:MESH-LOCK-ADP`; IP & DHCP `Hand out addresses` → `adopted:LAN-LOCK-ADP`,
`Router address|Subnet mask|Apply` → `adopted:L4-RB-ADP`; Interfaces `Restart|Stop` →
`adopted:IF1-ADP`; Network Doctor `Re-run` → `adopted:ND1-ADP`; Setup Wizard `Country / region`
and step 3 `Security|Show password` → `adopted:WZ-ADOPTED`.
