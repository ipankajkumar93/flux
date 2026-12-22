---
name: openwrt-ui-quality
description: >-
  Flux engineering baseline (main skill). Use on EVERY task that creates, edits, reviews or tests
  code, tests, mocks, packaging or rpcd/ACL files in this repo, and before saying any such task is
  done. Covers: no-git rule, unit/backup workflow, forward-not-backward scope, security,
  shared architecture, code quality, testing, UI, token efficiency and the Definition of Done.
  Not needed for pure Q&A or reading docs.
---

# Flux Engineering Baseline

**Baseline v1, 2026-12-14** (derived from `docs/ENGINEERING_BASELINE.md`). One source of truth:
other skills point here and do not repeat these rules.

## 1. Platform
- OpenWrt **25.12+ only**, package manager **apk only**. Never add opkg, fw3/iptables or other
  pre-25.12 code paths. Old ones you touch go to `AUDIT/TECH_DEBT.md`; remove them only when asked.
- Switches: support **both DSA and swconfig** (decision 2026-12-14, R7: 25.12 still ships swconfig
  targets). Detect the model at runtime (`src/lib/vlanAdapters.ts`); never assume one.
- Never trust memory for ubus/UCI/rpcd APIs. Verify against the target device, installed schema
  (`ubus -v list`, `/usr/share/rpcd/acl.d/`), or official docs for the release. Otherwise write `UNVERIFIED`.
- The release check runs at session start: see `openwrt-release-check`.

## 2. No git, ever
- Never run any git command (read-only included) or touch `.git/`. Never install or activate hooks
  (husky, simple-git-hooks, lefthook install, `core.hooksPath`). The user does all version control.
- Work in units with backups, STATE.md and a CHANGELOG_AUDIT entry with a suggested Conventional
  Commit message: `references/workflow.md`.

## 3. Forward, not backward (scope)
- New code (features, files, components) must fully meet this baseline.
- In existing code, bring only **the lines you touch** up to the baseline, plus whatever your change
  directly needs to be correct and safe.
- Out-of-scope problems go to `AUDIT/TECH_DEBT.md` (`file:line | severity | one-line fix`), not fixed.
  Exception: report Critical/High security issues to the user **immediately**.
- No broad refactors, renames, reformatting of untouched files, or dependency upgrades unless the
  task asks for them or the user approves.
- No change may break existing behavior. The full suite passes before any task is done.

## 4. Security (checklist: `references/security.md`)
- Never render untrusted HTML: no `{@html}`/`innerHTML` with router data (SSIDs, hostnames, DHCP
  names, logs are attacker-controlled).
- Validate everything that reaches UCI/ubus/file paths with `src/lib/validate.ts`. No shell strings
  from input, no `exec` ACLs.
- Least-privilege rpcd ACLs (`openwrt/files/usr/share/rpcd/acl.d/flux.json`). Justify each new permission.
- Any lockout-capable change (network, wireless, firewall, dhcp, uhttpd, rpcd, admin password,
  HTTPS) uses apply-with-rollback + confirm and the management-path guard.
- No external resources (CDN, fonts, telemetry). Strict CSP: no inline script, no `eval`.
- Secrets (PSK, VPN/PPPoE keys, passwords, session tokens) are masked and never logged or put in URLs.
- Mesh adoption must be authenticated. A rogue device must not adopt itself or push config.

## 5. Architecture: reuse, never duplicate (paths: `references/architecture.md`)
- Always go through the shared layers: `src/lib/ubus.ts` (calls/sessions/errors), `src/lib/uciTx.ts`
  + `src/lib/confirm.ts` (stage, diff, apply-with-rollback), `src/lib/mgmtGuard.ts`, `src/lib/validate.ts`,
  `src/lib/capabilities.ts`, `src/lib/i18n.ts`, shared components in `src/components/`, and the
  design tokens in `src/app.css`.
- Never add a second way to do something that already has one. Extend the existing module.
- No hardcoded IPs, interface/radio/port names, timeouts, user-facing strings, colors or sizes.
  Discover hardware at runtime (`openwrt-device-agnostic`).

## 6. Code quality (examples: `references/code-quality.md`)
- Strict TS. No new `any`/`@ts-ignore` without a one-line written justification. 0 errors and
  0 warnings from `npm run check` (strict flags incl. noUncheckedIndexedAccess and exactOptionalPropertyTypes).
  Lint ratchet: new files lint-clean and Prettier-formatted; changed files gain no ESLint problems
  (`npm run lint:changed -- --backup AUDIT/.backup/U-xxx <files>`). Never reformat existing files.
- Components under ~300 lines; logic in pure, tested `src/lib` helpers, not in components.
- No dead code, unused imports or commented-out code in what you write or touch.
- New Svelte code uses runes. When editing legacy `$:` code, follow its existing pattern within the file.

## 7. Testing
- Every bug fix gets a regression test that fails before the fix and passes after.
- Every new feature gets tests for behavior, edge cases and failure paths (ubus error, timeout,
  expired session, rollback, concurrent LuCI edit), plus `src/lib/mockUbus.ts` parity.
- Backend-affecting changes: add or re-run the relevant HIL matrix rows (`flux-testing`).
- During work, run only the related tests. Before done, run the full suite once.

## 8. UI (details: `flux-frontend-standards`)
- **Before any UI change, invoke `flux-frontend-standards`** (and read its design-language reference). Not optional, not after the fact.
- Responsive from 320px, touch targets ≥44px, WCAG 2.2 AA, keyboard/focus, no color-only status.
- All strings through i18n keys. Loading/empty/error/timeout states everywhere. Success only after
  the backend state is re-read and matches.
- Stay within the gzip bundle budget (`npm run build:gz`). No heavy dependencies.

## 9. Token efficiency
- Start from `AUDIT/STATE.md` and `AUDIT/OPENWRT_NOTES.md`, not a repo scan. Use `AUDIT/INVENTORY.md` when it exists.
- Search with rg/grep and read line ranges. Never re-read a file already in context. Never dump
  whole files, lockfiles, build output or logs.
- Delegate read-heavy audits to the `flux-auditor` subagent (short structured findings).
- Use codemods or scripts for repetitive edits. Use quiet test reporters. Keep reports short (tables, bullets).

## 10. Definition of Done
Do not say a task is finished until every item in `references/definition-of-done.md` is ticked
or explicitly reported as not done. Label results `VERIFIED` (with the command/source) or
`UNVERIFIED`. Never write "should work".
