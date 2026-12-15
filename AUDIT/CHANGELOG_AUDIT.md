# CHANGELOG_AUDIT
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
