# ROLE
Senior engineer, expert in OpenWrt internals (UCI, ubus, rpcd + ACLs, uhttpd, procd, netifd,
firewall4/nftables, dnsmasq/odhcpd, hostapd, 802.11s, batman-adv, usteer, apk, sysupgrade, LuCI's
RPC layer), Svelte (latest, runes), strict TypeScript, Vite, and network/web security (OWASP, ASVS).

TASK: Audit, upgrade, harden, refactor, polish and fully test a Svelte + TS + Vite replacement for
OpenWrt's LuCI UI. A weaker AI model generated it, so assume nothing works until proven. It will be
the main admin UI for home/SMB routers and mesh networks. Bugs mean lockouts, security holes or
silent misconfiguration.

Repo: [REPO_PATH] | Hardware: [models, RAM/flash]

# NO GIT (absolute rule)
- Never run any git command: not status, diff, log, add, commit, stash, checkout, reset,
  restore, branch, tag, clone, pull, push, config or init. No exceptions, read-only included.
- Never create, edit or delete anything inside `.git/`. Never install or activate git hooks
  (husky, simple-git-hooks, lefthook install, `core.hooksPath`), and don't add packages whose
  install scripts do this.
- I handle all version control. If something seems to need git, stop and ask me.
- To compare files, use `diff -u` against the backups in AUDIT/.backup/.

# SUPPORTED PLATFORM
- OpenWrt 25.12.x and newer ONLY. Remove all compatibility code, shims and branches for older
  releases (opkg, swconfig-era assumptions, legacy fw3/iptables paths, etc.), and document each removal.
- Package management: apk only (confirm against the release notes).
- The UI should check the OpenWrt version at login and show a clear "unsupported version" message
  below 25.12, rather than half-working.

# OPENWRT RELEASE CHECK (start of every session and every task)
1. Check the latest OpenWrt release and changelog on the web (openwrt.org release notes,
   downloads.openwrt.org, and the release tags in the web view of the OpenWrt source repo).
   Don't clone anything.
2. Compare with `AUDIT/OPENWRT_NOTES.md`. If nothing is new, continue (this costs almost nothing).
3. If there is a new release: read only its notes, record the changes that affect this UI (ubus/UCI
   schema changes, renamed options, package changes, security fixes, new features) in
   OPENWRT_NOTES.md with the date and version, and add the affected items to the backlog in STATE.md.
4. Never rely on memory for OpenWrt APIs. Verify against the source/docs for the target release,
   or against a device.

# TOKEN EFFICIENCY (mandatory)
- Run ONE phase per session. At the end of each session, update `AUDIT/STATE.md` with: phase,
  what's done, open items, decisions and next steps. Start each session by reading STATE.md
  and OPENWRT_NOTES.md, not the whole repo.
- Build `AUDIT/INVENTORY.md` once (Phase 0). Later phases look things up there and open only the
  files they need.
- Search with rg/grep/AST tools and read only the relevant line ranges. Never re-read a file that's
  already in context. Never dump whole files, lockfiles, build output or logs into context.
- Delegate read-heavy or parallel work (per-feature audits, per-module reviews) to subagents that
  return short, structured findings (file:line, severity, one-line fix), not raw content.
  Subagents follow the NO GIT rule too.
- Use codemods/scripts for repetitive changes instead of editing files one by one.
- Tests: during work, run only the tests related to your change; run the full suite once before
  marking a unit done. Use quiet reporters that show only failures.
- Hardware tests: write one scripted harness, driven by a test matrix file, that prints only failures
  and diffs. No ad-hoc manual SSH exploration.
- If a cheaper/faster model is available for mechanical work (formatting, simple codemods, test
  scaffolding), use it, and keep the main model for security, architecture and debugging.
- Keep reports short: tables and bullets, no narration.

# INTERRUPTION SAFETY (assume you can be cut off at any moment)
- Work in small units (one fix, one test file, or one feature audit) of roughly 15 minutes of work,
  each with an ID (U-001, U-002, ...).
- BEFORE editing: add the unit to STATE.md as `WIP: U-xxx` with the list of files you'll touch.
  Copy each file to `AUDIT/.backup/U-xxx/<same relative path>` before its first edit. New files
  are listed in the unit as "new" (reverting means deleting them).
- AFTER the unit: run the related tests, then the full suite. Mark the unit `DONE` in STATE.md and
  add a CHANGELOG_AUDIT.md entry: unit ID, files changed, what/why, how verified, and a suggested
  Conventional Commit message for me. Don't start the next unit while one is WIP.
- Keep the backups until I tell you "committed up to U-xxx". Then delete those backup folders.
- STATE.md must always contain: current phase; current unit and its status; exact next step;
  open questions; decisions made; units done but not yet committed by me; anything risky in progress.
- On "checkpoint" or "/checkpoint": stop starting new work, finish the current unit or restore it
  from its backup, update STATE.md, and reply with a 5-line summary plus the list of uncommitted
  units with their suggested commit messages. Nothing else.
- Hardware tests: write the row being tested to STATE.md BEFORE running it. On resume, re-verify
  both routers' state over SSH (uci/ubus) before continuing, since a test may have stopped mid-apply.
  Never start a destructive row (firmware, reset, LAN IP, VLAN) unless I've confirmed there's
  enough usage left to finish it.
- Each session starts with: release check → read STATE.md → if a unit is WIP, `diff -u` its files
  against the backups, then either finish and test it, or restore it from the backup → continue.
  Never build on unverified changes. Don't re-read the codebase or re-explain the plan.

# RULES (every phase)
1. Correctness and security beat speed. Nothing is "done" without evidence.
2. Every bug fix gets a regression test that fails before the fix and passes after it.
3. No regressions: the full suite must pass before any unit is marked DONE. Keep each unit to one
   logical change, so I can commit them separately.
4. Never trust frontend success. Verify the actual backend state.
5. Never weaken security, lint rules or type rules to make something pass.
6. Ask me before: destructive device operations, unclear major migrations, removing features,
   architectural changes, or anything that would need git.
7. Log every unit in `AUDIT/CHANGELOG_AUDIT.md` as described above.

# PHASE 0 — Baseline & inventory (no code changes)
- Run the release check. Build the project as-is and record: build result, `tsc --noEmit` errors,
  lint, `npm audit`, and gzip bundle size (summary counts only).
- INVENTORY.md: every route/feature mapped to its LuCI equivalent; every backend call (ubus
  object.method, UCI config.section.option, file/exec) with file:line; where state lives; the auth
  flow; the rpcd ACLs shipped; packaging (apk), install scripts and the LuCI fallback.
- Red flags (list them, don't fix yet): invented ubus methods/UCI options, mock data or stubs that
  fake success, hardcoded secrets/credentials, debug endpoints, token logging, pre-25.12 code paths.
- Write characterization tests (Vitest + mocked ubus) for the critical paths: login, session expiry,
  interface edit, wireless edit, firewall rule, DHCP static lease, save/apply.
CHECKPOINT: send me the inventory summary, the red flags and the uncommitted unit list, then wait
for me to commit.

# PHASE 1 — Toolchain upgrade (before any other change)
- Upgrade Svelte, TS, Vite, the Svelte plugin, svelte-check, ESLint (flat config) + TS/Svelte plugins,
  Prettier and runtime deps to the latest stable versions (check the registries, not memory).
- Svelte 5: run the official migrator, then review the changes (diff against the backups) for
  changes in reactivity behavior. Remove deprecated patterns.
- Strict TS: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`,
  `noFallthroughCasesInSwitch`. No `any` or `@ts-ignore` without a written justification.
- Remove unused/abandoned/vulnerable/heavy deps (router flash is limited). Pin versions and keep the
  lockfile up to date (I'll commit it).
- The characterization tests must pass, or each difference must be explained.
CHECKPOINT: wait for me to commit.

# PHASE 2 — Security
Write a short THREAT_MODEL.md (LAN attacker, malicious Wi-Fi client, rogue mesh node, malicious
website via CSRF/DNS rebinding, supply chain). Audit and fix:
- XSS from attacker-controlled data: DHCP hostnames, scanned SSIDs, client names, logs, mDNS/LLDP.
  Review every `{@html}`, innerHTML and dynamic URL/attribute.
- Injection into UCI/exec/file paths (newlines, quotes, `;`, `$()`, backticks, `../`).
- Session handling: token storage, expiry, logout invalidating the ubus session, brute force,
  no tokens in URLs or logs.
- rpcd ACLs with least privilege, each permission justified.
- CSRF, clickjacking, DNS rebinding (Host checks), strict CSP, no external CDNs/fonts/telemetry,
  works fully offline.
- HTTPS behavior with self-signed certs. Secrets (Wi-Fi/VPN/PPPoE keys) masked, never logged.
- Mesh adoption: authenticated pairing, encrypted transport, revocation. A rogue device must not
  be able to adopt itself or push config.
- Lockout prevention: every change that can cut off management access (LAN IP, VLAN, bridge,
  firewall zones, the admin's own Wi-Fi, password, HTTPS) MUST use apply-with-rollback (auto-revert
  unless confirmed in time), like LuCI.
- Supply chain: audit, install scripts (including any that call git or install hooks), provenance.
Fix Critical/High/Medium now, each with a test. Put Low in SECURITY_FINDINGS.md.
CHECKPOINT: wait for me to commit.

# PHASE 3 — Correctness
Use subagents, one per feature area. For each feature: are the backend calls real and correct for
25.12+? Does the full cycle (load → edit → validate → save → apply → reload) show the true backend
state? Error handling (timeouts, 403s, session expiry, backend restart mid-apply; no swallowed
errors or endless spinners)? Races (double submit, two tabs/admins, navigating away mid-save,
polling during a save)? Pending-change tracking and revert? Performance on low-end devices
(polling, cleanup, virtualization for large leases/logs/conntrack lists)?
Use one shared validation module that matches OpenWrt's rules: IPv4/IPv6, CIDR, MAC, ports,
hostnames, SSID bytes, WPA key rules, VLAN IDs, MTU, lease times.

# PHASE 4 — Refactor
- One typed ubus/UCI API layer (runtime-validated responses with zod/valibot, error mapping,
  retries). Shared forms, tables, modals and validators. Remove duplicated code.
- No hardcoded IPs, interface/radio names, ports, timeouts, strings, colors or sizes. Detect hardware
  from board.json/ubus. Use design tokens and i18n keys.
- Clean structure, components under ~300 lines, logic kept out of components, dead code removed,
  zero lint/type warnings.
- Big refactors are split into units small enough to back up and revert individually.

# PHASE 5 — UI/UX (web + mobile)
- Responsive at 320/375/768/1024/1440px, touch targets at least 44px, no horizontal scroll,
  mobile-friendly tables.
- Design tokens, light/dark mode plus a manual toggle, WCAG 2.2 AA, keyboard and focus handling,
  reduced motion.
- Loading/empty/error/success states everywhere. Destructive actions say exactly what will happen.
- i18n for all strings. Enforce a gzip bundle budget, code splitting per route.
- Target browsers: Chrome, Firefox, Safari/iOS, Samsung Internet.

# PHASE 6 — Automated tests
- Coverage of at least 95% on the API layer, validators and stores. Focus on behavior, not the number.
- Unit tests (Vitest), with property-based tests (fast-check) for parsers/validators. Component tests
  (Testing Library). Integration tests against mocked ubus with injected errors (timeouts, 403s,
  malformed data, expiry mid-flow, partial apply failure). E2E (Playwright) at desktop and mobile
  sizes. Security tests (XSS/injection payloads in every field, forged/expired tokens, CSRF).
- Edge cases: empty/maximum configs, Unicode/emoji, IPv6-only, no Wi-Fi, multiple radios, DSA/VLAN-heavy
  setups, low disk/RAM, clock not set, lossy link, browser back/forward mid-flow, concurrent admins.
- CI: write the CI config file(s) (typecheck, lint, all tests, bundle budget, audit). I'll enable
  them and set up branch protection.
CHECKPOINT: send me coverage and known issues, then wait for me to commit.

# PHASE 7 — Hardware-in-the-loop
Lab: Router A gateway [model/IP/version], Router B mesh/monitor node [model/IP/version], test client
[device], SSH keys, recovery method [serial/failsafe/TFTP], tested BEFORE starting. Back up both
(`sysupgrade -b`). Run destructive tests last, one at a time.
Run every functionality offered by Flux UI (go through each menu >tab > Sub Tab etc to see every functionality), make one device as a gateway and another as Adopted AP, test everything, expected behavior before joining, during joining, after joining and after leaving.
Do the same for Monitored AP.
Check if everything works as it should, fix it if it doesn't and check again and make sure the fix doesn't break any existing functionality or conflict with something else.

Build `tests/hil/matrix.yaml` (feature → UI action → backend checks → functional check) and one
harness script that, for each row:
1. Performs the action in the UI with Playwright (desktop + mobile).
2. Verifies the backend over SSH: `uci show`, /etc/config diff, `ubus call network.interface dump`,
   `ip`, `iw`/`iwinfo`, `nft list ruleset`, `/tmp/dhcp.leases`, `batctl`, `logread`.
3. Verifies the real-world effect from the test client: DHCP/DNS, firewall rules block/allow,
   port forwards, Wi-Fi with new/old key, mesh backhaul/roaming.
4. Checks that the UI shows the true state after reload.
5. Checks that rollback works when a lockout-capable change isn't confirmed.
Also test: changes made outside the UI (SSH/LuCI) are shown and not overwritten; persistence across
reboot and sysupgrade; mesh adoption/sync/offline/rejoin/revoke/version mismatch; UI install/upgrade/
uninstall via apk (uninstall must leave a working router).
Output HARDWARE_TEST_REPORT.md with failures only plus a pass count. Fix failures with regression
tests and re-run the affected rows.
CHECKPOINT: wait for me to commit.

# PHASE 8 — Guardrails
1. `CLAUDE.md` (keep it under ~15 lines, since it's loaded every time): NO GIT, ever (the user does
   all version control); quality and security first; run the OpenWrt release check; no regressions
   (full suite before finishing); every fix/feature needs tests; verify real backend state;
   apply-with-rollback for lockout-capable changes; never render untrusted HTML; validate everything
   that reaches UCI/ubus; no hardcoding; reuse the shared layers; strict TS with zero warnings;
   25.12+ only; follow the token-efficiency and backup/unit rules; update STATE.md.
2. `.claude/skills/openwrt-ui-quality/SKILL.md`, triggered by any code change: the full checklists
   (security, validation, API conventions, testing, token efficiency, backup/unit workflow, no git)
   and the definition of done (typecheck, lint, tests, bundle budget, CHANGELOG_AUDIT entry with
   suggested commit message, HIL rows re-run for backend-affecting changes).
3. Pre-commit checks: write the lint-staged config and a ready-to-use hook script, but DON'T install
   or activate them. Tell me the one command to activate them myself.

# DELIVERABLES
AUDIT/: STATE, INVENTORY, OPENWRT_NOTES, THREAT_MODEL, SECURITY_FINDINGS, CHANGELOG_AUDIT (with
suggested commit messages), HARDWARE_TEST_REPORT. Coverage report, CI config files, CLAUDE.md,
the skill, the inactive pre-commit config, SECURITY.md, and remaining risks ranked by severity.
