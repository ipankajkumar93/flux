# CHANGELOG_AUDIT

## U-LEFT-UI: leftover screen fixes and clearer Wi-Fi names (2026-12-26)
- Names (user): "All Bands" and "Active on All Bands" are "Unified Wi-Fi" (Main Wi-Fi and a Beacon's Wi-Fi tab), "On Some Bands Only" is "Separate Wi-Fi per Band" and sits below "Add Unified Wi-Fi", the wizard says "All unified (...)". Buttons that say what happens ("Create on all bands") are unchanged. HIL specs, matrix and coverage use the new names; not run.
- Beacons: a card too narrow for the table (1024 px and below, beside the sidebar) shows the phone cards, so Remove is no longer cut off. Device drawer: Save fits at 320 and 375 px.
- VPN lists a WireGuard client under the name that was typed, with its interface id beside it. Access Map no longer blames port forwards for a firewall rule. Interfaces: after Start or Restart the list is read until it stops connecting (30 s at most). Re-run has its icon. Live Monitor fills come from the theme colours.
- Tests: tests/leftover-screens.test.ts (3), tests/vpn-view.test.ts (+1), ui-honest and ui-keyboard adjusted. Seen at 320/375/900/1024/1440.
- Backup: AUDIT/.backup/U-LEFT-UI/. Suggested commit: `feat(ui): clearer names for unified and per-band Wi-Fi, fix cut-off buttons`

## U-LEFT-SAFE: leftover safety fixes (2026-12-26)
- S-24: Flux does not run inside another website's frame; it shows a link that opens it in its own tab (src/lib/framing.ts, src/main.ts). A page of the same router may still embed it.
- S-06/S-07: the mesh page also escapes `'`; a test renders a hostile router name and address.
- UPnP: a failed read of the settings stops the save (it could add a second section). Services: an unreadable crontab is an error with Retry, not "0 tasks". Usage History skips empty vnStat entries. The monitor status names the real internet interface.
- Tests: tests/leftover-safety.test.ts (5; the 4 that cover old behaviour fail on the old code).
- Backup: AUDIT/.backup/U-LEFT-SAFE/. Suggested commit: `fix(security): refuse to run in another site's frame and stop hiding failed reads`

## U-BH-4: Wireless Backhaul on hardware (2026-12-26)
- HIL row BH1 passes on both routers: set up in the UI, 5 GHz at -7 dBm, 1.5 Gbit/s expected; reachable again 16 s after the cable port went off, 90 s on Wi-Fi only with internet, no loss when the cable was back, settings identical after removal.
- Upgrade fix: OpenWrt starts a new service on a package upgrade but does not enable it, so after the next restart flux-backhaul and flux-usage ("Save across reboots") would not have run. Both are enabled in uci-defaults now; scripts/test/backhaul-checks.sh runs OpenWrt's own upgrade step.
- 5 GHz first: when 2.4 GHz connected by itself before the service started, it was kept. With a cable plugged in, the service now looks for 5 GHz first.
- 2.4 GHz gets its turn after a minute with the cable connected too, so a setup works where 5 GHz does not reach. Limits: 130 s to connect, 300 s until the router undoes the change by itself.
- mt798x radios answer 0 dBm until they have measured; the last scan is used then.
- A link service that does not run is reported as that, not as "place it closer".
- Tests: tests/backhaul.test.ts (19), scripts/test/backhaul-rules.uc, lab runs with and without 5 GHz in reach.
- Backup: AUDIT/.backup/U-BH-4/. Suggested commit: `fix(mesh): keep the wireless backhaul on 5 GHz and enable new services on upgrade`

## U-BH-3: Wireless Backhaul, app side (2026-12-26)
- Wi-Fi & Mesh > Mesh Wi-Fi has a "Wireless Backhaul" card on the Gateway, also reached with a button on the Beacons page. One row per access point: how it is connected, signal, expected speed, what happened, Set up / Remove. A Monitored AP is listed with the reason why it cannot use it.
- Set up works over the cable: hidden networks on both bands (made once on the Gateway, one random key), loop protection on the access point's LAN, then the access point must connect and answer with its cable port switched off. Only then is the change kept; else it is undone at once, or by the router's own timer when it cannot be reached.
- Never cut off: an access point without a cable cannot be removed, leave the mesh or lose its link, and the Gateway keeps its hidden networks while any access point uses them or could not be read.
- The hidden networks are left out of every Wi-Fi list, sync, schedule and device list; snapshots and change history keep them.
- Found in the virtual lab by running the app's own code against it: ubus refused every request a browser made to the new service (it did not accept the session argument), and the cable test switched the port off before its answer was out.
- `applyWithVerifiedConfirm`: a check that fails before the confirm now undoes the change at once. Mesh Wi-Fi and the "Gateway left" banner show the router's reason when it refuses to leave.
- Known: after Remove, OpenWrt keeps loop protection switched on in the running bridge until the next restart (harmless; the setting itself is gone).
- Tests: tests/backhaul.test.ts (18), e2e/backhaul.spec.ts, HIL row BH1 (U-BH-4).
- Backup: AUDIT/.backup/U-BH-3/. Suggested commit: `feat(mesh): set up a wireless backhaul for access points`

## U-BH-1 + U-BH-2: Wireless Backhaul, router side (2026-12-26)
- New service /etc/init.d/flux-backhaul (only runs while its networks exist): picks the router to connect to by signal, noise, busy time, expected speed and hops; 5 GHz first, another 5 GHz router when a link gets unstable, 2.4 GHz only when none is left, and back to 5 GHz when one returns.
- flux.mesh leaves the hidden networks alone (sync, roaming, profile match), reports how each router is really connected, and refuses to leave or restore while the access point has no cable. Automatic channel keeps the channel of a radio that carries a link.
- Checked in a virtual lab of 4 OpenWrt 25.12.7 routers: other parent after ~14 s, cable pulled ~9 s, no loop with cable and link together, 2.4 GHz after ~60 s, two hops, Wi-Fi restart, failing and crashing cable test. scripts/test/backhaul-rules.uc and scripts/test/backhaul-checks.sh.
- Backup: AUDIT/.backup/U-BH-1/. Suggested commit: `feat(mesh): wireless backhaul service with parent selection`

## U-AC-LIST: found on hardware by the automatic channel test (2026-12-26)
- When the router answered the list of access points late (it was scanning), Flux took that for "no access points": the automatic channel setting was reported as saved although the Adopted AP never got it. A list that cannot be read is now an error, here and on Wi-Fi Schedule, Software and Snapshots.
- "Switch automatically" waited for as long as rpcd's snapshot files existed, but rpcd leaves them behind after every apply, so after one saved change no night move could happen until a restart. Only files younger than 10 minutes count now.
- Tests: tests/auto-channel.test.ts, scripts/test/autochan-checks.sh, hardware row AC1 (tests/hil/s2-auto-channel.hil.ts, pass on both routers).
- Backup: AUDIT/.backup/U-AC-LIST/. Suggested commit: `fix(wifi): apply the automatic channel to every access point and never wait forever`

## U-AC-ALIGN: Automatic channel card, toggle centred (2026-12-26)
- `src/components/wireless/AutoChannelPanel.svelte`: Off / Suggest only / Switch automatically and its note are centred; 18 px above the note and around the divider. Checked at 320/375/1024/1440, light + dark.
- Suggested commit: `fix(ui): center the automatic channel toggle and give its note room`

## U-AUTO-CHANNEL (user request, 2026-12-26)
- Channel Scanner has an "Automatic channel" card for this router and its Adopted APs: Off, Suggest only (default) or Switch automatically.
- Every 15 minutes each router reads how busy its own channels are from the radio's counters, without a scan. Own sending is left out. More than 50 % for an hour: one scan a day, and a clearly better channel is suggested.
- Switch automatically: moves between 3 and 5 in the morning, once per night, after looking again, so routers of one mesh do not all pick the same channel. A channel that does not start is undone. It waits while someone has unsaved or unconfirmed Wi-Fi changes.
- Never moved: a radio that receives the internet over Wi-Fi or links routers (WDS, mesh). Radar channels and channels the country does not allow are never chosen.
- The scanner's own "Use clearest" follows the same rules: whole channel blocks instead of single numbers (36 and 44 are the same 80 MHz), own networks count twice, no button on a radio that follows a Wi-Fi uplink.
- New: /usr/libexec/flux/auto-channel.uc, cron line `# flux-autochan` (removed with the package), read permission for /tmp/flux-autochan.json, src/lib/autoChannel.ts, src/lib/channelPick.ts.
- Tests: tests/channel-pick.test.ts and scripts/test/autochan-checks.sh run the same 12 cases, the second on OpenWrt 25.12.7 plus 19 checks of the router script; tests/auto-channel.test.ts. Not run on the routers (HIL row AC1).
- Backup: AUDIT/.backup/U-AUTO-CHANNEL/. Suggested commit: `feat(wifi): suggest or switch to a clearer channel automatically`

## U-AP-MOVE-2 (found on hardware, 2026-12-26)
- After an access point changed its address, the Gateway could list it as Offline, at the old address, with an outdated mode. The network announces both addresses for up to 75 minutes and Flux kept only the last one listed. It now keeps all of them and shows the one where the router answers.
- An access point can move back to an address it just left: the Gateway still remembers it there, and Flux took it for another device.
- Hardware test rows no longer assume old lab names (Parental P1, PC2, PC3); new row M2-IP covers refuse, revert, keep and moving back.
- Tests: tests/ap-address.test.ts, two checks in scripts/test/adopt-checks.sh (old helper fails, new one passes).
- Backup: AUDIT/.backup/U-AP-MOVE-2/. Suggested commit: `fix(mesh): keep track of an access point that changed its address`

## U-AP-MOVE (rest of S-41, 2026-12-26)
- Changing a Monitored AP's own address from the Gateway could never be kept: Flux went on checking the AP at its old address, so every such change rolled back. It now follows the AP to the new address with the same session; Keep moves the sign-in there, Revert returns to the old one.
- Before anything is written, an address the Gateway cannot reach, its own address, or one another device uses is refused with the reason.
- Switching to Gateway mode: when the router refuses the change, the firewall and DHCP services started for it are stopped again.
- Wake-on-LAN runs through the router helper, which accepts one interface and one MAC address; the two broad permissions are gone.
- Tests: tests/ap-address.test.ts (4), run-helper and HW-54 rows; acl-probe in an OpenWrt 25.12.7 container.
- Backup: AUDIT/.backup/U-AP-MOVE/. Suggested commit: `fix(beacons): let an access point's address change be kept from the Gateway`

## U-SPLIT (cleanup batch 4, 2026-12-26)
- 15 large screens and components split into parts of one job each: Software 562 -> 222 lines, SegmentWizard 495 -> 154, ParentalPeople 493 -> 290, DevicesTable 411 -> 256, Segments 408 -> 317, Lan 425 -> 343, ConfigHealth 439 -> 340, Wireless 413 -> 353, Administration 446 -> 369, ParentalControls 603 -> 404, DeviceDrawer 509 -> 402, Devices 570 -> 440; Vpn, SpeedUptime and NetworkMap below 352.
- The steps for pausing, blocking, schedules and speed limits exist once now (src/lib/limitChanges.ts) and are shared by Parental Controls and the device panel. New tested helpers: devicesPage.ts, download.ts, `bedtimeDrafts`, `toggledDays`, `luciInstalled`.
- Fixed on the way: the list of fixes in Config Health ran the title and the change together ("out of syncSync WiFi now").
- Checked: computed styles of 78 views identical at 1440 light and 375 dark (except one wrapper around a note in Parental Controls), about 65 steps through dialogs and forms identical in the old and new build (not covered: the WireGuard QR dialog, the demo router has no server key), 44 E2E, 1312 unit tests.
- Backup: AUDIT/.backup/U-SPLIT-1/. Suggested commit: `refactor(ui): split the largest screens and share the device limit steps`

## U-RUNES (cleanup batch 3, 2026-12-26)
- The last 47 components moved from the old Svelte syntax (`export let`, `$:`, `on:`, slots) to runes, with Svelte's own migrator plus hand work: no `svelte/legacy` helpers left; side effects are `$effect.pre` with `untrack`, so they depend on exactly what the old `$:` lines did; dialog buttons are snippets.
- Checked: computed styles of 78 views identical at 1440 light and 375 dark, no console errors, 44 E2E, all unit tests. A test keeps the old syntax out.
- Two "must not contain" tests looked for `on:click`; they now look for the current syntax, so they still catch a mistake.
- Backup: AUDIT/.backup/U-RUNES/. Suggested commit: `refactor(ui): move the remaining components to Svelte 5 runes`

## U-TEST-TYPES (cleanup batch 2, 2026-12-26)
- Tests, E2E and HIL files are type-checked now: tsconfig.tests.json, part of `npm run check` (so also in CI and before a release). 144 errors fixed; `noUncheckedIndexedAccess` stays off there (a lookup that finds nothing already fails its test).
- Two tests that proved nothing now do: HW-56 looked for band '2g' (never produced) and compared an empty list; the control-character check on an access point's client was run on the local client.
- Test values the app never produces corrected: band '2g', mode 'schedule', kind 'i-laptop'. src/lib/wan.ts: `testWanPing` accepts any host in its type, not only '1.1.1.1'.
- New helper tests/helpers/fixture.ts for partial, type-checked test values. Backup: AUDIT/.backup/U-TEST-TYPES/. Suggested commit: `test: type-check the tests and fix two that checked nothing`

## U-STYLES (cleanup batch 1, 2026-12-26)
- 1284 static inline styles moved to 307 one-declaration classes in src/utilities.css by AUDIT/tools/inline-style-codemod.mjs (repeatable; a test keeps new ones out). app.css selectors that looked for inline styles also match the classes.
- No visual change: computed styles of 34,877 elements in 78 views are identical before and after at 1440 light, 1440 dark and 375 (apart from two timing-dependent values that also differ between two runs of the same build).
- Inline styles still used: values computed at runtime, and the plugins (they build their own HTML), so the CSP keeps `unsafe-inline` for styles.
- Backup: AUDIT/.backup/U-STYLES/. Suggested commit: `refactor(ui): replace static inline styles with utility classes`

## U-GUARDS (S-32, S-37, S-38, S-39, S-41 partly, 2026-12-26)
- Every value written to UCI (this router and APs) is refused if it has a line break or control character. The message names the option, never the value.
- Config Health reloads the firewall inside the rollback window; the default-page switch and the AP country sync no longer reload a service after the change was confirmed (OpenWrt reloads it by itself).
- Plugins: `api.ubus.uciApply()` now applies with rollback and a verified confirm.
- Deleting a Wi-Fi network, on one band or on all, says how many devices are on it, whether it is the last one that reaches the router, and whether someone else has unsaved Wi-Fi changes.
- Sign-in page: a notice with an HTTPS link when the page is open over plain HTTP.
- ACL: removed grants nothing calls (network.wireless up/down/reconf, umdns, three usteer reads, getRealtimeStats).
- Tests: tests/write-guards.test.ts (7); acl-probe passes in an OpenWrt 25.12.7 container.
- Backup: AUDIT/.backup/U-GUARDS/. Suggested commit: `fix(security): refuse control characters in settings, reload services inside the rollback window, drop unused permissions`

## U-RELEASE (S-01, S-02, S-03, 2026-12-26; workflows not run yet, that needs a push)
- A release runs the same checks as every push first (release.yml calls ci.yml: lint, tests, coverage, bundle budget, translations, audit, E2E) before anything is built.
- Only the job that creates the GitHub Release has write access. All actions are pinned to commits (the comment names the version). Node 26 everywhere. Fixed the README link in the release text.
- release.yml no longer runs on pull requests: ci.yml covers them, and both would cancel each other. If branch protection requires the check "Typecheck, test & build SPA", change it to the two CI jobs.
- `npm run dev` listens on this computer only, because it forwards to a real router; `npm run dev:lan` for a phone.
- Tests: tests/release-feed-check.test.ts (+3). Suggested commit: `ci(release): run all checks before a release, pin actions and limit write access`
- Backup: AUDIT/.backup/U-RELEASE/.

## U-JOIN-KEY (S-14, S-15, S-17, S-33, S-42, 2026-12-26)
- Join codes are `FM5.` now. The Gateway makes a new random 20-character one-time key for every code and stores neither; valid for 10 minutes. "Automatically" adds the Gateway password in the browser (`FM5P.`), locked with the same key. The 8-digit PIN and the sync key are gone; 92-flux-mesh deletes a stored `flux.mesh.pin`.
- **Both routers need this version to pair.** Codes from older versions are refused with "Update Flux on the Gateway"; adopting an older router says to update that one first. Routers already joined are not affected.
- `new_join_code` (write ACL) replaces `rotate_pin`; `status` (read ACL) no longer returns the PIN and the code, which let read-only users read the Wi-Fi passwords (S-42).
- Every field of an opened code is checked before it can reach UCI. No secret is made without a random source.
- Beacons: one "One-time key" field on both sides, "Code valid for m:ss", "New join code" when it has expired (never swapped by itself); read-only users see why there is no code. Demo: `?meshrole=standalone`.
- Tests: unit tests for both formats, old codes and missing randomness; plugin-checks.sh has 14 new checks incl. a code made by the browser code opened by the router; adopt-checks.sh (Gateway adopts a second router) passes. HIL on R1 + R2: J0, J1, J2, M3, J3, S1d, S1e and leaving twice pass (R2 byte-exact, the LAN guard of U-MESH-RESTORE ran and kept the settings). S1e now reads the network name from the Gateway.
- Backup: AUDIT/.backup/U-JOIN-KEY/. Suggested commit: `feat(mesh)!: pair with a random one-time key and refuse PIN-based join codes`

## U-POLL-COST (C-58, 2026-12-26; on R1 + R2)
- New src/lib/sharedReads.ts: one refresh sends each identical read once (Overview, Devices, Parental Controls, every fleet snapshot). Measured on R1, Overview open for 30 s: 318 -> 174 calls, 246 -> 144 requests (R2 not signed in; the WAN graph's own reads remain).
- Overview's background poll reads a signed-in AP every second time (every 10 s); Refresh and every other screen always ask. Not measured on hardware (needs a signed-in AP).
- When nothing answers, getClients / loadDevices / collectFleetSnapshot throw: Overview keeps the last good list, Devices and Parental Controls show their error instead of "no devices".
- Tests: tests/shared-reads.test.ts (4), AP answer reuse incl. rates in tests/fleet-devices.test.ts.
- Backup: AUDIT/.backup/U-POLL-COST/. Suggested commit: `perf(overview): ask the router each question once per refresh and stop showing unread devices as none`

## U-MESH-RESTORE (2026-12-26; good restore also on R2, a broken one in the container only)
- New /usr/libexec/flux/mesh-guard (flux-mesh): before old settings are restored (leave, switch to Monitored, restore_snapshot) the current ones are saved. The router then checks its own LAN: up with an address, and connected if it was before. Not within 2 minutes: it puts everything back (config, backup, mesh role, services), without a browser. hotplug 98-flux-mesh-guard continues after a power cut; a restore cut half-way goes back at once. Joining or being adopted again cancels a running check.
- A damaged or incomplete backup is refused and the current settings stay. Replies carry `restored`; the UI no longer says "restored" when nothing was, and an AP shows "Old settings did not work" for a week or until its mode changes.
- Tests: tests/mesh-guard.test.ts (6, the script runs for real); plugin-checks.sh has 7 new checks (damaged, broken, good restore) in an OpenWrt 25.12.7 container; two power cuts by hand there.
- Backup: AUDIT/.backup/U-MESH-RESTORE/. Suggested commit: `feat(mesh): undo restored settings by itself when the router loses its LAN`

## U-BACKEND (S-19 partly, 2026-12-26; on R1 + R2)
- flux.mesh: the Flux version is read from apk only when its database changed (identity on R1/R2 about 70 -> 50 ms; Linux only, no extra files on flash). set_role accepts only known roles and backhauls, remove_node answers ok:false for a bad address (the UI now looks at the answer), clear_history refuses an unknown target.
- 99-flux-wan: an uplink in a masquerading zone with another name than wan* is a WAN too (same view as flux.ap); VPN and masquerading LAN zones are not.
- Removed: opkg branches (25.12 is apk only) and acl.d/flux-segments.json, which no package installed.
- Tests: tests/router-inputs.test.ts (3, the shell runs for real); plugin-checks.sh 54/54 in an OpenWrt 25.12.7 container, its 3 KNOWN defects are normal checks now.
- Backup: AUDIT/.backup/U-BACKEND/. Suggested commit: `fix(router): refuse unknown input in the helpers, cache the Flux version, recognise renamed WAN zones`

## U-UI-HONEST (2026-12-26; seen on R1)
- Config Health counts only the routers it read ("1 of 5"), shows a neutral "Sign in needed" (red only when a sign-in really failed), no red 0, and an error with Retry when the scan fails; Overview says "Scan failed".
- Main Wi-Fi: networks on the air come before the Add form, including those on some bands only (new WifiBandNetworks.svelte). Parental Controls: one sign-in banner. Devices: no Reserve for IPv6-only devices. Beacon tabs Network, Firewall, Software: error with Retry (new LoadFailed.svelte); a router without a WAN section is not an error.
- Icon tiles follow the dark theme; no stray dots in the firmware line; search uses the tab names; "Point at or tap the chart".
- Tests: tests/ui-honest.test.ts (6); ui-keyboard adjusted to the tile token; the Keep timing test no longer depends on which probe comes first (one failure seen when the PC stalled; cause inferred from the code, not reproduced).
- Backup: AUDIT/.backup/U-UI-HONEST/. Suggested commit: `fix(ui): never show unread data as healthy or empty`

## U-BLOCKED-NODE (2026-12-26; HIL F3b pass)
- A router blocked in Devices before it joined the mesh kept its block on the Gateway, but lost its row in Devices (Parental Controls showed it only as a MAC address). It now stays listed until it is unblocked (src/lib/fleet.ts).
- Tests: tests/fleet-devices.test.ts (+1, failed before the fix). HIL: new F3b (block/unblock from Devices with R2 adopted, real traffic, firewall byte-exact); F3 skips when R2 is in the mesh; SW1 and SW5 allow for a newer Flux in the feed (SW5 itself needs an up-to-date AP, skipped now).
- HIL pass on the review build, R1/R2: A8, A8b, PK-CURL, PK-TAILSCALE, SW1-SW4, SW6, F1, L4, L4-RB, A-PW, A-SHOWPW, FR-GUARD, RF1-RF4 (tests/hil/s0-review-fixes.hil.ts).
- Backup: AUDIT/.backup/U-BLOCKED-NODE/. Suggested commit: `fix(devices): keep a blocked mesh router listed so it can be unblocked`

## U-ACL-EXEC (S-28, S-30, 2026-12-26; HIL not run)
- New router helper /usr/libexec/flux/run: the only way Flux starts apk add/del/search, ping, traceroute, nslookup and `tailscale set`. It accepts the exact forms Flux uses with one plain name or address and refuses everything else (exit 64). The 12 open-ended permissions in flux.json are gone, replaced by `/usr/libexec/flux/run *`.
- src/lib/runHelper.ts + exec.ts: every caller uses it without changes. A beacon with an older Flux has no helper, so it gets the plain command; a timeout is never run twice. Updating Flux itself keeps its three fixed permissions.
- Mixed versions: a Gateway still on 0.3.1 or older cannot install, remove or search packages, or run the WAN ping, on a beacon that already has this version. Updating the Gateway solves it; the Flux update itself is not affected.
- Tailscale options moved to src/lib/tailscale.ts; subnets are checked (CIDR) and the real error is shown.
- Tests: tests/run-helper.test.ts (7; the script runs for real), pkg-updates and connection-check adjusted. scripts/acl-probe.sh: new cases, two outdated lines fixed; 78/78 pass against rpcd in an OpenWrt 25.12.7 container.
- Backup: AUDIT/.backup/U-ACL-EXEC/. Suggested commit: `fix(security): run package and network tools through a checking helper instead of open-ended permissions`

## U-IMPORT-SAFE (S-31, S-05, S-04, 2026-12-26; HIL not run)
- S-31: an .ovpn file that can run commands, load code, include another file, open a control socket or write files is refused, and the message names the options. src/lib/ovpnImport.ts splits lines as OpenVPN does (quotes, backslashes, `--`, `setenv opt`, fake inline blocks). `script-security` alone is allowed: it does nothing without a command. Files already on the router are not checked.
- S-05: one `csvCell` (src/lib/csv.ts) for the Devices, downtime, speed and usage exports; formulas get an apostrophe, numbers such as `-55 dBm` do not. Downtime and speed cells are now quoted only when needed.
- S-04: the Tailscale sign-in link is shown only when it is on https://login.tailscale.com/.
- Tests: tests/import-safe.test.ts (7); monitor.test.ts adjusted to the quoting.
- Backup: AUDIT/.backup/U-IMPORT-SAFE/. Suggested commit: `fix(security): refuse .ovpn files that run commands, share one safe CSV helper, check the Tailscale link`

## U-HANDOFF (S-22, S-23, 2026-12-26; HIL not run)
- S-22: any link with `#flux_sid=` signed the browser in with that session. It is now taken only on a Keep/Revert page (`?confirm=1`) and is provisional: kept once the router accepts Keep or Revert from it (rpcd does so only for the session that applied), otherwise signed out with a message on the sign-in screen. A reload without the question also drops it. Files: ubus.ts, confirm.ts, stores.ts, Login.svelte, fluxState.ts.
- S-23: `flux-readonly` may call `session destroy`, so signing out ends its session on the router at once (it had stayed valid up to 30 min).
- VERIFIED on OpenWrt 25.12.7 (container, over /ubus): Keep/Revert from another session = 6, nothing pending = 5, from the applying session = 0; a read-only user cannot end someone else's session.
- Tests: tests/handoff-provisional.test.ts (5), readonly-acl-secrets (1), ubus-load adjusted. Also: UPD1 matrix row, safe restore note in s0-fleet-update.hil.ts.
- Backup: AUDIT/.backup/U-HANDOFF/. Suggested commit: `fix(auth): trust a session from a link only after the router confirms it, and let read-only users sign out`

## U-FLEET-UPDATE (2026-12-26, user bug report)
- Updating Flux on an Adopted AP and the Gateway together: the AP updated, the Gateway was held back, and the AP kept its old status until a forced check. Cause (VERIFIED on 25.12.7): flux-mesh ran `rpcd restart` while installing, which drops every session, so Flux could not read the result and called it failed.
- openwrt/files-mesh/etc/uci-defaults/92-flux-mesh: `rpcd reload` (keeps sessions, loads new helpers; VERIFIED on R2).
- src/lib/update.ts: signs in again during an update with the password typed at login; if it cannot, says the result is not known instead of "did not update"; the AP's saved check is dropped as soon as its update starts, or when the AP reports a newer Flux than the check.
- Tests: tests/update-session-loss.test.ts (5; 4 fail on the old code, the fifth covers the package script). HIL UPD1 on R1 + R2: both 0.3.0 -> 0.3.1 in one click, AP "Up to date" at once.
- Backup: AUDIT/.backup/U-FLEET-UPDATE/. Suggested commit: `fix(update): follow a Flux update across the rpcd restart so the Gateway is not held back`

## U-USAGE-PERSIST (2026-12-26, user request)
- Usage History has a "Save across reboots" switch, off by default. vnStat and nlbwmon keep their totals in RAM on OpenWrt (VERIFIED: /var/lib on tmpfs), so a restart emptied the page.
- Router: /usr/libexec/flux/usage-save (save / restore / forget) and /etc/init.d/flux-usage (START 59 before both services, STOP 60 after vnstat). Copies go to /etc/flux/usage/ every 6 hours (cron `# flux-usage`), at a restart and before a firmware upgrade; only when the content changed, only a consistent copy, never on nearly full storage. Restore runs once per boot. Off (default): no flash writes at all; switching off deletes the copies. Uninstall removes everything.
- UI: src/lib/usageSave.ts, src/components/UsageSave.svelte. rpcd ACL: 2 fixed commands (`usage-save save`, `usage-save forget`), admin only. Hidden for read-only users, who cannot read the setting. State registered in fluxState.ts.
- Tests: tests/usage-save.test.ts (11; the shell script runs for real). HIL UH2 on R1: 36,762,552 bytes before and after a simulated restart (rc.d scripts run by hand, RAM copies deleted; no real reboot). Screenshots at 320/375/1024/1440, light + dark.
- Backup: AUDIT/.backup/U-USAGE-PERSIST/. Suggested commit: `feat(usage): option to keep usage history across reboots`

## U-PW-VERIFY (2026-12-25; HIL not run)
- S-35: `setPassword` (src/lib/system.ts) treats any reply but `{result: true}` as refused, then signs in once with the new password (10 s throwaway session, the current one is untouched; `UbusClient.checkPassword`, local and relay). "Refused", "does not work" and "could not check" are three different errors. The remembered password only follows when root is the signed-in user.
- S-40: Manage beacon > Admin says so when signing in again with the new password fails, instead of a success message.
- Tests: tests/password-verify.test.ts (6); mockRouter answers `luci.setPassword` like the router (VERIFIED on R1).
- Backup: AUDIT/.backup/U-PW-VERIFY/. Suggested commit: `fix(auth): report a password change only after the new password signs in`

## U-UI-SQUEEZE (2026-12-25, user bug reports)
- Phones: the Create Network Segment step bar was squeezed and the Manage beacon tabs overlapped. Touch buttons in a tab strip no longer shrink below their text (app.css), the wizard's title, steps and buttons keep their height, Back/Next sit side by side.
- Also found by the new check: Manage beacon rows were cut at 1024 px (Switch to Monitored AP, Mode/Channel, Apply, Sync Clock & Country). Rows now follow the width of that column (container query, ApDetailPage.svelte).
- E2E: `squeezed` (e2e/helpers.ts) + e2e/inner-views.spec.ts (Manage beacon tabs, every wizard step, inner tabs of 10 pages) at 320/375/1024/1440: 16/16. Mock: `luci.setPassword`, `rpc-sys.upgrade_test`.
- Backup: AUDIT/.backup/U-UI-SQUEEZE/. Suggested commit: `fix(ui): keep wizard steps and Manage beacon readable on narrow columns`

## U-FW-RELOAD (2026-12-25; HIL not run)
- `firewallApply` (ubus.ts): a failed firewall reload no longer hides Keep/Revert (warning instead); without the dialog the reload runs inside the rollback window (`beforeVerify`, confirm.ts).
- Tests: tests/firewall-reload-window.test.ts (2). Backup: AUDIT/.backup/U-FW-RELOAD/. Suggested commit: `fix(firewall): always offer Keep/Revert and reload inside the rollback window`

## U-BATCH-SESSION (2026-12-25; HIL not run)
- One batched call that a beacon does not permit no longer signs that beacon out: one `session access` probe decides, and an unreachable beacon keeps its session (`remoteSessionValid`, ubus.ts).
- Tests: tests/ubus-remote-client.test.ts (one test encoded the bug, corrected; +2). Backup: AUDIT/.backup/U-BATCH-SESSION/. Suggested commit: `fix(beacons): keep a beacon signed in when one batched call is not permitted`

## U-FLASH-CONFIRM (2026-12-25; HIL not run)
- S-36: Flash now opens a dialog with the consequence, a Download backup button, and a typed ERASE when settings are not kept. Checked at 320/375/1024/1440, light and dark, with and without Keep settings.
- Tests: tests/firmware-confirm.test.ts (2). Backup: AUDIT/.backup/U-FLASH-CONFIRM/. Suggested commit: `fix(firmware): confirm before flashing and before erasing settings`

## U-HDR-ROLE (2026-12-25, user request; HIL not run, routers offline)
- The header shows this router's mesh role beside its name: Gateway (blue), Adopted AP (green), Monitored AP (amber); nothing outside a mesh. Phones up to 400 px get a second header row for name + role, wider phones show the role under the name. Pill size raised on user request.
- src/lib/meshMembership.ts `meshRoleLabel`, `noteMeshStatus` (Beacons and the Leave banner report a changed role at once); Topbar.svelte; app.css (header column may shrink; Search is icon-only up to 1100 px so Logout is never pushed off at 1024 px).
- Tests: tests/header-role.test.ts (4). E2E overflow check now covers the header. Measured at 320/375/400/401/412/700/1024/1440 for all three roles.
- Backup: AUDIT/.backup/U-HDR-ROLE/. Suggested commit: `feat(header): show Gateway, Adopted AP or Monitored AP beside the router name`

## U-UI-OVERFLOW (2026-12-25, user bug report)
- Live Monitor's interface tabs and Auto pill ran out of the Throughput card on phones. Header groups can no longer be wider than their card, so the tabs scroll. Same family fixed: Parental Controls card at 320 px, long version chips in Software.
- E2E: `cardOverflow` (e2e/helpers.ts) finds content running out of its card, which the old page-width check could not see; page list 28 → 43. It failed on the old build at 320 and 375 px, passes now.
- Backup: AUDIT/.backup/U-UI-OVERFLOW/. Suggested commit: `fix(ui): keep card headers inside their card on phones`
## 2026-12-23 (Phase 7 HIL)

## U-REL-NAME (2026-12-24)
- .github/workflows/release.yml: the release step sets `name: ${{ github.ref_name }}`. action-gh-release v3 leaves an omitted name empty (v2 used the tag), so v0.3.1 had no title and GitHub showed "v0.3.1: Merge pull request #26 ...".
- Test: tests/release-feed-check.test.ts +1 (failed before the fix). Full npm test 1218/1218, npm run check 0/0, YAML parses.
- Backup: AUDIT/.backup/U-REL-NAME/. Suggested commit: `ci(release): set the release title to the tag (action-gh-release v3 leaves it empty)`

## U-MON-DHCPOFF-2 (2026-12-24, user decision "Lock all of them"; HIL not run yet)
- HW-57 follow-up: on a Monitored AP with DHCP off, Block Internet, the parental schedule (page, drawer, People bedtime) and the per-device bandwidth limit are locked like Pause; existing rules stay removable (Resume, Unblock, schedule/limit switched off + Save, Remove, Remove all limits, Remove person). With the AP's own DHCP on nothing changes.
- src/lib/meshMembership.ts `parentalChangeAllowed(locked, enabledAfter)`: the one rule, used by the buttons/switches and as a guard in every save/toggle handler (ParentalControls, DeviceDrawer, Devices table toggleBlock, People bedtime).
- Notice renamed: src/components/PauseOnGateway.svelte → ParentalOnGateway.svelte, "Parental rules are set on the Gateway." (body names pause, block, schedule, speed limit; says existing rules can still be turned off or removed; Gateway link kept). Tooltips on the disabled controls use the same sentence. Devices table "Block internet" switch locked too.
- Tests: tests/u-mon-dhcpoff.test.ts 8 → 13. HIL PC2-MON also asserts Block (Parental, drawer, table), schedule and limit switches disabled and no firewall/nft rule for the MAC. Mock: unchanged (`?meshrole=monitor&dhcpoff=1` covers it).
- Backup: AUDIT/.backup/U-MON-DHCPOFF-2/. Suggested commit: `fix(parental): lock block, schedule and speed limit on a Monitored AP with DHCP off; rules stay removable (HW-57)`

## U-MON-DHCPOFF (2026-12-24, user-approved decisions; HIL not run yet)
- HW-57 (Medium): a Monitored AP whose own DHCP is off offered static-address, Pause and second-DHCP actions that cannot work.
- src/lib/meshMembership.ts: `ownDhcpOff` (read only on a Monitored AP with the LAN page's `uci get dhcp lan`; a failed read keeps the actions), `isMonitoredDhcpOff` + `monitoredDhcpOff` store; `staticLeasesOnGateway` is now Adopted OR Monitored-with-DHCP-off, so Devices (header, table, all status views), the drawer's Static IP and Active Leases "Make static" show the HW-50 Gateway link.
- Parental Controls: new `src/components/PauseOnGateway.svelte` notice (Gateway link via gatewayFluxUrl) above the tabs; Pause disabled (title "Pauses are set on the Gateway.") in the device header, People (Pause 1h / Until 7am / Pause) and the Devices drawer; the pause handlers return early. Resume stays.
- LAN → IP & DHCP: turning "Hand out addresses (DHCP)" on asks first ("Hand out addresses on this access point too?"; Cancel keeps it off); after a kept LAN apply the membership is re-read (`refreshMeshMembership(true)`).
- Mock: `?meshrole=monitor&dhcpoff=1`. i18n: 6 new keys (en.json regenerated).
- HIL specs updated: DV2/DV3/DV5-MON assert the Gateway link and no static actions (new tests/hil/lib/staticOnGateway.ts), PC2-MON the notice + Pause disabled (Parental and drawer) and nothing written on R2, LD2-MON the confirm (Cancel → nothing staged; Turn on DHCP → on → off, byte-exact). PLAN-AP-COLUMNS.md updated.
- Tests: tests/u-mon-dhcpoff.test.ts (8). Gates: npm test 1164/1164, check 0/0, eslint clean on every touched file, i18n --check ok, build:gz 647.1 KB / 800 KB. Screenshots (mock, 320/375/1024/1440, light + dark): /tmp/claude-1000/s/900172884594/scratchpad/mon-dhcpoff/.
- Backup: AUDIT/.backup/U-MON-DHCPOFF/. Suggested commit: `fix(ap): Monitored AP with DHCP off sends static addresses and pauses to the Gateway, confirms a second DHCP server (HW-57)`

## U-HIL-MON-DEV (2026-12-24, HIL specs only; not run yet)
- Monitored AP column for DV2 (s0-devices-list), DV3 (s0-devices-row), DV5 (s0-devices-views), PC2 (s0-parental-people), LD2 (s0-lan-dhcp), L3 (s0-writes-lan; also -ADP): titles via rowId, expectColumn, DUT/PEER; Gateway-only rows (LD1, LD3, L1, L2, PC3) skip on AP columns; Gateway assertions unchanged.
- Backup: AUDIT/.backup/U-HIL-MON-DEV/. Suggested commit: `test(hil): Monitored AP column for Devices, Parental People, DHCP switch and local names`

## U-HIL-MON-NET (2026-12-24, HIL specs only; not run yet)
- Monitored AP column for the networking rows: s0-writes-guest (W7-RB/W7/W7-DEL), s0-iot (W8), s0-vpn-wireguard (VPN3), s0-ipv6 (N2), s0-wan-live (N4), s0-ifaces (IF1), s0-doctor (ND1), s0-alerts-wan (AL2), w-wizard-fields (WZ5) now take `HIL_COLUMN=monitored` (titles via rowId → `-MON`); s2-adopted-sys gains CH-MON (R2's own Config Health card, monitor-role rules from src/lib/audit.ts). The Adopted column skips them (Managed by Gateway per nav.ts, or its own -ADP row). Gateway run unchanged (same titles/assertions; new AP-only tests are skipped there).
- Lockout guards on R2: no lan Stop/Restart (IF1 asserts the protection); Guest/IoT/IPv6 go through apply-with-rollback with the lan address asserted, byte-exact restore + afterAll re-import (and `fw4 flush` only if fw4 was not loaded at the start); N2-MON never changes "Hand out IPv6" (no RAs onto R1's LAN); AL2-MON's route removal is runtime-only and self-restoring (90 s); VPN3-MON's network restart is Flux's own HW-34 path, checked back on the same address.
- tests/hil/lib/dut.ts: `apBssidOf`, `fw4Loaded`, `dnsmasqRunning`, `apServiceState`. PLAN-AP-COLUMNS.md: run lines + one line per row (Phase M).
- Gates: npm test 1156/1156, check 0/0, eslint + lint:changed clean, tsc on the touched HIL files clean (other HIL files have pre-existing errors), build:gz 646.0 KB / 800 KB; `playwright --list` shows 15 -MON titles.
- Backup: AUDIT/.backup/U-HIL-MON-NET/. Suggested commit: `test(hil): Monitored AP column for Guest/IoT/VPN client/IPv6/WAN/Interfaces/Doctor/Alerts/Wizard fields + CH-MON`

## U-HW55b-add-ssid-defaults (2026-12-24)
- HW-55 follow-up (HIL R2: Main Wi-Fi > Add SSID on 2.4 GHz created wireless.wifinet0 with disabled='0', isolate='0'): every Flux path that creates a wifi-iface now writes only non-default flags (no disabled/hidden/isolate '0'); meaningful '1' kept. ieee80211r/FT options unchanged (separate decision).
- Sites: wireless.ts `addSsidToRadio` (isolate '1' only when asked) and `addWifinetIface` (All Bands add); iot.ts `addOptional5gIot` (isolate follows the reference net, '1' only) and `createIot` (disabled '1' only for the optional 5 GHz, isolate '1' kept); guest.ts `createGuest` (isolate '1' kept); segmentsModel.ts new segment SSIDs (`add` op drops hidden/isolate '0'; `set` on owned SSIDs unchanged); apMode.ts WDS station and repeater.ts uplink station: `disabled='0'` dropped only when the section is created (kept on an existing station, where it turns it back on).
- Not changed (reported): openwrt/files-mesh/usr/libexec/rpcd/flux.mesh Wi-Fi apply on an AP (~line 600) writes disabled '0', hidden/isolate '0' on created and existing SSIDs.
- Tests: tests/hw55-wifi-defaults.test.ts +4 (Add SSID one band/all bands, Guest/IoT, segments + stations). Gates: npm test 1153/1153, check 0/0, eslint + lint:changed clean, build:gz 646.0 KB / 800 KB.
- Backup: AUDIT/.backup/U-HW55b-add-ssid-defaults/. Suggested commit: `fix(wifi): new SSIDs carry only non-default flags (no disabled/hidden/isolate 0) (HW-55)`

## U-HW54-gw-switch-services (2026-12-24, user-approved design "Enable on Keep only")
- HW-54 (HIL R2, Medium): "Switch to Gateway Mode" ran `rc init enable` + `start` for firewall/odhcpd/dnsmasq before `uci apply` with rollback; rpcd's rollback restores UCI only, so an unkept switch on an AP with "Turn off DHCP & firewall" left firewall + odhcpd enabled at boot.
- src/lib/apMode.ts: `readRouterServicePrior()` reads `rc list {}` (RcList; firewall's "active" = its boot state, as fw4 never reports running) before any write; `applyRouterMode` now only `rc init start`s services not already active, then applies with rollback, and returns `{ warnings, prior }`. New `servicesToEnable`, `finalizeRouterServices` (enable on Keep), `revertRouterServices` (on Revert/timeout: `rc init stop` only for services that were not active before, and only when UCI shows the router really went back: dhcp.lan.ignore='1' or network.wan.disabled='1'; unknown/failed → named warnings), `gwSvcFromQuery`.
- src/lib/accessPointRun.ts `submitRouter`: onKeep → finalizeRouterServices (failures toast with ap.serviceFailed), onRevert → revertRouterServices (warnings toast); confirm dialog says services start at boot only after Keep; hand-off query `gw_svc=<list>` so the page at a new address (the only one that can Keep) enables them: Shell.svelte onKeep.
- Tests: tests/hw54-gw-switch-services.test.ts (6: start-only + no enable before apply, keep/revert sets, kept-elsewhere guard, failures/unknowns named, submitRouter wiring, hand-off parsing); access-point-run + build-warnings tests updated. Gates: npm test 1149/1149, check 0/0, eslint + lint:changed clean, build:gz 646.0 KB / 800 KB.
- UNVERIFIED on hardware: HIL on R2 (AP with services off → Switch to Gateway → let it roll back: boot firewall/odhcpd stay off and are stopped; again with Keep: enabled at boot), incl. a new-address switch (hand-off Keep).
- Backup: AUDIT/.backup/U-HW54-gw-switch-services/. Suggested commit: `fix(apmode): enable Gateway services at boot only when the switch is kept; stop them on revert (HW-54)`

## U-HW53-ghost-node (2026-12-24)
- HW-53 (HIL R1/R2, Medium): after an AP changed its LAN address (.2→.5→.2), the Gateway's `flux.mesh nodes` kept the old address from /etc/flux/mesh-peers.json forever, as an offline Adopted AP next to the real node (same MAC); every Gateway AP list (Beacons, snapshot Exchange, Wi-Fi sync, Software fleet) showed it.
- openwrt/files-mesh/usr/libexec/rpcd/flux.mesh (`nodes`, controller): new ucode `dropMovedGhosts(list, cache, cachedIps)`; cache-loop nodes are marked in `cachedIps`; after the umdns, cache and ident loops, a node that is from the cache, offline, not self, with a non-empty MAC (case-insensitive) that is online at another address in the same answer is dropped from the answer and from peersCache, so mesh-peers.json heals (/etc still written only when the content changed). Empty MAC, both offline, self: kept. No UI/client change needed (all lists read this answer).
- Tests: tests/hw53-ghost-node.test.ts (4): the helper's own function run in Node (moved AP dropped + cache healed; empty MAC / both offline / self / live / non-cached kept), order and flash-wear wiring, and end to end: the real `nodes` script under ucode in ghcr.io/openwrt/rootfs:x86_64-25.12.7 via podman (ghost gone, file healed, both-offline kept; skipped when podman/image absent). VERIFIED the old script reproduces the ghost in the same container. Gates: npm test 1140/1140 (0 skipped), check 0/0, eslint clean, build:gz unchanged.
- UNVERIFIED on hardware: HIL on R1 after an R2 address move (nodes lists R2 once; /etc/flux/mesh-peers.json drops the old IP).
- Backup: AUDIT/.backup/U-HW53-ghost-node/. Suggested commit: `fix(mesh): drop an AP's old address from the Gateway's node list once it is online at its new one (HW-53)`

## U-HW52-peer-key (2026-12-24)
- HW-52 (HIL, High): peer snapshot copies were keyed by hostname only; every router defaults to "OpenWrt", so APs overwrote each other's copy on the Gateway and a reset AP could be offered another AP's snapshot (same model passes the same-device check).
- src/lib/snapshotCopies.ts: key = `<name>-<12 hex MAC>` (`peerKey(name, mac)`; validPeer charset, ≤63, name shortened, MAC never). Self MAC: `routerMacTag()` = `network.interface.lan status` (l3_device/device, via devices.ts `lanDevice`, now exported) → `network.device status {name}` → `macaddr` (both already in the flux ACL). AP MAC: `flux.mesh nodes` → node `mac` (meshTargets.ts now carries `mac`). The exchange refuses when this router's MAC cannot be read and skips storing an AP's copy whose MAC is unknown (row reports it); no new name-only keys, old ones left untouched. `listPeerCopies` returns `key` (stored), `from` (hostname, shown), `mac`; `parsePeerKey`, `macTag`, `macFromTag`, `peerChoices` (own MAC first, then name-only with caution, then other routers').
- SnapshotPeers.svelte: restore passes the stored key; each copy shows hostname + MAC, "This router", or a caution ("Matched by name only. Check that this copy is from this router before restoring." / "From another router."). Backend flux.snapshot unchanged. Mock: list_peer/get_peer also answered by mock beacons, with own / same-name-other / name-only demo copies.
- Tests: tests/hw52-peer-key.test.ts (6); tests/snapshot-copies.test.ts exchange test now expects `<name>-<mac>` keys. Gates: npm test 1136/1136, check 0/0, eslint + lint:changed clean, build:gz 645.3 KB / 800 KB. Screens Firmware → Copies on other routers, 375/1440 light+dark.
- UNVERIFIED on hardware: that an AP's br-lan `macaddr` equals the MAC the Gateway's `flux.mesh nodes` reports for it (neighbour table), and the Gateway's br-lan MAC as seen by the AP; HIL: exchange on R1+R2 (both "OpenWrt") must give two Gateway copies, and Show copies on R2 must mark its own. Known limit: a pre-HW-52 name that itself ends in "-<12 hex>" is read as name + MAC.
- Backup: AUDIT/.backup/U-HW52-peer-key/. Suggested commit: `fix(snapshots): key peer copies by name + MAC so same-name routers never share or swap a copy (HW-52)`

## U-HW51-probe-alerts (2026-12-24)
- HW-51 (HIL R2, Adopted AP): "Internet goes down or comes back" (flux.alerts.ev_wan) never fired on an AP: only hotplug 99-flux-wan calls notify, and an AP has no WAN-role interface.
- openwrt/files/usr/libexec/rpcd/flux.monitor: the active connectivity probe (`do_probe_now`, cron when `flux.monitor.probe_enabled='1'`) now runs `/usr/libexec/flux/notify wan_down "Internet is down (no reply from <target>)"` on its down transition and `wan_up "Internet is back (<target> answers again)"` on recovery (`_record_probe_up_if_open`), in the background behind `[ -x ]` like 99-flux-wan. Skipped when 99-flux-wan holds a WAN interface down (`WAN_DOWN_DIR=/tmp/flux-wan-down` non-empty); wan_up only for an outage the probe alerted (marker /tmp/flux-wan-probe.notified, removed on uninstall in openwrt/Makefile). notify keeps its ev_wan / quiet-hours gating. No ACL change.
- UI: Alerts → "Internet goes down or comes back" shows "On an access point this needs the Active connectivity probe (Speed & Uptime ›)" when this router is an Adopted or Monitored AP (mesh role agent) and the probe is off (alerts.ts `wanAlertNeedsProbe`, `parseProbeEnabled`; loadAlerts already reads the flux config). Speed & Uptime probe help now says it also sends the internet alert.
- Tests: tests/hw51-probe-alerts.test.ts (4: runs do_probe_now with stub ping/notify/DOWN_DIR: down → wan_down, up → wan_up, once each; WAN already down → none; no notify helper → log only; hint condition). tests/monitor.test.ts: asserts WAN_DOWN_DIR form. Gates: npm test 1130/1130, check 0/0, eslint + lint:changed clean, build:gz 644.6 KB / 800 KB. Mock screens Alerts ?meshrole=adopt 375/1440 light+dark.
- UNVERIFIED on hardware: HIL on R2 (probe on, pull Gateway uplink, expect ntfy/Telegram down + up). Known edge: on a Gateway where the probe alerts first (link still up) and the WAN interface then drops too, 99-flux-wan alerts that interface as well.
- Backup: AUDIT/.backup/U-HW51-probe-alerts/. Suggested commit: `fix(alerts): the connectivity probe sends the internet down/up alert, so access points alert too (HW-51)`

## U-AP-MANAGED (2026-12-23, user-approved)
- nav.ts: `GATEWAY_ONLY_PAGES` += `parental`, `vpn` (WireGuard & OpenVPN; Tailscale is its own page `tailscale` and stays), `ipv6`. New `GATEWAY_ONLY_TABS` (`lan.dns`) + `gatewayOnlyTabReason()`: LAN → DNS & Local Names shows the Managed by Gateway panel (new `head={false}` prop) on an Adopted AP. Side effect (intended): Software no longer offers WireGuard / VPN Policy Routing apps on an Adopted AP (featureAppsFor).
- meshMembership.ts: pure `isAdopted()`, `staticLeasesOnGateway()`, `staticLeasePlace()` ('pending' until the first membership read finishes, then 'gateway' on an Adopted AP, else 'here'; a failed/missing flux.mesh read counts as finished, not adopted), `gatewayFluxUrl()` (IPv4-validated, http/https only; ManagedByGateway now uses it).
- New src/components/StaticOnGateway.svelte ("Static addresses are set on the Gateway (<ip>) ›"; `short` = "On the Gateway ›" for table cells). On an Adopted AP it replaces "+ Add static device" (Devices), "Make static" (LAN → Active Leases), the per-row "Reserve <ip>" / Save / Delete static IP (DevicesTable, short) and the drawer's Static IP address controls (DrawerAddress). None of these render while membership is pending (no flash). Monitored AP / Gateway / standalone unchanged.
- mockUbus.ts: demo `?meshrole=adopt|monitor` opens the demo as an AP of the Gateway at .1 (screenshots).
- Tests: tests/u-ap-managed.test.ts (6); tests/adopted-pages.test.ts no longer lists `parental` as kept. Gates: npm test 1126/1126, check 0/0, eslint + lint:changed clean, build:gz 644.1 KB / 800 KB. Screens 320/375/1024/1440 light+dark, adopt + gateway (mock).
- Open: HIL on R2 not run in this unit.
- Backup: AUDIT/.backup/U-AP-MANAGED/. Suggested commit: `feat(mesh): Adopted AP shows Parental, VPN, IPv6 and DNS as Managed by Gateway; static addresses link to the Gateway`

## U-hook-allow (2026-12-23, user request: no PreToolUse prompts)
- .claude/hooks/safety-rules.mjs: `decideCommand` returns `allow` (was `ask`) for destructive router commands, so the Claude PreToolUse hook no longer prompts. Git/hook-installer denials and the .git write guard unchanged. The Gemini hook (.agents/scripts/agy-hook.mjs) still force_asks on any decision (unchanged).
- tests/hook-safety-rules.test.ts updated. Gates: npm test 1119/1119, check 0/0. Backup: AUDIT/.backup/hook-allow/.
- Suggested commit: `chore(hooks): allow destructive router commands without a PreToolUse prompt`

## U-HW49-reveal (2026-12-23)
- src/components/PasswordInput.svelte: Show password stays enabled on a disabled field that has a value (`disabled={disabled && !value}`); the inputs stay disabled. Fixes the Gateway's Wi-Fi key being unviewable on an Adopted AP (HW-49).
- Tests: tests/hw49-reveal-locked.test.ts. HIL W12-ADP + W-LOCK-ADP pass (spec now requires the reveal); W9 spec reads the first cell per row (mobile stacked rows).
- Backup: AUDIT/.backup/U-HW49-reveal/. Suggested commit: `fix(ui): a locked password can still be viewed (HW-49)`

## U-HW48-firmware (2026-12-23, user-approved fix + ACL change)
- src/lib/firmware.ts: `FIRMWARE_PATH = '/tmp/firmware.bin'` (where rpcd rpc-sys upgrade_test/start/clean look, as LuCI). Flux uploaded to /tmp/firmware.img, so every image was refused, Flash was impossible and the upload stayed in RAM (VERIFIED on R1: same file as .bin → code 0).
- ACL flux.json: write grant `/tmp/firmware.img` → `/tmp/firmware.bin`. Firmware.svelte: a refused image is removed at once (rpc-sys upgrade_clean).
- Tests: tests/hw48-firmware-path.test.ts. HIL: FW-UPV (official 25.12.7 image, sha256 = downloads.openwrt.org, check code 0, Flash offered never pressed, Cancel cleans), FW-UPV-BAD, FB-IMPORT, FR-GUARD (factory reset never pressed), A-SHOWPW, X-REBOOT (approved): all pass. Gateway coverage 483/0/0.
- Backup: AUDIT/.backup/U-HW48-firmware/. Suggested commit: `fix(firmware): upload to /tmp/firmware.bin where rpc-sys checks and flashes; drop refused images (HW-48)`

## U-HW46-mwan3 (2026-12-23, user decision: keep it off until set up; ACL change approved)
- software.ts: installing mwan3 with no config pre-writes an inert /etc/config/mwan3 (globals only; apk keeps it), so the stock wan/wanb balanced policy can no longer cut a one-uplink router; after install mwan3 is stopped + disabled with an honest notice. mwan3 ships an rpcd plugin, so apk add/del restart rpcd: install/remove now report "signed you out" instead of hanging.
- dualwan.ts: Off with nothing staged (uci apply status 5) still stops + disables mwan3; Off/Failover run stop+disable / enable+restart and report failures.
- ACL: exec `/etc/init.d/mwan3 stop|disable|enable`, write `/etc/config/mwan3`.
- Tests: tests/hw46-mwan3-kept-off.test.ts (7), g1-network C-20. HIL PK-MWAN3 pass (R1 online through install, off at boot, no mwan3track, world back).
- Backup: AUDIT/.backup/U-HW46-mwan3/. Suggested commit: `fix(dualwan): installing mwan3 no longer cuts the internet; kept off until set up; honest sign-out on rpcd restart (HW-46)`

## U-HW45-netperf (2026-12-23)
- flux.monitor: netperf runs with `-s` (required by speedtest-netperf), up to 20 s; a run with "Results may be inaccurate" or 0 Mbps tries the next server; a refused server reports "the server refused the test", not the usage text. monitor.ts deadline 100 s.
- Tests: tests/hw45-netperf-args.test.ts (runs the extracted shell). HIL PK-NETPERF pass (netperf-eu, 66.85/122.72 Mbps).
- Backup: AUDIT/.backup/U-HW45-netperf/. Suggested commit: `fix(speedtest): netperf engine runs and reports refused servers honestly (HW-45)`

## U-HW47-pbr (2026-12-23, user-approved: explicit "Turn on" button; no ACL change)
- vpn.ts: loadVpn reads `pbrEnabled`/`pbrUplink` (pbr main section, found by type 'pbr') and `uplinks` (up interfaces with route 0.0.0.0/0 via controlPlacement.parseAddressing). New `turnOnPbr`: re-reads pbr + live uplinks, stages `enabled=1` (+ `uplink_interface` = the single live uplink when the current one is not live; untouched with several/none, `pbrUplinkPlan`), applyWithVerifiedConfirm(['pbr']), `/etc/init.d/pbr restart`, then requires config.enabled=='1' and a pbr procd instance (`service list {name:'pbr'}`, `pbrActive`; UNVERIFIED on HIL: pbr's instance shape). Failures throw with the reason.
- vpnView.ts: `otherPbrIfaces` drops the live uplinks, not a hardcoded 'wan'; `pbrRouteChoices`/`pbrRouteDefault` (live uplink, else first choice); `pbrTurnOnMessage` confirm text.
- UI: new components/vpn/PbrOffNotice.svelte (caution + "Turn on policy routing" + confirm Modal, readOnly-aware); VpnRouting lists "Direct ISP ({uplink})"; Vpn.svelte: default Route through = live uplink, add-rule toast "Rule saved. Turn on policy routing for it to take effect." while off, "Policy routing is on" only after turnOnPbr verified. mockUbus: stock pbr config (off) + pbr service instance when enabled.
- Tests: tests/hw47-pbr-off.test.ts; vpn-view.test.ts updated (wan no longer dropped by name). Gates: npm test 1117/1117, check 0/0, eslint clean, build 641.9 KB. Screens checked 320/375/1024/1440 light+dark (mock).
- HIL follow-up (main session): pbr 1.2.4 keeps no procd instance; `pbrActive` now reads pbr's procd status data (`data.gateways`, VERIFIED on R1; empty when off). PK-PBR pass: Turn on → enabled=1, uplink wan→wwan, nft goto pbr_mark for the IP, fwmark rule, route + internet unchanged.
- Backup: AUDIT/.backup/U-HW47-pbr/. Suggested commit: `fix(vpn): honest pbr off state with verified "Turn on policy routing"; Route through defaults to the live uplink (HW-47)`

## U-PKG-PREFIX (2026-12-23, suspected bugs, HIL pending; no ACL change)
- Leftover /etc/config after `apk del` no longer reads as installed: vpn.ts `PBR_INIT` (/etc/init.d/pbr; pbr ships no binary, UNVERIFIED on HIL), dualwan.ts `MWAN3_BIN` (/usr/sbin/mwan3), usb.ts `KSMBD_BIN` (/usr/sbin/ksmbd.mountd), `MINIDLNA_BIN` (/usr/sbin/minidlnad). samba4 not gated (TECH_DEBT).
- usb.ts `runInit`: ksmbd/samba4/minidlna restart/reload/stop/enable failures (non-zero exit or ubus error) throw `usb.settingsSavedButDidNot`; UsbApps.svelte toasts the message.
- tailscale.ts: CLI exec'd by absolute path found via file.stat (`TAILSCALE_PATHS` /usr/sbin, /usr/bin), matching the ACL; no CLI → not installed, nothing exec'd.
- vpn.ts `restartPbr`: file.exec `/etc/init.d/pbr restart` (exact ACL grant) instead of `rc init`; non-zero exit is reported.
- Tests: pk-pbr-installed, pk-mwan3-installed, pk-usb-installed, pk-tailscale-path; mocks gained binary stats in devices-security, security-devices-vpn, g1-network, network-lan-wan, smb-share-ownership. OPEN: tests/system-apps-plugins.test.ts (owned by another session) needs ksmbd/minidlna stats.
- Backup: AUDIT/.backup/U-PKG-PREFIX/. Suggested commit: `fix(packages): installed needs the program for pbr/mwan3/ksmbd/minidlna; USB init failures reported; tailscale and pbr exec by ACL path`

## U-HW44-vnstat (2026-12-23)
- src/lib/history.ts: `VNSTAT_BIN`; loadVnstat returns not-installed without /usr/bin/vnstat (apk keeps a changed /etc/config/vnstat).
- tests/hw44-vnstat-leftover.test.ts; older mocks (system-apps-plugins, system-admin-tools) given the binary stat. HIL: PK-USAGE pass (evidence line fixed: `ls a b` hid the kept config).
- HIL: S3-GW + S3-GW-AP (Gateway Leave Mesh, orphaned AP leaves from banner) pass; tests/hil/s3-gw-leave.hil.ts.
- Gates: npm test 1101/1101, check 0/0, build 639 KB, deployed. Backup AUDIT/.backup/U-HW44-vnstat/.
- Suggested commit: `fix(usage): leftover vnstat config is not an installed vnstat2 (HW-44); HIL Gateway Leave Mesh`

## U-ALLBANDS-FIRST (2026-12-23, user request + decision)
- Wi-Fi & Mesh (Wireless.svelte): All Bands tab first and opened by default when there are 2+ radios.
- Beacons → Manage → Wi-Fi (ApWifiTab.svelte): All Bands first and opened by default on a Monitored AP until the user picks a band (`bandPicked`).
- Setup Wizard → Wi-Fi: All combined always preselected (`initialWifiPick`, replaces HW-15's first-band pick); new `unifyNotice` + `.caution` warning when the bands differ now ("…devices on the other names will need to reconnect"). The long All combined button wraps at 320 px.
- Tests: hil-wizard-modes (new rule + unifyNotice + source order checks). HIL: WZ1 updated (asserts the default + warning, keeps bands apart), new WL-ALLFIRST; PK-USAGE added (vnstat2 + nlbwmon).
- Visual: Wi-Fi & Mesh, wizard step 3, Beacons Manage (mock Monitored AP) at 320/375/1024/1440, light + dark.
- Gates: npm test 1091/1091, check 0/0, build 639.2 KB, deployed.
- Backup: AUDIT/.backup/U-ALLBANDS-FIRST/. Suggested commit: `feat(wifi): All Bands / All combined first and selected; wizard warns before unifying different bands`

## U-HW40..43-protection (2026-12-23, ACL change approved for HW-43)
- HW-40: protection.ts `Feature.bin`; installed needs the package's program (adblock.sh, banip-service.sh, AdGuardHome). capabilities `statExists(paths, client)`.
- HW-41: software.ts FEATURE_APPS gains adguardhome (aiprotect, Gateway only).
- HW-42: AdGuard Home link is always http://<router>:3000/.
- HW-43: banIP restart/reload via file.exec (`runInit`): exit 1 → busy error and uci put back; other failures → "did not <action>". adblock unchanged (rc init): its init exits 1 after success. NetworkProtection.svelte toasts show the error message. ACL: `/etc/init.d/banip restart` exec grant (reload already granted).
- Tests: hw40-protection-installed, hw41-software-agh (2), hw43-protection-busy; older protection mocks gained program stats; g5 test covers both reload paths. HIL PK-ADBLOCK, PK-BANIP, PK-AGH pass.
- Gates: npm test 1090/1090, check 0/0, build 638.8 KB, deployed (ACL updated on both routers).
- Backups: AUDIT/.backup/U-HW40-protection/, U-HW41-agh/, U-HW43-banip/. Suggested commit: `fix(protection): installed checks, AdGuard Home install + http link, banIP busy is reported (HW-40..43)`

## U-HW38-39-ddns (2026-12-23, ACL change approved)
- HW-38: ddns.ts lists providers from /usr/share/ddns/{default,custom}/*.json (`providersFromFiles`, new `FileList` schema); Add refuses a provider with no file; fallback = 5 base providers. `parseDdnsServiceList` and the /usr/share/ddns/list read removed.
- ACL (flux.json read): ubus file `list`; file list grants /usr/share/ddns/{default,custom} and their `/*`; dead `/usr/share/ddns/list` grant removed.
- HW-39: installed requires /usr/lib/ddns/dynamic_dns_updater.sh.
- Mocks: mockRouter `file.list` (from stats/files keys), mockUbus `file.list` for the ddns dir. Tests: tests/hw38-39-ddns.test.ts (2); ubus-contract + network-lan-wan moved to providersFromFiles.
- HIL PK-DDNS pass. Gates: npm test 1086/1086, check 0/0, build 638.5 KB, deployed (ACL updated on both routers).
- Backup: AUDIT/.backup/U-HW38-39-ddns/. Suggested commit: `fix(ddns): providers from the router, refuse missing ones; leftover config is not installed (HW-38, HW-39)`

## U-HW37-upnp (2026-12-23, ACL change approved)
- HW-37: flux.json read grant `/tmp/run/miniupnpd.leases`; upnp.ts `canonicalLeasePath()` reads /var/... paths via /tmp/... (rpcd checks the resolved path).
- HW-37b: upnp.ts installed requires /usr/sbin/miniupnpd. `capabilities.statExists` exported; qos.ts uses it (its private stat helper removed).
- Tests: tests/hw37-upnp-leases.test.ts (2); network-lan-wan mock lease moved to /tmp/run and daemon stat added. HIL PK-UPNP pass (real NAT-PMP mapping listed in Flux).
- Gates: npm test 1084/1084, check 0/0, build 638.3 KB, deployed (ACL updated on both routers).
- Backup: AUDIT/.backup/U-HW37-upnp/. Suggested commit: `fix(upnp): read leases via the path rpcd checks; leftover config is not installed (HW-37)`

## U-HW35-36-sqm (2026-12-23, read-only detection fixes)
- HW-35: qos.ts running = rc running OR (queue enabled AND /var/run/sqm/<iface>.state exists).
- HW-36: qos.ts installed requires /usr/lib/sqm/run.sh (a leftover /etc/config/sqm after apk del is "not installed").
- Tests: tests/hw35-sqm-running.test.ts (2); runner stat added to 2 older QoS mocks. HIL PK-SQM pass (real shaping: 106 → 26 Mbps at a 30 Mbps limit).
- Gates: npm test 1082/1082, check 0/0, build 638.3 KB, deployed.
- Backup: AUDIT/.backup/U-HW35-sqm/. Suggested commit: `fix(sqm): real running state and installed check (HW-35, HW-36)`

## U-HW33-34-wg (approved 2026-12-23: all three; restart as proposed)
- HW-33: vpn.ts `wgSupport()` (netifd handler /lib/netifd/proto/wireguard.sh, VERIFIED from `apk info -L wireguard-tools`), create server / add client refuse without it; live netifd state per WG interface (`up`, `errorCode`) and `wgIfaceState()` chip; `deleteWgServer()` + "Remove server" (confirm, carriesManagementPath guard, firewallApply = verified confirm with rollback). VpnServerWg shows NotInstalled; VpnClients blocks WireGuard Add.
- HW-34: `WgSupport` 'missing' | 'needs-restart' | 'ready' via `network get_proto_handlers`; `restartNetworkService()` (network restart, waits ≤ 90 s for the handler); WgRestartNotice.svelte (amber, confirm); ACL read `network: get_proto_handlers`; mock + mockRouter parity.
- Tests: tests/hw33-wireguard.test.ts (5); WireGuard support stat added to 3 older VPN tests' mocks. HIL: s0-vpn-wireguard VPN0–VPN3 pass, PK-CURL pass. Shots: 320/375/1024/1440 light + dark (tests/hil/.results/shots-vpn).
- Gates: npm test 1080/1080, check 0/0, build 638.0 KB, deployed to both.
- Backup: AUDIT/.backup/U-HW33-wg/. Suggested commit: `fix(vpn): WireGuard needs its package and a loaded netifd handler; live tunnel state; remove server (HW-33, HW-34)`

## U-HW31-32 (approved 2026-12-23)
- HW-31: Software fleet table "Sign in" on an up-to-date router did nothing (empty target list). `signInIpsFor()` (softwareView.ts) adds the clicked router; Software.svelte keeps it apart from update targets and toasts the sign-in.
- HW-32: apk add/del retry while another apk run holds the database lock (`execApkChange`, TIMEOUT_MS.apkLockWait 30 s, plain message after).
- Tests: tests/hw31-32-software.test.ts (3). HIL: s0-software.hil.ts SW1–SW5 pass. Also new HIL rows this push: AM2, A4-PRESET, PR-LINK, WZ5, PC2, PC3.
- Gates: npm test 1075/1075, check 0/0, build 635.7 KB gzip, deployed to both.
- Backup: AUDIT/.backup/U-HW31-32/. Suggested commit: `fix(software): fleet Sign in signs the router in; apk add/del wait for the apk lock (HW-31, HW-32)`

## U-HW30-ap-revive (approved 2026-12-23: auto-recover)
- Problem (VERIFIED on 25.12.7 without Flux): a radio running a Wi-Fi uplink (STA) next to an AP; an SSID-level change → hostapd in-place BSS reload → AP NO-CARRIER for good, hostapd still ENABLED. Recovery VERIFIED: `network.wireless down` + `up` (up alone does nothing). Over /ubus every network.wireless method answers INVALID_ARGUMENT (VERIFIED), so the browser cannot do it.
- New `openwrt/files/usr/libexec/flux/ap-revive.uc` (check | revive | watch; dark = IFF_UP without carrier on a radio with a STA, so schedule-downed APs are never touched; no ucode-mod-ubus). Packaged in `openwrt/Makefile`, `scripts/hil/deploy.sh`.
- `flux.monitor revive_ap` (no arguments; re-checks on the router) + write ACL.
- `src/lib/apRevive.ts` (8 s stuck, 40 s watch, 60 s quiet per router; toast `apRevive.restarted`), hooked in `confirm.ts` (kept dialog, kept verified, both rollbacks) and `wireless.ts waitForRadiosHealthy` (extends its wait after a restart). Timings in `defaults.ts`.
- `flux.mesh`: every Wi-Fi reload goes through `_wifi_reload`, which runs `ap-revive.uc watch` detached.
- Tests: tests/ap-revive.test.ts (5); tests/hil-monitor-country.test.ts stubs `_wifi_reload`. HIL: W14-AIR pass (on the air: carrier + laptop scan + uplink). Helper also run by hand on R1: check / revive over HTTP / watch.
- Packaging: one new file in the existing flux package (covered by the HW-30 approval).
- Backup: AUDIT/.backup/U-HW30-ap-revive/. Suggested commit: `fix(wifi): bring back an AP OpenWrt leaves off the air next to a Wi-Fi uplink (HW-30)`

## U-CI-25127 (user request 2026-12-23)
- `.github/workflows/release.yml`: build matrix release/arch 25.12.6 → 25.12.7 (`ghcr.io/openwrt/sdk:x86_64-25.12.7` VERIFIED to exist via the registry API). Mentions of 25.12.6 elsewhere are records of where something was verified and stay as they are.
- Backup: AUDIT/.backup/U-CI-25127/. Suggested commit: `ci(release): build with the OpenWrt 25.12.7 SDK`

## U-HW27-28-29 (approved 2026-12-23)
- HW-27 (WMM always on): `src/components/wireless/WifiSsidAccess.svelte` shows "WMM / Wi-Fi QoS" as a read-only `statechip st-ok` "On" with the reason in Help (new key `wifiSsidAccess.wmmAlwaysOn`, old `requiredFor80211nAc` removed). `src/lib/wireless.ts`, `guest.ts`, `iot.ts` no longer write `wmm` (25.12 wifi/ap.uc hardcodes wmm_enabled=1 and does not read the option, VERIFIED). An existing `wmm` is left alone.
- HW-28: `saveWireless` radio on deletes `disabled` (only when set) instead of writing '0'; off still writes '1'.
- HW-29: Config Health "Re-enable <stock rule>" deletes `enabled` instead of writing '1' (`src/lib/audit.ts`).
- Tests: tests/hw27-28-29-defaults.test.ts (4). HIL W13, W13a, A9 pass on R1 (wireless and firewall byte-exact). Visual: WMM row at 320/375/1024/1440, light + dark, no overflow.
- Backup: AUDIT/.backup/U-HW27-28-29/. Suggested commit: `fix(wifi,health): WMM shown always on; radio on and stock-rule re-enable remove the default option`

## U-HW24b-empty-pass + U-HIL-health-reason (HW-24 approval, HIL A9)
- Empty passwords accepted in the other sign-in-all paths: `src/screens/ConfigHealth.svelte` submitSignInAll, `src/components/health/HealthSignInModal.svelte` button, `src/screens/Software.svelte` (message via i18n `software.enterUsernameToUnlock`). The router refuses an empty password when it has one.
- `src/components/health/HealthRouterCard.svelte`: shows the real sign-in reason (`authFailMsg`) instead of always "password differs from Gateway" (wrong when the router is only not yet confirmed). New key `healthRouterCard.clickSignInToUnlock`.
- Tests: tests/hil-a11y-names.test.ts (+2). HIL A9 (Sign In All with empty password, Sign in › in a fresh tab).
- Backups: AUDIT/.backup/U-HW24b-empty-pass/, AUDIT/.backup/U-HIL-health-reason/. Suggested commit: `fix(auth,health): accept empty passwords in every sign-in-all form; show the real sign-in reason`

## U-HW25-HW26: IPv6 settings return to exactly what they were (approved 2026-12-23)
- `src/lib/ipv6.ts` saveIpv6: IPv6 on the internet connection on deletes `network.<wan6>.disabled` instead of writing '0' (HW-25). Leaving Relay deletes the relay master dhcp section when only `interface` and `ignore '1'` remain, else only the relay options (HW-26).
- Also (U-HIL-a11y-toggles): explicit aria-labels on the IPv6 switch, mode select and DNS field (already named at runtime by a11y.ts; static now).
- Tests: tests/g1-network.test.ts (+2), tests/network-lan-wan.test.ts (updated). HIL N2.
- Backup: AUDIT/.backup/U-HW25-HW26/. Suggested commit: `fix(ipv6): remove disabled and the relay section instead of leaving defaults behind`

## U-HIL-w7iso (test harness only): client isolation checked from a real Wi-Fi client
- tests/hil/lib/wifiClient.ts probeWifi: optional `reach` pings from the leased address (lease on the probe vif + `from <lease>` rule in table 177, removed afterwards; no netns on the lab routers). W7-ISO (guest) and W8 (IoT Local-only) pass on R1. Backup: AUDIT/.backup/U-HIL-w7iso/.

## U-HIL-sched-clock: Wi-Fi Schedule "Off now" uses the router's clock and zone (HIL W6)
- `src/lib/wifiSchedule.ts`: new `routerWallClock()`; `isInQuietWindow()` reads the router wall clock through UTC fields. `WifiSchedulePanel.svelte` reads `readRouterClock(client)` (people.ts) on load. Before, a browser in IST showed the wrong state for a router in UTC; the router's runner was always right.
- Tests: tests/wifi-schedule.test.ts (dates now explicit UTC, +1 zone test). HIL W6 passes.
- Backup: AUDIT/.backup/U-HIL-sched-clock/. Suggested commit: `fix(wifi-schedule): judge "Off now" on the router clock`

## U-HW24-empty-pass: Sign in to all beacons accepts an empty password (approved 2026-12-23)
- `src/components/devices/DevicesUnlockModal.svelte` doUnlockAll no longer returns silently on an empty password; rpcd refuses it on a router that has one (failed toast).
- Test: tests/hil-a11y-names.test.ts (+1). HIL DV4: no password → signed in; temporary password on R2 → refused; password removed, blank login verified.
- Backup: AUDIT/.backup/U-HW24-empty-pass/. Suggested commit: `fix(devices): allow signing in to beacons that have no password`

## U-HW20-HW23: Delete static IP keeps the name; NAT off removes masq (user decisions 2026-12-23)
- HW-20 `src/lib/devices.ts` removeReservation: removes only `ip` and `dns`; deletes the host only when nothing but its MAC is left. renameDevice with an empty name: drops `name`, and the host once only the MAC is left.
- HW-23 `src/lib/firewall.ts` saveZone: NAT on writes masq '1'; off deletes the option if present (fw4 default 0), as LuCI does.
- HW-17: decided, no change (Monitored AP keeps the Gateway's country).
- Tests: tests/devices-security.test.ts (HW-20 cases), new tests/firewall-zone-masq.test.ts. HIL DV2, DV3, FZ1 pass byte-exact on R1.
- Backup: AUDIT/.backup/U-HW20-HW23/. Suggested commit: `fix(dhcp,firewall): keep device names when a static IP is deleted; drop masq instead of writing 0`

## U-HIL-a11y-toggles: 12 toggles get a real accessible name
- The aria-label sat on the wrapping `<label class="toggle">`, which Chrome does not use for the checkbox (HIL crawl: "?unnamed"). Moved onto the input in ApRadioPanel, ApWifiGuest, ApIotNets, WifiBandPanel, DrawerBandwidth, DrawerParental, MonitorSettings (2), ParentalSchedule, ParentalBandwidth, IotMasterCard, GuestMasterCard. Attribute-only, no visual change.
- Also explicit aria-labels on the IoT policy switches (IotPolicyPanel). Note: these and the IPv6 ones below are `.form-row` controls that `src/lib/a11y.ts` already names at runtime, so they were not broken; the static labels only make the name independent of that script.
- Test: tests/hil-a11y-names.test.ts scans every component for the pattern. Backup: AUDIT/.backup/U-HIL-a11y-toggles/. Suggested commit: `fix(a11y): name radio, guest, IoT, parental and monitor toggles`

## U-HIL-peer-signin: Snapshot Exchange counts an AP signed in on the same page (HIL FB2c)
- `src/components/firmware/SnapshotPeers.svelte` exchange(): re-reads `meshTargets()` (with each AP's live sign-in state) before `exchangeWithAdoptedAps`; it used the list read at mount, so after signing in to R2 via Show copies the Exchange still said "Sign in to this access point on the Beacons page first."
- Test: tests/snapshot-copies.test.ts (+1). HIL FB2c passes on R1+R2.
- Backup: AUDIT/.backup/U-HIL-peer-signin/. Suggested commit: `fix(snapshots): exchange with APs uses the current sign-in state`

## U-HW22-uplink: bring a stuck Wi-Fi uplink back after an apply or a rollback (HIL HW-22, approved)
- New `src/lib/uplinkRevive.ts`: detects an interface attached to a running STA SSID that netifd reports `autostart:true, up:false, available:false` (NO_DEVICE), and after 6 s calls `network.interface.<iface>` `down` + `up` once (VERIFIED on 25.12.7; `up` alone does nothing). ACL already grants it.
- `healthProbes.ts` waitForHealth: runs it for the interfaces the network probe reports missing. `confirm.ts`: both rollback paths (Revert/timeout, verified-confirm undo) watch the uplink for 30 s in the background. `schemas.ts`: InterfaceStatus types `available`/`autostart`; `defaults.ts`: `uplinkStuck`, `uplinkWatch`.
- Tests: `tests/uplink-revive.test.ts` (6); mock timing in tests/helpers/mockRouter.ts. HIL: N1 and N3-MTU un-fixme'd, new N3-RB (Revert now); all pass on R1.
- Backup: AUDIT/.backup/U-HW22-uplink/. Suggested commit: `fix(network): bring a Wi-Fi uplink back when netifd leaves it without its device after apply or rollback (HW-22)`

## U-HIL-a11y-names: real accessible names for placeholder-only fields (Phase 7 crawl + browser names)
- 2026-12-23 (later): Firewall: the zone-forwarding remove button (`✕`) gets `aria-label` "Remove forwarding {src} → {dest}" (new key `fwForwarding.removeForwarding` in en.json); the mobile zone card's NAT toggle carries its `aria-label` on the input instead of the wrapping label (it had no accessible name). Attribute-only, no visual change. +1 test.
- 2026-12-23 (later): `src/components/devices/DevicesTable.svelte` rename box: the Device name field gets `aria-label` (was placeholder-only; found by the DV3 row). +1 test in tests/hil-a11y-names.test.ts.
- `LanPortsRoutesTab.svelte` (Target network / Subnet mask / Gateway), `VpnClients.svelte` (Config), `Diagnostics.svelte` (target = tool label), `Dmz.svelte` (Exposed device / Exposed IP). Markup only, no visual change.
- Crawler (`tests/hil/tools/inventory.hil.ts`) re-checks each flagged control with Playwright ariaSnapshot (real accessible name); coverage lists placeholder-only names separately. Toggles with label-level aria-label were false positives.
- Also: Parental schedule day buttons expose `aria-pressed` (state was colour-only) and `type="button"`; Snapshots repeat-passphrase field gets an `.sr-only` label.
- Tests: `tests/hil-a11y-names.test.ts` (5). Backup: AUDIT/.backup/U-HIL-a11y-names/.
- Suggested commit: `fix(a11y): name placeholder-only fields (routes, VPN config, diagnostics, DMZ)`

## U-HIL-3: more Phase 7 rows + test hygiene
- New specs: s0-writes-wifi-ssid (W4, W4-DEL, W5, W9), s0-diag (A8), s0-backup (A6), s0-history (A5), s0-writes-devices (D1), s0-devices-list (DV2), s0-parental (P1), s0-software (A7), s0-admin-access (A13), s0-wan-conn (N3; N1 + N3-MTU fixme for HW-22), s0-speed (SU1, SU2), s0-snapshots (FB1), s0-services (A4, A4-CRON), s0-writes-fwrules (F2, F4).
- Hygiene: L1/L2/L3 (s0-writes-lan) and A10 (alerts) now put the lab back; `uciChanges()` reads live rpcd session deltas too.
- Suggested commit: `test(hil): Phase 7 rows for SSIDs, services, devices, firewall rules, DMZ, diagnostics, backup, history`

## U-HIL-wizard-modes: Setup Wizard respects each band and each router mode (HW-15, HW-16, HW-19)
- `src/lib/setupWizardView.ts`: `wizardWifiRadios` (only networks that are on), `initialWifiPick` (All combined only when every band matches), `wizardScope` (internet: WAN on?; wifi: own / gateway (Adopted AP) / off).
- `src/lib/setupWizardRun.ts`: stages WAN only when `scope.internet`; Wi-Fi only when `scope.wifi === 'own'`; country skipped on an Adopted AP; after Keep uses the shared `autoSyncGatewayMesh` so an unsynced Adopted AP is reported (HW-19).
- `src/screens/SetupWizard.svelte` + `WizStepRouter/Internet/Wifi`, `WizSummary`: LAN note instead of WAN choices on an AP; Wi-Fi "Managed by Gateway" (read-only) or "Wi-Fi is off" note; country locked on an Adopted AP; hint when bands have their own names; switching band refills an untouched form. Strings via i18n (en.json regenerated).
- Tests: `tests/hil-wizard-modes.test.ts` (5); HIL `tests/hil/w-wizard.hil.ts` (WZ1-WZ4, WZ-ADOPTED, WZ-MON, WZ-PW, Sync now flow), `tests/hil/tools/wizard-shots.hil.ts` (read-only 4 widths x 2 themes).
- Backup: AUDIT/.backup/U-HIL-wizard-modes/. Verified on R1/R2 in Gateway, Adopted, Monitored and standalone wired-AP modes.
- Suggested commit: `fix(wizard): keep per-band Wi-Fi, respect AP modes, report Adopted-AP sync (HW-15, HW-16, HW-19)`

## 2026-12-22 (Phase 7 HIL)

## U-site-winbar-light: screenshot window bar matches light mode
- **Files:** site/index.html (`.win`, `.win-bar`, `.win-url`, `.win-tag`, lock use new `--win-*` tokens; light = neutral grey bar #e4e4e7, url #f7f7f8, ink #52525b, grey tag, dark values unchanged). Backup: AUDIT/.backup/U-site-winbar-light/.
- **Verified:** light 375/1024/1440 and dark 1440 frames checked visually; text contrast >= 4.5:1.
- **Suggested commit:** `style(site): light-mode window bar for screenshots`

## U-site-screenshots-themed: landing page and README screenshots in light and dark, from the current mock UI
- **Files:** site/screenshots/{light,dark}/*.png (27 each, 1232x726 @1.5x, NEW: wifi-schedule, access-map, change-history); site/index.html (each screenshot is a `<picture>` with a dark `<source>`; manual theme toggle forces it; lightbox uses `data-lb-shot` + current theme; gallery 24 -> 27; screenshot backgrounds use `--paper-2`); README.md (all images from site/screenshots/dark/, 3 new cells); .github/workflows/pages.yml + release.yml (no longer copy docs/screenshots over site/screenshots); NEW scripts/capture-screenshots.mjs (regenerates both themes from a mock dev server). Removed: docs/screenshots/, flat site/screenshots/*.png. Backup: AUDIT/.backup/U-site-screenshots-themed/.
- **Verified:** site served locally: system light and dark load only that theme's 32 images, toggle swaps them, lightbox follows the theme, no 404s/errors, no sideways scroll at 320/375/1024/1440.
- **Gates:** npm test 1038/1038, check 0/0, eslint (new script) 0.
- **Suggested commit:** `docs(site): light and dark screenshots from the current UI, plus Wi-Fi Schedule, Access Map and Change History`

## U-HIL-dns-preset-suffix (HW-13, HW-14, HW-12): DNS presets and suffix do what they say; Automatically text
- **Files:** src/lib/lan.ts (NEW `noresolvFor`, `localFollowingDomain`; `saveDnsCfg` moves `local` with the suffix), src/screens/Lan.svelte (passes `noresolvFor`), src/components/beacons/BeaconsAddRouter.svelte + en.json (Automatically text); NEW tests/hil-dns-preset-suffix.test.ts; tests/hil/s0-writes-dns.hil.ts (D2 no ISP query, D3 local, restore noresolv). Backup: AUDIT/.backup/U-HIL-dns-preset-suffix/.
- **Verified:** HIL D2-D5 + D-RESTORE pass on R1 (22/22 queries to Cloudflare; `local=/hil/`; back to baseline). Approved by the user 2026-12-22.
- **Gates:** npm test 1038/1038, check 0/0, eslint 0, i18n current, build:gz 632.7 KB.
- **Suggested commit:** `fix(dns): provider presets skip the ISP resolvers and local follows the domain suffix`

## U-hook-reboot-precision: the router-safety hook asks only for commands that actually run
- **Files:** .claude/hooks/safety-rules.mjs (quote-aware split into the commands a line runs; ssh remote commands and `sh -c` scripts unpacked; destructive = reboot/poweroff/halt/firstboot/sysupgrade/jffs2reset, `uci revert`, `ubus call system reboot|sysupgrade`, `rm …/etc/config`); NEW tests/hook-safety-rules.test.ts. Backup: AUDIT/.backup/U-hook-reboot-precision/.
- **Why:** `grep -c reboot`, `echo '/sbin/reboot'`, test strings asked for confirmation every time. Real destructive commands still ask (CLAUDE.md rule 9); the git deny rule is unchanged.
- **Suggested commit:** `chore(hooks): ask only for router commands that actually run`

## U-HIL-live-width (HW-10): Main Wi-Fi says when the radio runs narrower than set
- **Files:** src/lib/schemas.ts (`IwinfoInfo.htmode`), src/lib/wireless.ts (`activeHtmode`/`savedHtmode`, `liveWidthNote`), src/components/wireless/WifiFrequency.svelte (status hint under Width), src/lib/mockUbus.ts (iwinfo info htmode), en.json (+2); NEW tests/hil-live-width.test.ts; HIL W10. Backup: AUDIT/.backup/U-HIL-live-width/.
- **Verified:** HIL W10 on R1 (HE40 saved, hostapd 20/40 fallback, note shown; 320/375/1024/1440 light + dark on hardware).
- **Suggested commit:** `fix(wifi): show the running channel width when the radio falls back`

## U-HIL-ntp-leave (HW-11): leaving a mesh gives the router its own NTP back
- **Files:** openwrt/files-mesh/usr/libexec/rpcd/flux.mesh (`_sync_ntp_and_tz` records once; NEW `_restore_ntp`; `leave` calls it); NEW tests/hil-ntp-leave.test.ts; tests/hil/{m-monitored,j-joincode}.hil.ts + lib/router.ts (NTP before/after). Backup: AUDIT/.backup/U-HIL-ntp-leave/.
- **Verified:** shell-behaviour tests; HIL J2 + M3 (NTP exactly as before), S3-AP byte-exact incl. system.
- **Suggested commit:** `fix(mesh): restore the router's own NTP servers when it leaves the mesh`

## U-HIL-2: coverage crawler, join-code rows, Main Wi-Fi advanced rows
- **Files:** NEW tests/hil/tools/inventory.hil.ts (read-only crawler, asserts nothing written), scripts/hil/{coverage.py,inventory-report.py}, tests/hil/coverage-map.json; NEW tests/hil/{j-joincode,s0-writes-wifi-adv}.hil.ts, tests/hil/lib/leave.ts; tests/hil/lib/{ui (pickTab, signIn password),router (lab SSH key),wifiClient (fixed client MAC)}.ts; scripts/hil/deploy.sh (lab key); tests/hil/tools/explore.hil.ts (role clicks).
- **Verified:** J0-J3, W10-W12, W3b, S3-AP, M3 pass on hardware. Lab: SSH key `~/.ssh/flux_hil_ed25519` in both routers' /etc/dropbear/authorized_keys; temporary root password (J3) removed on both (empty shadow field, blank login works).
- **Also:** NEW tests/hil/{s0-writes-dns,s0-writes-admin,s0-writes-alerts,s0-writes-fwdefaults}.hil.ts (D2-D5, A1/A1b/A2/A10-A12, F5; each restores what it changed, DNS + SSH with an ssh fallback); coverage-map entries for them.
- **Suggested commit:** `test(hil): coverage crawler, join-code and Wi-Fi advanced, DNS, admin, alerts and firewall-defaults hardware rows`

Gates: npm test 1032/1032, check 0/0, eslint 0, i18n current, build:gz 632.4 KB / 800 KB.

## U-HIL-steering-sync (HW-5): Gateway roaming & steering reach the Adopted APs
- **Files:** openwrt/files-mesh/usr/libexec/rpcd/flux.mesh (`_main_wifi_json` adds normalised `steering` + includes it in `profile_rev` only when usteer exists; join code v3 carries it; NEW `_apply_payload_steering`, called by `_match_wifi_profile`), src/lib/meshCrypto.ts (`MeshSteering`, `steeringFromUsteer`, `computeProfileRev(…, steering?)`), src/lib/meshSync.ts (profile reads usteer, sync payload carries it), src/lib/pluginApi.ts (`mesh.syncAdopted`, feature-detected), public/plugins/mesh/mesh.js (Gateway save -> sync; Adopted AP read-only + "Set on the Gateway"); NEW tests/hil-steering-sync.test.ts; tests/hil/s2-adopted.hil.ts (S2-R hard assertions). Backup: AUDIT/.backup/U-HIL-steering-sync/.
- **Verified:** unit tests (rev parity, AP shell apply with invalid-level refusal); HIL S1d + S2-R pass on R1/R2 (uci, usteer runtime, profile_rev, Out of sync for an untrusted AP).
- **Suggested commit:** `feat(mesh): sync roaming assistant and band steering from the Gateway to Adopted APs`

## U-HIL-a11y-tabs (HW-1, HW-2, HW-7, HW-9): names and tab semantics
- **Files:** NEW src/lib/tabStrip.ts (action + pure `syncTabs`/`nextTabIndex`); `use:tabStrip` on 14 view-switching strips (ApBandSsids, ApWifiTab x2, ApDetailPage, ParentalControls, SetupWizard, Vpn x2, Lan, Devices, TrafficMonitor, Wireless, ChannelScanner, AccessMap, SystemLog, Services); src/lib/a11y.ts (`ROW_LABEL_EXTRAS` skips strength meter/chips); ApBandSsids/IotSetup/SwNetworkSettings labels no longer wrap Help; GuestWifiCard switch name; LanDnsTab input names; en.json (+3 keys). NEW tests/hil-a11y-names.test.ts. Backup: AUDIT/.backup/U-HIL-tab-semantics/.
- **Verified:** tests fail on the old code; 320/375/1024/1440 light + dark on the demo build (one selected tab per tablist, no sideways scroll).
- **Suggested commit:** `fix(a11y): tab roles on view strips, names for guest switches, hostname inputs and Manage fields`

## U-HIL-country-all-radios (HW-3)
- **Files:** src/lib/wireless.ts (`saveWireless`: country change written to every radio; clear deletes only where set, no swallowed error); NEW tests/hil-country-all-radios.test.ts. Backup: AUDIT/.backup/U-HIL-country-all-radios/.
- **Suggested commit:** `fix(wifi): keep the Wi-Fi country the same on every radio`

## U-HIL-radio-carrier (HW-I2 follow-up)
- **Files:** src/lib/wireless.ts (`checkWirelessRadioHealth` also needs netifd up+carrier per AP vif; unreadable = no extra warning), src/lib/meshSync.ts (`checkLocalRadios`), src/components/beacons/BeaconsStandalone.svelte (check after "Make this the Gateway"), en.json (+1). NEW tests/hil-radio-carrier.test.ts. Backup: AUDIT/.backup/U-HIL-radio-carrier/.
- **Suggested commit:** `fix(wifi): flag AP interfaces that netifd reports link-down after a reload`

Gates after these units: npm test 1025/1025, check 0/0, eslint 0, build:gz 631.9 KB / 800 KB.

## U-HIL-monitor-country (HW-8): a Monitored AP keeps its own Wi-Fi country
- **Files:** openwrt/files-mesh/usr/libexec/rpcd/flux.mesh (new `_fill_missing_country`; the monitor join branch uses it), NEW tests/hil-monitor-country.test.ts (runs the real shell functions on a stub uci); tests/hil/m-monitored.hil.ts (M1-M3). Backup: AUDIT/.backup/U-HIL-monitor-country/.
- **Why:** on hardware, joining as Monitored overwrote/cleared the router's own country (full sync).
- **Verified:** `sh -n` OK; unit tests; HIL M1 (owner country US kept, empty radio filled IN), M2, M2-GW, M2-W, M3 pass.
- **Suggested commit:** `fix(mesh): Monitored join only fills a missing Wi-Fi country, never overwrites it`

## U-HIL-remove-unsigned (HW-6): Remove no longer orphans an Adopted AP that is not signed in
- **Files:** src/lib/meshSync.ts (`removeBeaconFromNetwork`: `online`/`dropOnly` options, `needsSignIn` result; honest drop message), src/components/beacons/BeaconsRemoveModal.svelte (not-signed-in note, explicit "Only drop it from this list", needs-sign-in opens Manage), src/locales/en.json (3 keys); tests/audit-sync-beacons.test.ts, tests/g4-fleet-health.test.ts (C-59 input `online: false`). Backups: AUDIT/.backup/U-HIL-remove-unsigned/.
- **Why:** on hardware, Remove (reset ticked) from a fresh tab dropped only the Gateway entry; R2 stayed an Adopted AP, invisible to the Gateway.
- **Verified:** new test fails on the old code; npm test 1004/1004, check 0/0, eslint 0, build:gz 631.8 KB; HIL S3 + S3-AP pass (byte-exact restore); modal at 320/375/1024/1440 light + dark.
- **Suggested commit:** `fix(beacons): never drop an online, unsigned Adopted AP from the Gateway; ask for sign-in first`

## U-HIL-health-wifi-uplink (HW-4): Wired AP mode is kept after Keep on a router with a Wi-Fi uplink
- **Files:** src/lib/healthProbes.ts (`intentFrom`: interface left without any link counts as switched off), tests/health-probes.test.ts. Backup: AUDIT/.backup/U-HIL-health-wifi-uplink/.
- **Why:** the post-Keep health check waited for `wwan`, whose SSID the change deletes on purpose, then rolled the change back.
- **Verified:** test fails on the old code; HIL S1c pass (Keep sticks, R2 routes via R1).
- **Suggested commit:** `fix(confirm): health probe skips interfaces the change left without a link`

## U-HIL-1: S1 adopt, S2 sync/pages/roaming, S3 leave, O1 outside edits on hardware
- **Files:** NEW tests/hil/{s1-adopt,s2-adopted,s3-leave,o1-outside-edits}.hil.ts, tests/hil/lib/{diff,sweep}.ts; tests/hil/lib/{ui,router,wifiClient}.ts (Keep by name, openBand/runningAps shared, BSSID-pinned probe); tests/hil/tools/*; matrix + HARDWARE_TEST_REPORT.
- **Verified:** 28 rows pass, S2-R fails (HW-5, open, needs plan).
- **Suggested commit:** `test(hil): adopt / sync / leave / outside-edit hardware rows`

## U-HIL-0: lab, deploy script, HIL harness, first rows
- **Files:** NEW scripts/hil/deploy.sh (pushes the working tree per openwrt/Makefile install map; whole-dir UI swap; refuses to drop unknown /www/flux files; builds as the installed package version), NEW playwright.hil.config.ts, NEW tests/hil/{matrix.yaml, lib/router.ts, lib/ui.ts, lib/wifiClient.ts, lib/routes.ts, s0-standalone.hil.ts, s0-writes-wifi.hil.ts, s0-writes-guest.hil.ts, tools/*.hil.ts}, NEW AUDIT/HARDWARE_TEST_REPORT.md, package.json (`hil` script), .gitignore (tests/hil/.results/).
- **Why:** Phase 7: every Flux action verified on real OpenWrt (UCI, daemons, nft, a real Wi-Fi client), not only in the UI.
- **Verified:** S0 reads 8/8 (every route, both routers, 1440 + 375: no page/console/http/ubus error, no sideways scroll, browsing writes nothing); W1, W2, W3, W7-RB, W7, W7-DEL pass on hardware. Findings HW-1..HW-3 (open), HW-I1 (upstream).
- **Suggested commit:** `test(hil): Phase 7 lab harness, deploy script and first hardware rows`

## 2026-12-22 (release CI fix)

## U-BUILD-apmode-import: three lazy imports that split nothing; the build now fails on that warning
- **Files:** src/components/Shell.svelte (`finalizeApServices` static), src/lib/audit.ts (`autoAuthenticateBeacons` static), src/lib/meshSync.ts (`radioIdsOf`/`waitForRadiosHealthy` static), vite.config.ts (`build.rolldownOptions.onwarn`), NEW scripts/build-warnings.mjs (INEFFECTIVE_DYNAMIC_IMPORT is fatal), NEW tests/build-warnings.test.ts.
- **Why:** `vite build` warned INEFFECTIVE_DYNAMIC_IMPORT for apMode.ts (and, hidden lower in the log, beaconSession.ts and wireless.ts): each was also imported statically, so import() only produced a ~100-byte re-export stub. No behaviour change; same error handling (`void` / `.catch(() => {})`). The lazy imports in ubus.ts (confirm, exec) break import cycles and do not warn; left as they are.
- **Verified:** build with the old Shell fails on the warning (hook works); `npm test` 1002/1002, check 0/0, eslint 0 warnings, build:gz has no warnings (104 -> 101 files, 631.7 -> 631.1 KB; Shell 128.5 -> 128.2 KB, entry unchanged), build:demo OK, `npm run e2e` 32/32.
- **Suggested commit:** `build: drop three ineffective dynamic imports and fail the build on INEFFECTIVE_DYNAMIC_IMPORT`

## U-CI-budget-guard: release job failed in `npm test` (bundle-budget test read dist/index.html)
- **Files:** scripts/check-budget.mjs (`isDirectRun`: CLI runs only when argv[1] is check-budget.mjs itself), tests/bundle-budget.test.ts (regression test).
- **Why:** run-tests.mjs bundles the script into `.tmp-test/bundle-budget.test.mjs`, so `import.meta.url` equalled argv[1] and the CLI `main()` ran inside the test. Locally dist/ existed, so it passed; release.yml runs `npm test` before `npm run build`.
- **Verified:** `npm test` 999/999 with dist/ moved away (CI condition), check 0/0, eslint 0 warnings, build:gz still runs the budget check (631.7 KB / 800 KB).
- **Suggested commit:** `fix(ci): budget CLI no longer runs when bundled into the test (release job failed without dist/)`

## 2026-12-22 (Phase 6 known issues, before Phase 7)

## U-KI-fixes: favicon + logo, redundant hash-echo check
- **Files:** NEW public/favicon.svg (byte copy of site/logo-mark.svg), index.html (`<link rel="icon">`), src/components/IconSprite.svelte (`i-flux` = the new glyph from site/flux-glyph.svg), src/app.css (`--brand-dot` token; `.logo` tile uses the mark's gradient + glow), src/lib/stores.ts (removed `expectedReboundHash`), e2e/helpers.ts (no favicon exemption), NEW tests/favicon.test.ts, scripts/coverage-gate.mjs (branches gated), .github/workflows/ci.yml (`eslint . --max-warnings 0`).
- **Why:** browsers asked for /favicon.ico (404); the app still showed the old logo after the site's logo update (user request); the echo guard duplicated the `nextHash === curHash` check.
- **Verified:** screenshots 375/1024/1440 light + dark (sidebar, sign-in, overview; phones hide the sidebar), favicon at 16/32 px on light and dark tab bars; E2E fails on any favicon 404 now; stores-nav 8/8; the upgrade cleanup prunes only /www/flux/assets/ (test pins it).
- **Suggested commit:** `feat(ui): new logo in the app and as favicon; drop redundant hash-echo guard`

## U-KI-lint: 266 lint warnings to 0
- **Files:** src/lib/screenCache.ts (`ScreenComponent` = svelte `Component`), src/App.svelte, src/components/LazyScreen.svelte, src/components/Shell.svelte, src/screens/Hub.svelte, src/lib/system.ts (LED device builder narrows unvalidated luci-rpc JSON), src/lib/segments.ts (typed reads of 10 router replies), src/lib/mockUbus.ts (`MockSection`), tests/helpers/mockRouter.ts (`MockUciSection`, `apCallBody`, RpcReq), 30 test files.
- **Bugs found:** (Low) `buildLedNetDevices` threw on a malformed luci-rpc wireless tree (e.g. `interfaces` not a list); now skipped, regression test added. (Test) `system-admin-tools` passed `{ allowLookup }` (no such option, hidden by `as any`); now `allowPublicIpLookup`.
- **Method:** no behaviour change; partial fakes are `as unknown as <real parameter type>`. Guard: a strict tsc over tests (not in `npm run check`) must gain no new non-index errors: 155 → 138. Index-access errors rose 411 → 683 because `any` no longer hides them (TECH_DEBT tsconfig line).
- **Suggested commit:** `refactor: remove all explicit any and unused imports; lint is warning-free`

## U-KI-coverage: branch coverage to 95% and gated
- **Files:** NEW tests/validate-branches, stores-init-saved, stores-init-tab, uci-tx-summary, mgmt-guard-edges, beacon-session-storage, exec-schemas-edges, ubus-branches, ubus-remote-branches, ubus-load, confirm-branches (.test.ts).
- **Result:** branches API 84.6 → 95.2%, Validators 90.2 → 97.6%, Stores 87.5 → 95.9%; lines/functions unchanged or higher. Gate exits 1 below 95% on any of the three (checked at 96%).
- **Notes:** remaining API misses are demo-build (`MOCK_ENABLED`) branches, timer races in confirm.ts and two unreachable `/0` ternaries (TECH_DEBT). The API margin is small: new API code needs branch tests.
- **Suggested commit:** `test: raise branch coverage to 95% in API, validators and stores; gate branches`

## 2026-12-22 (later) · User follow-ups: site copy, budget, DST, Wi-Fi schedules on APs
Plans and decisions: bottom of `AUDIT/PLAN_TODO.md`.

## U-SITE-copy: landing page copy
- **Files:** site/index.html (beacons list), scripts/check-budget.mjs (comment only: 800 KB confirmed by the user).
- **What/why:** fixed the truncated "report health in" sentence; Adopted/Monitored wording now matches the app. Resolves the long-standing `ui-keyboard.test.ts` failure.
- **Verified:** `tests/ui-keyboard.test.ts` 3/3. **Suggested commit:** `docs(site): fix Adopted/Monitored AP copy; record 800 KB budget`

## U-DST: bedtime stays right after a daylight-saving or time-zone change
- **Files:** openwrt/files/usr/libexec/flux/fw-rules.uc, NEW openwrt/files/usr/libexec/flux/tz-watch, openwrt/Makefile, src/lib/people.ts, src/lib/services.ts (`editCrontab(edit, client)`), src/lib/fluxState.ts, tests/people.test.ts, tests/fw-include.test.ts, tests/security-hardening.test.ts.
- **What/why:** nft converts `meta hour` to UTC when the rules load, so a DST change shifted bedtimes by an hour. fw-rules.uc records the UTC offset it compiled with (`/var/run/flux-fw-rules.tz`); `tz-watch` (cron `# flux-tzwatch`, every 5 min, only while an enabled bedtime exists) re-syncs the kernel time zone and rebuilds only Flux's table when the offset changed. `editCrontab` now edits the crontab of the router it is given.
- **Verified:** 25.12.6 container (`--network none`): no state → no rebuild; same offset → no rebuild; changed offset → exactly 1 rebuild; state 3600 written for CET in December, removed with no bedtime. nft hour conversion checked with `--debug=netlink` under two TZs. Tests pass. **Suggested commit:** `fix(parental): rebuild bedtime rules after a DST or time-zone change`

## U-P6-tooling: Phase 6 test tooling (user approved: "Keep Node runner + add")
- **Files:** package.json/package-lock.json (dev-only: c8 12, fast-check 5, @playwright/test 1.66; scripts `coverage`, `e2e`), NEW scripts/ts-resolve.mjs (esbuild compile-on-load hook so tests run from source for coverage), NEW scripts/coverage-gate.mjs, NEW playwright.config.ts, NEW .github/workflows/ci.yml (typecheck, `eslint --quiet`, tests, coverage gate, budget, demo build, i18n extracted, `npm audit --omit=dev`; E2E job), eslint.config.js (.cjs may use require(); ignore coverage/test-results/playwright-report), .gitignore (Playwright output), tests/flux-ap-client|monitor|update.test.ts (4x prefer-const).
- **Why:** coverage from the bundled runner was wrong (comments counted, then 100% with 0 functions); running each file from source gives exact numbers with no new runtime dependency. Repo-wide lint had 14 errors (all config/const), so a blocking CI lint step could not exist.
- **Verified:** `npm audit --omit=dev` 0 vulnerabilities; `eslint . --quiet` 0 errors. **Suggested commit:** `build(test): add coverage gate, property tests, Playwright E2E and CI workflow`

## U-P6-tests: coverage to target + property tests
- **Files:** NEW tests/stores-nav.test.ts (back/forward with unsaved edits, theme), tests/toast.test.ts, tests/ubus-remote-client.test.ts (AP client: expiry mid-flow, batch, stage revert, lost apply reply, HTTPS refusal, external changes), tests/validate-properties.test.ts (fast-check, 13 properties), tests/csrf-session-transport.test.ts; src/lib/validate.ts + tests/validate.test.ts.
- **Bug found + fixed (Low):** `isIfname` accepted names starting with "-" (e.g. "-x"), which daemons' scripts could read as an option. Now must start with a letter or digit; regression cases added.
- **Coverage (c8, exact):** API layer 94.5% -> 96.6% lines, 91.4% -> 97.8% functions; Validators 98.6% / 100%; Stores 82.7% -> 100% / 62.5% -> 100%. Branches 84.6 / 90.2 / 87.5 (reported, not gated). Mutation-checked: AP session expiry, stage revert, lost-reply rule, external-change filter, unsaved-changes guard, isIfname.
- **Suggested commit:** `test: raise API/validator/store coverage to 95%+ and add property tests`

## U-P6-e2e: Playwright E2E on the demo build
- **Files:** NEW e2e/helpers.ts, e2e/pages.spec.ts (all 28 pages, no errors, no sideways scroll), e2e/xss.spec.ts (hostile hostnames, SSIDs, log lines never run, shown as text), e2e/unsaved.spec.ts (browser Back with unsaved edits: Cancel stays, Discard leaves); src/lib/mockUbus.ts (demo-only `flux-mock-hostile` switch), src/lib/fluxState.ts (key registered).
- **Verified:** 32/32 at 320/375/1024/1440 (local Chrome). Mutation: rendering the device name with `{@html}` fails 2 XSS tests. **Suggested commit:** `test(e2e): page tour, XSS payloads and unsaved-changes navigation at four widths`

## U-UI-ready-add: "Ready to add" on the Beacons page
- **Files:** src/components/beacons/ReadyToAdoptCard.svelte (title "Ready to add", buttons "Add…" / "Add" / "Adding…", error "Could not add this router.", lead text names both choices; new i18n keys so no stale translation keeps "adopt"), NEW tests/ready-add-naming.test.ts.
- **Why (user):** the card lets the user pick Adopted or Monitored AP, so "adopt" prejudged the choice. Success toasts still say "adopted" / "added as a Monitored AP" (they describe the chosen result).
- **Verified:** screenshots 320/375/1024/1440 light+dark incl. the open form; ready-adopt tests pass. **Suggested commit:** `fix(ui): say "Ready to add" / "Add" on the Beacons card`

## U-PKG-UPDATES: package updates for every managed router (approved 2026-12-22)
- **Files:** NEW src/lib/pkgUpdates.ts, src/lib/meshTargets.ts (AP list moved out of wifiScheduleMesh.ts, re-exported there), src/components/software/PkgUpdates.svelte + PkgUpdateList.svelte, tests/pkg-updates.test.ts (21). Changed: src/screens/Software.svelte (panel), Hub.svelte + Sidebar.svelte (badge also counts add-on updates), Shell.svelte (12 h background check, this router, not read-only), fluxState.ts (cache key), mockUbus.ts (apk parity: Gateway + demo APs), SnapshotPeers.svelte + snapshotCopies.ts (import path), tests/ui-keyboard.test.ts (badge pin), ACL flux.json.
- **ACL (write role only):** `/usr/bin/apk add --upgrade [!-]*`, `/usr/bin/apk add --simulate --upgrade [!-]*`. Same class as the existing `apk add [!-]*`; the read-only role gets nothing.
- **Behaviour:** `apk update` + `apk list --upgradable` per router (Gateway, Adopted, Monitored; AP sign-in inline). Add-ons (`feeds/packages`, `feeds/luci`, not kmod/core) update one at a time after a dry run. Refused if the dry run removes anything or upgrades a firmware part or a package not in the checked list. Success only when the installed version read back equals the offered one. Firmware parts (kmods, core, `feeds/base`, unknown origin) are listed only. The "latest OpenWrt release" check runs only when the button is pressed.
- **Verified:** real apk output from 25.12.6 (rootfs container, isolated network); Flux ACL in that container: dry run + update of pbr and ddns-scripts OK, option injection refused (6), session survives an add-on update. Mutation-checked (blocker, version check, origin rule, unknown-upgrade rule). Screenshots 320/375/1024/1440 light+dark (list, firmware details, confirm, success, blocked). `npm test` 905/905, check 0/0, lint:changed clean, build:gz 631.5 KB / 800 KB.
- **Note:** on 25.12.6, pbr 1.2.4 also pulls zlib + jshn (feeds/base), so Flux blocks it there ("update the firmware"); on 25.12.7 those are already current.
- **Decision (user, 2026-12-22):** keep the strict rule: an add-on update that also pulls firmware-feed parts (even plain libraries such as zlib/jshn) is refused; the firmware update brings them. Reason: no reliable way to tell a harmless library from a core part by name, and OpenWrt's supported path for base packages is the firmware image.
- **Suggested commit:** `feat(software): list and apply add-on package updates on every managed router`

## U-UI-sqm-name: SQM is called SQM
- **Files:** src/lib/nav.ts (sidebar "Traffic & SQM", tab "SQM", page "SQM (Smart Queue)"), src/screens/Qos.svelte, src/lib/software.ts, src/lib/services.ts, src/lib/qos.ts (comment), src/components/Login.svelte, src/components/firewall/FwHardening.svelte, src/lib/audit.ts, src/components/WanSpeedGraph.svelte (comment), NEW tests/sqm-naming.test.ts.
- **What/why:** the user could not find SQM because it was labelled "Smart Queue (QoS)" under "Traffic & QoS". Raw toast strings on the touched line moved to i18n.
- **Verified:** screenshots 375/1440 light+dark; test asserts the old labels are gone. **Suggested commit:** `fix(ui): name the SQM feature SQM in navigation and headings`

## U-OWRT-25127: OpenWrt 25.12.7 review
- **Files:** scripts/test/*.sh, scripts/test/README.md, scripts/acl-probe.sh (default image 25.12.7), AUDIT/OPENWRT_NOTES.md.
- **What/why:** every 25.12.7 change checked against Flux; no code change needed (details in OPENWRT_NOTES). Router suite verified on the 25.12.7 image.
- **Verified:** plugin-checks PASSED on 25.12.7 (50 checks); `/ubus` not throttled by `max_requests_per_source`. Full `npm test` 886/886, check 0/0, build:gz 626.6 KB. **Suggested commit:** `test: run router checks on OpenWrt 25.12.7`

## U-SNAP-MORE: snapshot import, USB copies, mesh-peer copies (approved 2026-12-22)
- **Files:** openwrt/files/usr/libexec/rpcd/flux.snapshot (usb_targets, copy_usb, get_usb, put_peer, list_peer, get_peer, delete_peer; opt-in auto USB copy in create), openwrt/files/usr/share/rpcd/acl.d/flux.json (admin role only), src/lib/snapshots.ts (`planFilesRestore`/`stagePlans` shared; PBKDF2 rounds bounded), NEW src/lib/snapshotCopies.ts, NEW src/components/firmware/SnapshotCopies.svelte, SnapshotImport.svelte, SnapshotFileImport.svelte, SnapshotUsb.svelte, SnapshotPeers.svelte, SnapshotsPanel.svelte (hook), src/lib/mockUbus.ts, src/lib/fluxState.ts, NEW tests/snapshot-copies.test.ts, tests/snapshots.test.ts (ACL list).
- **What/why:** "Restore from file…" checks and decrypts in the browser, previews against live configs, device warning and explicit OK, stages into the Changes Bar (nothing written before Apply). USB: writable /dev mounts one level under /mnt with a drive filesystem only; keeps last 5; refuses symlinks planted on the drive; "Copy every new snapshot to USB" (`flux.snapshot_cfg`). Mesh: Gateway and Adopted APs swap latest snapshots ("Exchange with access points now"); a reset router restores by signing in to any peer by address and picking its copy. Monitored APs are left out (independent configs).
- **Verified:** 25.12.6 container: every USB/peer method incl. ro/tmpfs/escape/bad-id refusal, prune to 5, symlink dir + symlink file refused, auto copy / fallback / no drive, peer path escapes, untracked/non-string files refused, 8-router cap, replace/delete. 11 new tests. Full `npm test` 885/885, check 0/0, build:gz 626.5 KB / 800 KB, build:demo OK; screenshots 320/375/1024/1440 light+dark. **Not done:** cron snapshots are not pushed to peers (needs the browser session; exchange happens on demand); Monitored-AP opt-in for peer copies. **Suggested commit:** `feat(firmware): restore snapshots from file, USB drive or another mesh router`

## U-SCHED-AP: Wi-Fi schedules on Adopted and Monitored APs (approved 2026-12-22)
- **Files:** src/lib/wifiSchedule.ts (`mirror`, `origin`, read-only copies), NEW src/lib/wifiScheduleMesh.ts, src/lib/meshSync.ts (copy on Wi-Fi sync, remove on un-adopt), openwrt/files-mesh/usr/libexec/rpcd/flux.mesh (`_drop_gateway_schedules` on leave and on switch to Monitored), src/screens/WifiSchedule.svelte (router picker, clock warning), src/components/wireless/WifiSchedulePanel.svelte, WifiScheduleEditor.svelte, NEW WifiScheduleRow.svelte, WifiSsidPicker.svelte, WifiScheduleApStatus.svelte, src/lib/mockUbus.ts (demo schedule), NEW tests/wifi-schedule-mesh.test.ts.
- **What/why:** Gateway schedules are copied to every signed-in Adopted AP with that SSID (per-schedule "Also on adopted access points", default on) as read-only `origin 'gateway'` sections, run by the AP's own helper and clock; status per AP (Up to date / Not up to date / Sign-in needed / Not updated + reason) with "Update now". Monitored APs are picked in a Router selector and edited through their own session; a different time zone or a clock off by >2 min is warned. Copies go when the AP leaves or turns Monitored (Gateway side and AP side).
- **Verified:** 13 new tests (mutation-checked); real wifi-sched.uc on 25.12.6 turns off only the copied SSID; `_drop_gateway_schedules` on 25.12.6 deletes only copies; screenshots 320/375/1024/1440 light+dark incl. editor. **Suggested commit:** `feat(wireless): Wi-Fi schedules on Adopted and Monitored access points`
## 2026-12-22 · Audit of the Phase T (Gemini) work: verification + fixes
Every unit below has a backup in `AUDIT/.backup/<unit>/`. Gemini's original `openwrt/files/usr/libexec/flux/notify` was untracked and was overwritten **without a backup** (U-FIX-TD6a). Full suite at the end: `npm test` **857/858** (only the pre-existing `tests/ui-keyboard.test.ts:303` site check), `check` 0/0, `build:gz` 617.2 KB / 800 KB, `build:demo` OK, `lint:changed` clean for every unit.

## U-FIX-TD13: Ready to adopt redone
- **What/why:** adoption path reworked and re-verified end to end in throw-away containers (fx-gw / fx-ap).
- **Verified:** `scripts/test/adopt-checks.sh` ALL PASSED. **Suggested commit:** `fix(mesh): harden Ready-to-adopt discovery and adoption`

## U-FIX-TD5B + user request: Wi-Fi schedule multi-SSID picker
- **Files:** src/components/wireless/WifiSchedulePanel.svelte, WifiScheduleEditor.svelte, src/screens/WifiSchedule.svelte, src/lib/wifiSchedule.ts, openwrt/Makefile (postrm restores interfaces), tests/wifi-schedule.test.ts.
- **What/why:** pick any set of SSIDs; selecting all turns "Schedule all SSIDs" on and vice versa; strict crontab/flux reads; section-id collisions; management-path risk modal; centred 900 px column.
- **Verified:** `scripts/test/wifisched-checks.sh` ALL PASSED; screenshots 375/1440. **Suggested commit:** `fix(wireless): multi-SSID schedule picker, strict reads and safe removal`

## U-FIX-TD12: WireGuard kill switch rewritten
- **Files:** src/lib/wgKillSwitch.ts, src/lib/vpn.ts, src/lib/ubus.ts (firewallApply extraConfigs), src/components/vpn/WgKillSwitchCard.svelte, VpnClients.svelte, src/lib/mockUbus.ts (demo WG client), tests/wg-killswitch.test.ts.
- **What/why:** own `fluxvpn` zone while on, IPv4+IPv6 REJECT, MAC scope, pbr bypass (UNVERIFIED on hardware), every bad input reported, strict reads, removed with its tunnel, verified-confirm apply.
- **Suggested commit:** `fix(vpn): rebuild WireGuard kill switch with its own zone and strict validation`

## U-FIX-TD6a + U-UI-alerts-tab: Alerts rewritten, own tab
- **Files:** openwrt/files/usr/libexec/flux/notify (ucode/uclient, no secrets on argv), rpcd/flux.alerts, hotplug 99-flux-newdev, uci-defaults/90-flux, openwrt/Makefile (DEPENDS +ucode-mod-uci/uclient/uloop, +ca-bundle), src/lib/alerts.ts (new), alertsCron.ts, services.ts (readCrontab), src/screens/Alerts.svelte + src/components/alerts/* (new), nav.ts, Shell.svelte, Administration.svelte, AdminAlertsCard deleted, app.css (`.panel.narrow`), tests/alerts.test.ts, tests/ui-loading.test.ts.
- **Verified:** `scripts/test/alerts-checks.sh` ALL PASSED (24); screenshots 320/375/1024/1440 light+dark. **Suggested commit:** `fix(alerts): rewrite notifier in ucode with TLS and move Alerts to its own tab`

## U-FIX-TD7: Heal after upgrade + snapshot backend
- **Files:** openwrt/files/lib/upgrade/flux.sh, usr/libexec/flux/heal, usr/share/flux/heal-trigger (new; replaces uci-defaults/95-flux-heal), hotplug iface/99-flux-wan, rpcd/flux.snapshot, openwrt/Makefile, src/lib/snapshots.ts, src/lib/fluxState.ts (heal-stash registered), tests/flux-heal.test.ts.
- **Verified:** `scripts/test/heal-checks.sh` ALL PASSED (13); snapshot dirs 0700 / files 0600, concurrent creates dedupe. **Suggested commit:** `fix(upgrade): stash-based heal trigger, locking and pinned Flux packages`

## U-FIX-TD7b: Snapshot restore safety + Firmware snapshot UI
- **Files:** src/lib/snapshots.ts, src/components/firmware/{SnapshotsPanel,SnapshotRestore,SnapshotPackages}.svelte (new), src/screens/Firmware.svelte, src/lib/mockUbus.ts (flux.snapshot), tests/snapshots.test.ts.
- **What/why:** strict replies (a refusal is an error), id checked before the call, restore plans every config before staging any, other-model restore needs explicit OK, restore refused while the Changes Bar has edits, passphrase confirm, warning before an unencrypted download, load/error states. Firmware.svelte 472 → 296 lines.
- **Verified:** tests + screenshots 375/1024 light+dark. **Suggested commit:** `fix(snapshots): plan-first restore with device check and safer downloads`

## U-FIX-TD2: Change History
- **Files:** src/lib/changeHistory.ts, src/components/history/HistoryDiff.svelte, HistoryItem.svelte (new), src/screens/ChangeHistory.svelte, tests/change-history.test.ts.
- **What/why:** secret masking fixed (old regex never matched multi-line files, so "Reveal" never showed; key1-4, sae_password, *_secret/_token/password now masked); undo modal states consequences (later changes undone too, lockout-capable configs); undo refused while staged edits wait; page names shown translated; real design tokens; no inline styles.
- **Suggested commit:** `fix(history): mask all secrets, explain undo consequences, guard staged edits`

## U-FIX-TD4a: Login back-off + form fields
- **Files:** src/lib/loginBackoff.ts, src/components/Login.svelte, wan/WanForm.svelte, setupWizard/WizStepInternet.svelte, apDetail/ApOverviewTab.svelte, tests/login-backoff.test.ts, tests/td4a-fields.test.ts (new).
- **What/why:** blocked sessionStorage falls back to memory; wait capped at 30 s; countdown no longer re-announced every second; PPPoE fields labelled with `new-password`; AP port poll never overlaps.
- **Suggested commit:** `fix(login): robust back-off storage and accessible countdown`

## U-FIX-TD9c: Access Map fixes
- **Files:** src/lib/accessMapFix.ts, src/screens/AccessMap.svelte, tests/access-map-fix.test.ts.
- **What/why:** "Allow only DHCP & DNS" now keeps IPv6 working (DHCPv6 + ICMPv6) and refuses the zone the browser is connected through (any zone); re-applying adds nothing (content match, disabled copy re-enabled); every change listed before confirm; strict reads; browser purposes no longer re-imported.
- **Verified:** fw4 renders all four rule shapes in fx-gw (`fw4 print`). **Suggested commit:** `fix(accessmap): IPv6-safe router restriction, management guard and idempotent fixes`

## U-FIX-TD10: Parental (People, bedtime, bandwidth)
- **Files:** openwrt/files/usr/libexec/flux/fw-rules.uc, rpcd ACL flux.json (`/tmp/flux-fw-rules.err` read), src/lib/people.ts, src/lib/bandwidth.ts, src/lib/fluxState.ts, src/components/parental/ParentalPeople.svelte, ParentalBandwidth.svelte, tests/{people,bandwidth,fw-include}.test.ts.
- **What/why:** bedtime hours are nft ranges (single bounds were wrong east/west of UTC: in IST "21:30" blocked until 05:29); table replaced atomically with `destroy table` in one batch; nft failures reach the UI; pauses end at 07:00 in the router's zone from the router clock; expired pauses pruned and not rendered; strict reads; duplicate names refused; software flow offloading warned; false "connections stop immediately" claim removed; dead renderBandwidthNft removed; IPv6 download gap stated in the UI.
- **Verified:** nft 1.1.6 `--debug=netlink` under TZ IST/EST in an unprivileged namespace; fw-rules.uc `--print`/`--apply` in fx-gw. **Suggested commit:** `fix(parental): timezone-correct bedtimes, atomic rules, router-clock pauses`

## U-FIX-drawer-unsaved + U-UI-leds-width
- **Files:** src/components/DeviceDrawer.svelte; src/screens/Leds.svelte; tests/td4a-fields.test.ts.
- **What/why:** drawer drafts (name, static IP, bandwidth, parental) guarded on close/Escape/navigation; LED Config uses the 820 px centred column like its add form and LuCI map (user report: "unnecessarily full width").
- **Suggested commit:** `fix(ui): guard device drawer drafts; centre LED Config column`

## U-TD-polish: Raise bundle budget to 800 KB + complete remaining UI sub-items
- **Files:** scripts/check-budget.mjs, tests/bundle-budget.test.ts, openwrt/files/usr/share/rpcd/acl.d/flux.json, src/lib/snapshots.ts, src/lib/alertsCron.ts, src/screens/Firmware.svelte, src/components/admin/AlertsCard.svelte, src/components/beacons/ReadyToAdoptCard.svelte, src/screens/Beacons.svelte, tests/{snapshots,alerts,ready-adopt}.test.ts.
- **What/why:** Raised total gzip budget 600 → 800 KB (per-chunk caps unchanged); added Firmware post-upgrade heal-report banner, snapshot schedule (`# flux-snapshot`: off/daily/weekly/monthly) + restore-preview modal staging UCI diffs via `changeHistory` into the Changes Bar, `# flux-alerts-mesh` cron toggle in `AlertsCard`, and `ReadyToAdoptCard` in Beacons (Gateway-only).
- **Verified:** `i18n` 2961 keys / 0 raw strings, `check 0/0`, `build:gz` 596.9 KB / 800 KB, `build:demo` OK, `acl-probe.sh flux-plugins` ALL PASSED, `npm test` 805/806 (only pre-existing `ui-keyboard.test.ts:303`). **Suggested commit:** `feat(ui): add Ready to adopt, heal report banner, snapshot schedule/restore, and mesh alert cron`

## U-TD5B: Per-SSID Wi-Fi schedules + ucode wday/ERE fixes
- **Files:** openwrt/files/usr/libexec/flux/wifi-sched.uc, openwrt/files/usr/libexec/flux/fw-rules.uc, src/lib/wifiSchedule.ts, src/components/wireless/WifiSchedulePanel.svelte, src/screens/Wireless.svelte, openwrt/Makefile, src/lib/fluxState.ts, tests/wifi-schedule.test.ts.
- **What/why:** Fixed live OpenWrt 25.12.6 `ucode` bugs (`localtime().wday` is `1..7` Mon=1..Sun=7, and POSIX ERE treats `\s` inside `[...]` as literal `'s'`, also fixed in `fw-rules.uc` `parseDays`).
- **Verified:** Live `--dry-run` on `flux-plugins` (25.12.6) and `nft -c -f` (`FW NFT CHECK OK`). **Suggested commit:** `feat(wireless): add per-SSID Wi-Fi schedules with ucode wday and ERE fixes`

## U-TD7c2: Heal after firmware upgrade
- **Files:** openwrt/files/lib/upgrade/flux.sh, openwrt/files/usr/libexec/flux/heal, openwrt/files/etc/uci-defaults/95-flux-heal, openwrt/files/etc/uci-defaults/90-flux, openwrt/Makefile, src/lib/fluxState.ts, tests/flux-heal.test.ts.
- **What/why:** Keeps program files across real `sysupgrade` only (never backups/`-l`), writes `/etc/flux/heal-manifest.json` via `apk query`, reinstalls exact versions from the signed feed without `--allow-untrusted` (backgrounded with back-off), and prunes stale `/www/flux/assets/*` safely checking html/js/css references.
- **Verified:** `sh -n`, `flux-plugins` backup/list/upgrade & `--dry-run` & manifest JSON check. **Suggested commit:** `feat(upgrade): keep Flux files and heal missing packages after sysupgrade`

## U-TD7b: Configuration snapshots + WebCrypto encryption
- **Files:** openwrt/files/usr/libexec/rpcd/flux.snapshot, src/lib/snapshots.ts, openwrt/files/usr/share/rpcd/acl.d/flux.json, openwrt/Makefile, openwrt/files/lib/upgrade/flux.sh, src/lib/fluxState.ts, tests/snapshots.test.ts.
- **What/why:** 5-snapshot / 1 MB hash-dedup store under `/etc/flux/snapshots/` (0700/0600, atomic rename; fixed `ucode writefile()` 3rd-arg byte-limit bug caught in container), read-only ACL denies `get`/`preview`/write, browser PBKDF2+AES-GCM download encryption.
- **Verified:** `flux-plugins` full CRUD + dedup + invalid-ID refusal + 0600 perms. **Suggested commit:** `feat(snapshots): add deduplicated router snapshots with WebCrypto export`

## U-TD7d: Firmware screen snapshot & owut/ASU panel
- **Files:** src/screens/Firmware.svelte.
- **What/why:** Added Snapshots panel (list, take, optional encrypted download, delete confirm modal, "Take snapshot + download") and lazy tracked-package list with `owut`/Firmware Selector guidance.
- **Suggested commit:** `feat(firmware): add snapshots, encrypted download, and owut package list`

## U-TD12: WireGuard client kill switch (OpenVPN skipped)
- **Files:** src/lib/wgKillSwitch.ts, src/components/vpn/WgKillSwitchCard.svelte, src/components/vpn/VpnClients.svelte, tests/wg-killswitch.test.ts.
- **What/why:** All/selected-device fw4 `REJECT` rules with validated bypass `ACCEPT` before `REJECT`, automatic IPv6 leak block when tunnel lacks IPv6, admin-device warning modal, rollback-protected apply (`applyWithVerifiedConfirm`).
- **Suggested commit:** `feat(vpn): add WireGuard kill switch with bypass list and IPv6 leak blocking`

## U-TD6a: Alerts core + ntfy + Telegram (email/MQTT skipped)
- **Files:** openwrt/files/usr/libexec/flux/notify, openwrt/files/usr/libexec/rpcd/flux.alerts, openwrt/files/etc/hotplug.d/dhcp/99-flux-newdev, openwrt/files/etc/hotplug.d/iface/99-flux-wan, src/components/admin/AlertsCard.svelte, src/screens/Administration.svelte, openwrt/files/usr/share/rpcd/acl.d/flux.json, openwrt/Makefile, openwrt/files/lib/upgrade/flux.sh, src/lib/fluxState.ts, tests/alerts.test.ts.
- **What/why:** Write-only 0600 `/etc/flux/alerts.secret`, TLS-verified `uclient-fetch`, `jshn` JSON encoding, 600s rate limit + quiet hours, WAN/new-device/mesh-offline events, admin-only ACL.
- **Verified:** `flux-plugins` `set_secret` + redacted `get` + 0600 + invalid URL refusal. **Suggested commit:** `feat(alerts): add ntfy and Telegram alerts with write-only secret storage`

## U-TD13: Ready to adopt without join codes
- **Files:** openwrt/files-mesh/usr/share/rpcd/acl.d/flux-mesh-public.json, openwrt/files-mesh/usr/libexec/rpcd/flux.mesh, openwrt/files/usr/share/rpcd/acl.d/flux.json, src/lib/fluxState.ts, tests/ready-adopt.test.ts, tests/mesh-membership.test.ts.
- **What/why:** Added `ready_nodes` (LAN-only, max 16 probes), public `prove` (HMAC-SHA256 via BusyBox `sha256sum` after catching missing `ucode-mod-digest` on 25.12.6), public `cert` (SHA-256 fingerprint), and router-side `adopt` (RFC1918 only, password unset immediately, pins cert in `/etc/flux/mesh-certs.json`).
- **Verified:** `flux-plugins` HMAC-SHA256 matches Node `crypto.createHmac` byte-for-byte; external IP rejected; `acl-probe.sh flux-plugins` ALL PASSED. **Suggested commit:** `feat(mesh): add Ready-to-adopt discovery, HMAC proof, and cert pinning`

## U-SA1: Align agent instructions with Engineering Baseline v1
- **Files:** CLAUDE.md, AGENTS.md, GEMINI.md, .claude/commands/checkpoint.md; new .claude/skills/{openwrt-ui-quality(+references/*),openwrt-release-check,flux-testing,flux-add-feature}, .claude/agents/flux-auditor.md, .claude/skills/flux-frontend-standards/references/design-language.md; updated .claude/skills/{openwrt-ubus-safety,openwrt-device-agnostic,flux-frontend-standards}; .agents/skills/* → pointers; retired (moved to AUDIT/.backup/skills-retired/) openwrt-task-bootstrap, openwrt-verification-dod, flux-code-quality, .claude/rules/*, .agents/skills/{openwrt-task-bootstrap,openwrt-verification-dod}.
- **What/why:** one source of truth for the baseline; CLAUDE.md ≤15 lines without @AGENTS.md import; removed opkg/swconfig/24.10; added no-git, forward-not-backward, units/backups, DoD.
- **Verified:** stale-reference scan (rg) clean outside hooks; proposed pre-tool hook 16/16 decision cases; trigger review (SKILLS_REPORT §6). No app code touched; npm checks not needed.
- **Suggested commit:** `chore(agents): align skills and agent instructions with engineering baseline v1`

## U-SA2: Auto-approve Bash in this project (user request)
- **Files:** .claude/settings.json (`permissions.allow: ["Bash"]`; deny `Bash(git *)` and the PreToolUse safety hook unchanged)
- **Why:** user asked to stop approving Bash commands one by one.
- **Verified:** `jq -e` parses the settings; the existing hook still returns `ask` for `ssh root@r reboot`.
- **Suggested commit:** `chore(claude): auto-approve Bash commands in project settings`

## U-SITE1: Redesign marketing landing page
- **Files:** site/index.html (backup: AUDIT/.backup/U-SITE1/site/index.html)
- **What/why:** replaced the generic icon-card layout with an editorial design: big headline + framed product shot, "speaks native OpenWrt" band, a rollback timeline explaining the 90 s safety net, 4 alternating tour chapters, a spec sheet, a Flux-vs-LuCI table, a 3-step install with collapsible manual/upgrade/uninstall, and a 24-screen gallery. Copy rewritten in plain language. Light and dark themes, skip link, focus rings, 44px targets, reduced motion, width/height on all images.
- **Verified:** rendered with headless Chrome at 1440px (light and dark) and 375px; no external resources; 90 s default from src/lib/confirm.ts:176; static WAN, port forwards and the HTTP warning exist in src.
- **Suggested commit:** `feat(site): redesign landing page with editorial layout and rollback explainer`

## U-BUG1: IPv6-only Wi-Fi clients missing from Devices (user report)
- **Files:** src/lib/clients.ts, src/lib/mockUbus.ts, src/components/DeviceDrawer.svelte, tests/clients.test.ts
- **Root cause:** every address source in `resolveClients` was IPv4-only (kernel neighbors AF_INET, /proc/net/arp, `dhcp_leases`, hint `ipv4`/`ipaddrs`), and clients with an empty `ip` were dropped, even when associated on Wi-Fi. LuCI's station list keys on association, so it showed all of them.
- **Fix:** new pure helper `pickIpv6` (routable before link-local, strips `/prefix`). `resolveClients` now reads `dhcp6_leases` (when `macaddr` is present) and hint `ip6addrs` as a **fallback** address. IPv4 stays the displayed address for dual-stack devices. The router's own IPv6 addresses stay excluded. The drawer no longer pre-fills an IPv6 address into the IPv4-only static-IP field.
- **API shapes verified:** openwrt-25.12 `libs/rpcd-mod-luci/src/luci.c` (getHostHints → `ipaddrs[]`/`ip6addrs[]`/`name`; getDHCPLeases → `dhcp6_leases[]` with `ip6addr`, `ip6addrs[]` + `/prefix`, optional `macaddr`).
- **Verified:** regression test failed first ("expected 5 Wi-Fi clients, got dual-tablet, v4-laptop, v4-phone"), now passes; `npm test` 272/272; `npm run check` 0/0; `build:gz` and `build:demo` OK; mock not in prod bundle; real `getClients()` against the mock lists the IPv6-only station. **UNVERIFIED on hardware** (no router/HIL harness in this session).
- **Suggested commit:** `fix(devices): list Wi-Fi clients that only have an IPv6 address`

## U-SITE1 follow-up: landing-page test pinned old markup
- **Files:** tests/ui-keyboard.test.ts (backup: AUDIT/.backup/U-SITE1/tests/)
- **What/why:** U-SITE1 was marked DONE without running `npm test`. `ui-keyboard.test.ts` asserted old class names (`tone-cyan`, `pkg-grid`, `table-wrap`, the 600px breakpoint). Rewrote them as behaviour checks against the new page (scrolling comparison table, phone breakpoint, shrinkable grid tracks, Beacons modes, Config Health, no personal name).
- **Suggested commit:** fold into U-SITE1's commit: `feat(site): redesign landing page with editorial layout and rollback explainer`

## U-P0: Phase 0 baseline & inventory (no code changes)
- **Files (new):** AUDIT/INVENTORY.md, AUDIT/OPENWRT_NOTES.md, AUDIT/tools/inventory.mjs, AUDIT/tools/README.md; AUDIT/STATE.md rewritten.
- **What:** build/type/test/audit/bundle baseline; routes→LuCI map; 81 ubus methods, 21 UCI configs, 37 file ops with file:line; ACL, auth flow, state and packaging summary; critical-path test mapping; 10 red flags (R1–R10).
- **Verified:** commands listed in INVENTORY §1 run this session; release state from downloads.openwrt.org. **UNVERIFIED:** 25.12.6 release notes (openwrt.org blocks automated fetch).
- **Suggested commit:** `docs(audit): phase 0 baseline, inventory and red flags`

## U-HOOKS: apply hook/settings proposals P1–P4 + R7 decision (user-approved 2026-12-14)
- **Files:** .claude/hooks/safety-rules.mjs (new, shared rules), .claude/hooks/pre-tool-safety.mjs, .claude/hooks/session-start.mjs, .claude/settings.json (PreToolUse matcher `Bash|Edit|Write|NotebookEdit`; UserPromptSubmit removed), .claude/hooks/user-prompt-submit.mjs (moved to AUDIT/.backup/skills-retired/), .agents/scripts/agy-hook.mjs, .agents/hooks.json (safety gate enabled), .claude/skills/openwrt-ui-quality/SKILL.md + openwrt-release-check/SKILL.md (R7: DSA **and** swconfig supported).
- **Why:** P1 blocks version-control commands anywhere in compound commands, hook installers and writes to .git/; P2 session start shows STATE.md + last OPENWRT_NOTES entry; P3 drops the per-prompt hook naming retired skills; P4 gives Gemini the same rules (one shared module) without prompting on every command.
- **Verified:** 16/16 decision cases; the live Claude hook blocked real commands; Gemini hook returns force_ask for VCS/reboot and `{}` for npm; both SessionStart outputs checked.
- **Known limitation:** matching is textual, so a heredoc or quoted string that *mentions* a VCS command after `&&`/`;` is also blocked (false positive, safe direction).
- **UNVERIFIED:** Gemini/Antigravity hook schema (no docs in repo; only the `force_ask` value the old hook already used).
- **Suggested commit:** `chore(agents): enforce no-git and router safety rules in Claude and Gemini hooks`

## U-R1: session hand-off moves from ?query to #fragment (R1, user-approved option)
- **Files:** src/lib/handoff.ts (new, pure), src/lib/confirm.ts, src/lib/ubus.ts, src/lib/stores.ts, tests/handoff.test.ts (new), tests/security-hardening.test.ts (pinned URL format)
- **What/why:** after a LAN IP or http↔https change, the page at the new address must reuse the same rpcd session (only it may `uci confirm`). The session ID now travels as `#<route>;flux_sid=<sid>` instead of `?flux_sid=`, so it never reaches the HTTP request line, uhttpd/proxy logs or Referer headers. It is stripped on arrival as before, and the route parser ignores it (stores.ts loads before ubus.ts). The old query form is no longer accepted. The comment that called it "one-time" is corrected.
- **Deviation from the approved option (reported to user):** "refuse hand-off on plain http://" was NOT implemented. The old address is gone after a LAN IP change, so the new page is the only one that can press Keep. Refusing the hand-off would roll back every LAN IP change made over HTTP, and on HTTP the session already crosses the wire in every ubus call.
- **Verified:** regression test failed first (session in query string), now passes; consumeHandoffSession behaviour test; `npm test` 276/276; `npm run check` 0/0. **UNVERIFIED on hardware:** a real LAN IP change + Keep from the new address (needs a router; HIL row to add).
- **Suggested commit:** `fix(security): carry the session hand-off in the URL fragment instead of the query string`

## U-R8: connectivity probe becomes opt-in for new installs (R8, user-approved)
- **Files:** README.md, openwrt/files/etc/uci-defaults/90-flux, openwrt/files/usr/libexec/rpcd/flux.monitor, src/lib/monitor.ts, src/lib/i18n.ts, src/screens/SpeedUptime.svelte, tests/monitor.test.ts
- **What/why:** a fresh install no longer pings 1.1.1.1 every 5 min. uci-defaults sets `probe_enabled='0'` only when unset (an existing install keeps its choice) and no longer adds the probe cron line; the rpcd helper and the UI also default to off when unset; Speed & Uptime explains under the toggle what the probe contacts (i18n key `monitor.probeOptIn`).
- **Process slip:** flux.monitor and i18n.ts were edited before being backed up; the backups were rebuilt by reversing the single substitution and verified to differ only by it.
- **Verified:** rewritten regression assertions fail on all three originals (rpcd `echo 1`, uci-defaults `'1'`, lib `true`); cron tests now enable the probe explicitly; `npm test` 276/276; `npm run check` 0/0; `sh -n` both scripts; build:gz (491.6 KB gz) + build:demo OK. **UNVERIFIED on hardware:** fresh apk install and upgrade-over-existing on a router.
- **Suggested commit:** `feat(monitor): make the WAN connectivity probe opt-in for new installs`

## U-R1B: warn in the confirm dialog when the session hand-off goes over http://
- **Files:** src/lib/confirm.ts, src/lib/i18n.ts (key `confirm.httpHandoff`), tests/handoff.test.ts
- **What/why:** the plain-http hand-off is kept (U-R1), but when a signed-in session is handed to an `http://` address, the Keep/Revert dialog now says the session travels unencrypted and suggests HTTPS. It reuses the dialog's existing warnings list; no new UI.
- **Verified:** new test failed first; it covers http → warns, https → no warning, http→https → no warning, same origin → no warning. `npm test` 277/277; `npm run check` 0/0; build:gz + build:demo OK. **UNVERIFIED:** seen in a real browser during a live LAN IP change (needs a router).
- **Suggested commit:** fold into U-R1, or `feat(security): warn when the session hand-off uses plain http`

## U-T1: Vite 8 toolchain (Phase 1)
- **Files:** package.json, package-lock.json (regenerated; old lockfile pinned Vite 5's inspector plugin and blocked re-resolution). vite.config.ts and svelte.config.js unchanged.
- **Versions:** vite 5.4.21 → 8.4.3, @sveltejs/vite-plugin-svelte 4.0.4 → 7.3.3, svelte 5.57.3 → 5.61.0, svelte-check 4.7.7 → 4.8.0, @types/node 22.20.5 → 22.20.8 (CI builds on Node 22), **esbuild 0.28.2 added as a direct devDependency**: scripts/run-tests.mjs imports it, and Vite 8 (rolldown) no longer brings it in.
- **Results:** `npm audit` 4 → **0** vulnerabilities; gzip bundle 491.9 → **476.0 KB**; dist/index.html identical apart from hashes (no inline script, CSP intact); no output syntax beyond es2020; chunking changed slightly (apMode, beaconSession and wireless shared chunks added, select removed).
- **Verified:** `npm test` 277/277; `npm run check` 0/0 (381 files); build:gz + build:demo; demo booted in headless Chrome, signed in to the mock and **all 47 nav routes** rendered their heading with no exceptions, console errors or failed chunk loads (only a pre-existing /favicon.ico 404, logged in TECH_DEBT); the user's running `npm run dev` serves and transforms on Vite 8.4.3.
- **Notes:** npm now holds back esbuild's postinstall until approved (`npm install-scripts approve esbuild`). It isn't needed: the binary ships as an optional dependency and esbuild 0.28.2 runs. **UNVERIFIED:** CI on GitHub (Node 22), and the router build served from /www/flux.
- **Suggested commit:** `build: upgrade to Vite 8, vite-plugin-svelte 7 and pin esbuild for the test runner`

## U-T2: TypeScript 6.0.3 (Phase 1)
- **Files:** package.json, package-lock.json. tsconfig.json unchanged.
- **Why 6.0.3 and not 7.0.2 (latest):** svelte-check 4.8.0 accepts `typescript ^5 || ^6 || ^7.1.0`, and typescript-eslint 8.76 (planned in U-T4) requires `<6.1.0`.
- **Verified:** `tsc --noEmit` 0 errors, no deprecation notices; `npm run check` 0/0; `npm test` 277/277; build:gz 476.0 KB (unchanged); build:demo OK.
- **Suggested commit:** `build: upgrade TypeScript to 6.0.3`

## U-T3a: strict TS flags clean in src/lib (Phase 1)
- **Files:** 35 src/lib/*.ts files (list = AUDIT/.backup/U-T3a). Done by three cheaper-model agents on disjoint file groups under written behaviour-preserving rules; every diff reviewed here.
- **What:** 210 → 0 errors under noUncheckedIndexedAccess, exactOptionalPropertyTypes, noImplicitOverride and noFallthroughCasesInSwitch. Intentionally-undefined optional fields widened to `?: T | undefined`; provably in-range indexes (crypto/QR/WireGuard loops, mandatory regex groups, `split()[0]`) use `!` with a short "why in range" comment; real guards where data can be missing. No new `any`, `@ts-*` or eslint-disable.
- **Behaviour notes (reviewed):** net.ts CPU sample returns `null` (the existing "no sample" path) for a truncated `/proc/stat` cpu line instead of producing NaN; segments.ts failure scan counts a misaligned result as failed instead of throwing; `signal: ctl?.signal ?? null` in fetch calls (identical); unused-undefined callbacks/options omitted via conditional spread (consumers already default with `??`).
- **Verified:** strict tsc 0 errors (.ts); normal tsc 0; `npm run check` 0/0; `npm test` 277/277; build:gz 476.2 KB; build:demo OK.
- **Suggested commit:** `refactor(types): make src/lib pass noUncheckedIndexedAccess and exactOptionalPropertyTypes`

## U-T3b: strict TS flags clean in Svelte components (Phase 1)
- **Files:** 31 .svelte files (list = AUDIT/.backup/U-T3b). Five cheaper-model agents on disjoint files under written behaviour-preserving rules; every runtime-visible change reviewed here. Type fixes only: no runes migration in this unit.
- **What:** 323 → 0 errors. Mostly `!` on indexes guarded in the same branch or block (type-only: erased at compile time, no runtime change), `?: T | undefined` on types declared in the component, and conditional spreads so optional keys are omitted instead of passed as `undefined`.
- **Runtime-visible edits, each checked against its consumer:** omitted-vs-undefined option keys (`startRollbackConfirm`, `removeBeaconFromNetwork`, `createIot.subnetIp`, `applyAuditFixes`, `assessWirelessRisk.connectedClients`): consumers only do plain reads/`?.`/`??`, never `in`/`Object.keys`/spread; `disabled={readOnly ?? false}` on PasswordInput/TagInput (prop default is false); `SegmentWizard.toggleRadio` out-of-range index now a no-op instead of a throw (unreachable).
- **Verified:** whole-project strict svelte-check 0 errors; all 31 files compile with Svelte 5 with identical warning and two-way-binding counts before/after (incl. `bind:value={x[i]!.y}`); 0 new `any`/`@ts-*`/`svelte-ignore`; `npm test` 277/277; build:gz 477.9 KB; build:demo; headless Chrome signed in to the demo and **47/47 routes** rendered with no exceptions (only the pre-existing favicon 404).
- **Suggested commit:** `refactor(types): make Svelte components pass the strict TS flags`

## U-T3c: strict flags on in tsconfig (Phase 1)
- **Files:** tsconfig.json (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`).
- **Verified:** `npm run check` 0 errors / 0 warnings (381 files); `tsc --noEmit` 0. tests/*.ts are still not type-checked by any config (logged in TECH_DEBT).
- **Suggested commit:** `build(ts): enable noUncheckedIndexedAccess, exactOptionalPropertyTypes and friends`

## U-T4: ESLint 10 + Prettier 3 with a forward-only ratchet (Phase 1)
- **Files:** package.json/package-lock.json (eslint 10.17.0, @eslint/js 10.0.1, typescript-eslint 8.76.0, eslint-plugin-svelte 3.24.1, globals 17.15.0, eslint-config-prettier 10.2.0, prettier 3.10.3, prettier-plugin-svelte 4.2.0; scripts `lint`, `lint:changed`, `format:check`), eslint.config.js (new), .prettierrc.json (new; matches existing style: single quotes, semicolons, 2 spaces, no trailing commas, 120 cols), .prettierignore (new), scripts/lint-changed.mjs (new), skills: openwrt-ui-quality SKILL.md §6 + references/definition-of-done.md, flux-testing SKILL.md.
- **What/why:** recommended JS/TS/Svelte rules plus security rules (`svelte/no-at-html-tags`, `no-eval`, `no-implied-eval`, `no-new-func` as errors). Legacy baseline recorded (309 errors / 980 warnings, mostly `any` and missing `{#each}` keys) rather than fixed or reformatted. `lint:changed` enforces: new files lint-clean and Prettier-formatted; changed files gain no problems per rule versus their unit backup.
- **Verified:** ratchet self-tests (new files pass; injected `any` + `eval` fails naming both rules; untouched legacy file passes); Phase 1's own U-T3a/U-T3b changes pass the ratchet against their backups; `npm audit` 0; `npm test` 277/277; `npm run check` 0/0; build:gz 477.9 KB; build:demo OK; 0 runtime dependencies.
- **Found:** `.gemini/hooks/session-start.mjs` (missed in the skills inventory) still names retired skills → proposal P5 in TECH_DEBT (needs approval). 39 `svelte/infinite-reactive-loop` findings logged for review when touched.
- **Suggested commit:** `build(lint): add ESLint 10 and Prettier 3 with a forward-only lint ratchet`

## U-P5: Gemini CLI session hook points to the current baseline (user-approved P5)
- **Files:** .gemini/hooks/session-start.mjs (message text only; .gemini/settings.json and the hook trigger unchanged)
- **Why:** the hook still sent Gemini CLI to retired skills (`openwrt-task-bootstrap`, AGENTS.md "Sections 0-10") and said nothing about no-git. Now it shows the same session text as the Claude and Antigravity hooks.
- **Verified:** `node --check`; hook output checked; ESLint clean; lint ratchet passes. **UNVERIFIED:** whether Gemini CLI can block commands, so no-git is a reminder there, not enforced.
- **Suggested commit:** `chore(agents): point the Gemini CLI session hook at the engineering baseline` (user reports it is already committed)

## U-S1 (Critical, S-10): stop replaying the Gateway password to unconfirmed beacons
- **Files:** src/lib/beaconSession.ts, src/lib/nodeSignIn.ts, src/lib/meshSync.ts, src/components/ApDetailPage.svelte, src/lib/i18n.ts, tests/beacon-trust.test.ts (new), tests/flux-ap-client.test.ts, tests/audit-sync-beacons.test.ts
- **Problem (verified in code):** flux.mesh lists any LAN host that announces `_flux._tcp` with a role and the (public, default "flux") mesh_id (flux.mesh:1443-1453, :737). Opening Beacons, Updates, Audit, or removing/managing a node called `autoAuthenticateBeacons`, which sent the Gateway admin username + password to every listed node (beaconSession.ts:263-289, Beacons.svelte:427). A rogue box could collect the root password, then receive Wi-Fi keys through sync.
- **Fix:** a tab-scoped list of beacons the admin confirmed (`isBeaconTrusted`): a successful sign-in with typed credentials, or the new explicit "Use my Gateway password" button on the beacon sign-in form, which says what is sent and to which IP. Automatic re-sign-in only targets confirmed beacons; others are flagged "Sign in needed" and get nothing. Removing a beacon forgets its confirmation; logout clears all. The allow-HTTP opt-in and the trust list share one storage helper.
- **Behaviour change:** removing a node you never signed in to now only drops it on the Gateway (no remote leave). After a fresh login, beacons need one confirmation per tab before silent re-sign-in resumes.
- **Verified:** new regression test (rogue IP gets no login call; consent sends to that IP only; re-auth after reboot works; removal and logout forget); old tests updated to the new contract; `npm test` 278/278; `npm run check` 0/0; lint ratchet clean; build:gz 478.3 KB; build:demo; 47/47 demo routes. **Not addressed here (separate findings):** TLS pinning of beacons (curl -k), cryptographic mesh membership, revocation by identity rather than IP.
- **Suggested commit:** `fix(security): never send the Gateway password to beacons the admin has not confirmed`

## U-S2 (High, S-25): no silent lockout from stopping/restarting the management interface
- **Files:** src/lib/mgmtGuard.ts (`carriesManagementPath`), src/lib/lan.ts (`interfaceAction` enforces it), src/screens/Lan.svelte, src/lib/i18n.ts, tests/mgmt-iface.test.ts (new), tests/network-lan-wan.test.ts
- **What:** restart = two HTTP calls (down, then up), so on the interface carrying the session the `up` never arrived. Now: restart of that interface is refused with an explanation; stop needs explicit confirmation (also when the host is a name and can't be mapped). Detection uses the browser's address instead of a literal `'lan'`. Also fixed: the old stop dialog re-opened itself instead of stopping.
- **Verified:** new tests failed first; `npm test` 280/280; `npm run check` 0/0; lint ratchet clean; build:gz 478.5 KB; build:demo + 47/47 demo routes. **Not run:** hardware test.
- **Suggested commit:** `fix(security): refuse to restart, and confirm before stopping, the interface you are connected through`

## U-S3 (High, S-26): plain uciApply refuses while risky configs are staged
- **Files:** src/lib/ubus.ts (`RISKY_CONFIGS` moved here as the single source, `riskyStagedConfigs`, guard in both the local and the beacon-client `uciApply`), src/lib/uciTx.ts (re-exports `RISKY_CONFIGS`), src/lib/i18n.ts (`uci.plainApplyRisky`), tests/plain-apply-guard.test.ts (new), tests/ubus-safety-failures.test.ts, tests/ubus-auth-tx.test.ts
- **What/why:** `uci apply {rollback:false}` commits what is staged in the session (rpcd semantics UNVERIFIED; the guard is harmless either way), so saving a hostname/LED/monitor setting could also commit leftover network/wireless/firewall/dhcp/uhttpd/rpcd edits with no rollback. A plain apply now refuses, names the configs, and keeps them staged. If `uci changes` cannot be read, behaviour is as before. Production callers only plain-apply system, dropbear, flux, adguardhome and vnstat, so no feature is blocked.
- **Tests:** new test failed first. Two old tests updated: one had Flux plain-apply its own staged dhcp change (now correctly refused, then reverted); one now clears a simulated LuCI firewall change before its apply-failure step.
- **Verified:** `npm test` 282/282; `npm run check` 0/0; lint ratchet clean; build:gz; build:demo.
- **Suggested commit:** `fix(security): refuse a no-rollback apply while network, Wi-Fi, firewall or DHCP changes are staged`

## U-S4 (High, S-27): Flux refuses to remove packages that keep the router reachable
- **Files:** src/lib/software.ts (`isEssentialPackage`, guard in `removePackage`), src/screens/Software.svelte (Remove disabled with a reason), src/lib/i18n.ts (`pkg.essential`), tests/essential-packages.test.ts (new)
- **What/why:** `removePackage` only checked the name's format, so one confirm could `apk del` rpcd, uhttpd, dropbear, the DHCP servers or apk itself and cut off every way to manage the router. Now refused in the lib (no apk call) and the button is disabled with an explanation. Protected: base-files, busybox, procd, ubus(d), uci, netifd, firewall4, dropbear, rpcd(-mod-*), uhttpd(-mod-*), apk(-*), dnsmasq(-*), odhcpd(-*), flux, flux-full, flux-mesh. LuCI can still remove them if really needed.
- **Not changed (logged S-28):** the ACL glob `/usr/bin/apk del [!-]*` itself; needs an acl-probe run on a 25.12 container.
- **Verified:** new tests failed first; `npm test` 284/284; `npm run check` 0/0; lint ratchet clean; build:gz; build:demo.
- **Suggested commit:** `fix(security): never remove packages that keep the router reachable`

## U-S5 (High, S-29): read-only logins can no longer read Wi-Fi passwords
- **Files:** openwrt/files/usr/share/rpcd/acl.d/flux.json (flux-readonly: removed `network.wireless status` and `luci-rpc getWirelessDevices`), tests/readonly-acl-secrets.test.ts (new)
- **Verified at the source (openwrt-25.12):** wifi-scripts `netifd-wireless.sh:391` declares `config_add_string mode ssid encryption 'key:wpakey'`; `wireless-device.uc:561` returns `config: vif.config` unfiltered in the status reply; rpcd-mod-luci `getWirelessDevices` forwards it, dropping only `iwinfo`. So both calls returned every SSID's PSK to a role documented as "no credential reads". (I read the shell-script handler; the attribute schema of the ucode handler variant was not traced.)
- **Impact on read-only users:** Wi-Fi client discovery falls back to `hostapd.*` + `iwinfo` (still granted, key-free); band labels may show "?" for some clients.
- **Verified:** new test failed first; `npm test` 285/285; `npm run check` 0/0; lint ratchet clean; ACL JSON valid; admin group unchanged. **UNVERIFIED:** `scripts/acl-probe.sh` on a 25.12 container (not available here).
- **Suggested commit:** `fix(security): stop the read-only role from reading Wi-Fi passwords`

## U-C1 (High, C-52): never push an empty Wi-Fi profile to beacons
- **Files:** src/lib/meshSync.ts, openwrt/files-mesh/usr/libexec/rpcd/flux.mesh (sync_wifi), src/lib/mockUbus.ts (both sync_wifi mocks), src/lib/i18n.ts, tests/sync-empty-profile.test.ts (new)
- **Problem (verified in code):** `readGatewayMainWifiProfile` turned a failed `uci get wireless` into `ssids: []`, `country: ''`. The beacon's `sync_wifi` calls `_match_wifi_profile` with no fallback SSID; with an empty list it re-enables every radio and deletes every LAN AP interface (flux.mesh:545), then reloads Wi-Fi. One expired session or timeout on the Gateway could wipe Wi-Fi on every Adopted AP.
- **Fix:** Gateway: a failed wireless read now throws; NOT_FOUND (a router with no Wi-Fi) still means an empty profile; `syncSingleAdoptedBeacon` refuses to send an unreadable or empty profile and explains why. Beacon: `sync_wifi` refuses an empty payload (same `has_ssids` check the adopt path already used), so an older Gateway can't trigger it either. Mocks behave the same.
- **Verified:** 4 new tests (3 failed first); `npm test` 289/289; `npm run check` 0/0; lint ratchet clean; `sh -n` flux.mesh; build:gz 477.2 KB; build:demo; 47/47 demo routes. **UNVERIFIED on hardware:** the beacon-side refusal on a real Adopted AP.
- **Suggested commit:** `fix(mesh): never push an empty Wi-Fi profile that would wipe beacon Wi-Fi`

## U-C2 (High, C-53/C-54): Wi-Fi sync reports success only when the beacon confirms, and pushes the right profile
- **Files:** src/lib/meshSync.ts, src/lib/i18n.ts (`mesh.syncNotConfirmed`), tests/sync-verify.test.ts (new)
- **What/why:** (C-54) encrypted SSIDs were pushed with roaming on when `ieee80211r` was unset (off in OpenWrt), and when every Gateway SSID was disabled they were pushed anyway without a disabled flag, so beacons broadcast networks the Gateway had turned off. Now `roaming = truthy(ieee80211r)` and only broadcasting SSIDs are pushed (none → the U-C1 refusal explains it). (C-53) any reply except `ok:false`, even `{}`, counted as success and cleared "out of sync"; now success needs `ok === true` and a re-read of the beacon's `flux.mesh status` showing the new `profile_rev` (stored by the beacon only after it applies the profile).
- **Behaviour change:** beacons no longer get 802.11r for Gateway SSIDs that don't have it set explicitly.
- **Verified:** new tests failed first; `npm test` 291/291; `npm run check` 0/0; lint ratchet clean; build:gz; build:demo. **UNVERIFIED on hardware.**
- **Suggested commit:** `fix(mesh): confirm Wi-Fi sync on the beacon and stop pushing disabled SSIDs or unset roaming`

## U-C3 (High, C-73 + C-74 firmware part): firmware image check fails closed; overlay only after the flash starts
- **Files:** src/lib/firmware.ts, tests/firmware-check.test.ts (new)
- **What/why:** `testFirmware` returned `code: Number(r?.code ?? 0)`, so a reply without a code counted as "image valid" and enabled Flash. Now only a numeric 0 is valid; anything else is invalid with an explanation. `flashFirmware` set the rebooting overlay before `upgrade_start` and never cleared it, so a failed start was hidden by the auto-reload; the overlay now appears only after the call succeeds.
- **Verified:** new tests failed first; `npm test` 293/293; `npm run check` 0/0; lint ratchet clean.
- **Suggested commit:** `fix(firmware): fail closed on an unclear image check and keep flash errors visible`

## U-C4 (High, C-72): scheduled-task edits change one crontab line against a fresh read
- **Files:** src/lib/services.ts (`addCronLine`, `removeCronLine`, `addCronTask`, `removeCronTask`, shared `editCrontab`; `saveCronTasks` kept on top of it), src/screens/Services.svelte, tests/crontab-delta.test.ts (new)
- **What/why:** a failed task-list load became `[]`, and adding a task rewrote the crontab from that list, deleting every other task (incl. Flux's flux-reboot/flux-wan-probe lines); a stale list also deleted tasks added since. The screen now adds or removes exactly one line in the file re-read just before writing; an unknown task is a no-op; duplicates are not added.
- **Verified:** new tests failed first; `npm test` 295/295; `npm run check` 0/0; lint ratchet clean.
- **Suggested commit:** `fix(services): add and remove scheduled tasks one line at a time so other tasks are never lost`

## U-C5 (High, C-71): only the "Flux" SMB share is ever managed
- **Files:** src/lib/usb.ts, tests/smb-share-ownership.test.ts (new)
- **What/why:** with no share named Flux, the first share found (e.g. made in LuCI) was adopted: turning sharing off deleted it, turning it on overwrote it with name=Flux and guest write access. Now only the Flux share is read as "sharing on", turning it on adds a new Flux share, and `setSmb` re-reads and refuses to overwrite or delete any section not named Flux.
- **Verified:** new test failed first; `npm test` 296/296; `npm run check` 0/0; lint ratchet clean. Guest-write defaults (C-78) unchanged.
- **Suggested commit:** `fix(usb): never adopt, overwrite or delete SMB shares Flux did not create`

## U-C6 (High, C-02/C-03/C-04 + C-01 in saveLan): LAN saves keep IPv6 mode and DHCP options, and never act on failed reads
- **Files:** src/lib/lan.ts, tests/lan-preserve.test.ts (new), tests/network-lan-wan.test.ts (one assertion updated to the new contract)
- **What/why:** (C-04) `loadLan`/`saveLan` swallowed failed reads into empty values, so the form showed invented defaults (192.168.1.1, pool 100/150/12h) that a save then applied; reads now throw (the screen already shows its error state) and the hardcoded IP is gone. (C-02) every save rewrote `ra`/`dhcpv6`, undoing relay/hybrid set on the IPv6 screen; they now change only when DHCP is switched on/off. (C-03) `dhcp_option` was replaced by just the `6,` entry; now only that entry changes and the rest are kept. (C-01) two swallowed deletes on these lines now propagate.
- **Verified:** new tests failed first; `npm test` 299/299; `npm run check` 0/0; lint ratchet clean; build:gz; build:demo.
- **Suggested commit:** `fix(lan): keep IPv6 mode and other DHCP options on save, and never save after a failed read`

## U-C7 (High, C-05/C-06 + C-01 in wan.ts): WAN never saves after a failed read and keeps other protocols' credentials
- **Files:** src/lib/wan.ts, tests/wan-preserve.test.ts (new)
- **What/why:** (C-05) a failed read showed proto "dhcp" and Apply wrote it, deleting static/PPPoE settings; `loadWan` and `stageWan` now throw on a failed network read (the clash check also ran on an empty config before). (C-06) username/password were deleted for every proto except pppoe, wiping pppoa/3g/qmi/ncm/mbim/modemmanager credentials on any save; they're now removed only when switching to dhcp/static. (C-01) the `.catch(() => {})` on every delete is gone: absent options are already no-ops in both the local and the beacon client (`ignoreMissing`), so only real failures now stop the save.
- **Verified:** new tests failed first; `npm test` 301/301; `npm run check` 0/0; lint ratchet clean; build:gz.
- **Suggested commit:** `fix(wan): keep mobile/PPPoA credentials and never save after a failed read`

## U-C8 (High, C-61): overnight parental schedules block the right mornings
- **Files:** src/lib/parental.ts, tests/parental-overnight.test.ts (new)
- **What/why:** an overnight window is two fw4 rules; the after-midnight part got the same weekdays as the evening part, so "Mon–Fri 22:00–07:00" blocked Monday morning (no Sunday night before it) and left Saturday morning open. Part 2 now uses the following days (Sun wraps to Mon); every-day schedules stay without `weekdays`. The screen still shows the chosen evenings (read from part 1). Existing schedules are corrected the next time they're saved.
- **Verified:** new test failed first; `npm test` 302/302; `npm run check` 0/0; lint ratchet clean. **UNVERIFIED:** fw4 local-time handling of start_time/weekdays on a device.
- **Suggested commit:** `fix(parental): run the after-midnight part of an overnight schedule on the following days`

## U-C9 (High, C-62): saving a firewall rule only writes the fields you changed
- **Files:** src/lib/firewall.ts (`sectionToRule` shared by load/save, `saveRule` read-modify-write), tests/firewall-rule-preserve.test.ts (new)
- **What/why:** the form shows protocol lists and multi-value MAC/IP in simplified form (`udp icmp` → `udp`, MAC list joined into one string), and `saveRule` wrote everything back, so toggling or editing a LuCI rule silently changed what it matched. `saveRule` now re-reads the rule and writes proto/dest_port/src_mac/src_ip/src_port only when the user changed them; a field cleared by the user is deleted. Swallowed deletes removed (absent options are no-ops).
- **Verified:** new test failed first; `npm test` 303/303; `npm run check` 0/0; lint ratchet clean; build:gz.
- **Suggested commit:** `fix(firewall): keep protocol and address lists of rules unless you change them`

## U-C10 (High, C-63): VPN screen never shows a QR or clears a form after a failed add
- **Files:** src/screens/Vpn.svelte, tests/vpn-screen-errors.test.ts (new; source guard, no component-test setup yet)
- **What/why:** `wrap()` swallowed errors ("Something went wrong") and returned nothing, so a WireGuard QR/config was shown for a peer that was never added, and a pasted client config was cleared after a failed import. `wrap()` now returns success and shows the real error; both callers stop on failure.
- **Verified:** new test failed first; `npm test` 304/304; `npm run check` 0/0; lint ratchet clean.
- **Suggested commit:** `fix(vpn): show the peer QR and clear forms only after a successful add`

## Note (2026-12-15): dev-server login failure was a stale module, not a code bug
- My edit scripts truncate-then-write files; the user's running `npm run dev` (Vite 8) cached `src/lib/lan.ts` as empty, breaking login with "does not provide an export named loadDnsAndRecords". The demo build signed in fine. `touch src/lib/lan.ts` made Vite re-read it; dev sign-in verified to reach Overview. A browser hard-reload clears the stale module URL. Future edits should use in-place tools to avoid this.

## U-C11 (High, C-07): Dual WAN replaces a non-Flux mwan3 setup only after explicit consent
- **Files:** src/lib/dualwan.ts (`DualWanReplaceNeeded`, `foreignMwan3Sections`, consent option on `saveDualWan`), src/screens/DualWan.svelte (confirmation dialog), src/lib/i18n.ts, tests/dualwan-replace.test.ts (new)
- **What/why:** saving deleted every mwan3 member/policy/rule (incl. a stock or hand-made setup) and disabled every interface, with no confirmation or diff. Flux keeps owning the whole mwan3 setup (a stock catch-all rule would otherwise shadow its failover rule), but if any section it didn't create exists, save now stops and the screen lists those sections with the consequence; they're only replaced after "Replace and apply". A failed mwan3 read now throws instead of carrying on with an empty guess; swallowed deletes removed.
- **Also fixed:** `on:click={apply}` would have passed the click event as `replaceForeign` (truthy) once apply took a parameter; svelte-check caught it, handlers now call `apply()` explicitly.
- **Verified:** new tests failed first; `npm test` 306/306; `npm run check` 0/0; lint ratchet clean; build:gz 478.2 KB; build:demo.
- **Suggested commit:** `fix(dualwan): ask before replacing an mwan3 setup Flux did not create`

## U-C12 (High, C-24/C-25): Extend Wi-Fi always reaches Keep/Revert after applying, and only reuses its own client interface
- **Files:** src/lib/repeater.ts (`joinNetwork` returns `{ warning }`), src/screens/ExtendWifi.svelte, tests/extend-wifi-join.test.ts (new)
- **What/why:** (C-24) `firewallApply(true)` opened the rollback window, then a failing firewall reload made `joinNetwork` throw, so the screen showed "Could not join" and never started Keep/Revert: the uplink stayed live, unconfirmed, then reverted silently. Now the apply opens the window and a reload failure becomes a warning shown in the Keep/Revert dialog; the screen also shows the real error text. (C-25) the first `mode=sta` interface was reused with stale `disabled=1`/`bssid` (uplink stays off or locked to an old BSSID), and could take over another station such as a mesh backhaul. Now only the `wwan` client is reused, with `disabled=0` and `bssid` removed; other stations are untouched.
- **Verified:** new tests failed first; `npm test` 308/308; `npm run check` 0/0; lint ratchet clean; build:gz. **UNVERIFIED on hardware:** association with a real upstream network.
- **Suggested commit:** `fix(extend-wifi): always offer Keep/Revert after joining and reuse only the uplink client`

## U-C13 (High, C-42): a segment can't take every untagged management port at once
- **Files:** src/lib/segmentsModel.ts (`validateSegment`), tests/segments-mgmt-ports.test.ts (new)
- **What/why:** the "last management port" check ran per port against the original list, so moving lan1 and lan2 together (the only untagged management ports) passed and left no wired management port. All ports moved off the management VLAN are now checked together; one port keeps the old message, several get "would leave no wired port".
- **Verified:** new test failed first; `npm test` 309/309; `npm run check` 0/0; lint ratchet clean.
- **Suggested commit:** `fix(segments): stop a segment from taking every wired management port at once`

## U-C14 (High, C-43 + C-45 wizard part): the segment wizard discards a failed batch and refreshes after a rollback
- **Files:** src/components/SegmentWizard.svelte, tests/segment-wizard-failure.test.ts (new; source guard, no component-test setup yet)
- **What/why:** (C-43) when staging or applying failed, the catch only toasted, leaving a partial batch staged for the next apply from any screen to commit (U-S3 already refuses a plain apply over it; the rollback apply would still take it). It's now discarded, and the real error text is shown. (C-45) after an automatic rollback, `onRevert` only toasted, so the list kept showing the reverted segment; it now re-reads.
- **Verified:** new test failed first; `npm test` 310/310; `npm run check` 0/0; lint ratchet clean; build:gz; build:demo.
- **Suggested commit:** `fix(segments): discard a failed wizard batch and refresh after an automatic rollback`

## U-C15 (High, C-41): DSA inventory only uses the managed bridge's VLAN rows
- **Files:** src/lib/vlanAdapters.ts (`detectSwitchInventory`), tests/dsa-multibridge.test.ts (new)
- **What/why:** bridge-vlan rows were read for every bridge while writes always go to the managed bridge (`br-lan`). A row on another bridge made a flat br-lan look already migrated (first segment then dropped VLAN 1 on br-lan, cutting the LAN; rollback the only protection), added that bridge's ports, and could be rewritten onto br-lan. Rows are now filtered to the managed bridge in the one place they're read; everything downstream uses `inv.vlanRows`.
- **Verified:** new test failed first; `npm test` 311/311; `npm run check` 0/0; lint ratchet clean; build:gz. **UNVERIFIED on hardware** (multi-bridge DSA board).
- **Suggested commit:** `fix(segments): ignore VLAN rows of other bridges when managing br-lan`

## U-C16 (High, C-01 leftovers): no swallowed UCI staging errors in the network libs
- **Files:** src/lib/ipv6.ts (4), src/lib/lan.ts (1, saveDnsCfg), src/lib/apMode.ts (11), tests/c01-staging-errors.test.ts (new)
- **What/why:** `uciDelete/uciSet(...).catch(() => {})` hid real failures. An absent option is already a no-op (`ignoreMissing` in both the local and the beacon client), so anything reaching the catch was real, and `stage()` had already reverted the batch: later steps staged on a reverted config and the apply committed a partial change. The two whole-section deletes in apMode.ts target sections just read from the router, so they're not caught either (catching NOT_FOUND there would continue after the batch was already reverted). Together with U-C6/U-C7/U-C11, C-01 is closed for wan.ts, lan.ts, ipv6.ts, dualwan.ts and apMode.ts; a source scan in the new test keeps it that way.
- **Verified:** new tests failed first; `npm test` 314/314 (incl. existing AP-mode/IPv6 flows); `npm run check` 0/0; lint ratchet clean; build:gz; build:demo. **UNVERIFIED on hardware.**
- **Suggested commit:** `fix(network): stop on real UCI staging errors instead of applying a partial change`

## U-C17 (High, C-38/C-39/C-40, best effort without swconfig hardware): segments on the swconfig 25.12 layout
- **Files:** src/lib/vlanAdapters.ts (`SwitchInventory.vlanNetdev` + `cpuPorts`, swconfig detection, `writeVlanOps`), src/components/SegmentWizard.svelte, src/screens/Segments.svelte, tests/swconfig-2512-layout.test.ts (new), tests/segments-overhaul.test.ts (pinned pattern updated)
- **What/why:** on the 25.12 swconfig layout (`lan.device br-lan`, bridge port `eth0.1`): (C-38) segment interfaces were written as `br-lan.N` instead of the CPU VLAN netdev `eth0.N`, so wired ports never reached the segment; interfaces and the 15-char name check now use `vlanNetdev` (`br-lan` on DSA, the CPU netdev on swconfig). (C-39) the management VLAN was null, blocking port moves and leaving deleted segments' ports dead; it's now resolved through `lan.device`/`ifname` (legacy) or the bridge port (25.12). (C-40) WAN-VLAN ports were offered as LAN ports and a rewritten row got the management CPU tag (e.g. `0t` instead of `6t`), breaking WAN; WAN VLANs (`wan*` interfaces on the CPU netdev, board.json `role: wan`) are excluded, CPU ports come from board.json, swconfig features or the "tagged in every row" rule, and a row keeps its own CPU tag.
- **Verified:** new tests failed first; existing legacy-layout swconfig test still passes; `npm test` 318/318; `npm run check` 0/0; lint ratchet clean; build:gz 478.7 KB; build:demo. **UNVERIFIED on hardware** (user has no swconfig device; fixture built from the standard OpenWrt layout; not covered by Phase 7 HIL by user decision).
- **Suggested commit:** `fix(segments): support the 25.12 swconfig layout (CPU VLAN netdev, management VLAN, WAN ports)`

## U-M1 (Medium, C-68): SYN-flood protection shows what was saved
- **Files:** src/lib/firewall.ts, tests/firewall-synflood.test.ts (new)
- **What/why:** load preferred the old `syn_flood` alias (present in stock configs) while save wrote only `synflood_protect`, so turning protection off still showed ON. Load now prefers `synflood_protect`; save removes `syn_flood` so only one value exists. (Which alias fw4 reads when both exist: UNVERIFIED; removing it avoids the question.)
- **Verified:** new test failed first; `npm test` 319/319; `npm run check` 0/0; lint ratchet clean.
- **Suggested commit:** `fix(firewall): keep one SYN-flood setting so the screen shows what was saved`

## U-M2 (Medium, C-29): Wi-Fi saves keep the 802.11r settings of SSIDs you didn't change
- **Files:** src/lib/wireless.ts (`saveSsidSection` takes the load-time SSID; shared-SSID update path), tests/wifi-ft-preserve.test.ts (new)
- **What/why:** every save rewrote `ieee80211r`, `mobility_domain '4f57'`, `ft_over_ds` and `ft_psk_generate_local` on every SSID of the radio, clobbering LuCI-set values on untouched SSIDs; the shared-SSID edit forced roaming on for every encrypted SSID. FT options are now written only when that SSID's roaming or open/encrypted state changed; the shared-SSID edit keeps each SSID's choice and only switches 802.11r off when the network becomes open. Creating new SSIDs still defaults roaming on (deliberate).
- **Verified:** new test failed first; `npm test` 320/320; `npm run check` 0/0; lint ratchet clean.
- **Suggested commit:** `fix(wireless): keep fast-roaming settings of SSIDs that were not changed`

## U-M3 (Medium, C-30): a raw 64-hex WPA key is accepted
- **Files:** src/lib/wireless.ts (`keyProblem`), tests/wifi-hex-psk.test.ts (new)
- **What/why:** a raw 64-hex-digit PSK (valid WPA, often set in LuCI) failed the 63-character limit even when unchanged, so nothing could be saved on that radio (not even a channel change), and a newly typed raw key was rejected by the passphrase policy. Exactly 64 hex digits is now accepted for every WPA mode (it's a full-strength key, so the passphrase policy doesn't apply). Shared by main, Guest, IoT and Extend Wi-Fi.
- **Verified:** new test failed first; `npm test` 321/321; `npm run check` 0/0; lint ratchet clean. **UNVERIFIED:** hostapd's handling of a 64-hex string under pure `sae` (treated as a passphrase there).
- **Suggested commit:** `fix(wireless): accept a raw 64-hex WPA key so radios with one can be saved`

## U-M4 (Medium, C-65 peer part): new WireGuard peers never take a live peer's address; addPeer validates input
- **Files:** src/lib/vpn.ts (`nextFreePeerIp`, validation in `addPeer`), src/screens/Vpn.svelte, tests/wg-peer-ip.test.ts (new), tests/security-devices-vpn.test.ts + tests/devices-security.test.ts (placeholder keys replaced with a valid-format key)
- **What/why:** the suggested peer address was `peers.length + 2`; after a deletion it could equal a live peer's /32, and WireGuard then moved that address to the new peer, cutting the old one off. The screen now suggests the lowest free address in the server subnet (none when full). `addPeer` validates the interface name, the 44-char base64 public key and the IPv4 CIDR, and refuses an address another peer on that interface already uses.
- **Still open in C-65:** PresharedKey/DNS/extra peers ignored on client import, slug-name collisions, server rule hardcoding `wan`/`lan` zones.
- **Verified:** new tests failed first; `npm test` 323/323; `npm run check` 0/0; lint ratchet clean; build:gz.
- **Suggested commit:** `fix(vpn): never give a new WireGuard peer an address another peer uses`

## U-M5 (Medium, C-67 rules part): no duplicate Block or parental rules
- **Files:** src/lib/parental.ts (`clearRuleIds`), src/lib/devices.ts (`setBlocked`), tests/no-duplicate-rules.test.ts (new)
- **What/why:** `clearRuleIds` swallowed every delete error (timeouts, permission) and then added the new rules, leaving the old ones too; it also relied on catching NOT_FOUND after `stage()` had already undone the earlier deletes. It now re-reads the firewall and deletes only rules that still exist, with no catch, so a real failure stops the change. `setBlocked` re-checks the router for an existing Block rule on that MAC before adding, so a stale or failed device list (the screen's load keeps its fallback for the read-only role) can't create a second one.
- **Still open in C-67:** multi-MAC host lists flattened by `reserveIp`, post-save reload skipped / poll wiping drafts, bare `etherwake` vs ACL path, hardcoded br-lan.
- **Verified:** new tests failed first; `npm test` 325/325; `npm run check` 0/0; lint ratchet clean; build:gz; build:demo.
- **Suggested commit:** `fix(parental): never leave duplicate Block or schedule rules behind`

## U-M6: shared validators for the remaining Medium/Low fixes
- **Files:** src/lib/validate.ts (`hostnameProblem`, `isDnsmasqServer`, `isCidr6`, `isSafeUciText`), tests/validate-shared.test.ts (new)
- **Why:** several findings (C-11 DNS upstreams, C-15 lib validation, C-76 hostname/NTP, S-32 free text) need the same checks; added once here before the per-area fixes so no two changes edit validate.ts at the same time.
- **Verified:** tests cover valid/invalid cases; `npm test` 328/328; lint ratchet clean.
- **Suggested commit:** `feat(validate): add hostname, dnsmasq server, IPv6 CIDR and safe UCI text validators`

## U-M7 (Medium/Low, C-08…C-23): network screens and libs
- **Files:** src/lib/{apMode,lan,ipv6,wan,ddns,dualwan}.ts; src/screens/{AccessPoint,Lan,Ipv6,Wan,Ddns,DualWan}.svelte; tests/g1-network.test.ts (new)
- **What/why:** AP→Router restores IPv6 (`ip6assign`, ndp) and keeps a CIDR address list (shared `lanAddressWrite`); wired AP with DHCP blocked (the new address can't be confirmed); upstream DNS accepts dnsmasq syntax and keeps the loaded `noresolv`; IPv6 resolves wan6/LAN sections at runtime and shows a Custom mode instead of overwriting mixed RA/DHCPv6; screens re-read before success; validation moved into the libs (`lanProblem`, `wanProblem`, `ddnsProblem`, Dual WAN checks); unique lowercase DDNS names on the real WAN section; "not installed" only on NOT_FOUND; Dual WAN skips dhcpv6 ifaces and has configurable track IPs; WAN warns about external edits and hides LAN ports from the device list; swallowed service errors returned as warnings; WAN reconnect timer cleared.
- **UNVERIFIED:** `ip6assign` default 60; DHCP wired-AP confirm failing.
- **Suggested commit:** `fix(network): keep IPv6, address lists and DNS syntax intact; validate in the libs`

## U-M8 (Medium/Low, C-26…C-37): Wi-Fi, Guest, IoT, Extend Wi-Fi, channel scanner
- **Files:** src/lib/{repeater,wireless,guest,iot,iotModel,wifiNetTx}.ts; src/screens/{ExtendWifi,Wireless,GuestNetwork,IotNetwork,ChannelScanner}.svelte; tests/g2-wifi.test.ts (new)
- **What/why:** Extend Wi-Fi checks the uplink got an address before "Done"; explicit encryption mapping (802.1X/WEP refused), hidden networks, per-radio results; every wireless tx refuses foreign pending edits; PMF follows encryption; Guest/IoT classified by network; failed reads throw instead of looking empty; width-aware channel scoring and country-gated high channels; radio re-read and changed-fields-only save; EHT320 off on 5 GHz; double-click guards.
- **UNVERIFIED:** PMF values per encryption.
- **Suggested commit:** `fix(wifi): honest uplink status, safe classification and no stacking on foreign edits`

## U-M9 (Medium/Low, C-44…C-51): segments and ports
- **Files:** src/lib/{segments,segmentsModel,vlanAdapters,portView}.ts; src/screens/Segments.svelte; src/components/{SegmentWizard,SegmentMigrationModal,PortRack}.svelte; tests/g3-segments.test.ts (new)
- **What/why:** segment actions refuse to start while other edits are staged (they used to be discarded); owned sections are set in place so LuCI options survive; fresh re-read before building ops; WAN/VPN subnets in overlap checks; mgmt-VLAN check only on change; DHCP range vs subnet size; failed reads throw; unknown link speed no longer shown as 1G; forward zones resolved; dead code removed.
- **UNVERIFIED:** shape of `uci changes`; netifd on `set` of a zone network list.
- **Suggested commit:** `fix(segments): never drop other staged edits and keep LuCI options on edit`

## U-M10 (Medium/Low, C-55…C-60, C-77, parts of C-51/C-75): overview, fleet, health
- **Files:** src/lib/{update,timeSync,audit,fleet,meshSync,net,doctor}.ts; src/components/ApDetailPage.svelte; src/screens/{ConfigHealth,NetworkMap,Beacons}.svelte; tests/g4-fleet-health.test.ts (new)
- **What/why:** Gateway update held after a failed node update (override available); beacon clock/country sync aborts on failed reads; Config Health confirms what each fix changes and reports per-fix failures; Network Map poll single-flight with stale results dropped; failed beacon batch shown as unreachable; beacon removal reports a failed Gateway side; physical ports found by netifd type, not name; exec reply without a code is not success.
- **UNVERIFIED:** netifd `type`/`devtype` values; `rc init firewall reload`.
- **Suggested commit:** `fix(fleet): hold the Gateway after failed node updates and stop reporting failures as success`

## U-M11 (Medium/Low, C-64…C-70): firewall, VPN, bandwidth, devices, services
- **Files:** src/lib/{firewall,vpn,bandwidth,devices,parental,upnp,protection,qos}.ts; src/screens/{Firewall,PortForwarding,Dmz,Vpn,Devices}.svelte; src/components/DeviceDrawer.svelte; tests/g5-security-traffic.test.ts (new)
- **What/why:** rule reorder sends the full section order so Block/Parental rules keep their place; WireGuard import keeps PSK/DNS/all peers and never overwrites existing names; server rule uses real zones; download limits need a reservation and the .nft file is written only after the apply is confirmed; multi-MAC hosts survive; Wake-on-LAN uses the ACL'd absolute paths and the real LAN device; post-save reloads forced; service errors surfaced; QoS no `eth1` guess; adblock file name detected.
- **UNVERIFIED:** `.index` in `uci get`; `preshared_key`/`dns` option names; `uci order` semantics; adblock file name.
- **Suggested commit:** `fix(security): keep rule order, stop VPN overwrites and duplicate hosts, surface service errors`

## U-M12 (Medium/Low, C-74…C-79): system, software, USB, services
- **Files:** src/lib/{firmware,system,software,services,usb,monitor}.ts; src/screens/{Services,Software,Administration,SetupWizard,UsbApps,SystemLog,SpeedUptime}.svelte; tests/g6-system.test.ts (new)
- **What/why:** reboot overlay only after the call succeeds, fallback only when denied/missing; backup archive always removed from /tmp; apk names like `kmod-8021q` parsed correctly, a timed-out install confirmed from the package list; hostname/NTP/SSH port validated in the lib, SSH changes applied with rollback; LED night mode restores triggers; SMB share read-only by default with an explicit opt-in to writes; one crontab writer; log poll guard; service actions re-checked.
- **UNVERIFIED:** SSH confirm checks the web UI, not the SSH port; `flux_prev_*` LED options ignored by LuCI.
- **Suggested commit:** `fix(system): safe reboot/backup, correct apk parsing, validated system settings, read-only SMB by default`

## U-M13: integration of U-M7…U-M12
- **Files:** src/lib/i18n.ts (16 keys), src/app.css (`t-unknown` port tier), openwrt/files/usr/share/rpcd/acl.d/flux.json (`/etc/adblock/adblock.blocklist` read+write, **approved by the user 2026-12-15**), src/lib/system.ts + src/screens/Administration.svelte (hostname checked only when changed, so a LuCI name with `_` doesn't block a time-zone save), src/screens/Software.svelte ("Update Gateway anyway", Gateway only), src/components/SegmentWizard.svelte + src/screens/Segments.svelte (shadowed names removed), tests updated to the new contract: network-lan-wan (noresolv kept), user-fixes-1213 (WAN checks in lib), wireless-mesh-ap (per-radio scan results), devices-security + security-devices-vpn (absolute etherwake paths), segments-overhaul + g3 (pattern), g4 C-60 test rewritten (it could not fail), g6 + g4 tests added.
- **Verified (all units together):** every new test run against the pre-fix code in a scratch copy: all fail except 3 safety-net tests (C-28 revert x2, C-47 deletes still happen) whose fixes are covered by other tests; `npm test` 406/406; `npm run check` 0/0; lint ratchet clean for U-M7…U-M13 and the new test files; build:gz 489.3 KB; build:demo; headless tour 47/47 screens, no errors.
- **Suggested commit:** `chore(audit): integrate Phase 3 Medium/Low fixes (i18n, ACL, tests)`

## U-R1 (Phase 4): valibot and the checked-reply layer
- **Files:** package.json + package-lock.json (`valibot` 1.6.0 exact, MIT; the only runtime dependency; approved by the user 2026-12-15), src/lib/ubus.ts (`UBUS_MALFORMED = -2`), src/lib/schemas.ts (new: `UciSection`, `UciConfigReply`, `InterfaceStatus`/`InterfaceDump`, `ExecReply`, `FileReadReply`, `BoardInfo`, `parseReply`, `callChecked`, `getUciConfig`), tests/schemas.test.ts (new)
- **Why:** Phase 4 "one typed ubus/UCI layer with runtime-validated responses". Lenient by decision: unknown fields kept, missing optional fields defaulted, only a wrong overall shape fails as a readable `UbusError` (MALFORMED). No caller migrated yet (U-R2/U-R3), so the bundle is unchanged (489.3 KB gz).
- **Verified:** test failed first (missing export); `npm test` 409/409; `npm run check` 0/0; lint ratchet clean; `npm audit --omit=dev` 0; build:gz.
- **Suggested commit:** `feat(api): add valibot and schema-checked ubus replies`

## U-R2a (Phase 4): one exec helper; the six existing wrappers use it
- **Files:** src/lib/exec.ts (new: `execFile`, `execOk`, `execErrorText`), src/lib/{history,tailscale,devices,update,software,ubus}.ts, tests/exec.test.ts (new)
- **What/why:** one success rule for `file.exec` (only exit code 0; the reply is schema-checked). history.ts and tailscale.ts still counted a reply without a code as success (the C-75 bug class); devices/update/software already didn't. Firewall reload in `firewallApply` now also fails on a non-zero exit (was transport errors only). Wrapper signatures unchanged; `params` is sent only when given, so ACL matching is unchanged.
- **Verified:** tests failed first (module missing); `npm test` 412/412; `npm run check` 0/0; lint ratchet clean; build:gz 490.9 KB (+1.6 KB incl. valibot); build:demo.
- **Suggested commit:** `refactor(api): one file.exec helper with a single success rule`

## U-R2b (Phase 4): every remaining file.exec site uses exec.ts
- **Files:** src/lib/{usb,bandwidth,ddns,dualwan,system,vpn,repeater,services,wan,upnp,qos,firmware}.ts, src/screens/{SystemLog,Tailscale,Diagnostics}.svelte, tests/exec-sites.test.ts (new)
- **What/why:** 31 direct `file.exec` calls moved to `execFile`/`execOk`, so the whole app has one success rule (closes the C-79 residual). Fire-and-forget service reloads keep ignoring failures (unchanged). Now caught where a non-zero exit used to pass silently: firewall reload after a bandwidth limit, DDNS reload, mwan3 restart, firewall reload after joining an uplink (all already had warning/error text for this), `tailscale set`. Fail-safe where a missing exit code used to count as success: backup creation, settings restore, factory reset (stops with an error instead of carrying on). The backup archive in /tmp is now removed after every attempt, not only after a clean run. Diagnostics shows -1, not 0, when no exit status came back. A guard test fails on any new direct `file.exec` call.
- **Verified:** new tests fail on the pre-unit code and pass now; `npm test` 415/415; `npm run check` 0/0; lint ratchet clean; build:gz 490.8 KB; build:demo.
- **Suggested commit:** `refactor(api): route every file.exec call through exec.ts`

## U-R3a (Phase 4): schema-checked reads in net.ts
- **Files:** src/lib/schemas.ts, src/lib/net.ts, tests/schemas.test.ts, tests/net-schemas.test.ts (new)
- **What/why:** lenient field helpers in schemas.ts (num/str/bool/obj/list/dict/dictReply, uciStr/uciList) plus schemas for board, system info, interface dump, device status, wireless status, hostapd, iwinfo, host hints, DHCP leases, file read and log read. net.ts reads every reply through them (no `call<any>` left). A field with the wrong type now reads as empty. Before, it leaked through or crashed: a string `route` crashed getWan, `model: 42` reached the UI as a number, and a non-list DHCP6 lease field broke the whole client list. A reply that is not an object is now UbusError MALFORMED, not a silent "WAN down". In getClients a malformed batch entry counts as "no data from that source".
- **Verified:** 4 of the 5 new net tests fail on the pre-unit code (the default-route test pins existing behaviour and passes on both); `npm test` 422/422; `npm run check` 0/0; lint ratchet clean; build:gz 492.4 KB.
- **Suggested commit:** `refactor(net): validate router replies in net.ts with lenient valibot schemas`

## U-R3b (Phase 4): schema-checked reads in wireless.ts
- **Files:** src/lib/schemas.ts (numish, IwinfoFreqlist/TxpowerList/Info/Htmodes/Hwmodes/Countrylist), src/lib/wireless.ts, tests/wireless-schemas.test.ts (new)
- **What/why:** every `uci get wireless` and iwinfo read in wireless.ts goes through `getUciConfig`/`callChecked` (no `any` left in the file). Numbers that come as numeric strings (txpower, channel, mhz) are still read. Non-string hw/ht modes and country entries are dropped, where before they reached the UI as "5" or "7". A `uci get wireless` reply that is not an object is now UbusError MALFORMED instead of an empty radio list. iwinfo failures still fall back exactly as before (freqlist → [], caps → empty, health check → "not broadcasting").
- **Verified:** 3 of the 5 new tests fail on the pre-unit code (the other 2 pin existing behaviour); `npm test` 427/427; `npm run check` 0/0; lint ratchet clean; build:gz 492.5 KB; build:demo.
- **Suggested commit:** `refactor(wireless): validate uci and iwinfo replies with lenient valibot schemas`

## U-R3c (Phase 4): schema-checked reads in wan.ts, lan.ts, apMode.ts
- **Files:** src/lib/schemas.ts (UciSectionReply/getUciSection, InterfaceDump type, MeshStatus, MeshSnapshotReply, BoardJson, RcList, batchReply), src/lib/{wan,lan,apMode}.ts, tests/network-schemas.test.ts (new)
- **What/why:** no `call<any>` or `any` left in the three files. Fixed along the way:
  - A garbled `uci get network <wan>` or `network/dhcp lan` reply used to read as an empty section, so the WAN form showed a guessed "dhcp" and the LAN form showed invented defaults that a save would write (the C-04/C-05 rule). It now fails with MALFORMED.
  - `save_snapshot` answering with a non-object counted as a successful pre-Adopt backup. It now counts as a failed backup and nothing is changed.
  - A non-object entry in the DHCP lease list crashed the Active leases list. It is now skipped.
  - In loadApState, a malformed board.json or rc entry reads as "no data" (the default), not as "service disabled".
  - Mid-apply re-reads in the AP mode flows (network, wireless) now fail on a garbled reply instead of skipping their WAN-disable or uplink cleanup silently.
- **Verified:** 5 of the 8 new tests fail on the pre-unit code; `npm test` 435/435; `npm run check` 0/0; lint ratchet clean; build:gz 492.7 KB; build:demo.
- **Suggested commit:** `refactor(network): validate replies in wan, lan and apMode with lenient schemas`

## U-R3d (Phase 4): schema-checked reads in the system group (+ U-R3a regression fix)
- **Files:** src/lib/schemas.ts (numish moved up, optList, UciOptionReply/getUciOption, readFileText, FileStat, Timezones, ClockReply, UciChanges, ServiceList, MeshNode(s), parseOrNull, BoardJson.led, BoardInfo builddate, SystemInfo storage, RcList start), src/lib/{system,update,firmware,software,services,timeSync,history,usb,upnp,capabilities}.ts, src/lib/lan.ts (one line), tests/system-schemas.test.ts (new)
- **What/why:** no `call<any>` left in these files. Plain-code `any` (catch clauses, vnstat/nlbw JSON, LED tree builders) is left for U-R6.
- **Fix of a U-R3a regression:** the device-status schema filled a missing `bridge-members` with `[]`, so the client topology scope (clients.ts) counted every device as a bridge, and the LED device list labelled every port "Bridge". Now `optList` keeps a missing field missing. Not caught by the existing suite; the new test fails on the pre-unit schemas.
- **Fixed along the way:** editCrontab used to treat a garbled crontab read as an empty file and then overwrote the crontab with only the edited lines. It now aborts. In readRouterTimeState, a non-numeric clock field falls through to the next clock source instead of reading as "clock unset".
- **Verified:** 3 of the 5 new tests fail on the pre-unit code; `npm test` 440/440; `npm run check` 0/0; lint ratchet clean; build:gz 492.8 KB; build:demo.
- **Suggested commit:** `refactor(system): validate replies in system-group libraries; fix bridge detection from device status`

## U-R3e (Phase 4): schema-checked reads in firewall, VPN, protection, guest, IoT
- **Files:** src/lib/schemas.ts (noUci, optStr), src/lib/{firewall,vpn,protection,guest,iot,wifiNetTx}.ts, tests/security-schemas.test.ts (new)
- **What/why:** every `uci get`, interface dump and file read in these files is checked (no `call<any>` left, and `Object.entries<any>` is gone from the touched loops). UCI options shown as text are now always strings (a numeric option used to reach the UI as a number). A garbled firewall reply used to show as "no rules / no port forwards" and now fails with MALFORMED. A file-read reply without text no longer shows as "[object Object]" in the adblock lists. `readUciValues` (wifiNetTx) keeps its NOT_FOUND → {} rule.
- **Verified:** all 4 new tests fail on the pre-unit code; `npm test` 444/444; `npm run check` 0/0; lint ratchet clean; build:gz 492.8 KB; build:demo.
- **Suggested commit:** `refactor(security): validate replies in firewall, vpn, protection, guest and iot`

## U-R3f (Phase 4): schema-checked reads in fleet, mesh, monitor, audit, repeater
- **Files:** src/lib/schemas.ts (MeshStatus fields, MeshInfo, MeshActionReply, MeshNode fields, FluxClients, Monitor* schemas, IwinfoScan), src/lib/{fleet,monitor,audit,controlPlacement,repeater,meshSync,meshMembership,net,clients}.ts, tests/fleet-schemas.test.ts (new), AUDIT/TECH_DEBT.md (1 row)
- **What/why:** every flux.mesh, flux.monitor, flux.clients, iwinfo scan, uci and interface read in these files is checked (no `call<any>` or untyped `.data as` casts left). net.ts no longer casts the flux.clients batch entry (a U-R3a leftover).
- **Fixed along the way:**
  - A garbled `uci get wireless` in readGatewayMainWifiProfile used to yield an empty profile. It now fails (the C-52 rule: never sync an empty profile).
  - A garbled `flux.mesh leave` reply used to count as "left". It now falls back to polling the beacon's role, as a lost reply already did.
  - An unknown preferredBackend from flux.monitor reads as null instead of leaking through the type.
  - A non-numeric probe latency reads as null, not NaN.
  - One malformed iwinfo scan entry used to abort that radio's whole scan. Now only that entry is skipped.
- **Verified:** all 4 new tests fail on the pre-unit code; `npm test` 448/448; `npm run check` 0/0; lint ratchet clean; build:gz 493.1 KB; build:demo.
- **Suggested commit:** `refactor(mesh): validate fleet, mesh, monitor and scan replies with lenient schemas`

## U-R3g (Phase 4): last unchecked reply reads + guard test
- **Files:** src/lib/schemas.ts (optional unknown keys, MonitorStatus.available, MeshActionReply.profile_rev), src/lib/{qos,dualwan,ddns,ipv6,segments,parental,bandwidth,devices,net,fleet,monitor}.ts, src/screens/{SystemLog,ChannelScanner,NetworkMap,Administration}.svelte, src/components/ApDetailPage.svelte, tests/screens-schemas.test.ts + tests/typed-replies-guard.test.ts (new), tests/fleet-devices.test.ts (one assertion)
- **What/why:** the last raw reply reads are gone: `call<any>` 150 → 0, and no `.data as any` / `(r as any)?.values` remain outside the mock. A new guard test fails on any new one. `normEvent`/`normSpeed` are exported so NetworkMap no longer renders raw monitor events. Fixed along the way:
  - A garbled config reply in the Segments loader used to read as "no segments" (C-50). It now fails.
  - A garbled mwan3 reply used to show as an empty Dual WAN setup (C-17). It now fails.
  - `pickWirelessStatus` passed a non-object reply through as a radio map. It now reads as "no radios".
  - Keys typed `v.unknown()` were required by valibot, so a monitor status without `available` failed to parse. They are now optional.
  - set_mode answering with a non-object no longer counts as success.
- **Test change:** fleet-devices' pickWirelessStatus test compared the raw object. Parsed replies add defaulted fields, so it now asserts the fields callers read (same fallback behaviour).
- **Verified:** all 4 new behaviour tests and the guard fail on the pre-unit code; `npm test` 453/453; `npm run check` 0/0; lint ratchet clean; build:gz 493.1 KB; build:demo.
- **Suggested commit:** `refactor(api): remove the last unchecked router reply reads; add a guard test`

## U-R4a (Phase 4): one defaults module for addresses and timeouts
- **Files:** src/lib/defaults.ts (new), tests/defaults-guard.test.ts (new), 9 files switched to it (list = files under AUDIT/.backup/U-R4a).
- **What/why:** fallback and example addresses (OpenWrt factory LAN 192.168.1.1, AP suggestions, the /24 netmask, segment and WireGuard defaults, public resolvers, RFC 5737 placeholders) and router-call timeouts/poll intervals now come from one module, with **identical values** (no behaviour change). `DEFAULT_TRACK_IPS`, `DNS_ONLY_IPS`, `DEFAULT_LAN_IP` and `DNS_PRESETS` keep their old exports.
- **Not moved, by decision:** protocol constants (0.0.0.0, 0.0.0.0/0, 127.0.0.1, port/VLAN ranges), cosmetic UI delays (clock ticks, "copied" flags, object-URL revokes, toast durations), user-facing labels such as "Cloudflare (1.1.1.1)" (i18n, Phase 5).
- **Guard:** the new test fails on any quoted IPv4 literal (comments and protocol constants excepted) or numeric `timeoutMs`/callBatch timeout outside defaults.ts. Before this unit: 111 IP literal lines and 23 numeric timeouts.
- **Verified:** `npm test` 456/456; `npm run check` 0/0; lint ratchet clean; build:gz 495.2 KB (+2.1 KB: shared-chunk imports); build:demo.
- **Suggested commit:** `refactor: move fallback addresses and router timeouts into src/lib/defaults.ts`

## U-R4b (Phase 4): hex colours → design tokens
- **Files:** src/app.css (tokens: --band-5/24/6/wired/other/beacon, --qr-bg/--qr-ink, --on-crit, --accent-text/--accent-text-soft), src/lib/net.ts (bandStroke → var(--band-*)), src/App.svelte, src/components/{WanSpeedGraph,QrCode,Topbar,TagInput,SegmentPortMap,SegmentWizard,ApDetailPage}.svelte, src/screens/{Segments,Devices,TrafficMonitor,Lan,Software,NetworkMap}.svelte, tests/colour-tokens-guard.test.ts (new)
- **What/why:** 27 hex colours in components/screens/lib → 0. Light theme renders identically (every new token has the old value). Dead `var(--x, #hex)` and `|| '#hex'` fallbacks removed (app.css loads first in main.ts and always defines them).
- **Intended visual change, dark theme only:** five spots used light-theme hex values in dark mode too, and now follow the dark tokens like the rest of the app:
  - Network Map beacon ring/icon: --warn/--good.
  - Network Map client-count dot: --accent.
  - Segment port-map "on" option and wizard step number: --on-accent, same as .btn.primary.
- **Guard:** the new test fails on any hex colour outside app.css, and checks that every band colour is a defined token.
- **Verified:** `npm test` 458/458; `npm run check` 0/0; lint ratchet clean; build:gz 495.3 KB; build:demo. **UNVERIFIED:** dark-theme screenshots of Network Map/Segments not taken. Check them in the U-R5 tour.
- **Suggested commit:** `refactor(ui): replace hardcoded hex colours with app.css tokens`

## U-R4c (Phase 4): no assumed radio name; lockout-path names kept on purpose
- **Files:** src/lib/wireless.ts (loadCountryList: `device` required, no iwinfo call without a radio), src/screens/{Wireless,SetupWizard}.svelte (no `'radio0'` fallback), tests/radio-name-fallback.test.ts (new), AUDIT/TECH_DEBT.md (C-22/C-37/C-51/C-60 rows updated)
- **What/why:** the country list no longer asks iwinfo about a `radio0` that may not exist. With no radio it returns the built-in list straight away (the same list as before).
- **Deliberately not changed:** `wan`/`wan6` in the AP-mode switch (C-22) and `lan` as the management interface for VLAN migration (C-51). Both are lockout paths: changing the names they resolve to changes which interfaces get disabled or migrated. That needs HIL rows (Phase 7), so they stay as TECH_DEBT with a concrete fix. The `eth0`/`wan` uplink seeds in the fleet client scope (C-60) are also left; the fix is in TECH_DEBT. OpenWrt's standard section/zone names (`lan`, `wan`, `br-lan`, ~200 sites) are configuration conventions, not fallbacks, and are out of U-R4's scope.
- **Verified:** the new test fails on the pre-unit code; `npm test` 460/460; `npm run check` 0/0; lint ratchet clean; build:gz 495.2 KB; build:demo.
- **Suggested commit:** `fix(wireless): do not assume radio0 when no radio is configured`

## U-R5a (Phase 4): split ApDetailPage (2562 lines) into 25 runes components
- **Files:** src/components/ApDetailPage.svelte (runes, 277 lines); new src/components/apDetail/*.svelte (24 parts: header, login form, mode switch, Overview/Clients/Wi-Fi/LAN & WAN/Firewall/VPN/Software/Admin/Logs tabs, radio panel + band SSIDs + advanced settings, shared SSIDs, Guest and IoT panels with their create forms, self-update, package list; largest 298 lines), src/components/WifiQrModal.svelte (reusable QR modal); new src/lib/apDetailTabs.ts (tab list, `tabForMode`, LuCI map), src/lib/apWifi.ts (`ssidProblem`, `radioSsidsProblem`, `radioDirty`, `ssidsOnEveryRadio`), src/lib/errors.ts (`errorText`); tests/ap-detail-helpers.test.ts (new), tests/helpers/source.ts (new: source-scan tests read a split component plus its parts); tests/{node-names,action-buttons,g4-fleet-health,user-fixes-1213,ui-keyboard}.test.ts read through it, and three regexes allow Prettier's line wrapping (same assertions). Backup: AUDIT/.backup/U-R5a.
- **What/why:** components under ~300 lines; logic in tested lib helpers. Tabs load themselves on mount and on a reload token the page bumps after mutations or a re-click of the active tab; tab content is keyed by beacon ip|mode. All `catch (e: any)` → `errorText(e, …)`; every `{#each}` keyed; no `any` left in the page.
- **Behaviour notes:** the login form is keyed by beacon, so switching beacons also clears a typed password (small improvement). After a mutation the busy flag clears before the background reload finishes (before, it waited). The update check still runs after the package list (apk lock).
- **Verified:** tour of 18 views (adopted/monitored × each tab, dark, mobile) and 11 interactions (Add SSID, 5 GHz, All Bands, Advanced, Share QR, Guest, IoT, mode modal, package search, reboot modal, adopted 5 GHz) against a build of the pre-unit file: identical page text, pixel differences only in clock times and a blurred topbar behind modals; 0 console problems. `npm test` 468/468; `npm run check` 0/0; ESLint 0 on all new files, ratchet clean; build:gz 497.3 KB; build:demo.
- **Suggested commit:** `refactor(beacons): split ApDetailPage into runes tab components with tested helpers`

## U-UI-speedlabel: Overview Internet card says "Speed & Uptime" (user request)
- **Files:** src/screens/NetworkMap.svelte:1000, tests/speed-uptime-label.test.ts (new). Backup: AUDIT/.backup/U-UI-speedlabel.
- **What/why:** the Internet card's link read "Downtime & Speed Log"; it now uses the screen's name, "Speed & Uptime", like the nav and the other links (uniform naming).
- **Verified:** the test fails on the backup and passes now; lint ratchet clean; full suite above.
- **Suggested commit:** `fix(overview): name the Internet card link "Speed & Uptime"`

## U-R5b (Phase 4): split Beacons.svelte (1763 lines) into runes components and tested lib helpers
- **Files:** src/screens/Beacons.svelte (runes, 312 lines); new src/components/beacons/: BeaconsManageView (side list + ApDetailPage), BeaconsAddRouter + BeaconsPairingCodes (Gateway: pairing mode, Join code, PIN / sync key, NTP), BeaconsStandalone (become Gateway, join panel), BeaconsJoinModal (313 lines) + BeaconsJoinChoose / BeaconsMonitorIp / BeaconsAdoptForm / BeaconsJoinActions, BeaconsList, BeaconsRemoveModal, BeaconsInfoPanel; new src/lib/beaconsView.ts (reply types, IP suggestions, labels, sync state, status chips, node signature, join prefill, pasted-secret cleanup, `BEACONS_POLL_MS`), src/lib/beaconsJoin.ts (pure join checks: secret, Monitored-AP IP plan, Adopt review/address/network-change), src/lib/beaconsJoinRun.ts (preview, Monitor join, Adopt join; injectable deps), src/lib/beaconsLive.ts (live names from signed-in peers; injectable deps); tests/beacons-helpers.test.ts (new, 18 tests); tests/helpers/source.ts (a split component reads with its parts folder and the lib files that took its code); tests/{mesh-membership,plugins-mesh,security-hardening,ui-keyboard,user-fixes-1213}.test.ts read through it, and regexes for `$:`/`on:click` and Prettier-wrapped markup now match the runes form (same assertions). Backup: AUDIT/.backup/U-R5b.
- **What/why:** components ~300 lines or less, logic in tested lib helpers. The lockout-capable steps (Monitored-AP LAN move with `uci apply` rollback 90 s; Wired-AP conversion under rollback) moved unchanged into beaconsJoinRun.ts and are now covered by tests that record every ubus call, the rollback timer and the confirm address. No `any`, every `{#each}` keyed.
- **Behaviour notes:** state that must survive opening Manage (Add expanded, pairing mode, sync key, code countdown/ticker) stays in the page. The Show PIN / Show sync key toggles and the admin-password field now reset to hidden/empty after Manage → back (they persisted before; safer). `load()` no longer pre-fills the Adopt form: the join dialog always re-fills it from the preview or this router's LAN before opening, so the old pre-fill was never shown. The join dialog is rendered only on a standalone router (the only place it can open).
- **Verified:** tours on four demo builds (mock started as Gateway, standalone, Adopted AP, Monitored AP: 16 views incl. Add/PIN, Remove, Update, Leave, dark, mobile) plus 11 interactions (Manage, switching beacons in Manage, Automatic pairing, Sync now, join dialog with a real FM3 code: choose / Adopt / Adopt with a conflicting IP / Monitor IP conflict / Cancel back, wrong PIN) against builds of the pre-unit file: identical page text; pixel differences only in the per-build random Join code (also blurred behind dialogs) and the topbar clock; 0 console problems. `npm test` 488/488; `npm run check` 0/0; ESLint 0 on new files, ratchet clean; build:gz 499.7 KB; build:demo. New lib tests cannot run on the pre-unit code (modules did not exist).
- **Suggested commit:** `refactor(beacons): split Beacons screen into runes components; join steps into tested lib`

## U-R5c (Phase 4): split NetworkMap.svelte (Overview, 1110 lines) into runes components and tested lib helpers
- **Files:** src/screens/NetworkMap.svelte (runes, 357 lines: load/poll/snapshot/wiring; most of the length is Prettier one-prop-per-line); new src/components/overview/: OverviewStatusCards (Internet, Wi-Fi, Devices, Speed), OverviewSecurityHealth, OverviewSystemCard (owns the router clock tick), OverviewPorts (pager + node ports via the node's own session), OverviewTopology (SVG, hub expand), OverviewDetail (router / Internet / device / node; explicit public-IP lookup), OverviewDevices (table + search); new src/lib/overview.ts (client merge, labels, meterTone, speedTestAgo, activeDnsServers, filterClients, deviceBadges, fleetView incl. port pages and role classes, topology geometry, OverviewSnapshot type, poll/snapshot constants) and src/lib/overviewLoad.ts (`fetchOverview('initial' | 'poll' | 'manual')` with injectable deps, `loadLimitsFor`); tests/overview-helpers.test.ts (new, 10 tests); tests/helpers/source.ts (NetworkMap split parts); source-scan tests read the screen through readSource and match the runes form (same assertions): devices-security, node-names, overview-health, overview-live, plugins-mesh, port-view, security-hardening, speed-uptime-label, ui-keyboard, ui-loading. Backup: AUDIT/.backup/U-R5c.
- **What/why:** components ~300 lines or less, logic in tested lib helpers. The first load, the 5 s light poll and manual Refresh now share one loader with per-kind fallbacks (initial: board/system/WAN/clients must answer; poll: last good values, board + every node only on every 12th poll; manual: everything, fleet error not masked), all unchanged and now unit-tested. Single-flight poll, stale-result drop (`refreshSeq`) and timer cleanup unchanged. No `any` (the snapshot is now typed), every `{#each}` keyed.
- **Behaviour notes:** the ports pager clamps its index with `$derived` (a router that leaves the fleet shows page 1; the index is not reset, so it returns to that router if it comes back). Collapsing an expanded hub whose group emptied is done by OverviewTopology itself (manual Refresh no longer does it separately; same result). The session snapshot keeps limits as one LimitMaps object. The C-58 module-level snapshot stays in `<script module>` (U-R7).
- **Verified:** tours on four demo builds (mock as Gateway, standalone, Adopted AP, Monitored AP) × 15 views (light, dark, 390 px, hub expand, Beacons hub, node select, Internet click + Enter key, ports next/prev, search hit/miss, Refresh, device row, revisit from snapshot) + 9 full-height views, against builds of the pre-unit file: identical page text except the random mock live speed and the clock; pixels identical except the live speed graph, clock and one focus-ring antialias; 0 console problems. `npm test` 498/498; `npm run check` 0/0; ESLint 0 on new files, ratchet clean; Prettier clean; build:gz 500.8 KB (+1.1 KB); build:demo OK.
- **Suggested commit:** `refactor(overview): split Overview screen into runes components; logic into tested lib`

## U-R5d (Phase 4): split SegmentWizard.svelte (976 lines) into step components and tested lib helpers
- **Files:** src/components/SegmentWizard.svelte (dialog shell, steps, footer; 477 lines, of which ~250 CSS for the dialog and the form classes its steps share); new src/components/segmentWizard/: SwPurposeStep, SwWifiSection, SwPortsSection, SwNetworkSettings, SwAccessRules, SwReviewStep (each owns its scoped CSS); new src/lib/segmentWizard.ts (STEPS, presets, initial form, preset patch, SSID add / band toggle, radio counts when editing, validateWizard, step errors, connected / moved devices, review rows, buildWizardOps) and src/lib/segmentWizardRun.ts (stagePreview, applySegmentWizard with injectable deps, `SEGMENT_ROLLBACK_SEC` = 60); tests/segment-wizard-helpers.test.ts (new, 9 tests incl. the apply flow step by step); tests/segment-wizard-failure.test.ts guards the lib flow; tests/helpers/source.ts (wizard split parts); g3-segments, segments-overhaul, swconfig-2512-layout read the wizard through readSource (same assertions; unused imports removed). Backup: AUDIT/.backup/U-R5d.
- **What/why:** components ~300 lines of logic/markup or less, logic in tested lib helpers. The lockout-capable apply (foreign-edit check, fresh re-read + re-validate (C-48), stage, `uci apply` rollback 60 s, refresh on keep and on automatic revert (C-45), discard of a partial batch on any failure (C-43), never discarding others' edits (C-44)) moved unchanged into segmentWizardRun.ts and is now covered by tests that record every step. `Object.values<any>` removed (typed radio-count helper); every `{#each}` keyed.
- **CSS note:** form classes shared by several steps stay in the dialog as `:global(.sw-dialog …)`, which keeps the original specificity (a first try with `.sw-dialog :global(…)` raised it and changed the dark-mode select background, caught by the pixel diff); `>` child selectors keep them off PasswordInput / TagInput / Help internals, as the old scoped rules did.
- **Verified:** tour on demo builds of the pre-unit and new wizard, 19 views (Segments list, new wizard, Cameras preset, Connect step, add SSID, both advanced blocks open, band toggle, port picker, Review, Technical Details staged diff, empty name, 60-char name, invalid router address, Edit, Edit → Review, 390 px, dark, Create & apply → confirm, Cancel): identical page text; pixels identical except the topbar status-dot pulse; 0 console problems. `npm test` 507/507; `npm run check` 0/0; ESLint 0 on new files, ratchet clean; Prettier clean; build:gz 501.6 KB (+0.8 KB); build:demo OK.
- **Suggested commit:** `refactor(segments): split segment wizard into step components; apply flow into tested lib`

## U-R5e (Phase 4): split Wireless.svelte (928 lines) into runes components and tested lib helpers
- **Files:** src/screens/Wireless.svelte (runes; load, apply, rollback confirm, unsaved guard, band tabs, dialogs; 390 lines); new src/components/wireless/: WifiBandPanel (radio toggle, SSID sub-tabs, footer), WifiSsidFields (name, network, on/hidden, security, password), WifiFrequency (Mode/Channel/Width, was duplicated), WifiRadioAdvanced (country, transmit power, was duplicated; per-SSID rows as children), WifiSsidAccess (802.11r, WMM, isolation, MAC filter), WifiAddSsid (+ Add SSID dialog), WifiAllBands (create on all bands), WifiSharedList (shared list + QR / edit / delete dialogs); new src/lib/wirelessView.ts (shared SSIDs, name collisions, band SSID check, transmit power check, risk input, uplink warning, MAC list input, 6 GHz default security, managed-by-Gateway, LuCI map rows) and src/lib/wirelessRun.ts (preflight before Apply, broadcast check, Adopted AP sync; injectable deps); tests/wireless-view.test.ts (new, 12 tests); tests/helpers/source.ts (Wireless split parts). Backup: AUDIT/.backup/U-R5e.
- **What/why:** components ≤ ~300 lines, logic in tested lib helpers, every `{#each}` keyed, no `any` (`catch (e: unknown)`). Lockout path unchanged: same validation before any router read, same management-path warnings + confirm dialog, `saveWireless` + rollback confirm, broadcast check, Adopted AP sync only on keep. Transmit power max now read with `.at(-1)` (same value).
- **Behaviour note:** the All Bands "create" form is remounted when leaving the tab, so a changed Security choice there (with no name or password typed) resets to WPA2/WPA3 on return; the unsaved guard already discarded name/password on leave.
- **Verified:** tour on mock builds of the pre-unit and new screen, Gateway and Adopted AP roles, 37 views each (bands, All Bands, name collision, create/edit/QR/delete shared, SSID sub-tab, advanced, MAC add/invalid/remove/revert, rename, empty name, Mode/Channel/Width, transmit power, country, radio off, hide, security, Apply with/without management warning, unsaved guard + discard, Add SSID incl. 6 GHz and create, QR, delete, 390 px, dark): identical page text; pixels identical except the topbar status-dot pulse; 0 console problems. `npm test` 519/519; `npm run check` 0/0; ESLint 0 on new files, ratchet clean; Prettier clean; build:gz 502.5 KB (+0.9 KB); build:demo OK.
- **Suggested commit:** `refactor(wireless): split Wi-Fi screen into runes components; checks and sync flows into tested lib`

## U-R5f (Phase 4): split Lan.svelte (827 lines) into runes tab components and tested lib helpers
- **Files:** src/screens/Lan.svelte (runes; load, LAN apply with review + rollback, interface actions, DNS save, unsaved guard, tabs; 422 lines, ~310 script); new src/components/lan/: LanIpTab (address, mask, DHCP pool octets, lease presets, Option 6; ip-split / seg-inline CSS), LanIfacesTab (table + cards, one action snippet), LanLeasesTab (search + Make static), LanDnsTab (dnsmasq options, hostnames, CNAMEs), LanPortsRoutesTab (read-only port map, static routes), LanApplyConfirm (review dialog); new src/lib/lanView.ts (lease presets/matching, lease search, route interface list, form check, change list, interface button guard, pool inputs from config, LuCI rows per tab, draft types) and src/lib/lanRun.ts (page load with fallbacks, preflight warnings; injectable deps); tests/lan-view.test.ts (new, 10 tests); tests/helpers/source.ts (Lan split parts); g1-network + segments-overhaul read Lan through readSource; user-fixes-1213 DnsPresetPicker regex allows line breaks. Backup: AUDIT/.backup/U-R5f.
- **What/why:** components ≤ ~300 lines, logic in tested lib helpers, every `{#each}` keyed, no `any`. Lockout path unchanged: same form check, pool sync, `assessLanRisk` + foreign-edit warning, review/confirm dialog, `saveLan` + 120 s rollback with newIp hand-off, re-read on keep/revert; Restart is still refused on the interface the browser uses and Stop asks first (`ifaceActionGate`, now unit-tested). Typed hostname/CNAME/route drafts stay in the page so they survive tab switches, as before.
- **Verified:** tour on mock builds of the pre-unit and new screen, Gateway and Adopted AP roles, 38 views each (all tabs, lease search, DNS advanced, ports, address/mask edits incl. invalid, pool From/To incl. invalid, lease preset, DHCP off, Apply review / lockout confirm / apply / invalid, unsaved guard, interface Stop/Restart, Make static, hostname invalid/add, CNAME add, draft kept across tabs, DNS save + dirty guard, route invalid/add, draft kept, 390 px tabs, dark incl. invalid pool): identical page text except rollback countdown seconds; pixels identical except the topbar status-dot pulse and that countdown; 0 console problems. `npm test` 540/540 (with U-R5g files present); `npm run check` 0/0; ESLint 0 on new files, ratchet clean; Prettier clean.
- **Suggested commit:** `refactor(lan): split LAN screen into runes tab components; checks and load into tested lib`

## U-R5g (Phase 4): split Devices.svelte (810 lines) into runes components and tested lib helpers; static IP draft fix
- **Files:** src/screens/Devices.svelte (runes; typed session snapshot, load/poll, filter wiring, action wrappers; 532 lines, ~325 script, rest Prettier-expanded markup); new src/components/devices/: DevicesTable (table/cards, rename, static IP, block, kick, wake; table CSS), DeviceFilterBars (AP / connection pills; pill CSS), DevicesUnlockModal, DevicesAddModal; new src/lib/devicesView.ts (status filter, Wi-Fi bands, connection and AP pills with counts, pill toggle/prune, search, draft IPs across polls) and src/lib/devicesRun.ts (reserve, remove reservation, rename, block/unblock, wake, kick: owning router, gate refusal, toasts; injectable deps); tests/devices-view.test.ts (new, 12 tests); tests/helpers/source.ts (Devices split parts); g5-security-traffic forced-reload check follows the new flow; user-fixes-1213 sign-in banner regex allows line breaks. Backup: AUDIT/.backup/U-R5g (Devices.svelte rebuilt from U-R4b's backup plus U-R4b's one colour line, as the backup was taken after the rewrite started; its line count and sampled lines match the pre-unit file).
- **Fix (found by the tour):** the Static IP field was `bind:value` on the per-render copy of the row that carries the live AP name, so on an online device a typed address snapped back to the saved one, Save stayed disabled, an invalid entry gave no error and the next poll dropped it. The field now writes into the page's own rows (`setDraftIp`), so the typed address stays (also across the 10 s poll), Save enables, invalid input is refused with a toast and Save stores it. Regression test in tests/devices-view.test.ts.
- **What/why:** components ≤ ~300 lines, logic in tested lib helpers, every `{#each}` keyed, no `any` (typed snapshot, `catch (e: unknown)`). Router behaviour unchanged: same owning-router choice and gate refusal before any request, forced reload after every save (C-67 sequence guard kept), kick on the AP hosting the device.
- **Verified:** tour on mock builds of the pre-unit and new screen, Gateway and Adopted AP roles, 36 views each (status tabs, search incl. none, Wired / band / AP pills incl. All and offline reset, rename / save / cancel, reserve, block, wake, kick, row click → drawer, add static incl. invalid, sign-in dialog, advanced, 390 px, dark + pills): identical page text and pixels except the topbar status-dot pulse; 0 console problems. Static IP probe (reserve, type, 12.5 s poll, invalid, save, delete) on both builds: differs only by the fix above. `npm test` 541/541; `npm run check` 0/0; ESLint 0 on new files, ratchet clean; Prettier clean.
- **Suggested commit:** `refactor(devices): split Devices screen into runes components; filters and actions into tested lib` and `fix(devices): keep a typed static IP on online devices`

## U-R5h (Phase 4): split Software.svelte (794 lines) into runes components and tested lib helpers
- **Files:** src/screens/Software.svelte (runes; package load/install/remove, fleet update run, beacon sign-in, self-update; 552 lines, mostly Prettier-expanded markup); new src/components/software/: FleetUpdateTable (router selection + per-router status), SelfUpdateStatus, FeatureApps (app grid), PackageList (search + list), BeaconSignInModal; new src/lib/softwareView.ts (`MIN_INSTALL_FREE_KB`, package filter, installed sets, role label, checked-ago text, short version, beacons-first order, sign-in need, selection from per-router choices, runnable-after-sign-in, fleet outcome incl. the held Gateway (C-55)); tests/software-view.test.ts (new, 5 tests); tests/helpers/source.ts (Software split parts); g4-fleet-health reads through readSource (unused import removed); g6-system / ui-keyboard / overview-live regexes allow Prettier wrapping (same assertions). Backup: AUDIT/.backup/U-R5h.
- **What/why:** components ≤ ~300 lines, logic in tested lib helpers, every `{#each}` keyed, no `any`. Fleet run order (beacons first, Gateway last and held on beacon failure) unchanged and now unit-tested. Selection is derived from a per-router choices record instead of an effect writing a Set (svelte/prefer-writable-derived): a router that loses its update and later gets one again comes back with the user's last choice instead of checked.
- **Verified:** tour on mock builds of the pre-unit and new screen, Gateway and Adopted AP roles, 30 views each (search incl. none/feed, install feed/app, log clear, feed refresh, remove + confirm, open app, router checkboxes one/all/header partial, Gateway only, row update, sign-in empty/ok/skip, run on nodes, check, self-update, 390 px incl. sign-in, dark): identical script results, page text and pixels (status dot masked); 0 console problems.
- **Suggested commit:** `refactor(software): split Software screen into runes components; fleet update rules into tested lib`

## U-R5i (Phase 4): split DeviceDrawer.svelte (637 lines) into runes sections and tested lib helpers
- **Files:** src/components/DeviceDrawer.svelte (runes; open/close, Escape, drafts, save flows; 472 lines, ~150 CSS shared by the sections as `:global(.drawer …)`); new src/components/drawer/: DrawerSummary, DrawerAddress (name + static IP, Enter saves), DrawerBandwidth, DrawerParental (day pills), DrawerActions (block / kick / wake / pause); new src/lib/deviceDrawer.ts (day pills, drawer row, initial draft IP, bandwidth draft/key/check incl. `bwSaveCheck` (C-66: the limit targets the reserved IP only), parental draft/key/day toggle/plan); tests/device-drawer.test.ts (new, 7 tests); tests/helpers/source.ts (drawer split parts); ui-keyboard Enter-key regexes allow wrapping; the g5-security-traffic C-66 check is now behavioural (bwSaveCheck) plus a lib source check. Backup: AUDIT/.backup/U-R5i.
- **What/why:** components ≤ ~300 lines, logic in tested lib helpers, every `{#each}` keyed, no `any`. The inspected-device `$effect` reads the store and untracks the rest, so a poll does not reset typed drafts (as before).
- **Verified:** tour on mock builds of the pre-unit and new drawer, Gateway and Adopted AP roles, 39 views each (11 rows, rename, static IP typed/invalid/save, unreserve + confirm, bandwidth on/empty/save/no reservation/remove, parental on/day/no days/same times/save, pause/resume, block, kick, wake, parental page link, Escape, backdrop, close, 390 px, dark incl. parental): identical script results, page text and pixels (status dot masked); 0 console problems.
- **Suggested commit:** `refactor(devices): split device drawer into runes sections; drafts and checks into tested lib`

## U-R5j (Phase 4): split SpeedUptime.svelte (632 lines) into runes components and a tested lib
- **Files:** src/screens/SpeedUptime.svelte (runes; 375 lines); new src/components/speed/: SpeedSummaryCards, SpeedEngineControls, SpeedResults, SpeedChart, MonitorSettings, DowntimeLog; new src/lib/speedUptimeView.ts; tests/speed-uptime-view.test.ts (new, 5 tests); tests/helpers/source.ts (split parts); monitor and ui-loading source scans use readSource. Backup: AUDIT/.backup/U-R5j.
- **What/why:** components ≤ ~300 lines, logic in tested lib helpers, every `{#each}` keyed, no `any`.
- **Verified:** tour on mock builds of the pre-unit and new page, Gateway and Adopted AP roles, 24 views each (engines, presets, run, DNS warning, iperf blank, probe on/interval, cron hourly/weekly, save, clear speed/downtime, guard, 390 px, dark): identical script results; page text differs only in mock timestamps (relative to now) and random mock speeds; pixel differences only in those numbers (e.g. 607 px on the main view); 0 console problems.
- **Suggested commit:** `refactor(speed): split Speed & Uptime into runes components; view rules into tested lib`

## U-R5k (Phase 4): split ParentalControls.svelte (624 lines) into runes components and a tested lib
- **Files:** src/screens/ParentalControls.svelte (runes; 548 lines after Prettier, of which ~40 CSS); new src/components/parental/: ParentalDeviceList, ParentalDeviceHead, ParentalSchedule, ParentalBandwidth; new src/lib/parentalView.ts (client merge/sort/filter, target matching, bandwidth target IP); tests/parental-view.test.ts (new, 5 tests); tests/helpers/source.ts (split parts); ui-keyboard source scans use readSource. Backup: AUDIT/.backup/U-R5k.
- **What/why:** logic in tested lib helpers, markup in components, every `{#each}` keyed, no `any`. The screen keeps the per-router change runner and the unsaved guard.
- **Verified:** tour on mock builds of the pre-unit and new page, Gateway and Adopted AP roles, 31 views each: identical script results, page text and pixels (status dot masked); 0 console problems.
- **Suggested commit:** `refactor(parental): split Parental Controls into runes components; list rules into tested lib`

## U-R5l (Phase 4): split Segments.svelte (617 lines) into runes components and tested libs
- **Files:** src/screens/Segments.svelte (408); src/components/segments/{SegmentCard,SegmentDeleteModal,SegmentQuickTemplates}; src/lib/segmentsView.ts, src/lib/segmentsRun.ts; tests/segments-run.test.ts (new); tests/{g3-segments,segments-overhaul,swconfig-2512-layout,ui-keyboard}.test.ts via readSource; tests/helpers/source.ts. Backup: AUDIT/.backup/U-R5l.
- **What/why:** logic moved into tested lib helpers, markup into components, runes, every `{#each}` keyed, source-scan tests read through `readSource` (same assertions).
- **Verified:** before/after tour on mock builds, Gateway + Adopted AP, 14 views each: identical script results, text and pixels; 0 console problems.
- **Suggested commit:** `refactor(segments): split Segments into runes components; rules into tested libs`

## U-R5m (Phase 4): split Leds.svelte (571 lines) into runes components; fix typed netdev interval
- **Files:** src/screens/Leds.svelte (323); src/components/leds/{LedAddForm,LedCard,LedModeDropdown}; src/lib/ledsView.ts; tests/leds-view.test.ts (new, incl. regression); tests/ui-keyboard.test.ts via readSource. Backup: AUDIT/.backup/U-R5m.
- **What/why:** logic moved into tested lib helpers, markup into components, runes, every `{#each}` keyed, source-scan tests read through `readSource` (same assertions). **Bug fix:** typing in the netdev blink-interval number field made validation throw (`i.trim is not a function`, the input gives a number); the interval is now read as a string before checking.
- **Verified:** before/after tour on mock builds, both roles, 21 views each: identical except `lm-edit-netdev-interval` (before: exception and no save; after: "LED updated"), which is the fix; console problems 1 → 0.
- **Suggested commit:** `fix(leds): validate a typed netdev interval; refactor(leds): split LEDs into runes components`

## U-R5n (Phase 4): split ConfigHealth.svelte (571 lines) into runes components and a tested lib
- **Files:** src/screens/ConfigHealth.svelte (435); src/components/health/{HealthFinding,HealthRouterCard,HealthSignInModal}; src/lib/configHealthView.ts; tests/config-health-view.test.ts (new); tests/{g4-fleet-health,node-names,ui-keyboard}.test.ts via readSource. Backup: AUDIT/.backup/U-R5n.
- **What/why:** logic moved into tested lib helpers, markup into components, runes, every `{#each}` keyed, source-scan tests read through `readSource` (same assertions). A reactive passphrase effect that never changed anything was dropped.
- **Verified:** before/after tour on mock builds, both roles, 20 views each: identical script results, text and pixels; 0 console problems.
- **Suggested commit:** `refactor(health): split Config Health into runes components; view rules into tested lib`

## U-R5o (Phase 4): split AccessPoint.svelte (564 lines) into runes components and tested libs
- **Files:** src/screens/AccessPoint.svelte (219); src/components/accessPoint/{ApGatewayPanel,ApModeCards,ApWiredPanel,ApWirelessPanel}; src/lib/accessPointView.ts, src/lib/accessPointRun.ts (injectable deps); tests/access-point-run.test.ts (new); tests/{g1-network,ui-keyboard,user-fixes-1213,wireless-mesh-ap}.test.ts via readSource. Backup: AUDIT/.backup/U-R5o.
- **What/why:** logic moved into tested lib helpers, markup into components, runes, every `{#each}` keyed, source-scan tests read through `readSource` (same assertions).
- **Verified:** before/after tour on mock builds, both roles, 19 views each: identical except a rollback countdown second; 0 console problems.
- **Suggested commit:** `refactor(ap): split Access Point into runes components; apply flow into tested run lib`

## U-R5p (Phase 4): split IotNetwork.svelte (489 lines) into runes components and tested libs
- **Files:** src/screens/IotNetwork.svelte (267); src/components/iot/{IotMasterCard,IotPolicyPanel,IotSetup,IotWifiCard}; src/lib/iotView.ts, src/lib/iotRun.ts; tests/iot-run.test.ts (new); tests/{ui-keyboard,user-fixes-1213}.test.ts via readSource. Backup: AUDIT/.backup/U-R5p.
- **What/why:** logic moved into tested lib helpers, markup into components, runes, every `{#each}` keyed, source-scan tests read through `readSource` (same assertions).
- **Verified:** before/after tour on mock builds, both roles, 22 views each: identical script results, text and pixels; 0 console problems.
- **Suggested commit:** `refactor(iot): split IoT Wi-Fi into runes components; apply flows into tested run lib`

## U-R5q (Phase 4): split Firewall.svelte (477 lines) into runes components and tested libs
- **Files:** src/screens/Firewall.svelte (318); src/components/firewall/{FwForwarding,FwHardening,FwRules,FwZones}; src/lib/firewallView.ts, src/lib/firewallRun.ts; tests/firewall-run.test.ts (new); tests/{devices-security,g5-security-traffic,ui-keyboard}.test.ts via readSource. Backup: AUDIT/.backup/U-R5q.
- **What/why:** logic moved into tested lib helpers, markup into components, runes, every `{#each}` keyed, source-scan tests read through `readSource` (same assertions).
- **Verified:** before/after tour on mock builds, both roles, 29 views each: identical except a rollback countdown second; 0 console problems.
- **Suggested commit:** `refactor(firewall): split Firewall into runes components; rule checks into tested libs`

## U-R5r (Phase 4): split Administration.svelte into runes components and tested libs
- **Files:** src/screens/Administration.svelte (445 after Prettier, was 425 unformatted); src/components/admin/{AdminGeneral,AdminAccess,AdminSecurity,AdminLedsSchedule}; src/lib/adminView.ts (hostname/password/SSH port checks, NTP list, schedule time), src/lib/adminRun.ts (HTTPS redirect with 120 s rollback); tests/admin-view.test.ts (new, 5); tests/{node-names,ui-keyboard}.test.ts via readSource. Backup: AUDIT/.backup/U-R5r.
- **What/why:** logic moved into tested lib helpers, markup into components, runes, every `{#each}` keyed, source-scan tests read through `readSource` (same assertions).
- **Verified:** before/after tour on mock builds, both roles, 22 views each: identical except the router clock line; 0 console problems.
- **Suggested commit:** `refactor(admin): split Administration into runes components; checks and HTTPS flow into tested libs`

## U-R5s (Phase 4): split TrafficMonitor.svelte (353 lines) into runes components and a tested lib
- **Files:** src/screens/TrafficMonitor.svelte (334, keeps canvas drawing); src/components/traffic/{TrafficStats,TrafficTable}; src/lib/trafficMonitorView.ts; tests/traffic-monitor-view.test.ts (new, 5); tests/{ui-keyboard,ui-loading,overview-live,port-leds-font}.test.ts via readSource. Backup: AUDIT/.backup/U-R5s.
- **What/why:** logic moved into tested lib helpers, markup into components, runes, every `{#each}` keyed, source-scan tests read through `readSource` (same assertions).
- **Verified:** before/after tour on mock builds, Gateway, 7 views: layout identical; differences are the random mock rates and textContent whitespace between block elements (not visible); 0 console problems.
- **Suggested commit:** `refactor(traffic): split Traffic Monitor into runes components; rate maths into tested lib`

## U-R5t (Phase 4): split Topbar.svelte (351 lines) into runes components and a tested lib
- **Files:** src/components/Topbar.svelte (213); src/components/topbar/NotificationsPanel.svelte; src/lib/topbarView.ts; tests/topbar-view.test.ts (new); tests/{ui-keyboard,ui-loading}.test.ts via readSource. Backup: AUDIT/.backup/U-R5t.
- **What/why:** logic moved into tested lib helpers, markup into components, runes, every `{#each}` keyed, source-scan tests read through `readSource` (same assertions). The firmware/Flux separator is a constant (`FW_SEP`) because Svelte trims plain text at an `{#if}` edge.
- **Verified:** before/after tour on mock builds, both roles, 12 views each: the first after-build lost the space in "· Flux" (caught by the pixel diff); fixed with `FW_SEP`, re-toured: pixel-identical.
- **Suggested commit:** `refactor(topbar): move notifications panel and labels out of Topbar; runes`

## U-R5u (Phase 4): split SegmentPortMap.svelte (345 lines) into components and a tested lib
- **Files:** src/components/SegmentPortMap.svelte (81); src/components/portMap/{SegmentPortPicker,SegmentPortMatrix}; src/lib/segmentPortMapView.ts; tests/segment-port-map-view.test.ts (new, 4); tests/{segments-overhaul,ui-keyboard}.test.ts via readSource. Backup: AUDIT/.backup/U-R5u.
- **What/why:** already runes; port labels, ownership and the last-management-port guard moved into the lib; shared `.pm-dot` CSS via `:global`.
- **Verified:** before/after tour on mock builds, Gateway, 12 views: identical; 0 console problems.
- **Suggested commit:** `refactor(segments): split the port map into picker and matrix components`

## U-R5v (Phase 4): split Wan.svelte (326 lines) into runes components and tested libs
- **Files:** src/screens/Wan.svelte (262); src/components/wan/{WanForm,WanLiveStatus}; src/lib/wanView.ts, src/lib/wanRun.ts (check → save → rollback confirm); tests/wan-view.test.ts (new); tests/{g1-network,network-lan-wan,security-hardening,ui-keyboard,user-fixes-1213}.test.ts via readSource. Backup: AUDIT/.backup/U-R5v.
- **What/why:** logic moved into tested lib helpers, markup into components, runes, every `{#each}` keyed, source-scan tests read through `readSource` (same assertions).
- **Verified:** before/after tour on mock builds, both roles, 14 views each: identical; 0 console problems.
- **Suggested commit:** `refactor(wan): split Internet settings into runes components; apply flow into tested run lib`

## U-R5w (Phase 4): split SetupWizard.svelte (322 lines) into runes step components and tested libs
- **Files:** src/screens/SetupWizard.svelte (202); src/components/setupWizard/{WizStepRouter,WizStepInternet,WizStepWifi,WizSummary}; src/lib/setupWizardView.ts, src/lib/setupWizardRun.ts (stage → one apply-with-rollback → password → confirm); tests/setup-wizard-view.test.ts (new); tests/{wizard-apply,ui-keyboard}.test.ts via readSource. Backup: AUDIT/.backup/U-R5w.
- **What/why:** logic moved into tested lib helpers, markup into components, runes, every `{#each}` keyed, source-scan tests read through `readSource` (same assertions).
- **Verified:** before/after tour on mock builds, Gateway, 19 views: identical except clock/auto-check timers and textContent whitespace between label and select (not visible); 0 console problems.
- **Suggested commit:** `refactor(wizard): split Setup Wizard into runes step components; finish flow into tested run lib`

## U-R5x (Phase 4): split PortForwarding.svelte (322 lines) into runes components and tested libs
- **Files:** src/screens/PortForwarding.svelte (249); src/components/portForward/{PfForm,PfRuleList}; src/lib/portForwardView.ts, src/lib/portForwardRun.ts (90 s rollback, configs firewall); tests/port-forward-view.test.ts (new); tests/{g5-security-traffic,ui-keyboard}.test.ts via readSource. Backup: AUDIT/.backup/U-R5x.
- **What/why:** logic moved into tested lib helpers, markup into components, runes, every `{#each}` keyed, source-scan tests read through `readSource` (same assertions).
- **Verified:** before/after tour on mock builds, Gateway, 19 views: identical except a countdown second; 0 console problems.
- **Suggested commit:** `refactor(portfwd): split Port Forwarding into runes components; form rules into tested lib`

## U-R5y (Phase 4): WanSpeedGraph.svelte (321 lines) to runes; maths and drawing into libs
- **Files:** src/components/WanSpeedGraph.svelte (268); src/lib/wanSpeedGraphView.ts (rates, backoff, aria), src/lib/wanSpeedGraphDraw.ts; tests/wan-speed-graph-view.test.ts (new); tests/{overview-live,ui-loading}.test.ts via readSource. Backup: AUDIT/.backup/U-R5y.
- **What/why:** logic moved into tested lib helpers, markup into components, runes, every `{#each}` keyed, source-scan tests read through `readSource` (same assertions).
- **Verified:** before/after tour on mock builds, both roles, 7 views each: identical; 0 console problems.
- **Suggested commit:** `refactor(overview): WAN speed graph to runes; rate maths and drawing into libs`

## U-R5z (Phase 4): split Vpn.svelte (313 lines) into runes components; keep the routing draft after a failed add
- **Files:** src/screens/Vpn.svelte (297); src/components/vpn/{VpnServerWg,VpnServerOvpn,VpnClients,VpnRouting}; src/lib/vpnView.ts; tests/vpn-view.test.ts (new); tests/vpn-screen-errors.test.ts (+regression). Backup: AUDIT/.backup/U-R5z.
- **What/why:** logic moved into tested lib helpers, markup into components, runes, every `{#each}` keyed, source-scan tests read through `readSource` (same assertions). **Bug fix:** saving a VPN routing rule cleared the typed draft even when the add failed; it now clears only after success (regression test fails on the backup, passes now).
- **Verified:** before/after tour on mock builds, Gateway, 18 views: identical; 0 console problems.
- **Suggested commit:** `fix(vpn): keep the routing draft when adding a rule fails; refactor(vpn): split VPN into runes components`

## U-R5aa (Phase 4): BeaconsJoinModal.svelte (313 lines) under 300: shared unwrap, title and adopt check into libs
- **Files:** src/components/beacons/BeaconsJoinModal.svelte (298); src/lib/beaconsJoinRun.ts (`unwrapJoinSecret`, also used by previewJoin), src/lib/beaconsView.ts (`JoinStep`, `joinModalTitle`), src/lib/beaconsJoin.ts (`adoptJoinProblem`); tests/beacons-join-modal.test.ts (new, 3). Backup: AUDIT/.backup/U-R5aa (the 3 lib files were edited before the backup; their backups were rebuilt by reversing the edits and both builds compile).
- **What/why:** one unwrap path for preview and join; behaviour unchanged.
- **Verified:** before/after tour on mock builds, standalone router, 12 views with a freshly encrypted mock join code (modal opens, Adopt runs): identical except a countdown second; 0 console problems.
- **Suggested commit:** `refactor(beacons): share join-code unwrap and adopt checks between preview and join`

## U-R5ab (Phase 4): GuestNetwork.svelte (304 lines) to runes; split into components and a tested lib
- **Files:** src/screens/GuestNetwork.svelte (286); src/components/guest/{GuestMasterCard,GuestWifiCard,GuestIpPanel}; src/lib/guestView.ts; tests/guest-view.test.ts (new, 4); tests/ui-keyboard.test.ts via readSource. Backup: AUDIT/.backup/U-R5ab.
- **What/why:** logic moved into tested lib helpers, markup into components, runes, every `{#each}` keyed, source-scan tests read through `readSource` (same assertions). `errorText` replaces `e: any` catches; the band is snapshotted before saving.
- **Verified:** before/after tour on mock builds, Gateway, 18 views: identical; 0 console problems.
- **Suggested commit:** `refactor(guest): Guest Wi-Fi to runes; split into components; checks into tested lib`

## U-R5ac (Phase 4): OverviewDetail.svelte (304 lines): beacon detail into its own component
- **Files:** src/components/overview/OverviewDetail.svelte (246), OverviewDetailBeacon.svelte (new); src/lib/overview.ts (`detailTitle`); tests/overview-helpers.test.ts (+1). Backup: AUDIT/.backup/U-R5ac.
- **What/why:** already runes; markup moved, title rule tested.
- **Verified:** before/after tour on mock builds, both roles, 15 views each: identical except live mock speeds and the clock; 0 console problems.
- **Suggested commit:** `refactor(overview): beacon detail into its own component`
- **U-R5ab addendum (2026-12-16):** the first Guest tour only reached the mock's empty state ("No guest network yet"). Re-toured with a spec that creates the guest network first (16 views: cards, SSID/key/security/isolation edits, Apply enabled/disabled, band and master toggles, QR and Delete dialogs incl. focus, mobile, dark): pre- and post-unit builds identical (script results, text, pixels); 0 console problems.

## U-R6a (Phase 4): ESLint errors to zero (77 → 0)
- **Files:** 73 src files that had lint problems + tests/ui-loading.test.ts (drawer regex) + tests/wg-keys-rfc.test.ts (new). Backup: AUDIT/.backup/U-R6a.
- **What/why:**
  - 44 `{#each}` blocks keyed by index (`, ki (ki)` or the existing index), the same identity as before.
  - Legacy `$:` guard blocks in AskHost, Modal, ReloginModal, ChangesBar, RebootWait and Shell rewritten as `$: fn(dep)`. Same behaviour: the extra re-runs of the old blocks were no-ops once their guard flipped.
  - Dead `{#if !series.length}` inside the `series.length > 0` branch of UsageHistory removed.
  - Useless first assignments removed (capabilities, meshSync, ubus login, update, wireless, vpn `const`).
  - wgKeys: the final ladder swap only sets the values that are read (x2, z2); new test checks 64 random keys against Node's X25519 and passes on old and new code.
  - Re-thrown errors keep the original as `cause` (apMode, beaconSession, firmware, system, ubus), using the repo's `Object.assign(new Error(..), { cause })` form (ES2020 lib).
  - Two one-line disables with written reasons: PluginHost (Svelte renders the plugin mount point empty; the error text is fixed) and the segmentsModel control-character check (intentional).
  - 11 unused vars/imports removed.
- **Verified:** `eslint src` 0 errors / 256 warnings (all no-explicit-any, U-R6b); check 0/0; full `npm test` 649/649; ratchet clean. Before/after tours on mock Gateway builds (pre-U-R6a files vs now): 24 views over the touched screens (channels, ddns, diag, dmz, dualwan, extend, hub-system, ipv6, aiprotect, qos, services, log, tailscale, upnp, usage, usb, map, overview, command palette, phone drawer close-on-navigate, LED staging) plus the 16-view Guest spec for Modal open/focus/cancel: identical except the clock and live mock speeds; 0 console problems.
- **Process note:** during the before-build an unset shell variable made the "save current files" step fail while "copy backup over source" ran, reverting the 74 files to pre-U-R6a. Nothing else was affected; all U-R6a edits were re-applied from the recorded edit list and re-verified (lint, check, 649/649) before the tours. The build helper now runs with `set -e` and verifies the save before overwriting.
- **Suggested commit:** `chore(lint): eslint errors to zero; key every each block`

## U-R6b1 (Phase 4): no `catch (e: any)` left (42 `any` removed)
- **Files:** src/lib/errors.ts (+`errorCode`, `errorName`); 18 files with `catch (e: any)`: components/{SegmentMigrationModal,MeshMembershipBanner}, lib/{audit,beaconSession,confirm,firmware,meshSync,software,system,timeSync,uciTx,ubus,update}, screens/{Diagnostics,Firmware,Services,UsageHistory,UsbApps}; tests/errors-helpers.test.ts (new, 3). Backup: AUDIT/.backup/U-R6b1.
- **What/why:** catches are `unknown`; `e?.message || 'x'` → `errorText(e, 'x')`, `String(e?.message || e)` → `errorText(e, String(e))`, `e?.code` → `errorCode(e)`, `e?.name` → `errorName(e)`; `isAlreadyRolledBack(e: unknown)`. Same results for every thrown value (string messages; tests cover Error, UbusError, plain objects, null, strings).
- **Verified:** check 0/0; `eslint src` 0 errors / 214 warnings (was 256); full `npm test` 649/649 before the new test file; ratchet clean. Type-level change only, no tour needed.
- **Suggested commit:** `refactor(errors): type caught errors as unknown; errorCode/errorName helpers`

## U-R6b2 (Phase 4): `any` removed from small libs and screens (41)
- **Files:** src/lib/{bandwidth,controlPlacement,ddns,devices,dualwan,parental,tailscale,plugins,monitor,firmware,timeSync,repeater,firewall,iot,meshCrypto}.ts; src/{App.svelte,components/Shell.svelte,screens/Diagnostics.svelte}. Backup: AUDIT/.backup/U-R6b2.
- **What/why:** type-only:
  - UCI maps use the existing `UciSection` from schemas.ts (`getUciConfig` already returns it).
  - Untrusted JSON gets small local shapes with `unknown` fields: tailscale status, plugin manifest, interface dump, FM4P envelope plaintext.
  - Normalisers take `unknown`.
  - `requestIdleCallback`/`cancelIdleCallback` lookups use a typed `globalThis` cast.
  - timeSync's injectable call uses `unknown` and `call`'s own options type.
  - Two optional fields that can really be `undefined` now say so (`WanEvent.anyWanUp`, `UnwrapJoinEnvelopeResult.gwPassword`).
  - No runtime code changed.
- **Left on purpose:** the lazy screen loader types (`{ default: any }` in App, Shell, Hub, LazyScreen, screenCache). A Svelte component type that accepts every screen's props needs a separate decision.
- **Verified:** check 0/0; `eslint src` 0 errors / 173 warnings (was 214); full `npm test` 652/652; ratchet clean.
- **Suggested commit:** `refactor(types): drop any from small libs; UciSection for UCI maps`

## U-R6b3 (Phase 4): `any` removed from clients, fleet, history, vlanAdapters (38)
- **Files:** src/lib/{clients,fleet,history,vlanAdapters}.ts. Backup: AUDIT/.backup/U-R6b3.
- **What/why:** type-only:
  - Topology/scope inputs use the existing schema types (`DeviceStatus`, `InterfaceStatus`, `WirelessRadio`, `UciSection`). The clients.ts import is type-only, so it stays free of ubus at runtime.
  - Host hints and DHCP leases are typed `Record<string, unknown>`.
  - New local shapes: vnStat (`VnEntry`/`VnIface`), nlbw (`unknown[][]`), board.json (`BoardJsonShape`) and swconfig features (`SwconfigFeatures`).
  - `yearlyUsage` filter is now a type guard (same truthiness test).
  - One `split('/')[0]!` with the usual comment.
  - Typing showed vnStat day/month entries are assumed non-null. The types say so, behaviour is unchanged, and it is logged in TECH_DEBT.
- **Verified:** check 0/0; `eslint src` 0 errors / 135 warnings (was 173); full `npm test` 652/652; ratchet clean.
- **Suggested commit:** `refactor(types): type topology, usage and switch-detection inputs`

## U-R6b4 (Phase 4): `any` removed from segments, segmentsModel, iotModel, LED parser (44)
- **Files:** src/lib/{segments,segmentsModel,iotModel,system}.ts. Backup: AUDIT/.backup/U-R6b4.
- **What/why:** type-only:
  - UCI bundles and sections use `UciSection`.
  - Interface dumps use `InterfaceStatus[]`; the snapshot and validation-context types were aligned from `unknown[]`.
  - Small local shapes for the kernel-clients/FDB input, host hints, network-device link state, the iwinfo multi-SSID fields, the swconfig port-state reply (`SwconfigFeatures` reused) and `luci getLEDs` entries.
  - `SysfsLedInfo.brightness`/`maxBrightness` now admit `undefined`, as the parser already produced.
  - Two `split('/')[0]!` with the usual comment.
- **Left on purpose:** `buildLedNetDevices` in system.ts (14) walks three deep, loosely shaped luci/network JSON trees. Typing it properly is a rewrite, not a type change. segments.ts `val()` (1) is the batch-reply accessor that everything downstream narrows.
- **Verified:** check 0/0; `eslint src` 0 errors / 91 warnings (was 135); full `npm test` 652/652; ratchet clean.
- **Suggested commit:** `refactor(types): type segment and IoT model inputs with UCI/interface schemas`

## U-R6b5 (Phase 4): `any` removed from audit.ts and the ubus transport (36)
- **Files:** src/lib/{audit,ubus}.ts. Backup: AUDIT/.backup/U-R6b5.
- **What/why:** type-only:
  - Config Health snapshot maps use `UciSection`, `sysInfo` uses the `SystemInfo` schema output and `wanDump` uses `InterfaceStatus`.
  - ubus.ts: `fetchJson`/`relayRpc` return `unknown`, and replies are read through a local `RpcEnvelope` shape.
  - `matchBatchReply(unknown[]): unknown`. Session ACLs are `Record<string, unknown>`.
  - `ExternalChangesUnknownError` uses `errorText`.
  - The time-zone value is cast at its two uses (same as before).
- **U-R6b closed at 256 → 55 warnings.** Left on purpose:
  - mockUbus.ts (31): dev/test fixture.
  - `buildLedNetDevices` (13): deep loose JSON walker, a rewrite rather than typing.
  - Lazy screen loader types in App/Shell/Hub/LazyScreen/screenCache (10): Svelte's `Component` type cannot accept every screen's different props without `any`.
  - segments.ts `val()` (1): the batch accessor everything downstream narrows.
- **Verified:** check 0/0; `eslint src` 0 errors / 55 warnings; full `npm test` 652/652; ratchet clean.
- **Suggested commit:** `refactor(types): type the ubus transport replies and Config Health snapshot`

## U-R7a (Phase 4): C-66 — Parental Controls keys a download limit on the reservation only
- **Files:** src/screens/ParentalControls.svelte; src/lib/parentalView.ts (`parentalBwIp` removed, it had no other user); tests/parental-view.test.ts (old lease-IP test replaced by the C-66 regression test); AUDIT/TECH_DEBT.md (C-66 row narrowed). Backup: AUDIT/.backup/U-R7a.
- **Problem:** Parental Controls saved a download limit on the device's current lease IP. A DHCP lease can later go to another device, so the limit would throttle the wrong one. The Device Inspector already refused this.
- **Fix:** Parental Controls uses the Device Inspector's `bwSaveCheck` with the device's reservation. Same rule, same message ("A download limit needs a static IP reservation…"). Upload-only limits still need no address.
- **Not done (logged):** a check inside `saveBandwidthLimit`. Reservations live on the Gateway's DHCP, but the limit may be written through an Adopted AP's client, so a lib check against the target router would wrongly refuse valid limits there.
- **Verified:** regression test fails on the pre-unit screen and passes now; check 0/0; full `npm test` 652/652; ratchet clean. Tour (mock Gateway, 31 Parental views pre/post): identical. Added views saving a 20 Mbps download limit on 4 unreserved online devices: before, accepted on the lease IP; after, refused with the reservation message (intended).
- **Suggested commit:** `fix(parental): key download limits on the DHCP reservation, like the device inspector`

## U-X1 (Phase 5): text contrast to WCAG 2.2 AA in both themes
- **Files:**
  - src/app.css: new `--good-text/--warn-text/--crit-text` and `--rate-down-text` tokens; dark `--on-crit`; `.btn.good` backgrounds; `.luci-intro`/`.luci-cfg` use `--muted` instead of opacity; off-card hint no longer dimmed.
  - 61 components/screens (codemod: `color: var(--good|warn|crit)` → `-text` token, 102 sites); src/lib/wireless.ts (password strength label); UsageHistory, DeviceFilterBars.
  - Tests: new tests/contrast-tokens.test.ts; tests/ui-loading.test.ts updated.
  - Backup: AUDIT/.backup/U-X1.
- **Problem:** the probe (AUDIT/tools/ux-audit.js) found text below AA on every route: 251 light / 41 dark at 1440 px. Status chips and green/orange/red text were 2.9–4.2:1, LuCI config notes 3.8:1, the dark notification badge 3.2:1 and the green Update buttons 3.5:1.
- **Fix:** status text uses the darker `-text` variant (light #177841 / #99590f / #ba3b3b, ≥4.61:1 on every surface incl. soft chip backgrounds; dark aliases the base colours, which already pass). Fills, bars, dots and icons keep the brighter base colours, which only need 3:1 as non-text.
- **Verified:**
  - Probe over 38 routes × light/dark at 1440 px: 292 → 0 low-contrast text.
  - New token test fails on the pre-unit CSS (4 failures) and passes now.
  - check 0/0; full `npm test` 656/656; ratchet clean.
  - Visual: Protection and Software screens checked (darker green/red chip text, layout unchanged).
- **Not covered here:** modals, drawers, sub-tabs, placeholders and hover states, which are in U-X4's deep tour.
- **Suggested commit:** `fix(ui): WCAG AA text contrast for status colours in light and dark themes`

## U-X2 (Phase 5): every control has an accessible name
- **Files:** src/lib/a11y.ts (`labelGivesName`, `hasName`); src/components/devices/DevicesTable.svelte (Block internet switch, per device); src/screens/NetworkProtection.svelte (feature switches); tests/a11y-rows.test.ts. Backup: AUDIT/.backup/U-X2.
- **Problem:** Chrome's accessibility tree reported 34 unnamed controls on 11 routes, all toggle switches; screen readers announced only "checkbox". The shared auto-labeller (`autoLabelFormRows`) skipped any input with an associated `<label>`, and every switch is wrapped in `<label class="toggle">`, which holds only the input and two decorative spans.
- **Fix:** a label counts as a name only if it has text, `aria-label` or `aria-labelledby`, so all form-row switches now take the visible row label (one fix covers the 24+ switches in the source, sub-tabs included). The two switch groups outside form rows get explicit names: "Block internet for <device>" and the feature title.
- **Verified:** AX-tree tour (38 routes): 34 → 0 unnamed controls. New unit test; check 0/0; full `npm test` 657/657; ratchet clean.
- **Suggested commit:** `fix(a11y): name toggle switches from their row label`

## U-X3 (Phase 5): touch targets ≥24 px everywhere, ≥44 px on touch screens
- **Files:** src/app.css (new "Touch targets" block); src/components/health/HealthFinding.svelte, src/components/software/FleetUpdateTable.svelte (bare checkboxes wrapped in `<label class="cbhit">`); src/screens/UsageHistory.svelte (bar min-width 24 px); new tests/touch-targets.test.ts. Backup: AUDIT/.backup/U-X3.
- **Problem:** at 375 px, 1,338 controls measured under 44 px and 196 under 24 px (WCAG 2.2 AA 2.5.8 failures). Help "?" icons were 18 px on 41 routes; the sidebar links, firmware toggle, tag/chip ✕, rename and interface-name buttons were 14–20 px; topbar buttons shrank to 34–37 px.
- **Fix (decision 2026-12-16: 24 px everywhere, 44 px under `pointer: coarse`):**
  - Small inline icon controls keep their look: a centred, invisible `::after` carries a 24 px (44 px on touch) hit area, so layout does not move.
  - On touch screens, buttons, topbar buttons (no shrinking), nav items, segmented tabs, inputs/selects, switches (track recentred in a 44 px label), `summary`, day pickers, dropdown buttons, device pills and checkbox labels reach 44 px. `min-height`/`min-width` are used so they also beat compact sizes that components set.
  - Desktop (fine pointer) keeps its density.
- **Exception, documented:** Usage History chart bars are 24 px wide on touch (AA met). 44 px bars would make a 30-day chart about 1,500 px wide; the bars only open a value tooltip.
- **Verified:**
  - Probe with touch emulation, 38 routes at 375 px: <24 px 196 → 0; <44 px 1,338 → 28 (chart bars only).
  - Desktop 1440 px: <24 px 61 → 0.
  - 320/375 px touch: no horizontal scroll, contrast still 0 findings. Screenshots at 375 px touch (Administration, Parental) checked.
  - New tests fail on the pre-unit files (4) and pass; check 0/0; full `npm test` 661/661; ratchet clean; build:gz 514.7 KB.
- **Note:** on phones the topbar router name truncates a little sooner (wider 44 px buttons).
- **Suggested commit:** `fix(a11y): 24 px minimum targets and 44 px touch targets`

## U-X3a (Phase 5): fix — top bar buttons all toggled the firmware version (regression from U-X3)
- **Files:** src/components/Topbar.svelte (`.fw-toggle` keeps `position: relative`); src/app.css (touch: sidebar footer links get real 44 px rows); tests/touch-targets.test.ts. Backup: AUDIT/.backup/U-X3a.
- **Problem (user report):** clicking Search, the theme toggle or Logout only expanded/collapsed the OpenWrt version. U-X3 gave `.fw-toggle` an invisible `::after` hit area sized `max(100%, 24px)` of its containing block. The component's `all: unset` reset `position` to static, so the containing block became the whole topbar and the layer covered every topbar button. A browser check also found the stacked sidebar footer links ("by …", "GitHub") overlapping on touch.
- **Fix:** `position: relative` restored after `all: unset`. On touch, footer links are real 44 px rows instead of overlapping hit areas.
- **Verified:**
  - New "covered control" probe (`elementFromPoint` at the centre of every visible control), 38 routes × desktop + touch: 0 covered. Controls inside closed `<details>` are excluded; that's where QoS/Firmware advanced fields hide.
  - New test fails on the pre-fix Topbar and passes; full `npm test` 665/665; check 0/0.
- **Tour-tool note:** Vite allows one preview per project. Parallel tour runs need `--bypass-lock`, otherwise the second run probes an error page. The scratchpad runners now pass it and stop with "LOGIN FAILED".
- **Suggested commit:** `fix(topbar): keep firmware toggle hit area on the button`

## U-UI-devtoolbar: Devices header — search centred, Refresh after the auto-refresh timer
- **Files:** src/screens/Devices.svelte (header classes + scoped styles); new tests/devices-header.test.ts. Backup: AUDIT/.backup/U-UI-devtoolbar.
- **What (user request 2026-12-16):**
  - The search box sits in the centre of the panel header (equal flexible sides above 640 px; full row on phones as before).
  - Order is auto-refresh timer · Refresh · CSV · JSON, the same as System Log.
  - On phones the action buttons shrink to their content so the four stay on one row.
- **Verified:** screenshots at 1440 px (search centre = panel centre) and 375 px mouse + touch (one row); test fails on the old file (2) and passes; check 0/0; full `npm test` 665/665; ratchet clean.
- **Suggested commit:** `feat(devices): centre the search box and put Refresh after the auto-refresh timer`

## U-X4 (Phase 5): deep tour — focus management, placeholder contrast, remaining targets and names
- **Files:**
  - src/lib/a11y.ts: `trapTarget`, `pickOpener`, `dialogFocus` action.
  - `use:dialogFocus` on Modal, UnsavedModal, RebootWait, ChangesBar, CommandPalette, DeviceDrawer, ReloginModal, ConfirmApply and SegmentWizard.
  - src/app.css: `--placeholder` token + `::placeholder`, `.toast-x` hit area, 44 px icon-only buttons on touch, no outline on a script-focused dialog box.
  - VpnRouting (aria-labels on the three selects); SegmentWizard (44 px steps on touch).
  - tests/a11y-rows.test.ts.
  - Backup: AUDIT/.backup/U-X4.
- **What:**
  - Every aria-modal dialog keeps Tab inside it.
  - A dialog moves focus into itself when it has not placed it. It returns focus to the control that opened it.
  - The opener is the control clicked in the last second, because Safari/iOS does not focus clicked buttons; otherwise the focused element.
  - Placeholders meet AA in both themes.
- **Verified (deep crawler: every hub tab, dialog and the device drawer):**
  - Gateway 1440 light + 375 dark, Adopted AP 375, Monitored AP 375.
  - Contrast, target, overflow and unnamed-control findings: 0.
  - Focus findings: 16 → 1 kind. Guest/IoT "Create" applies at once and opens ConfirmApply, which deliberately can't be dismissed, so focus correctly stays in it.
  - Tests fail before and pass after; ratchet clean.
- **Suggested commit:** `fix(a11y): trap focus in dialogs and return it to the opener; AA placeholders`

## U-X5 (Phase 5): loading/error states — a failed read is an error with Retry, not "not installed"
- **Files:**
  - Mock fault injection: src/lib/mockUbus.ts (`window.__fluxMockFault = { match?, code?, message?, delayMs? }`, never on `session`) and src/lib/ubus.ts (mock delay + UbusError wrapping).
  - src/lib/errors.ts: `isNotPresent` (JSON-RPC -32000/-32601, ubus 3/4) and `isDenied` (6/-32002).
  - Loaders: qos.ts, upnp.ts, protection.ts, usb.ts (also /proc/mounts), services.ts, apMode.ts (network config).
  - Screens: Services (error + Retry), SetupWizard (skeleton, then error + Retry instead of editable defaults).
  - New tests/load-states.test.ts.
  - Backup: AUDIT/.backup/U-X5.
- **Why:** the fault tour showed that with no router answers, QoS/UPnP/Protection/USB said "install the package", Operation Mode showed "Gateway Active", and the Setup Wizard offered defaults (hostname "OpenWrt", UTC) that its Finish would write.
  - Only a real "not found" reply now means absent. rpcd `uci get` of a missing config returns 4, which matches tests/helpers/mockRouter.
- **Destructive confirm audit:** all 28 `danger` dialogs name the target and the effect. The two package-removal texts go to TECH_DEBT.
- **Verified:** 8 new tests fail on the pre-unit files and pass; fault tour (38 routes, fail + 30 s slow) re-checked; ratchet clean.
- **Not done (TECH_DEBT):** Devices/fleet snapshot, Mesh, Beacons, Usage, LEDs and Speed & Uptime still turn a failed read into an empty or "not set up" view.
- **Suggested commit:** `fix(ui): show read failures as errors with Retry instead of "not installed" or defaults`

## U-X6 (Phase 5): bundle budget enforced in build:gz
- **Files:** new scripts/check-budget.mjs (entry JS 60, entry CSS 20, Shell 140, any other chunk 60, total 600 KB gzip); package.json `build:gz` runs it; new tests/bundle-budget.test.ts. Backup: AUDIT/.backup/U-X6.
- **Verified:** build:gz "bundle budget ok"; the test covers over/under each limit; ratchet clean.
- **Suggested commit:** `build: fail build:gz when the gzip bundle budget is exceeded`

## U-X8 (Phase 5): target browsers
- **Files:**
  - vite.config.ts: build target chrome111/edge111/firefox113/safari16 (the color-mix floor; Samsung Internet 22).
  - src/app.css + SegmentWizard: `-webkit-backdrop-filter`.
  - New src/lib/clipboard.ts (`copyText`: Clipboard API, else a hidden-textarea fallback); routers are usually plain HTTP, where `navigator.clipboard` does not exist.
  - Used in Tailscale, SystemLog and BeaconsPairingCodes, with a toast when the browser blocks copying.
  - New tests/clipboard.test.ts.
  - Backup: AUDIT/.backup/U-X8. Its Tailscale/SystemLog copies are missing, so the ratchet checked those files at the stricter new-file level; they passed.
- **Verified:** tests; check 0/0; ratchet clean.
- **Suggested commit:** `fix(compat): Safari backdrop prefix, clipboard fallback over HTTP, explicit browser targets`

## U-X7 (Phase 5): i18n — full extraction (decision 2026-12-16)
- **Files:**
  - src/lib/i18n.ts: `tr(key, english, vars)`; `t()` vars may be null.
  - 203 components (markup) and 112 components/libs (toasts, `error = …`, `new Error(…)`, `errorText` fallbacks).
  - New src/locales/en.json (2,613 keys) and scripts/i18n-extract.mjs (`npm run i18n:extract`, `--check`).
  - Codemods, whose `--dry` runs double as the raw-string check: AUDIT/tools/i18n-codemod.mjs and i18n-script-codemod.mjs.
  - tests/helpers/source.ts: `untr`/`readUi`, so source-scan tests read the copy as written. 8 test files switched to them; 3 assertions accept a decoded `&`.
  - New tests/i18n-catalog.test.ts.
  - Backups: AUDIT/.backup/U-X7a (all .svelte, i18n.ts, package.json, tests) and U-X7b (all src before the script pass).
- **How it works:**
  - Keys are `<area>.<words>`, where area is the file name; short texts used in 3+ files share `common.*`. English stays inline as the fallback, so en.json is a catalog for translators and is not bundled.
  - `registerMessages(lang, dict)` + `locale` switch languages.
- **Verified:**
  - Visible text, aria-labels, placeholders and titles are identical on all 38 routes before and after (mock builds, digits masked).
  - Both codemods find 0 remaining strings; catalog in sync, no key with two texts.
  - Full `npm test` 686/686; check 0/0; ratchet clean (208 + 38 files).
  - build:gz 553.6 KB gzip, up from 504.6 and within the 600 KB budget.
- **Limits (TECH_DEBT):**
  - Sentences split by inline tags or `{#if}` become several keys.
  - Template-literal props (e.g. `` message={`Removes … ${x}`} ``) and labels built in `*View.ts`/`nav.ts`/`validate.ts` are not extracted yet.
  - `tr()` is not reactive, so a locale switch needs a re-render or reload.
- **Suggested commit:** `feat(i18n): route all UI text, toasts and errors through tr() with a generated English catalog`

## U-UI-portsig: Physical Ports use the Connected devices signal icon (2026-12-16)
- **Files:** src/components/PortRack.svelte (port bars → shared `.sig` + `signalBars`), src/lib/portView.ts (`portTier` bars on the 0–4 signal scale: ≥1G 4, ≥100M 2, >0 1, down/unknown 0), src/app.css (`.port-bars` rules removed, `.port-sig` spacing), tests/port-view.test.ts.
- Bars are now the same shape and green as the Signal column; speed colour stays on the jack and the label.
- Backup: AUDIT/.backup/U-UI-portsig.
- **Verified:** `npm test` 686/686; check 0/0; i18n catalog in sync.
- **Suggested commit:** `style(overview): use the shared signal icon for Physical Ports link bars`

## U-UI-sechelp: Overview Security card sizing (2026-12-16)
- **Files:** src/app.css (`.half-k .help` 14 px circle / 10 px "?" next to the 12 px label, hit area unchanged ≥24/44 px via `::after`; `.half-flags-h` centred + wraps; `.sec-body .hcard-hero` 17 px, was 20 px), tests/overview-health.test.ts.
- Backup: AUDIT/.backup/U-UI-sechelp.
- **Verified:** `npm test` 687/687; check 0/0.
- **Suggested commit:** `style(overview): smaller help icon and session count, centred fw4 chip on the Security card`

## U-R-thermal: System card temperature never showed on real routers (2026-12-16, approved by user)
- **Cause (verified on the user's 25.12 router):** rpcd checks file ACLs against the symlink-resolved path. `/sys/class/thermal/*` resolves to `/sys/devices/...` (different per board), so the session `file.read` of `thermal_zone0/temp` was always denied, and the failure was ignored without an error. The root-shell read worked, which hid it.
- **Files:**
  - openwrt/files/usr/libexec/rpcd/flux.monitor: new read-only `thermal` method (ucode + `ucode-mod-fs`, already a dependency). Lists every `thermal_zone*` and every `hwmon*/temp*_input`; no fixed zone, chip, driver or count; drops non-integer values and anything outside -40..150 °C; at most 64 sensors; falls back to `{"sensors":[]}`.
  - openwrt/files/usr/share/rpcd/acl.d/flux.json: `flux.monitor: thermal` in both read groups; the `/sys/class/thermal/thermal_zone0/temp` file ACL removed.
  - src/lib/schemas.ts `MonitorThermal`; src/lib/net.ts `routerTempC()` (hottest plausible sensor, whole °C) used by `getHardwareTelemetry`. A node without the method, a denied call or a junk reply shows no temperature, not an error.
  - src/lib/mockUbus.ts mock reply; tests/router-temp.test.ts (new); tests/network-lan-wan.test.ts; AUDIT/INVENTORY.md.
- Backup: AUDIT/.backup/U-R-thermal.
- **Verified:** `npm test` 694/694; check 0/0; eslint clean on changed files; build:gz 554.0 KB (budget 600). The helper's ucode has not been run on a device (no ucode on the dev host). HIL: after deploy, `ubus call flux.monitor thermal` on the Gateway and each node, then the System card.
- **Suggested commit:** `fix(overview): read router temperature through flux.monitor thermal (rpcd file ACL denies /sys/class symlinks)`

## U-UI-systemp: System card temperature + uptime pills (2026-12-16)
- **Files:** src/components/overview/OverviewSystemCard.svelte (the single "29°C · 3d 4h" chip becomes two pills: thermometer + temperature, power + uptime, each with screen-reader text and a tooltip), src/components/IconSprite.svelte (`i-temp`), src/lib/overview.ts `tempTone()` (<70 °C green, 70–84 °C amber, ≥85 °C red, same for every board), src/app.css `.sys-stat*` (status tokens, AA in both themes), src/locales/en.json (+3 keys), tests/router-temp.test.ts.
- Backup: AUDIT/.backup/U-UI-systemp.
- **Verified:** as U-R-thermal (same run). Not checked visually in a browser.
- **Suggested commit:** `style(overview): separate, heat-toned temperature and uptime pills on the System card`

## U-UI-lookup: Public IP "Look up" button sized to its row (2026-12-16)
- **Files:** src/app.css (`.ro-val > .btn`: 24 px tall, 12 px text, no 112 px min width; `.ro-row:has(> .ro-val > .btn)` centres tag and button; joins the shared `::after` hit-area rule, 44 px on coarse pointers), tests/touch-targets.test.ts. Applies to both "Look up" buttons (WAN page Live WAN Status, Overview WAN detail).
- Backup: AUDIT/.backup/U-UI-lookup.
- **Verified:** `npm test` 695/695; check 0/0. Not checked visually in a browser.
- **Suggested commit:** `style(wan): compact, centred Public IP "Look up" button in read-only rows`

## U-UI-wanuplink: WAN Wi-Fi uplink note in the caution (yellow) tone (2026-12-16)
- **Files:** src/components/wan/WanForm.svelte (`top-banner` → `caution`, the class of the Devices "beacons not signed in" banner), tests/wan-view.test.ts.
- Backup: AUDIT/.backup/U-UI-wanuplink.
- **Verified:** `npm test` 696/696; check 0/0. Not checked visually in a browser.
- **Suggested commit:** `style(wan): show the Wi-Fi uplink note in the caution tone`

## U-TD11: Connection check on Diagnostics (TO_DO item 11) (2026-12-18)
- **Files:** src/lib/connectionCheck.ts (new), src/components/ConnectionCheck.svelte (new, runes), tests/connection-check.test.ts (new, 16 tests), src/screens/Diagnostics.svelte (panel added), src/lib/net.ts (`WanStatus.linkDevice`: the cable device under PPPoE), scripts/i18n-extract.mjs (reads Prettier-wrapped and double-quoted `tr()` calls), tests/i18n-catalog.test.ts (extractor test), src/locales/en.json (regenerated, 2,667 keys).
- **What/why:** one button tests cable link (`network.device status {name}` carrier) → provider address (+ default route) → internet (`/bin/ping -c 3 -w 5`, both DIAG_TARGETS IPs) → name lookup (`/usr/bin/nslookup` via the router's own resolver); stops at the first failure with advice per protocol (DHCP/PPPoE/static/access point); a step the router can't answer is "Not checked", not a failure. CGNAT/double-NAT notice from the WAN address alone (no third-party lookup). Runs only on the button press. No new ACL entries: the exact commands were already allowed (test pins them).
- **Backup:** AUDIT/.backup/U-TD11.
- **Verified:** `npm test` 713/713; check 0/0; lint:changed clean; build:gz 557.7 KB (budget 600; +4.1 KB vs Phase 5 close); build:demo OK; headless Chrome on the demo build, 375 light + 320 dark, after pressing the button: overflow 0, unlabeled 0, low-contrast 0, console errors 0. UNVERIFIED on a real 25.12 router (carrier on DSA `wan` port, PPPoE `device` field): HIL row to add.
- **Suggested commit:** `feat(diagnostics): add step-by-step connection check with fix advice and NAT notice`

## U-TD9a: Access Map model, read-only (TO_DO item 9) (2026-12-18)
- **Files:** src/lib/accessMap.ts (new), tests/access-map.test.ts (new, 16 tests), src/lib/firewall.ts (`parseFirewallBase` extracted from `loadFirewall`, same output; `FirewallBase` type), src/locales/en.json (regenerated, 2,679 keys).
- **What/why:** pure fw4 reachability model from firewall + wireless UCI: per internal zone → router / internet / each other zone / inside (multi-network zone), internet → zone and → router. Rules in UCI order (full match decides, partial ones before it are exceptions, only exceptions that change the outcome are kept), forwardings, global/zone policies, port forwards + DMZ (WAN-sourced only), Wi-Fi SSIDs + isolation per zone, "what it can't see" (includes, banIP/pbr/mwan3, /etc/nftables.d). Purpose checks (trusted/guests/smart-home/kids/servers) → mismatches with severity. fw4 semantics are documented in the file header and stay UNVERIFIED against real packets until U-TD8b.
- **Backup:** AUDIT/.backup/U-TD9a.
- **Verified:** `npm test` 729/729; check 0/0; lint:changed clean. No UI yet (U-TD9b).
- **Suggested commit:** `feat(firewall): add read-only access map model with purpose checks`

## U-TD9b: Access Map screen (TO_DO item 9, read side) (2026-12-18)
- **Files:** src/screens/AccessMap.svelte (new, runes), src/components/accessMap/PathRow.svelte (new), src/lib/accessMapView.ts (new: labels, outcome, purpose store), tests/access-map-view.test.ts (new, 6 tests), src/lib/nav.ts (tab `accessmap` in Security & Firewall + quick page), src/components/Shell.svelte (lazy loader), src/components/ConnectionCheck.svelte (U-TD11 file: `$state<T | null>` typing only), src/locales/en.json (2,731 keys).
- **What/why:** per zone: networks, Wi-Fi SSIDs with isolation, purpose picker (kept in this browser, `flux-zone-purpose`, validated on read) with mismatch list, "what it can reach" (internet, router, other zones, inside), "what can reach it" (internet with port forwards/DMZ, other zones), each with Allowed/Blocked/Partly, the reason and the exceptions; "Not shown on this map". Loading/error+Retry/empty states. A test pins that none of these files can write.
- **Backup:** AUDIT/.backup/U-TD9b.
- **Verified:** `npm test` 735/735; check 0/0; lint:changed clean; build:demo OK; headless Chrome 375 light on the demo build: overflow 0, unlabeled 0, low contrast 0, console errors 0 (demo firewall has only lan/wan; multi-zone layout covered by unit tests only).
- **Suggested commit:** `feat(firewall): add Access Map screen showing who can reach what`

## U-TD8a: rpcd helper contract suite on real OpenWrt 25.12 (TO_DO item 8) (2026-12-18)
- **Files:** scripts/test/plugin-checks.sh (new), scripts/test/run.sh (runs it first), scripts/test/README.md (documented), AUDIT/TECH_DEBT.md (3 findings).
- **What/why:** installs flux.clients/monitor/mesh/ap, all flux*.json ACLs, the uci-defaults and the Makefile DEPENDS into a throwaway `ghcr.io/openwrt/rootfs:x86_64-25.12.6` container, then with the real ubusd + rpcd: `list` == registered methods; every method granted by an ACL and no ACL grant for a missing method; read methods answer a JSON object in time (all < 100 ms); bad input refused with no change to `flux` UCI or /etc/flux; rpcd answers `system board` in ~0.1 s during a `mesh.nodes` refresh; uci-defaults idempotent. JSON is read with a 3-line ucode reader inside the router (no host tools). Recorded defects run as KNOWN and must be flipped when fixed.
- **Findings (TECH_DEBT, not fixed: mesh area is gated):** `flux.mesh set_role` stores any role (Medium); `remove_node` answers ok for an invalid IP (Low); `flux.monitor clear_history` clears everything for an unknown target (Low). Also seen: the bare rootfs lacks `ucode-mod-rtnl`, so `flux.clients` dies silently without it (declared in DEPENDS; fine for packaged installs).
- **Backup:** AUDIT/.backup/U-TD8a.
- **Verified:** suite PASSED on 25.12.6 (podman, rootless) with 3 KNOWN; negative check: a planted ACL grant for `flux.mesh.nope` makes it FAIL; `sh -n` on both scripts; `npm test` unchanged (735/735). `run.sh` as a whole not re-run (needs playwright-core + a build): UNVERIFIED.
- **Suggested commit:** `test(openwrt): add rpcd helper contract suite against a real 25.12 rootfs`

## U-TD8b: firewall packet test on real fw4 + Access Map model proof (TO_DO items 8 and 9) (2026-12-18)
- **Files:** scripts/test/fw-checks.sh (new), scripts/test/fw-fixture.uci (new: firewall in the shape Flux writes, zones by `device`), scripts/test/fw-expect.txt (new: 18 probes shared by both tests), tests/access-map-packets.test.ts (new: model vs the same table), scripts/test/run.sh + README.md (run/document it), src/lib/accessMap.ts (header comment: what is now verified).
- **What/why:** inside the 25.12.6 container: 5 namespaces (lan, kid in lan zone with a fixed MAC, guest, iot, "internet") on veth pairs; fw4 loads the fixture; netcat TCP probes for lan/guest/iot → internet, MAC block (parental), router input with a guest exception, guest → lan printer exception, zone isolation, internet → router/lan, port forward DNAT; control pass with the ruleset flushed proves every BLOCK came from the firewall; nft syntax check of `meta hour`/`meta day`/`meta time` for U-TD10. `nsenter` instead of `ip netns exec` (rootless podman refuses the /sys remount).
- **Backup:** AUDIT/.backup/U-TD8b.
- **Verified:** fw-checks PASSED (18/18 probes + 9 controls + nft time syntax) on 25.12.6; access-map-packets 2/2 (model == packets); `npm test` 737/737; check 0/0; lint clean; `sh -n` both scripts. Limits: TCP only; IPv4 only; the container runs the host kernel, so kernel support for nft time matches on OpenWrt kernels is UNVERIFIED (userspace syntax VERIFIED).
- **Suggested commit:** `test(firewall): add fw4 packet test and prove the access map against it`

## U-TD11ui: Connection check becomes the first Diagnostics tool, stepper layout (user report) (2026-12-18)
- **User report:** the Connection check card was misaligned on desktop. **Cause:** app.css centers only panels with an *inline* `max-width` (`.main .panel[style*="max-width"]`); the card used a class, so it sat left while the Diagnostics tool panel was centered, and it touched the tool tabs. U-TD11 was checked only at 320/375 px, and `flux-frontend-standards` was not loaded.
- **Files:** src/components/ConnectionCheck.svelte (body only, no card: verdict banner + numbered stepper with connector, status chips, advice as `.caution`, NAT notice as `.caution`), src/screens/Diagnostics.svelte ("Connection check" is the first and default tab and renders in the shared centered tool panel; kept mounted so a result survives tab switches), src/lib/connectionCheck.ts (`stepName()`, skipped steps say "an earlier step failed"), tests/connection-check.test.ts (+2), src/locales/en.json.
- **Backup:** AUDIT/.backup/U-TD11ui.
- **Verified:** `npm test` 740/740; check 0/0; lint:changed clean; build:gz 567.5 KB; build:demo OK; headless Chrome 1440 light (pass) and 375 dark (ping patched to fail in a scratch copy): aligned with the tabs, overflow 0, unlabeled 0, low-contrast 0, console errors 0.
- **Suggested commit:** `fix(diagnostics): make connection check a Diagnostics tool with a stepper layout`

## U-TD9ui: Access Map redesign with a reachability grid (user request) (2026-12-18)
- **Files:** src/components/accessMap/AccessMatrix.svelte (new: zones + Internet rows × zones + Router + Internet columns, Allowed/Blocked/Partly chips with icons, sticky source column when scrolled sideways on phones, row buttons open the zone), src/components/accessMap/ZonePanel.svelte (new: networks and Wi-Fi chips, purpose picker in the header, purpose result as risk/check/good callouts), src/components/accessMap/PathRow.svelte (compact row with endpoint icon; exceptions fold into "N exceptions"), src/screens/AccessMap.svelte (Refresh with icon, grid card, zone tabs, Outgoing/Incoming side by side ≥~760 px content width, "Not shown on this map" in `details.adv` with count next to the label), src/lib/accessMapView.ts (`accessMatrix`, `cellLabel`, `endpointIcon`, `exceptionsLabel`, `OUTCOME_CHIP/ICON`), tests/access-map-view.test.ts (+2; no-write guard now covers the new components), src/locales/en.json.
- **Backup:** AUDIT/.backup/U-TD9ui.
- **Verified:** `npm test` 740/740 (plus the summary-pill test added after: access-map-view 8/8); check 0/0; lint:changed clean; build:gz 567.5 KB; build:demo OK; headless Chrome on a scratch multi-zone copy of the demo (guest + iot zones, NAS port forward; never shipped), 1440 light and 375 dark: overflow 0, unlabeled 0, low-contrast 0, console errors 0; summary label-to-pill gap measured 8 px.
- **Suggested commit:** `feat(firewall): redesign Access Map with a reachability grid`

## U-SA3: Load the frontend skills before every UI change (user request) (2026-12-18)
- **Files:** CLAUDE.md (rule 3: UI changes invoke `flux-frontend-standards` + design-language.md first; `frontend-design` for new screens/redesigns; check 320/375/1024/1440 light + dark), .claude/skills/openwrt-ui-quality/SKILL.md (§8 first bullet), .claude/skills/flux-frontend-standards/SKILL.md (new §0 "Load before you build").
- **Why:** U-TD11 shipped a misaligned card because the frontend skill was not loaded and desktop was never checked.
- **Backup:** AUDIT/.backup/U-SA3.
- **Suggested commit:** `docs(agents): require loading frontend skills before any UI change`

## U-UI-doctoralign: Network Doctor row text aligned with its icon (user report) (2026-12-18)
- **Cause:** `.doc-row` aligns to the top (`align-items: flex-start`, so multi-line rows keep the icon top-left); the ~22px title line therefore sat at the top of the 38px icon instead of beside its centre.
- **Files:** src/screens/Doctor.svelte (title line → `.doc-title`, `min-height: 38px` = `.devrow2 .ic`, centred; replaces an inline style), tests/doctor-layout.test.ts (new; fails on the old file).
- **Backup:** AUDIT/.backup/U-UI-doctoralign.
- **Verified:** `npm test` 742/742; check 0/0; lint:changed clean; build:gz 567.6 KB; build:demo OK. Headless Chrome (skills loaded: flux-frontend-standards + design-language): icon-to-title centre offset 0px at 1440 and 1024; at 375/320 the wrapped title+chip block centres on the icon, and rows taller than the icon keep it top-left; a warning row (scratch copy with detail + Open) offset 0px title / 1px Open at 1440; 1024 light, 1440 + 320 dark: overflow 0, unlabeled 0, low-contrast 0, console errors 0.
- **Suggested commit:** `fix(doctor): align finding text with its status icon`

## U-UI-flowpalette: Search footer, single focus ring, topology flow + tree links (user requests) (2026-12-18)
- **Search window:** shortcut hints centred, bar 44px tall (was ~37), key caps slightly larger (`.cmd-foot`, app.css).
- **Two outline boxes (user report):** open Search by click, close with Ctrl+K → focus returns to the Search button and the keyboard press makes it `:focus-visible`; `.tbtn:focus-visible` drew the hover ring (accent border + inset) **and** the global 2px outline. Now keyboard focus shows only the standard outline, also while the pointer still hovers (rule declared after the shared hover rule). Applies to all top-bar buttons.
- **Topology flow:** continuous stream of round beads over every link (`TopoFlow.svelte`, new, SVG namespace, aria-hidden), moving top to bottom, one bead period per 0.8 s loop so it never jumps; off under `prefers-reduced-motion`. A glowing single-pulse variant was tried and dropped at the user's request.
- **Crowded links (user report: 7 devices under 5 GHz):** expanded hubs now draw a tree (trunk → shared rail → one vertical drop per device, rounded corners) via `devLinks()` in `src/lib/overview.ts`; device row moved down (`TOPO.DEV_TOP` 180). Drops sit a full device spacing apart at any count. Known: on the Beacons hub, wired and wireless backhaul colours overlap on the shared rail.
- **Files:** src/app.css, src/components/overview/OverviewTopology.svelte (296 lines), src/components/overview/TopoFlow.svelte (new), src/lib/overview.ts, tests/ui-palette-topology.test.ts (new, 4), tests/overview-helpers.test.ts (geometry constants + devLinks test).
- **Backup:** AUDIT/.backup/U-UI-flowpalette.
- **Verified:** `npm test` 747/747; check 0/0; lint:changed clean; build:gz 567.9 KB; build:demo OK. Headless Chrome (flux-frontend-standards loaded): palette footer side gaps equal (181/181 px at 1440, 57/57 at 375); Ctrl+K repro with real CDP mouse/key input; flow animation running (dashoffset falls over time, 5 overlays); 5 GHz and Beacons expanded at 1440 light/dark and 375 dark: overflow 0, unlabeled 0, low-contrast 0, console errors 0.
- **Suggested commit:** `feat(overview): flowing topology links with tree layout; fix(ui): centred search hints and single focus ring`

## U-TD7a: Inventory of Flux-owned state + what a firmware update keeps (TO_DO item 7) (2026-12-18)
- **Files:** src/lib/fluxState.ts (new: `FLUX_STATE` registry, `stateEntryFor`, `keepList`), tests/flux-state.test.ts (new: fails on any unregistered `/etc/flux` path, Flux file in /etc/{nftables.d,umdns,apk}, or `flux-*` browser key; pins the keep list), AUDIT/FLUX_STATE.md (results).
- **Verified on OpenWrt 25.12.6 rootfs (`sysupgrade -l`):** kept by OpenWrt: /etc/config/*, /etc/crontabs/, /etc/nftables.d/ (corrects TO_DO 7a row 7), /etc/openvpn/*.ovpn, adblock lists. Lost: /etc/flux/*, /etc/umdns/flux.json, Flux feed list + key, /etc/sysupgrade.conf (not listed). vnstat/nlbwmon DBs live in RAM (lost every reboot). Tailscale state UNVERIFIED.
- **Rule adopted (user decision):** all Flux state registered in one place; keep list, heal and snapshots built from it.
- **Backup:** AUDIT/.backup/U-TD7a (new files only).
- **Verified:** `npm test` 751/751; check 0/0; lint:changed clean; build:gz 567.9 KB (registry is not imported by the UI yet).
- **Suggested commit:** `feat(firmware): add registry of Flux-owned state verified against 25.12 sysupgrade`

## U-TD7c1: Keep Flux data across firmware updates (TO_DO item 7) (2026-12-18)
- **Files:** openwrt/files/lib/upgrade/keep.d/flux (new: /etc/flux/ whole, /etc/umdns/flux.json, Flux feed list + key, /etc/sysupgrade.conf), openwrt/Makefile (install line in `Package/flux/install`), src/lib/fluxState.ts (`FLUX_DIR`; `keepList()` keeps /etc/flux/ as one folder so future Flux data survives too), tests/flux-state.test.ts (shipped file == `keepList()`, Makefile installs it), AUDIT/FLUX_STATE.md.
- **Why:** Beacons peer lists, pre-adoption copy, outage/speed history and the Flux feed were lost on every "keep settings" update (VERIFIED in U-TD7a).
- **Backup:** AUDIT/.backup/U-TD7c1 (Makefile).
- **Verified:** OpenWrt 25.12.6 rootfs with the file in /lib/upgrade/keep.d: `sysupgrade -l` now lists all /etc/flux files (incl. nested pre-adopt/ and a future history/ file), feed list + key, sysupgrade.conf, umdns file; comment lines and missing paths give no error. `npm test` 752/752; check 0/0; lint:changed clean; build:gz 567.9 KB. UNVERIFIED: SDK package build with the new install line (same pattern as existing lines; run scripts/test/build-apk.sh at the next package build).
- **Suggested commit:** `feat(packaging): keep Flux data and feed across sysupgrade via keep.d`

## U-TD1: Check the changed services before confirming an apply (TO_DO item 1) (2026-12-18)
- **What:** after an apply with rollback, Flux now confirms only when the services the change touched run again: Wi-Fi (radios up, each SSID that ran before has its interface again), network interfaces (up again; loopback ignored), DHCP/DNS (as many dnsmasq instances running). If one does not come back within the budget, the change is **not** confirmed and is rolled back right away, with a message naming it ("Wi-Fi did not come back: Guest …"). Applies to the automatic path (`applyWithVerifiedConfirm`) and to Keep in the dialog, on this router and on Beacons.
- **Design:** regression-based (only what ran just before the apply must run again, so a WAN cable already out never fails a change); a radio/SSID/interface switched off or removed by the change is skipped (read from the new config). Before-snapshot by a pre-apply hook in ubus.ts (`setPreApplyHook`, both clients; never blocks an apply). Budget 45 s, 75 s with an enabled 5 GHz radio on auto/52–144 (user Q1), capped 10 s before the confirm window closes; the generic staged-changes apply gives Wi-Fi changes a 90 s window (was 60). A read that fails = "could not check" warning, change kept (never blocks forever). Known limit: a brand-new SSID that never starts is not caught.
- **ubus (no ACL change; flux + flux-readonly already read all):** `network.interface dump`, `service list {name:"dnsmasq"}` (VERIFIED on 25.12.6 container), Wi-Fi via the existing `wirelessStatus()` (luci-rpc getWirelessDevices fallback; shape UNVERIFIED without radios), `uci get wireless/network`.
- **Files:** src/lib/healthProbes.ts (new), src/lib/confirm.ts, src/lib/ubus.ts (hook; remote client returned as a named const), src/lib/uciTx.ts, src/lib/defaults.ts (`TIMEOUT_MS.healthProbe/healthProbeDfs/healthRead/healthMargin`, `POLL_MS.healthProbe`, `APPLY_WINDOW_S`), src/components/ConfirmApply.svelte ("Checking Wi-Fi…" while Keep waits), tests/health-probes.test.ts (new, 11; the 2 failure-path tests fail without the probes), tests/helpers/mockRouter.ts (shrinks probe timing), src/locales/en.json.
- **Backup:** AUDIT/.backup/U-TD1.
- **Verified:** `npm test` 763/763; check 0/0; lint:changed clean; build:gz 570.4 KB; build:demo OK. UNVERIFIED: on hardware (HIL row to add: change an SSID to WPA3 on a wpad-basic image → "Wi-Fi did not come back", rolled back; DFS channel change → confirmed within 75 s). Dialog label not screenshot-checked (text-only change in the existing status line).
- **Suggested commit:** `feat(confirm): verify changed services are running again before confirming an apply`

## U-TD2: Per-change undo history and Change History screen (TO_DO item 2) (2026-12-20)
- **What:** Finished the Change History UI and route wiring on top of the `flux.history` rpcd helper and `changeHistory.ts` lib built 2026-12-18. Every confirmed Flux change and outside-Flux edit (LuCI/SSH) appears in System & Admin → Change History, with line diffs (credentials masked by default with per-entry Reveal toggle), read-only protection (metadata only; no `get` or Undo), graceful missing-helper empty state, and Undo confirmation staging the earlier config into the Changes Bar for review and apply-with-rollback.
- **Files:** `src/screens/ChangeHistory.svelte` (new), `src/components/history/HistoryDiff.svelte` (new), `src/lib/nav.ts`, `src/components/Shell.svelte` (lazy loader + `setHistoryPage(activePageId)`), `src/lib/uciText.ts` (i18n `tr()` errors; discriminated `words()` result to pass both ESLint `preserve-caught-error` and ES2020 TS target), `src/locales/en.json` (2,783 keys), `tests/change-history.test.ts`, `tests/security-hardening.test.ts` (expect `flux.history.record` after `uci.confirm`). Backend files completed 2026-12-18: `openwrt/files/usr/libexec/rpcd/flux.history`, `openwrt/files/usr/share/rpcd/acl.d/flux.json`, `openwrt/Makefile`, `scripts/test/plugin-checks.sh`, `src/lib/{changeHistory,fluxState,healthProbes,mockHistory,mockUbus,schemas,ubus,confirm}.ts`.
- **Backup:** `AUDIT/.backup/U-TD2`.
- **Verified:** `npm run check` 0 errors / 0 warnings; `npm run lint:changed -- --backup AUDIT/.backup/U-TD2 ...` clean; `npm run build:gz` 578.3 KB gzip (budget 600 KB OK); `npm run build:demo` OK; headless Chrome screenshots verified at `320`, `375`, `1024`, `1440` px light & dark (0 overflow, 0 runtime errors, diff expanded cleanly); `npm test` 773/774 (1 pre-existing unrelated failure: `tests/ui-keyboard.test.ts:303` stale regex against `site/index.html`, logged in `TECH_DEBT.md`).
- **UNVERIFIED:** `flux.history` 384 KB byte cap / low-space halving (not triggered in container tests); real-router wireless undo via rollback HIL row.
- **Suggested commit:** `feat(history): record every change and undo it through the normal apply`

## U-TD0: Mesh Seamless roaming toggle when all LAN Wi-Fi APs are disabled (TO_DO item 0) (2026-12-20)
- **What:** Fixed the hardware bug where Mesh Wi-Fi showed *Seamless roaming* **Off** even though `ieee80211r='1'` was configured on all `lan` APs (because `_roaming_on` skipped disabled interfaces). Added `_roaming_stats()` returning configured/active flags plus `lan_ap_total`/`lan_ap_enabled` (checking both `wifi-iface.disabled` and parent `wifi-device.disabled`, skipping `none`/`owe` encryption for roaming flags, and ignoring `sta`/non-LAN interfaces). Kept `roaming` as the configured flag (so `set_role controller` no longer triggers a redundant `wifi reload`), added inline hints in `public/plugins/mesh/mesh.js` (0 LAN APs, all disabled + **Open Wireless ›** button, or roaming enabled on disabled networks only), and re-read `flux.mesh status` after toggling.
- **Files:** `openwrt/files-mesh/usr/libexec/rpcd/flux.mesh`, `public/plugins/mesh/mesh.js`, `src/lib/mockUbus.ts`, `tests/plugins-mesh.test.ts`, `tests/mesh-membership.test.ts`.
- **Backup:** `AUDIT/.backup/U-TD0`.
- **Verified:** `sh -n flux.mesh`; `node --check public/plugins/mesh/mesh.js`; OpenWrt `25.12.6` container (`flux-plugins`) tested all 5 edge cases (`all_disabled_r1`, `radio_disabled_r1`, `mixed_r1_off_r0_on`, `zero_lan_aps`, `open_only_r1` — all exact); `npm run check` 0/0; `npm run lint:changed -- --backup AUDIT/.backup/U-TD0 ...` clean; `npm run build:gz` `578.3 KB` gzip (`600 KB` limit OK); `npm run build:demo` OK; `npm test` `775/776` (only pre-existing `tests/ui-keyboard.test.ts:303` mismatch against `site/index.html:957`).
- **UNVERIFIED:** real-router HIL row on `jiorouter,ax6000-jidu6j01` with both `lan` APs disabled.
- **Suggested commit:** `fix(mesh): report configured vs active roaming when all LAN Wi-Fi APs are disabled`

## U-TD7bw: Firewall include `table inet flux` + parental bandwidth limits migration (TO_DO item 7 row 7) (2026-12-20)
- **What:** Replaced direct writes to `/etc/nftables.d/flux-bw.nft` with an fw4 `type script` include (`firewall.flux_fw` → POSIX shim `/usr/share/flux/fw-include.sh` → `/usr/libexec/flux/fw-rules.uc`) that reads committed `/etc/config/flux` (`bw_limit` sections), validates every field strictly, and atomically replaces `table inet flux` at `priority filter - 1`. Caught live on 25.12.6 `/usr/share/firewall4/main.uc` that `fw4` `.`-sources `type script` includes in `sh`, and caught/fixed a ucode 3-arg `index()` infinite loop on quoted values. Dropped `/etc/nftables.d/flux-bw.nft` read/write grants from `flux.json` (least privilege). Updated `90-flux` (idempotent registration + legacy cleanup) and `Makefile` (install + `postrm` cleanup).
- **Files:** `openwrt/files/usr/share/flux/fw-include.sh` (new), `openwrt/files/usr/libexec/flux/fw-rules.uc` (new), `openwrt/files/etc/uci-defaults/90-flux`, `openwrt/files/usr/share/rpcd/acl.d/flux.json`, `openwrt/Makefile`, `src/lib/bandwidth.ts`, `src/lib/fluxState.ts`, `src/screens/ParentalControls.svelte`, `tests/fw-include.test.ts` (new), `tests/bandwidth.test.ts`, `tests/ubus-safety-failures.test.ts`.
- **Backup:** `AUDIT/.backup/U-TD7bw`.
- **Verified:** `sh -n` on `fw-include.sh` & `90-flux`; OpenWrt `25.12.6` container tested `fw-rules.uc --print` + `nft -c -f` (`NFT CHECK OK`) with valid, disabled, evil-injection, leading-zero IP, double-quote, empty, and unclosed-quote inputs; `npm run check` 0/0; `npm run lint:changed` clean; ACL JSON valid; `npm run build:gz` `578.0 KB` gzip (`600 KB` limit OK, `-0.3 KB`); `npm run build:demo` OK; `npm test` `779/780` (only pre-existing `tests/ui-keyboard.test.ts:303`).
- **UNVERIFIED:** real-router `fw4` reload + hardware packet rate limiting (HIL row pending; flow offloading bypasses `limit rate over`).
- **Suggested commit:** `feat(firewall): move parental bandwidth limits to a fw4 include building table inet flux`

## U-TD10: People groups, timed pause, and bedtime schedules via `table inet flux` (TO_DO item 10) (2026-12-20)
- **What:** Extended `/usr/libexec/flux/fw-rules.uc` to read `config person`, `config pause`, and `config bedtime` from committed `/etc/config/flux` and generate strict MAC-based (`ether saddr { ... }`) `forward`-hook rules at `priority filter - 1` (immediately stopping already-open flows while leaving router DHCP/DNS and same-network LAN reachable). Overnight bedtime windows split cleanly at midnight and shift morning days forward by one day (`mon/fri 21:00–07:00` → `Monday/Friday >= 21:00` + `Tuesday/Saturday < 07:00`). Added `src/lib/people.ts` and `ParentalPeople.svelte` under a new `By device | People` tab in `ParentalControls.svelte` with hardware flow offloading warning, DST/IPv6 privacy notes, read-only guard, and delete confirmation cleaning orphaned pause/bedtime rules.
- **Files:** `openwrt/files/usr/libexec/flux/fw-rules.uc`, `src/lib/bandwidth.ts` (exported `ensureFirewallIncludeAndReload`), `src/lib/people.ts` (new), `src/components/parental/ParentalPeople.svelte` (new), `src/screens/ParentalControls.svelte`, `src/locales/en.json` (2,825 keys), `tests/people.test.ts` (new).
- **Backup:** `AUDIT/.backup/U-TD10`.
- **Verified:** OpenWrt `25.12.6` container (`flux-plugins`) `fw-rules.uc --print` + `nft -c -f` (`PEOPLE NFT CHECK OK`); `npm run check` 0/0; `npm run lint:changed` clean; `npm test` `783/784` (only pre-existing `tests/ui-keyboard.test.ts:303`); `npm run build:gz` `582.9 KB` gzip (`600 KB` limit OK, `+4.9 KB`); `npm run build:demo` OK; headless Chrome screenshots `320/375/1024/1440` light & dark (0 overflow, 0 errors).
- **UNVERIFIED:** real-router HIL packet blocking + timed pause expiry (flow offloading bypass warning shown when `flow_offloading_hw='1'`).
- **Suggested commit:** `feat(parental): add People groups with timed pause and overnight bedtime via table inet flux`

## U-TD9c: Access Map zone purposes on router + rollback-protected Fix buttons (TO_DO item 9) (2026-12-20)
- **What:** Moved Access Map zone purposes to `/etc/config/flux` (`config zone_purpose 'zp_<zone>'`) with one-time browser import from `flux-zone-purpose`, and added `<Modal>`-confirmed, `applyWithVerifiedConfirm`-backed Fix buttons for `reaches-other` (adds REJECT rule), `reaches-router` (non-`lan` only: adds DHCP/DNS allow rules + sets input REJECT), and `no-isolation` (enables `isolate='1'` on matching AP SSIDs). Read-only users see no edit/fix actions.
- **Files:** `src/lib/accessMapFix.ts` (new), `src/lib/fluxState.ts`, `src/components/accessMap/ZonePanel.svelte`, `src/screens/AccessMap.svelte`, `tests/access-map-fix.test.ts` (new), `tests/access-map-view.test.ts`.
- **Backup:** `AUDIT/.backup/U-TD9c`.
- **Verified:** `npm run check` 0/0; `npm run lint:changed` clean. (Full `npm test` + builds run in final goal audit.)
- **Suggested commit:** `feat(access-map): store zone purposes on router and add rollback-protected fixes`

## U-TD4a: Browser-side exponential login back-off (TO_DO item 4, option a) (2026-12-20)
- **What:** Added UX-only exponential retry delay (`1, 2, 4, 8, 16, 30 s` max) on consecutive wrong-credential errors (`UbusError.code === 6`), persisted across reload in `sessionStorage` (`flux-login-backoff`, registered in `fluxState.ts`), reset on successful login, and ignored on network/unreachable errors. Documented clearly as UX-only (not a security boundary against direct `/ubus` callers).
- **Files:** `src/lib/loginBackoff.ts` (new), `src/lib/fluxState.ts`, `src/components/Login.svelte`, `tests/login-backoff.test.ts` (new).
- **Backup:** `AUDIT/.backup/U-TD4a`.
- **Verified:** `npm run check` 0/0; `npm run lint:changed` clean. (Full `npm test` + builds run in final goal audit.)
- **Suggested commit:** `feat(auth): add browser-side exponential login back-off`

## U-HIL-AP-COLUMNS-2 (2026-12-24): Adopted column closed, Monitored column under way (HIL specs only)
- New rows: FB2c-ADP/-MON (AP side of "Copies on other routers", asserts the HW-52 name+MAC key and "This router"),
  SW6 (Refresh feed = real `apk update`, Search feed = `apk search`, Install iperf3 / Remove, world byte-exact; replaces
  the lost A7 spec), OPMODE-MON-RB (user-approved: Switch to Gateway Mode applied on the Monitored AP, never kept;
  rollback byte-exact, also with firewall/odhcpd off at boot), EQ-PKG-ADP (Install buttons by equivalence, user decision).
- Spec fixes: FB2c accepts the exchange's fresh R1 snapshot + store normalisation; AM2 ignores disabled SSIDs (as Flux
  does); SW1 reads names with textContent (closed "Firmware parts" details); M2-GW uses the visible row/card (mobile);
  W6 picker matches the DUT's own SSID.
- Lab: R2's own Wi-Fi for the Monitored column = FluxMON-24/-5 (sae-mixed); stock wireless saved, restored before M6.
- Suggested commit: `test(hil): close the Adopted AP column, add FB2c-AP/SW6/OPMODE-MON-RB rows and Monitored fixes`

## U-HW55-wifi-defaults (2026-12-24)
- src/lib/wireless.ts saveSsidSection: disabled/hidden/isolate = '1' when on; turned off = option deleted; already off
  = untouched (a LuCI-set '0' stays). tests/hw55-wifi-defaults.test.ts (3). Backup AUDIT/.backup/U-HW55-wifi-defaults/.
- Suggested commit: `fix(wifi): never write default-valued hidden/isolate/disabled options; remove them when turned off (HW-55)`

## U-HW55c-mesh-apply (2026-12-24)
- openwrt/files-mesh/usr/libexec/rpcd/flux.mesh (Wi-Fi apply on an AP): `disabled` deleted, `hidden`/`isolate` '1' when
  on else deleted (never a written '0'); 802.11r/FT unchanged. Source test in tests/hw55-wifi-defaults.test.ts; HIL check
  = MODE-UP on R2. Backup AUDIT/.backup/U-HW55c-mesh-apply/.
- Suggested commit: `fix(mesh): Wi-Fi sync writes no default-valued disabled/hidden/isolate on APs (HW-55)`

## U-HW56-wizard-wifi (2026-12-24)
- src/lib/wireless.ts stagePrimarySsidAcrossRadios: skip a main SSID whose name, security and password already match.
  tests/hw56-wizard-wifi-unchanged.test.ts (2). HIL: WZ-PW on R2 (Monitored). Backup AUDIT/.backup/U-HW56-wizard-wifi/.
- Spec: WZ-PW keeps bands apart (password-only), collects toasts, asserts no Keep dialog.
- Suggested commit: `fix(wizard): leave Wi-Fi that already matches untouched; no 802.11r turned on by a password-only run (HW-56)`

## U-PC-NARROW (2026-12-24): Parental detail card stacks its form rows when narrow
- Found in the HW-57 screenshots: at 1024 px the detail card beside the device list is ~360 px, the global .form-row
  keeps a 284 px label column, and the Blocked days chips stacked in one column and spilled past the card's edge.
  Pre-existing (ParentalSchedule unchanged by HW-57).
- src/screens/ParentalControls.svelte: the detail panel is a size container; under 620 px its form rows stack (as .form-row
  does on phones). Mock verified 320/375/1024/1440 light + dark: no chip outside the card, no horizontal scroll.
- Test: tests/pc-narrow.test.ts. Backup AUDIT/.backup/U-PC-NARROW/.
- Suggested commit: `fix(ui): stack Parental schedule rows in the narrow detail card so day chips stay inside`

## U-HIL-GW-REGRESS (2026-12-24): Gateway regression for HW-52..56 + Monitored-run harness fixes (HIL specs only)
- Gateway regression on R1 for today's fixes: W1, W3b, W4, W5, W4-DEL, W9b..W16, W6, W7(-RB), W8, WZ-PW, WZ1, WZ5,
  FB2, S2-B, BC: pass (FB2c skips with a reason while no Adopted AP is in the mesh).
- Spec updates to the product's intended behaviour, not weakened checks:
  - W4: a new SSID has no `disabled` option (HW-55b).
  - W13a: a legacy `isolate '0'` goes away on save (HW-55).
  - W1/M2-W: the key locator excludes the "Show password" button.
  - W1 afterAll: puts R1's Wi-Fi back if a row died after its factory precondition.
  - FB2c / W6: need an online Adopted AP (`gwHasAdoptedAp` in lib/dut.ts).
  - N2-MON: an AP's explicit `ndp 'disabled'` is removed (odhcpd default) by a non-relay IPv6 save.
  - WZ5-MON: a wizard run that writes the SSID adds Flux's 802.11r defaults (by design; HW-56 spares unchanged SSIDs).
- Harness bug: `apBssidOf` returned the 5 GHz BSSID of a both-band SSID (`iw dev` lists phy1 first), so W7-MON's
  2.4 GHz probe never found the guest network; it now looks only at the probe radio (phy0 by default).
- Backups AUDIT/.backup/U-HIL-GW-REGRESS/.
- Suggested commit: `test(hil): Gateway regression for HW-52..56; Monitored AP rows for firewall, network, guest/IoT, VPN, alerts`

## U-AP-WIFI-NOIP (2026-12-24): HW-58 Wi-Fi devices without a known address are listed in Devices
- Found by DV3-MON: a client associated to R2 (Monitored AP, DHCP off) never appeared in R2's Devices; resolveClients
  (src/lib/clients.ts) dropped clients with no IP and never added hostapd-only stations.
- `resolveClients({ includeUnaddressedWifi })` + `getClients(client, { includeUnaddressedWifi })`: only `loadDevices`
  asks for them; pickers that need an IP keep the old contract. Router's own MAC still excluded.
- Tests: tests/hw58-ap-wifi-noip.test.ts (3). Spec fix: L3 uses the hostname field's aria-label. Backup AUDIT/.backup/U-AP-WIFI-NOIP/.
- Suggested commit: `fix(devices): list Wi-Fi stations the router has no address for (Monitored AP showed none)`

## U-HIL-X23 (2026-12-24): X2 apk uninstall + reinstall, X3 sysupgrade keep-settings (HIL specs; user-approved rows)
- New tests/hil/x-lifecycle.hil.ts (agent-written, run by the main session on standalone R2; refuses the Gateway).
- X2 PASS on R2: apk del of flux-full/flux-mesh/flux removes exactly the simulated plan (+ etherwake, umdns, usteer,
  ucode-mod-uclient: dependencies only Flux pulled in); SSH, uhttpd and LuCI keep working; network/dhcp/wireless
  byte-exact; Flux files, ACLs and ubus flux.* gone; reinstall from the signed feed: same versions, world md5,
  configs (removed unmodified dependency defaults come back byte-exact), /etc/flux, sign-in.
- Harness facts verified on apk 3.0.5: `apk fetch name=ver` fails ("unable to select package") → fetch by name and
  check the file version; a reinstalled dependency whose config Flux modified (usteer) leaves `<cfg>.apk-new`
  (apk's rule; logged and removed by the row).
- Suggested commit: `test(hil): X2 apk uninstall/reinstall + X3 sysupgrade keep-settings lifecycle rows`

## U-HW59-heal-keep (2026-12-24, user-approved packaging fix): Flux survives a keep-settings firmware upgrade
- openwrt/files/lib/upgrade/flux.sh: add /etc/flux/heal-manifest.json and heal-stash.tar.gz to the keep list after
  writing them (sysupgrade's list was built before the hook ran, so only the trigger travelled).
- Test: tests/hw59-heal-keep.test.ts (source + real order in the 25.12.7 rootfs via podman; red before the fix).
- Backup AUDIT/.backup/U-HW59-heal-keep/.
- Suggested commit: `fix(packaging): keep Flux's heal manifest and stash across sysupgrade so Flux heals itself`

## U-HW60-heal-world (2026-12-24, user-approved packaging fix): heal no longer pins Flux in apk world
- lib/upgrade/flux.sh: heal manifest schema 2 adds `world` (healable packages the owner had in /etc/apk/world).
- usr/libexec/flux/heal: restore_world after a complete heal: owner packages re-added unpinned; reinstalled
  dependencies dropped from world only if `apk del --simulate` would purge nothing. Schema-1 manifests: unpin Flux only.
- Test: tests/hw60-heal-world.test.ts (source + 2 container runs with a recording apk stub; red before the fix).
- Backup AUDIT/.backup/U-HW60-heal-world/.
- Suggested commit: `fix(packaging): restore apk world after the post-upgrade heal so Flux updates keep working`

## U-HIL-X3 (2026-12-24): sysupgrade keep-settings on R2 passes
- X3 (tests/hil/x-lifecycle.hil.ts) on R2 with the official 25.12.7 image: first run found HW-59 and HW-60, both fixed
  (see above). Re-run pass: Flux served 41 s after flashing from the stash, heal report ok, world unchanged, configs
  byte-exact, host keys kept, blank sign-in. X3 now asserts no Flux pin / no promoted dependency in world.
- R2 then redeployed to the working tree and re-adopted as Adopted AP (S1d + S1e pass).
- Suggested commit: `test(hil): X3 sysupgrade keep-settings passes; assert apk world restored`

## U-MESH-ROAM (2026-12-24, approved plan AUDIT/PLAN-MESH-ROAMING.md): Mesh Wi-Fi roaming tuning, part 1
- public/plugins/mesh/mesh.js: shared preset + Custom control (same segmented style as Roaming assistant) for
  "Move to another router when it is stronger by" (signal_diff_threshold; 5/8/12 dB, default 8, Custom 3–30; parent
  Seamless roaming, off = 0), "Steer when the 2.4 GHz signal is at least" (band_steering_min_snr; -70/-65/-60 dBm,
  default -65, Custom -85..-40; parent Band Steering; off = band_steering_interval 0, on = option removed = usteer's
  30 s default), Roaming assistant + Custom (-90..-55, exact, never rounded), Advanced "How firmly to move devices"
  (aggressiveness; Ask only 1 / Ask, then insist 2 / Firm 3, Custom 0–4; always written because usteer's default 3 is
  not Flux's 1). Custom validated (whole numbers in range, message, aria-invalid). Cards widened 720 → 960px; toggle
  spacing + alignment per user screenshots; container query for narrow cards; one line per firmness level.
- usteer semantics verified from openwrt/usteer source (band_steering.c: min SNR gates on the 2.4 GHz signal; interval 0 = off).
- Sync: MeshSteering gains `tune` {diff, band_min, aggr} (meshCrypto.ts + flux.mesh _main_wifi_json, same shape/order);
  present only once `aggressiveness` is written, so older setups keep their exact profile revision. Adopted APs apply it
  in _apply_payload_steering (validated in ucode AND shell; invalid → untouched). New Gateway default: Ask only.
- Tests: tests/mesh-roam-tuning.test.ts (9, incl. real ucode+uci in the 25.12.7 rootfs), plugins-mesh updated.
  HIL: MR1 new (pass), S2-R2 / MESH-LOCK-ADP / W14-AIR updated + pass; byte-exact restores (exact file snapshots).
- Remaining from the plan: Roaming health check (+ Fix) and the real-roaming hardware test (laptop, txpower).
- Backup AUDIT/.backup/U-MESH-ROAM/.
- Suggested commit: `feat(mesh): roaming tuning presets + Custom (move margin, 5 GHz level, assistant, firmness) synced to Adopted APs`

## U-FT-OFF-REMOVE (2026-12-24, user request): one 802.11r behaviour for Main Wi-Fi and Mesh Wi-Fi
- src/lib/wireless.ts: Fast roaming off (or an open network) removes ieee80211r/mobility_domain/ft_over_ds/
  ft_psk_generate_local instead of writing ieee80211r '0' (HW-55 rule), the same as Mesh Seamless roaming.
- src/lib/audit.ts: "Fast Roaming off" finding treats unset as off (C-54).
- Same words in both places: Main Wi-Fi hint "Mesh Wi-Fi → Seamless roaming turns this on for all main Wi-Fi networks,
  plus 802.11k/v and steering."; Mesh: "Turns on Fast roaming (802.11r) for all main Wi-Fi networks, plus 802.11k/v and steering."
- Roaming hint reworded: "Seamless roaming is set only on Wi-Fi networks that are turned off. Turn it off and on again to
  apply it to the networks in use." Demo fixed: mock main networks carry 802.11r, mock set_roaming sets/removes it, so
  the hint no longer shows falsely. R1 live: roaming true, roaming_active true (hint not shown).
- Tests: tests/ft-off-remove.test.ts (5); wireless-mesh-ap updated. HIL W11 (asserts all 4 options removed) + W14-AIR pass on R1.
- Backup AUDIT/.backup/U-FT-OFF-REMOVE/.
- Suggested commit: `fix(wifi): Fast roaming off removes 802.11r options; align Main Wi-Fi and Mesh roaming wording`

## U-ROAM-HEALTH (2026-12-24, approved plan AUDIT/PLAN-MESH-ROAMING.md): Roaming health check + Fix
- New src/lib/roamingHealth.ts (pure rules) used by Config Health (audit.ts) and the Mesh Wi-Fi page (plugin API
  mesh.roamingHealth / mesh.fixRoaming → audit.readGatewayRoamingHealth / fixGatewayRoamingHealth). Gateway of a mesh only:
  802.11k/v on every main LAN AP with 802.11r (802.11k only where wpad has no 802.11v, as flux.mesh writes), fast roaming
  group 4f57 (what Adopted APs use), no random BSSID, usteer running, usteer on the LAN, every Adopted AP in
  `usteer remote_hosts` (info only, explained, never auto-fixed). Fixes run through applyAuditFixes (apply-with-rollback,
  then Adopted AP sync); usteer added to its pending-change guard. Mock: usteer.remote_hosts; mock 802.11r networks carry
  what set_roaming writes. Mesh card: All good / N to check, Fix / Fix all (confirm with the consequence), Refresh.
- Tests: tests/roaming-health.test.ts (8). HIL RH1 pass on R1+R2 (byte-exact). Backup AUDIT/.backup/U-ROAM-HEALTH/.
- Suggested commit: `feat(mesh): Roaming health check with fixes on the Mesh page and in Config Health`

## U-FT-KEYHOLDER (2026-12-24, user-approved, HW-61 High): WPA3 fast roaming between routers works
- Flux no longer writes ft_psk_generate_local: OpenWrt netifd picks it per security type (1 for WPA2-PSK; 0 + shared
  R0KH/R1KH key holders from mobility domain + key for WPA3/mixed/Enterprise). Main Wi-Fi (wireless.ts FT_KEY_LOCAL),
  AP mode, wizard, the Config Health fast-roaming fix, flux.mesh set_roaming and the Adopted AP apply remove an old '1'.
  Roaming health rule roam-ft-key-local (+ Fix + sync) migrates existing installs.
- Found by the real roaming test (laptop, R1→R2): before = Invalid PMKID + 5.4 s reconnect; after = 0.73 s FT roam.
- Also: a stray apostrophe in a ucode comment inside flux.mesh's single-quoted block broke the whole rpcd object on
  deploy (caught by HIL within minutes, fixed); new tests/rpcd-shell-syntax.test.ts runs `sh -n` on every router script.
- Tests: roaming-health (rule, fixes, never-written), ft-off-remove updated, rpcd-shell-syntax. HIL RH2 pass.
- Backup AUDIT/.backup/U-FT-KEYHOLDER/.
- Suggested commit: `fix(wifi): let OpenWrt choose ft_psk_generate_local so WPA3 fast roaming works between routers`

## U-MESH-ROAM UI follow-ups (2026-12-24, user requests)
- Roaming health card above Smart Wi-Fi & Roaming; auto-checks every 60 s with the page refresh (quiet, no flicker),
  same Auto badge as Routers in this mesh. "How firmly to move devices" is a normal row below Roaming assistant
  (Advanced section removed; knob aligned with the knobs above). Captions: "Steer to 5 GHz when the 2.4 GHz signal is
  at least"; Roaming assistant "Ask devices to move when their signal drops below" (accessible name = caption), its
  description no longer repeats it. Checked at 320/375/1024/1440, light + dark.

## U-REL-FEED-CHECK (2026-12-24, user-approved CI change)
- Finding: v0.3.0's "Release packages" run was green (incl. "Publish package feed (GitHub Pages)", deployment active),
  but Pages kept serving the 10:56 site whose apk feed is 0.2.3 (manifest, packages.adb, .apk byte-identical to the
  v0.2.3 release), so routers (feed = github.io/flux/apk) never saw 0.3.0. Root cause on GitHub's side not visible
  without repo auth; user to re-run the Pages job / check Settings > Pages.
- .github/workflows/release.yml: new last step in the pages job, "Verify the live apk feed serves this version":
  the built feed must contain flux-<ver>-r*.apk, and the live manifest (cache-busted, polled 15 min) must list it and
  Pages must serve it; otherwise the run fails with a plain error. Verified against the live feed (0.2.3 pass,
  0.3.0 fail as expected). tests/release-feed-check.test.ts runs the step's own script with a fake curl.
- Backup AUDIT/.backup/U-REL-FEED-CHECK/.
- Suggested commit: `ci(release): fail the release when the live apk feed does not serve the new version`
- (same unit, user report) "Node.js 20 is deprecated … softprops/action-gh-release@v2": bumped to @v3 (v3.0.0 notes:
  runtime moved to Node 24, no other change; inputs files / fail_on_unmatched_files / generate_release_notes / body
  verified in v3 action.yml). Every other action in the workflows checked: node24 (upload-pages-artifact is composite
  over upload-artifact v7, node24). Test guards against @v1/@v2.
  Suggested commit: `ci(release): action-gh-release v3 (Node 24 runtime)`

## U-MESH-EMPTY (2026-12-24, HW-63, user decision "mirror it")
- Bug (user): Gateway deleted 2.4 GHz → Adopted AP followed; deleted 5 GHz (last main network) → AP kept it.
  Cause: sync_wifi (TS + rpcd) refused every empty profile (C-52), so the last delete never reached the AP.
- Fix: meshSync readGatewayMainWifiProfile sets `noNetworks` only when the wireless config was read, has radios and
  no broadcast main network; sync/adopt payloads then carry `no_networks: true`. flux.mesh `_profile_kind` applies
  an empty list only with no_networks === true + a profile_rev (sync_wifi and set_mode adopt); anything else still
  refused. Matcher already removes only main LAN APs. No radios → refused with "This router has no Wi-Fi radios…".
  Wireless + All-bands delete dialogs on a Gateway warn when deleting the last main network
  (wirelessView.deletesLastMainNetwork). Mock parity (refusal no longer stores the rev in the beacon mock).
- Tests: tests/sync-empty-profile.test.ts (rewritten C-52 case + rpcd/mock rule + helper + dialogs);
  HIL tests/hil/s2-mesh-empty.hil.ts ME1 pass; R2 refuses 4 incomplete payloads unchanged. Lab restored.
- Backup AUDIT/.backup/U-MESH-EMPTY/.
- Suggested commit: `fix(mesh): mirror the Gateway's last deleted Wi-Fi network to Adopted APs`

## UI fix: Software > Sign in to Beacons dialog (2026-12-24, user screenshot)
- BeaconSignInModal used the login screen's `.field` (icon input): labels beside the boxes, text pushed right,
  unequal input widths; three action buttons wrapped unevenly. Now the in-app sign-in form (as HealthSignInModal:
  stacked labels, full-width inputs), plainer intro text, actions: Skip on its own full row, Cancel + Sign in & Continue
  side by side (all widths when Skip shows; Modal's narrow grid otherwise); labels may wrap at 320 px (44 px targets).
  Skip label "Skip unsigned-in & Update Reachable" → "Skip these & update the rest". Sign in disabled without a user.
- Checked 320/375/1024/1440 light + dark (no overflow, equal inputs). tests/beacon-signin-modal.test.ts;
  tests/ui-keyboard.test.ts label updated. HIL SW5 pass on R1/R2.
- Suggested commit: `fix(ui): Sign in to Beacons dialog layout`

## HIL firmware image must be named (2026-12-24, user request)
- Finding (user): R2 had wpad-basic-mbedtls although the user's own image bakes in wpad-mbedtls. Cause: the HIL
  firmware rows defaulted HIL_FW_IMG to the stock downloads.openwrt.org image (default package wpad-basic-mbedtls);
  a sysupgrade installs the image's packages and Flux's heal restores only Flux's own (by design). Not a Flux bug.
- tests/hil/lib/firmware.ts firmwareImage(): HIL_FW_IMG is required (no default), must be a file; optional
  HIL_FW_SHA pins it. X3 (x-lifecycle) and FW-UPV (s0-gw-last) use it; the hard-coded official sha is gone.
  Unset → the row fails at once with how to name the image (verified on R2: same boot_id, nothing uploaded).
  tests/hil-firmware-image.test.ts.
- Suggested commit: `test(hil): firmware rows require an explicitly named image (HIL_FW_IMG)`
