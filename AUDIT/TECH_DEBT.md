# TECH_DEBT (out-of-scope findings; file:line | severity | problem | fix | found during)
| tsconfig.json:7 | Medium | Only `strict`; baseline also needs noUncheckedIndexedAccess, exactOptionalPropertyTypes, noImplicitOverride, noFallthroughCasesInSwitch | Phase 1 unit | U-SA1 |
| package.json:11 | Medium | No ESLint config/script | Phase 1: add flat-config ESLint + svelte/ts plugins | U-SA1 |
| package.json:11 | Medium | No E2E (Playwright), component tests or coverage gate | Phase 6 | U-SA1 |
| scripts/gzip-dist.mjs | Medium | No enforced gzip bundle budget | Add size check failing over budget | U-SA1 |
| tests/hil/ | Medium | HIL matrix + harness absent | Phase 7 | U-SA1 |
| .agents/skills/flux-md-feedback-workflow/SKILL.md:21 | Low | Cites old AGENTS.md §9.1/§1.6 numbering | Point to openwrt-release-check Plan First | U-SA1 |
| openwrt/files/usr/libexec/rpcd/flux.clients:34 | Medium | Neighbor probe is AF_INET only, so **wired** IPv6-only devices are still hidden when the kernel probe is active (`clients.ts` liveProbeOk filter) | Also dump AF_INET6 neighbors (skip fe80 for display), add HIL row | U-BUG1 |
| src/lib/clients.ts:resolveClients | Low | An associated Wi-Fi station with no address from any source (no hint, no lease) is still not listed; LuCI lists it by MAC | Allow assoc-only rows with `ip: ''` once consumers handle an empty IP | U-BUG1 |
| vite.config.ts:41 | Medium (Phase 2) | Dev server binds 0.0.0.0 with `allowedHosts: true` (Vite DNS-rebinding protection off) while proxying /ubus to a real router with an admin session | Default to localhost; allow LAN host only via explicit env/CLI; keep allowedHosts default | U-T1 |
| tsconfig.json include | Medium | tests/*.ts are never type-checked (esbuild strips types; tsconfig includes src only), so test code can drift from the typed API | Add a tests tsconfig (or include tests/) to `npm run check` | U-T3c · 2026-12-22 (U-KI-lint): measured with a strict tsc over tests + src: 821 errors, 683 of them possibly-undefined index access (TS18048/TS2532, up from 411: the `any` removal exposed them), 138 others (down from 155). Fix the 138 first, then the index accesses, then add the CI step |
| .gemini/hooks/session-start.mjs:11-18 | Medium | Missed in the skills-alignment inventory: Gemini CLI session hook still points to retired skills (`openwrt-task-bootstrap`, AGENTS.md "Sections 0-10") | **Proposal P5 (needs user approval, hooks are enforcement):** reuse the U-HOOKS session text (no git, baseline skill, release check, STATE.md) | U-T4 |
| src/components/ApDetailPage.svelte, DeviceDrawer.svelte, RebootWait.svelte, src/screens/Lan.svelte, ChangesBar.svelte, NetworkMap.svelte | Medium | 39 `svelte/infinite-reactive-loop` findings (reactive statement may re-trigger itself via async/tick); possible real loops or flicker | Review each when the component is touched (runes migration) | U-T4 |
| (repo) | Info | Legacy lint baseline 2026-12-14: 309 errors / 980 warnings in 146 of 222 files (957 no-explicit-any, 220 svelte/require-each-key) | Ratchet via `npm run lint:changed`; fix when touched | U-T4 |
| src/lib/apMode.ts | Low | `wan`/`wan6` interface names hardcoded in AP mode switch (C-22 residual). Kept in U-R4c: this is the lockout path, and restore must re-enable exactly the sections the switch disabled | Record the disabled uplink sections in the AP snapshot, resolve them with pickWanSection; needs HIL rows (Phase 7) | U-M7, U-R4c |
| src/screens/Wireless.svelte, src/lib/wireless.ts:loadCountryList | Low | C-37 residual: no add/delete risk prompts in the screen; ~~`radio0` fallback in loadCountryList~~ (done U-R4c); guest `dest_port '53 67 68'` (UNVERIFIED); ~~hardcoded /24~~ (DEFAULT_NETMASK, U-R4a); lib error strings not via t() | Fix when touched | U-M8 |
| src/screens/GuestNetwork.svelte | Low | Reload after one row's save drops unsaved edits on other rows (C-33 side effect) | Per-row drafts kept across reload | U-M8 |
| src/lib/vlanAdapters.ts (swconfig) | Medium | C-50 residual: swconfig `vid`/`num_vlans` not handled (UNVERIFIED, no hardware) | Fix with a swconfig fixture + HIL if hardware appears | U-M9 |
| src/lib/segments.ts, segmentsModel.ts | Low | C-51 residual: `lan` interface name (resolveLanSubnet, vlanAdapters mainLanIface). The IP fallbacks moved to defaults.ts (U-R4a). mainLanIface drives the management-VLAN migration, a lockout path | Resolve the management interface from the interface holding the UI's address; needs HIL rows (Phase 7) | U-M9, U-R4c |
| src/lib/audit.ts | Low | C-57 residual: SAE fix offered without checking wpad supports SAE (no verified detection method) | Detect via `hostapd`/wpad capability once verified on 25.12 | U-M10 |
| src/lib/meshSync.ts, fleet.ts | Low | C-60 residual: dead IP-conflict check; `eth0`/`wan` uplink-port seeds in the beacon client scope (fleet.ts:561/824); `flux.mesh status` side-effect call in the fleet poll. 192.168.1.1 moved to defaults.ts (U-R4a) | Seed uplink ports from the beacon's board.json wan device; fix when touched | U-M10, U-R4c |
| tests/g4-fleet-health.test.ts (C-55) | Low | Test takes ~22 s because applyUpdate's 2 s poll is real time | Injectable poll interval in update.ts | U-M13 |
| src/lib/vpn.ts:addOvpnClient | Low | C-65 residual: an existing .ovpn file not referenced in UCI can still be overwritten | file.stat before write | U-M11 |
| src/lib/bandwidth.ts | Medium | C-66 residual: IPv6 downloads unlimited; `saveBandwidthLimit` accepts any IPv4 (Parental Controls now uses the reservation-only rule, U-R7a). A lib check cannot read the reservation from the target router: reservations live on the Gateway's DHCP while the limit may be written on an Adopted AP | Pass the Gateway reservation to the lib (or check it through the Gateway client) before writing | U-M11, U-R7a |
| src/components/ApDetailPage.svelte | Low | Passes `'br-lan'` to `wake` explicitly (C-67 residual) | Let `wake` resolve the LAN device | U-M11 |
| src/screens/Dmz.svelte, PortForwarding.svelte, src/lib/upnp.ts | Low | C-70 residual: DMZ-like LuCI redirects hidden; UPnP `internal_iface: 'lan'` default; IPv6 lease parsing | Fix when touched | U-M11 |
| src/lib/*.ts (file.exec) | Low | C-79 residual: four different file.exec wrappers with different success rules | One shared exec helper in ubus.ts | U-M12 |
| src/screens/Services.svelte | Low | Stopping an already-stopped service or restarting a one-shot can show "unexpected state" | Compare against the pre-action state | U-M12 |
| index.html | Low | No favicon declared, so browsers request /favicon.ico (404 in preview) | Add `<link rel="icon">` to a bundled asset | U-M13 · **RESOLVED 2026-12-22 (U-KI-fixes): favicon.svg = site/logo-mark.svg** |
| src/lib/*.ts (g4/g6 strings) | Low | New user-facing strings from U-M10/U-M12 are plain English, not t() | Route through i18n when touched | U-M13 |
| src/lib/monitor.ts:346 | Low | loadMonitorSnapshot reads `wan.interface`, but getWan() returns `iface`, so wanIface is always 'wan' (wrong label on a wwan uplink) | Read `wan.iface` | U-R3f |
| src/screens/TrafficMonitor.svelte:220 | Low | Canvas gradient fills are fixed rgba() values derived from the old greens/blues, so they ignore theme tokens | Build fills from the resolved --rate-down/--rate-up colours | U-R4b |
| src/lib/history.ts (loadUsage day/month maps) | Low | A `null` entry in vnStat's day/month arrays throws (TypeError on `d.rx`), so Usage shows the error state instead of skipping it; surfaced by typing in U-R6b3 | Skip null entries before mapping | U-R6b3 |
| src/lib/fleet.ts (collectFleetSnapshot), src/lib/devices.ts:121, src/lib/net.ts getClients | Medium | Every source is `.catch(() => empty)`, so when the router does not answer Devices shows "No devices seen yet" instead of an error | Track per-source failures; throw when the client list itself cannot be read | U-X5 |
| Mesh, Beacons, UsageHistory, Leds, SpeedUptime loaders | Low | A failed read shows "not set up"/"install vnstat"/empty rules instead of an error with Retry (fault tour) | Rethrow unless isNotPresent(e) | U-X5 |
| TrafficMonitor, Tailscale, Software, NetworkDoctor | Low | Read errors are shown but have no Retry button | Add the shared error panel + Retry | U-X5 |
| src/screens/Services.svelte (loadCronTasks catch) | Low | Unreadable crontab shows "Scheduled Tasks (0)" | Rethrow non-absence errors | U-X5 |
| src/lib/upnp.ts ensureSection | Low | A failed read of upnpd before save adds a new `config` section | Only add on isNotPresent | U-X5 |
| src/screens/Software.svelte, src/components/apDetail/ApSoftwareTab.svelte | Low | Package removal confirm says only "Remove X from the router?", not which dependants apk will also remove | Show apk's simulated removal list (verify `apk del --simulate` JSON/text on 25.12 first) | U-X5 |
| src/screens/Firmware.svelte (factory reset message) | Low | "reboot to 192.168.1.1" is hardcoded text | Use OPENWRT_LAN_IP | U-X5 |
| i18n leftovers (template-literal props, *View.ts/nav.ts/validate.ts labels, split sentences) | Low | Not yet in the catalog | Extend the codemods to template-literal props and view libs; merge split sentences when touched | U-X7 |
| tests/helpers/source.ts:149 (`untr`) | Low | Source-scan helper only unwraps single-line `tr('k', '…')`; Prettier-formatted new files may wrap calls | Make `untr` skip whitespace between arguments like scripts/i18n-extract.mjs does now | U-TD11 |
| src/screens/Doctor.svelte `.doc-ic.*` + src/components/ConnectionCheck.svelte `.cc-ic.*` | Low | Same status-tinted icon tile CSS in two scoped blocks | Move to one shared `.ic.st-*` rule in app.css when Doctor is next touched | U-TD11 |
| src/screens/Doctor.svelte:43 (`Re-run`) | Low | Page re-check button has no `i-refresh` icon (design-language §2 pairs icon + text on refresh-type buttons) | Add `<Icon name="i-refresh" size={14} />` before the label; keep the text "Re-run" | U-UI-doctoralign |
| site/index.html:957 & tests/ui-keyboard.test.ts:303-304 | Low | Truncated sentence `"report health in"` on marketing page; test expects old `Adopted</b> access points` / `Monitored</b> routers` wording | Complete line 957 sentence (`Config Health`) and align test regex with `<b>Adopted APs</b>` / `<b>Monitored APs</b>` | U-TD2 · **RESOLVED 2026-12-22 (U-SITE-copy)** |

- **2026-12-20 (`U-TD13`):** Pre-existing join-code v3 code in `openwrt/files-mesh/usr/libexec/rpcd/flux.mesh` (lines ~973, ~1045) imports `from "digest"`, which fails on stock OpenWrt `25.12.6` rootfs unless `ucode-mod-digest` is installed (missing from `Package/flux-mesh` `DEPENDS`). Not touched outside `U-TD13` scope; `U-TD13`'s `prove` uses BusyBox `sha256sum` with zero extra deps.
| site/index.html:957 (tests/ui-keyboard.test.ts:303) | Low | Pre-existing: landing page no longer says "Adopted</b> access points", the only failing test | Update the site copy or the test (user decides the wording) | U-FIX audit 2026-12-22 · **RESOLVED 2026-12-22 (U-SITE-copy)** |
| src/lib/wifiSchedule.ts | Medium | Wi-Fi schedules turn off only this router's Wi-Fi; Adopted APs do not follow them (stated in the editor) | Push schedules to Adopted APs through the mesh config sync; HIL rows | U-FIX-TD5B · **RESOLVED 2026-12-22 (U-SCHED-AP)** |
| openwrt/files/usr/libexec/flux/wifi-sched.uc | Low | UNVERIFIED: hostapd/netifd behaviour when a scheduled iface is brought down while clients roam (container has no radios) | HIL row on real hardware | U-FIX-TD5B |
| src/lib/wgKillSwitch.ts (bypass) | Medium | UNVERIFIED: pbr `flux_ks_bypass` policy routing the bypass destinations via WAN on a real router | HIL row with pbr installed | U-FIX-TD12 |
| src/lib/snapshots.ts | Medium | Not done (TO_DO 7b): importing a downloaded snapshot file, USB copy, and pushing a snapshot to mesh peers | New unit if wanted | U-FIX-TD7b · **RESOLVED 2026-12-22 (U-SNAP-MORE)** |
| openwrt/files/usr/libexec/flux/fw-rules.uc | Medium | Bedtime hours are converted to UTC when the rules load and `meta day` uses the kernel timezone set at boot (`hwclock -u --systz`, verified in /etc/init.d/system on 25.12.6): after a DST change or a timezone edit, windows are off by the shift until the next firewall reload | Reload the firewall from cron at DST transitions or when system.timezone changes; HIL row | U-FIX-TD10 · **RESOLVED 2026-12-22 (U-DST)** |
| src/lib/bandwidth.ts / fw-rules.uc | Medium | Download limits match the device's IPv4 address only (now stated in the UI); IPv6 downloads are not limited | Per-device IPv6 set fed from the neighbour table, or tc/SQM-based shaping | U-FIX-TD10 |
| src/components/parental/ParentalPeople.svelte, src/components/wireless/WifiScheduleEditor.svelte, WifiSchedulePanel.svelte, src/screens/ChangeHistory.svelte, src/components/firmware/SnapshotsPanel.svelte | Low | Over ~300 lines (487 / ~350 / ~349 / 309 / 309; the last two are mostly wrapped strings) | Split ParentalPeople (person card + bedtime editor) and the schedule editor's picker | U-FIX audit 2026-12-22 |
| scripts/check-budget.mjs | Low | Total budget raised 600 → 800 KB by Gemini citing a user request that is not recorded anywhere; current build is 617 KB | User to confirm 800 KB, or lower to ~650 KB | U-FIX audit 2026-12-22 · **RESOLVED 2026-12-22: user confirmed 800 KB** |

| src/lib/snapshotCopies.ts | Low | Cron snapshots are not copied to mesh peers (exchange needs a browser session); Monitored APs have no opt-in for peer copies | Router-side push over the mesh trust, if wanted | U-SNAP-MORE |
| src/components/firmware/SnapshotsPanel.svelte | Low | 313 lines (just over the ~300 guideline) | Move the passphrase block into its own component | U-SNAP-MORE |
- index.html | Low | No favicon declared: browsers request /favicon.ico (404 on the router and the demo). **RESOLVED 2026-12-22 (U-KI-fixes): public/favicon.svg (the site logo mark) linked; E2E no longer ignores the request.**
- src/lib/stores.ts:109-112 | Low | `expectedReboundHash` early return is redundant: the next `nextHash === curHash` check already ignores the echo (mutation-proven). Remove when the file is next touched. **RESOLVED 2026-12-22 (U-KI-fixes): removed with its variable.**
- src/lib/* | Info | Branch coverage below 95% in the gated areas (API 84.6%, Validators 90.2%, Stores 87.5%); the gate checks lines + functions per the baseline wording. Raise branches if the target is extended. **RESOLVED 2026-12-22 (U-KI-coverage): 95.2 / 97.6 / 95.9% and the gate now checks branches too. The API margin is thin: new API code needs branch tests.**
- repo | Info | 266 legacy ESLint warnings remain (errors are 0; CI blocks errors only). **RESOLVED 2026-12-22 (U-KI-lint): 0 warnings; CI runs `eslint . --max-warnings 0`.**
- src/lib/validate.ts:208, src/lib/mgmtGuard.ts:15 | Info | `p === 0 ? 0 : …` cannot run: isNetmask rejects 0.0.0.0, so a /0 never reaches it. Drop the ternary when the file is next touched.
| openwrt/ (router side) | Medium | HW-22 is fixed only while a Flux tab is open: if the browser is closed and the router's own rollback timer restores a network change, netifd can still leave a Wi-Fi uplink stuck (NO_DEVICE) until `ifup`/reboot (upstream netifd behaviour, 25.12.7) | Router-side watchdog (e.g. a hotplug/procd hook that does `ifdown`/`ifup` once for an autostart STA-linked interface with NO_DEVICE), needs network approval; or an upstream netifd report | U-HW22-uplink |
| src/screens/Lan.svelte:runIfaceAction | Low | After Restart/Start the Interfaces list is read once, while netifd still reports the interface connecting, so it shows "Connecting" with a Start button until the page is reloaded (HIL IF1) | Re-read the list until the interface settles (up or down) or ~30 s, as Wan.svelte does after Reconnect | Phase 7 HIL IF1 |

- (HIL W9b, 2026-12-23) Main Wi-Fi shows its loading skeleton for ~16 s right after a 5 GHz channel change on a router whose 5 GHz radio also carries the Wi-Fi uplink (the radio is reconnecting). It loads by itself; a progress hint or shorter per-call timeouts would help. Low.
- (HIL A9, 2026-12-23) Config Health router card: the chip still says "Sign in failed" when the reason is only that the router is not yet confirmed for the Gateway password (the text next to it is now right). Low, UI wording.
- (HIL LD3, 2026-12-23) Local Network > IP & DHCP: a subnet that overlaps the uplink is refused only after the "Apply with rollback timer" dialog (saveLan), and the toast names the router address (192.168.1.1) instead of the subnet (192.168.0.0/23). Better: check in lanFormProblem/lanPreflight and name the subnet. Low, UX only; the refusal itself is correct.
- (HIL AM2, 2026-12-23) Access Map 'forwards-in' text says "Port forwards point into the guest network" also when the cause is traffic rules (stock Allow-IPSec-ESP / Allow-ISAKMP wan→lan), not redirects. Low, wording.
- (HIL VPN3, 2026-12-23) VPN > Client · connect out lists a WireGuard connection by its interface id (`vpnc_hil_r2`), not the name the user typed ("HIL R2", kept as the peer description). Low, UX: show the peer description when there is one (vpnView clientRows).
- (2026-12-23) Flux ACL grants no `stat` on file paths; package/feature detection via file.stat (capabilities statExists, WireGuard handler, sqm runner/state) is VERIFIED for root sessions only; non-root Flux users UNVERIFIED.
- (2026-12-23) Dynamic DNS rows show Active/Paused from uci only; the updater's real outcome (e.g. 'private IP, no update sent', bad token) lives in /var/log/ddns/<section>.log and /var/run/ddns/<section>.ip and is not shown. Feature gap, found in PK-DDNS.
- (2026-12-23) Resolved by HW-43: banIP refused restarts that `rc init` reported as success. Still open: adblock 4.5.11's init exits 1 even after a good restart, so Flux cannot tell a refused adblock restart from a good one (it uses `rc init`; no refusal seen in HIL). Checking `/etc/init.d/adblock status` afterwards would close this.
- (2026-12-23) adguardhome 1.0.2 (upstream): apk del leaves its system user/group and /etc/adguardhome, /var/lib/adguardhome. Flux's Remove does not mention this.
- (2026-12-23, U-PKG-PREFIX) samba4: a leftover /etc/config/samba4 after `apk del samba4-server` still reads as installed (usb.ts SMB.samba4 has no `bin`; /usr/sbin/smbd likely). Not gated because tests/system-admin-tools.test.ts (another session) relies on it.
- (2026-12-23, U-PKG-PREFIX) ksmbd/samba4 `reload` and minidlna `stop` exit codes when the service is not running are UNVERIFIED; usb.ts now reports any non-zero exit, so HIL must confirm these do not exit non-zero on success (as adblock's init does).
- **Dual WAN one-uplink hint counts configured, not live, interfaces** (2026-12-23, HIL PK-MWAN3 on R1): `src/screens/DualWan.svelte` ("Only one internet-type interface is configured.") uses the configured WAN-type interface list from `src/lib/dualwan.ts`; R1 has wan + wan6 configured but only `wwan` live, so the hint stays hidden and the primary/backup pickers offer a dead `wan`. Low: display only, Off/Failover saves are unaffected. Fix: base the hint and the default primary on interfaces with a live default route (network.interface dump).
- **15 controls without an accessible name** (2026-12-23, HIL coverage scan; WCAG 2.2 AA 4.1.2): radio On switches in Main Wi-Fi (all bands), Firewall zone checkbox, Ports & Routes static-route fields (target, mask, gateway), Speed & Uptime toggles, OpenVPN config textarea. Listed in tests/hil/coverage.md "Controls without an accessible name". Fix: `<label for>` or aria-label from the visible text.
- **pbr 1.2.4 (upstream) leaves empty nft chain shells** after stop/uninstall (6 `pbr_*` chains, no rules, nothing jumps to them) until the next fw4 reload/boot. Harmless; Flux could reload fw4 after removing pbr (needs approval: firewall).
- **mwan3 removal leaves the inert /etc/config/mwan3 and /etc/config/mwan3.apk-new** (2026-12-23, HW-46): apk keeps changed configs; harmless (globals only) but a later reinstall reads it as existing config.
- **Tailscale apk del leaves /var/lib/tailscale** (state incl. node key) (2026-12-23, PK-TAILSCALE). Flux's Remove does not mention it.
- **pbr addPbrPolicy validates srcAddr/iface only in the screen**, not in src/lib/vpn.ts (2026-12-23, U-HW47 agent note).
| src/lib/nav.ts GATEWAY_ONLY_PAGES / GATEWAY_ONLY_TABS | Low | Managed-by-Gateway reasons are plain English, not i18n keys (existing pattern; HIL s2-adopted reads them as strings) | Translate in ManagedByGateway via per-page tr keys when a second locale lands | U-AP-MANAGED |
| src/components/drawer/DrawerAddress.svelte:35-50 (Friendly name / Static IP rows) | Low | At 320-375px the drawer's Save buttons overflow the panel's right edge (seen on Gateway and Adopted AP; pre-existing) | Let the input shrink (min-width:0 already) and give the row `flex-wrap` or the button `flex:none` within the panel padding | U-AP-MANAGED |

## Product questions from the Monitored AP column (2026-12-24, HIL U-HIL-MON-FW), for the user
- DMZ / port forwarding on an AP whose wan is disabled: Flux writes a valid-looking DNAT that can never match; no warning.
- Firewall page changes that act on a zone with no live device (wan on a Wired AP) do nothing; no hint.
- Firewall defaults (hardening/offload, `saveDefaults` → firewallApply(false)) and DMZ Turn off (`clearDmz`) apply without
  the rollback timer; every other firewall write uses it. Neither changes a zone policy (not lockout-capable today).
- Wired AP + "Turn off DHCP & firewall" stops fw4; a Monitored AP set up without it keeps fw4 running (lab R2). Both
  are valid; the Firewall page is offered either way.
- (U-HIL-MON-NET) Guest/IoT Wi-Fi on a Wired AP with wan off: leases from the AP but no route out ("Internet access"
  forwards to an empty wan zone). Warn, hide, or offer a bridged guest network?
- If fw4 is not loaded on an AP, guest/IoT isolation is not enforced; Flux does not check.
- IPv6 "Hand out IPv6 = Server/Relay" on a Wired AP adds a second RA source on the Gateway's LAN; lock or warn?
- WireGuard server (VPN0–VPN2) offered on a Monitored AP: intended?
- IF2: Start/Stop offered on a Monitored AP's disabled wan/wan6.
- (U-HIL-MON-DEV) On a Monitored AP whose DHCP is off, R2 probably never learns the IP of its own Wi-Fi clients (R1
  leases them; R2 only sees the station), so Devices rows say "No address yet". Show the Gateway's lease IP?
- (U-HIL-MON-DEV) An agent hides wired clients behind its uplink to the Gateway (fleet.ts "strictly isolate visibility"),
  so on a Monitored AP the laptop wired to R1 has no row at all. Intended for a Monitored AP, which is its own router UI?
- (U-HIL-MON-DEV) Local hostnames (DNS & Local Names) on a Monitored AP are answered only by the AP's dnsmasq, but its
  clients get the Gateway as DNS from the Gateway's lease, so they never resolve them. Warn, or point to the Gateway?
- (U-MON-DHCPOFF) Block / schedule / bandwidth limit on a Monitored AP with DHCP off: decided "lock all of them", done in U-MON-DHCPOFF-2.
- (U-MON-DHCPOFF, observed in the mock at 1024 px) Parental Controls "By device" with the schedule on: the Blocked days
  chips stack in one column at the right of the panel. Seen while taking HW-57 screenshots; not caused by this unit (not checked against the old build).
- (U-HIL-X3 sweep, 2026-12-24, flaky) Diagnostics → Traceroute on an Adopted AP once showed "Could not run traceroute:
  Request timed out" while the router's own traceroute reached 1.1.1.1 in 8 hops (hop 6 silent). Passed on 2 re-runs.
  The run time with silent hops can exceed the ubus call deadline: bound it (e.g. per-hop wait/queries) or raise the deadline.
- (HW-55 family, not yet fixed, logged 2026-12-24) Default-off options still written as '0' instead of removed:
  src/lib/iotModel.ts selectMasterToggleTargets (`disabled: '0'`), src/lib/apMode.ts:554-555 (wan/wan6 `disabled: '0'`),
  src/lib/iot.ts:218/342 (`ieee80211r: '0'` on IoT networks). Same rule as HW-55: delete the option on "off".
  (Main Wi-Fi Fast roaming off: fixed in U-FT-OFF-REMOVE.)
- (U-MESH-ROAM, 2026-12-24, pre-existing) meshCrypto.ts computeProfileRev hashes JSON.stringify (compact) while flux.mesh
  hashes ucode sprintf("%J") (spaced: `{ "a": 1 }`), so the two never give the same profile_rev for the same input.
  Harmless today (meshSync uses the router's profile_rev and computes its own only when the router sends none), but the
  fallback can never agree with the router. Fix: hash a canonical form on both sides (e.g. ucode "%.J"/compact or a
  hand-built string), with one coordinated APs resync.
- (2026-12-24, U-FT-KEYHOLDER) Flux still writes `ft_over_ds '0'` with 802.11r, which is OpenWrt's default; harmless but
  against the "default = option removed" rule. Not changed (out of the approved scope).
- (2026-12-24, roam test) Real-roaming checks are scripts/hil/roamtest.sh (laptop nmcli/iw, no sudo). Worth a HIL spec with
  a lab rig where the two APs are physically apart; on a desk usteer (correctly) keeps the laptop on the nearer AP.
- (2026-12-26, U-FLEET-UPDATE) openwrt/Makefile postrm of flux-mesh still runs `rpcd restart` | Low | signs every user out when the
  package is uninstalled; use `rpcd reload` as 92-flux-mesh does (needs a hardware check that the removed helper unloads).
- src/screens/Devices.svelte (440), ParentalControls.svelte (404), src/components/DeviceDrawer.svelte (402) | Low | still above the 300-line guideline after U-SPLIT; the rest is page state and markup, split when next changed
- src/components/beacons/BeaconsList.svelte | Low | at 1024 px the Beacons table is wider than its card, so Remove is cut off until scrolled sideways | narrower Link/Status columns or the card layout below ~1100 px (seen 2026-12-26, U-BH-3)
