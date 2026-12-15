# TECH_DEBT (out-of-scope findings; file:line | severity | problem | fix | found during)
| tsconfig.json:7 | Medium | Only `strict`; baseline also needs noUncheckedIndexedAccess, exactOptionalPropertyTypes, noImplicitOverride, noFallthroughCasesInSwitch | Phase 1 unit | U-SA1 |
| package.json:11 | Medium | No ESLint config/script | Phase 1: add flat-config ESLint + svelte/ts plugins | U-SA1 |
| package.json:11 | Medium | No E2E (Playwright), component tests or coverage gate | Phase 6 | U-SA1 |
| scripts/gzip-dist.mjs | Medium | No enforced gzip bundle budget | Add size check failing over budget | U-SA1 |
| tests/hil/ | Medium | HIL matrix + harness absent | Phase 7 | U-SA1 |
| openwrt/files-mesh/usr/libexec/rpcd/flux.mesh:424, etc/uci-defaults/92-flux-mesh:46 | Low | opkg fallback branches (pre-25.12). swconfig paths are intentional (R7 decision) | Remove opkg branches | U-SA1, classified U-P0 |
| .agents/skills/flux-md-feedback-workflow/SKILL.md:21 | Low | Cites old AGENTS.md §9.1/§1.6 numbering | Point to openwrt-release-check Plan First | U-SA1 |
| openwrt/files/usr/libexec/rpcd/flux.clients:34 | Medium | Neighbor probe is AF_INET only, so **wired** IPv6-only devices are still hidden when the kernel probe is active (`clients.ts` liveProbeOk filter) | Also dump AF_INET6 neighbors (skip fe80 for display), add HIL row | U-BUG1 |
| src/lib/clients.ts:resolveClients | Low | An associated Wi-Fi station with no address from any source (no hint, no lease) is still not listed; LuCI lists it by MAC | Allow assoc-only rows with `ip: ''` once consumers handle an empty IP | U-BUG1 |
| vite.config.ts:41 | Medium (Phase 2) | Dev server binds 0.0.0.0 with `allowedHosts: true` (Vite DNS-rebinding protection off) while proxying /ubus to a real router with an admin session | Default to localhost; allow LAN host only via explicit env/CLI; keep allowedHosts default | U-T1 |
| tsconfig.json include | Medium | tests/*.ts are never type-checked (esbuild strips types; tsconfig includes src only), so test code can drift from the typed API | Add a tests tsconfig (or include tests/) to `npm run check` | U-T3c |
| .gemini/hooks/session-start.mjs:11-18 | Medium | Missed in the skills-alignment inventory: Gemini CLI session hook still points to retired skills (`openwrt-task-bootstrap`, AGENTS.md "Sections 0-10") | **Proposal P5 (needs user approval, hooks are enforcement):** reuse the U-HOOKS session text (no git, baseline skill, release check, STATE.md) | U-T4 |
| src/components/ApDetailPage.svelte, DeviceDrawer.svelte, RebootWait.svelte, src/screens/Lan.svelte, ChangesBar.svelte, NetworkMap.svelte | Medium | 39 `svelte/infinite-reactive-loop` findings (reactive statement may re-trigger itself via async/tick); possible real loops or flicker | Review each when the component is touched (runes migration) | U-T4 |
| (repo) | Info | Legacy lint baseline 2026-12-14: 309 errors / 980 warnings in 146 of 222 files (957 no-explicit-any, 220 svelte/require-each-key) | Ratchet via `npm run lint:changed`; fix when touched | U-T4 |
| src/lib/apMode.ts | Low | `wan`/`wan6` interface names hardcoded in AP mode switch (C-22 residual) | Resolve WAN sections at runtime (resolveWanSection) | U-M7 |
| src/screens/Wireless.svelte, src/lib/wireless.ts:loadCountryList | Low | C-37 residual: no add/delete risk prompts in the screen; `radio0` fallback in loadCountryList; guest `dest_port '53 67 68'` (UNVERIFIED); hardcoded /24; lib error strings not via t() | Fix when touched | U-M8 |
| src/screens/GuestNetwork.svelte | Low | Reload after one row's save drops unsaved edits on other rows (C-33 side effect) | Per-row drafts kept across reload | U-M8 |
| src/lib/vlanAdapters.ts (swconfig) | Medium | C-50 residual: swconfig `vid`/`num_vlans` not handled (UNVERIFIED, no hardware) | Fix with a swconfig fixture + HIL if hardware appears | U-M9 |
| src/lib/segments.ts, segmentsModel.ts | Low | C-51 residual: `lan` interface name and 192.168.1.1 / 10.99.0.1 fallbacks (resolveLanSubnet, suggestFreeSubnet, mainLanIface) | Resolve from router config | U-M9 |
| src/lib/audit.ts | Low | C-57 residual: SAE fix offered without checking wpad supports SAE (no verified detection method) | Detect via `hostapd`/wpad capability once verified on 25.12 | U-M10 |
| src/lib/fleet.ts, src/lib/devices.ts:122 | Medium | C-58 residual: no shared snapshot per tick; beacons polled as often as Gateway; `loadDevices().catch(() => [])` hides a failed read as "no devices" | One snapshot per tick; error state instead of empty list | U-M10 |
| src/lib/meshSync.ts, fleet.ts | Low | C-60 residual: dead IP-conflict check; 192.168.1.1/eth0/wan fallbacks; `flux.mesh status` side-effect call in the fleet poll | Fix when touched | U-M10 |
| tests/g4-fleet-health.test.ts (C-55) | Low | Test takes ~22 s because applyUpdate's 2 s poll is real time | Injectable poll interval in update.ts | U-M13 |
| src/lib/vpn.ts:addOvpnClient | Low | C-65 residual: an existing .ovpn file not referenced in UCI can still be overwritten | file.stat before write | U-M11 |
| src/lib/bandwidth.ts, src/screens/ParentalControls.svelte | Medium | C-66 residual: IPv6 downloads unlimited; ParentalControls keys a download limit on a non-reserved IP; `saveBandwidthLimit` accepts any IPv4 | Require reservation in lib + update caller/tests | U-M11 |
| src/components/ApDetailPage.svelte | Low | Passes `'br-lan'` to `wake` explicitly (C-67 residual) | Let `wake` resolve the LAN device | U-M11 |
| src/screens/Dmz.svelte, PortForwarding.svelte, src/lib/upnp.ts | Low | C-70 residual: DMZ-like LuCI redirects hidden; UPnP `internal_iface: 'lan'` default; IPv6 lease parsing | Fix when touched | U-M11 |
| src/lib/*.ts (file.exec) | Low | C-79 residual: four different file.exec wrappers with different success rules | One shared exec helper in ubus.ts | U-M12 |
| src/screens/Services.svelte | Low | Stopping an already-stopped service or restarting a one-shot can show "unexpected state" | Compare against the pre-action state | U-M12 |
| index.html | Low | No favicon declared, so browsers request /favicon.ico (404 in preview) | Add `<link rel="icon">` to a bundled asset | U-M13 |
| src/lib/*.ts (g4/g6 strings) | Low | New user-facing strings from U-M10/U-M12 are plain English, not t() | Route through i18n when touched | U-M13 |
