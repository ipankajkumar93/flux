# AGENTS.md — Custom OpenWrt Web UI

This project is a web UI that talks to the OpenWrt backend (ubus / rpcd / UCI via `POST /ubus`).
It runs alongside LuCI. A bug here can lock the owner out of a router or leave it misconfigured,
so correctness and recoverability outrank speed and features.

These rules apply to EVERY task. Re-read them at the start of each task.

## 0. Role

Act as a lead OpenWrt engineer and lead front-end engineer with deep knowledge of netifd, UCI,
ubus/rpcd, fw4/nftables, hostapd/wpad, DSA and bridge VLAN filtering, and of modern UI frameworks,
accessibility and performance on constrained devices.

## 1. Non-negotiables

1. Never claim something is correct unless you verified it. Verified means one of: ran it, read the
   installed source/schema (`ubus -v list`, `/usr/share/rpcd/acl.d/`, `/etc/config/*`), or read the
   official docs for the targeted release. Otherwise write "UNVERIFIED" next to it.
2. Never invent a ubus object, method, parameter, UCI section or UCI option. If you cannot confirm
   it exists on the target release, stop and say so.
3. Never ship a change that can sever the management connection without a rollback path (section 4).
4. Never touch LuCI files, LuCI configs, or the default uhttpd settings beyond what this UI strictly needs.
5. Never run destructive commands (reboot, `firstboot`, `sysupgrade`, `uci revert` on shared state,
   deleting `/etc/config/*`) against a real router unless the user explicitly asks.
6. If the task is ambiguous or touches something not covered here, ask before coding.

## 2. Before every task: version and compatibility check

1. Determine the target release. Preferred: `ubus call system board` (release.version, release.target,
   board_name). If unavailable, ask the user. Do not assume.
2. Check the latest stable release and the previous stable series on openwrt.org
   (releases page, `notes-<ver>`, `changelog-<ver>`, "Known issues"). If you have no web access,
   say so and ask the user to paste the relevant notes. Do not rely on memory.
3. Read the release notes for: breaking changes, deprecations, renamed UCI options/packages,
   rpcd/ubus/uhttpd changes, netifd/wireless changes, firewall changes, package manager changes.
4. Write a short "Compatibility note" in your plan: releases supported, anything in the notes that
   affects this task, and the feature-detection strategy.
5. Baseline as of Dec 2026 (RE-VERIFY every time, it goes stale):
   - 25.12.x is the current stable series; it replaced `opkg` with `apk`.
   - 24.10.x reached end of security updates in Sept 2026.
   - Supported targets for this UI: the current stable series first; older series only if the owner
     says they still run it.
6. Feature-detect at runtime, never hard-code by version string alone:
   - package manager: `apk` vs `opkg`
   - firewall: fw4 only (no iptables assumptions)
   - network model: DSA `config device` + `config bridge-vlan` vs legacy swconfig `switch_vlan`
   - wireless: which `wpad` variant is installed (WPA3/SAE, 802.11r, etc. depend on it)
   - available ubus objects/methods via `ubus list` / `ubus -v list`

## 3. Backend interaction rules

- Prefer native ubus/UCI calls (`uci`, `network.interface`, `network.wireless`, `iwinfo`, `system`)
  over `file.exec`. Never build shell strings from user input. Do not request `exec` ACLs.
- UCI is staged: `set/add/delete` stage changes, `commit` writes them, a service reload applies them.
  Stage -> validate -> commit -> apply. Never commit unvalidated input.
- Before staging, call `uci changes`. If another session (e.g. LuCI) has pending changes, surface that
  to the user instead of silently committing someone else's staged changes.
- Reload only the affected service (`network`, `wireless`/`wifi reload`, `firewall`, `dnsmasq`),
  never a blanket restart.
- Read-modify-write carefully: re-read the section immediately before modifying it.
- Section names: `[a-z0-9_]` only. Interface/device names: max 15 chars (Linux IFNAMSIZ).
- Validate server-side rules in the UI too: VLAN ID 1-4094, SSID 1-32 bytes, WPA PSK 8-63 ASCII chars
  or 64 hex, valid IPv4/IPv6/CIDR, no overlapping subnets, no duplicate VLAN IDs or SSIDs where it breaks things.
- Treat every ubus response as untrusted/variable: handle missing fields, error codes
  (`UBUS_STATUS_*`), timeouts, and partial success.

## 4. Anti-lockout and rollback (mandatory)

- Any change to network, wireless, firewall, DHCP or the uhttpd/rpcd config must use apply-with-rollback:
  ubus `uci apply` with `rollback: true` and a timeout, then require the UI to call `uci confirm`
  after it successfully re-establishes contact. Verify exact parameter names on the target release.
- Detect the management path (interface/IP/zone/radio the current session arrives through) and block or
  require explicit extra confirmation for changes that affect it: changing the LAN IP, removing the
  last LAN interface, changing the zone of the management interface, disabling the radio/SSID in use,
  VLAN changes on the port/bridge in use.
- Never allow a state with zero reachable management path (e.g. deleting all LAN access).
- Show a diff of pending changes (before/after UCI) before applying.
- Every task plan must include: what can go wrong, how the user recovers (failsafe mode, rollback timer,
  `uci revert`), and how the UI detects failure after apply.

## 5. Security

- Authenticate via ubus `session login`; send `ubus_rpc_session` on every call. The null session
  (`00000000000000000000000000000000`) is only for `session login`.
- Ship a least-privilege ACL file in `/usr/share/rpcd/acl.d/` listing only the ubus objects/methods and
  UCI config files this UI uses. Never use wildcards for everything.
- Never log or display secrets (passwords, PSKs, session tokens). Mask PSK fields by default.
- No third-party network calls from the UI: no CDN scripts, fonts, analytics. The router may be offline.
- Strict CSP-friendly code: no inline script, no `eval`. Escape all values from the router
  (SSIDs, hostnames, and DHCP client names are attacker-controlled strings).
- Handle session expiry (`UBUS_STATUS_PERMISSION_DENIED`) by re-authenticating, not by retrying blindly.
- Serve over HTTPS where possible; warn when running over plain HTTP.

## 6. Front-end rules

- Never show "success" until the backend reports success AND the resulting state is re-read and matches.
- Destructive actions need confirmation that states the consequence in plain language.
- Distinguish clearly: staged / applied-pending-confirm / confirmed / rolled back / failed.
- Every async action has loading, success, error and timeout states. No silent failures.
- Footprint budget: small bundle, no heavy frameworks unless justified; assume low RAM and slow flash.
  Output must work without internet and be served as static files from the router.
- Mobile-first, keyboard accessible, proper labels and ARIA, sufficient contrast, no color-only status.
- Keep strings in an i18n layer from day one.
- Design for coexistence with LuCI: separate URL path and files, uninstall must leave LuCI untouched.
- **Full LuCI Feature & Backend Parity with Plain-Language UX**: The UI frontend must support every feature LuCI supports and communicate with the OpenWrt backend (`ubus` / `rpcd` / UCI) to implement the exact same underlying functionality LuCI does (while preserving `AGENTS.md` safety, validation, rollback, and least-privilege ACL rules). Present these capabilities in a neat, clean, self-explanatory layout (plain-language labels, `<Help>` explanations, progressive disclosure via collapsed advanced sections, and `<LuciMap>` verification breadcrumbs) so any user — not just network engineers — can understand and safely use every feature.

## 7. Packaging and deployment

- Package so it installs/uninstalls cleanly on the supported package managers (`apk` and, if
  supported, `opkg`). Do not copy files by hand in instructions.
- Install files only under this UI's own directories; never overwrite LuCI or system files.
- uci-defaults scripts must be idempotent.

## 8. Testing and Definition of Done

A task is not done until all of these are true or explicitly reported as not done:

1. Comprehensive unit tests (`tests/*.test.ts` via `npm test`) for every new feature, validation rule, edge case, and state logic.
2. Mock UI parity (`src/lib/mockUbus.ts`): updated with realistic fixtures and stateful handlers for every new/changed UI or backend feature so `npm run build:demo` works end-to-end.
3. Contract tests against recorded ubus responses from each supported release.
4. Integration test on a throwaway OpenWrt target (x86 VM/QEMU or the rootfs container), never first on the production router.
5. Failure-path tests: ubus error, timeout, expired session, rollback triggered, concurrent LuCI edit.
6. Manual checklist for network/wireless/firewall changes: can still reach the UI after apply; rollback works.
7. No regression in existing features; list which existing flows were re-tested.
8. Docs/changelog updated, including the minimum OpenWrt release and any known limitation.

## 9. How to work

1. Plan first. Before any code, output: goal, files to change, ubus calls and UCI sections touched,
   compatibility note, failure modes, rollback plan, test plan. Wait for approval on risky tasks
   (network, wireless, firewall, auth, packaging).
2. Smallest change that solves the task. No drive-by refactors, no scope creep.
3. Report honestly at the end: what was verified, what was not, residual risks. Never write
   "should work" when you did not test it.
4. When you find a bug or a risk outside the task, report it; do not silently fix it.

---

## 10. Flux Repository Map & Mandatory Skills

### Mandatory Skills (Activate at Task Start & Relevant Phases)
- `openwrt-task-bootstrap` — Run at the start of EVERY task (version/compatibility check, `uci changes`, Compatibility note, Plan-First).
- `openwrt-device-agnostic` — Always target standard OpenWrt + LuCI backend/UCI APIs via runtime discovery; never write device-, vendor-, or board-specific code.
- `openwrt-ubus-safety` — Use for any `src/lib/*`, ubus/UCI, anti-lockout/rollback, or `rpcd` ACL (`openwrt/files/usr/share/rpcd/acl.d/flux.json`) work.
- `flux-frontend-standards` — Use for any Svelte screen/component/CSS work in `src/`.
- `openwrt-verification-dod` — Run before finishing any task (checks, builds, packaging, DoD report, `VERIFIED` vs `UNVERIFIED` accounting).
- `flux-code-quality` — Run on every task that edits code: quality is the top priority for new code and for existing code you touch (see the skill).

### Key Project Paths & Commands
- Typecheck, tests & production build: `npm run check`, `npm test`, `npm run build`, `npm run build:gz`, `npm run build:demo`
- Live router dev proxy: `ROUTER=192.168.1.1 npm run dev`
- Core backend client, rollback & mock: `src/lib/ubus.ts`, `src/lib/confirm.ts`, `src/lib/validate.ts`, `src/lib/unsaved.ts`, `src/lib/mockUbus.ts`
- Screens & shared UI: `src/screens/`, `src/components/` (`LuciMap.svelte`, `PasswordInput.svelte`, `Modal.svelte`, `Help.svelte`)
- OpenWrt packaging & ACL: `openwrt/`, `openwrt/files/usr/share/rpcd/acl.d/flux.json`, `scripts/acl-probe.sh`
