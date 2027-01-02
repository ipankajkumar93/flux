# Definition of Done (go through every line before saying "done")

Mark each item ✅ VERIFIED (with the command/source), ⚠️ UNVERIFIED (with the reason), or N/A.

## Always
- [ ] Scope: only task lines changed (forward-not-backward). Out-of-scope findings logged in `AUDIT/TECH_DEBT.md`.
- [ ] No git used. Backups exist in `AUDIT/.backup/U-xxx/`. STATE.md updated.
- [ ] `npm run check`: 0 errors, 0 warnings (run after the final edit).
- [ ] `npm run lint:changed -- --backup AUDIT/.backup/U-xxx <changed files>` passes (new files clean + formatted; changed files no new problems).
- [ ] `npm test`: full suite passes (during a hardware round: once per round, before the deploy, not after every fix).
- [ ] UI or `e2e/` changed: `npm run e2e` and `npm run e2e:slow` pass. GitHub's machines are much slower than this one;
      the slow run finds tests and screens that only work when everything is fast.
- [ ] Hardware test sheet: rows for what is new (normal use, edge, failure, conflict with other features), `retest: <why>` on rows whose
      feature changed, their cases in `cases.json`, a `proof()` test per case, then `npm run sheet` (the user's `AUDIT/TEST-SHEET.xlsx` matches; `npm test` checks it). `AUDIT/GEMINI-HANDOVER.md` still true. UI controls added or renamed: `npm run sheet:ui` (about 10 min) lists the new ones.
- [ ] UI that reads from the router: it shows `Loading.svelte` while it waits, never an empty card (design language §11). New page or layout: `npm run shapes`.
- [ ] `npm run build:gz` succeeds, and the gzip size is within budget (report the size and the delta).
- [ ] `npm run build:demo` succeeds (mock UI parity).
- [ ] `sh -n` for every edited shell/rpcd file. `node --check` for every edited plugin JS file.
- [ ] Re-read your own diff (`diff -u` vs backup) for duplication, naming, stale comments, unused code.
- [ ] `CHANGELOG.md`: a line under today's date for every bug fixed and every feature added or changed. Missing features noticed: `TO_DO.md`.
- [ ] `AUDIT/CHANGELOG_AUDIT.md` entry with files, what/why, how verified, and a suggested commit message.

## When code changed
- [ ] Bug fix → regression test that fails on the old code.
- [ ] New feature → tests for behavior, edge cases and failure paths (ubus error, timeout,
      expired session, rollback, concurrent LuCI edit).
- [ ] `src/lib/mockUbus.ts` updated for new or changed ubus/UCI/file behavior, matching real router error codes.
- [ ] New strings go through `src/lib/i18n.ts`. No hardcoded IPs/ifnames/colors/timeouts.
- [ ] No new `any`/`@ts-ignore` without a justification comment. New components are under ~300 lines.

## When backend behavior, ACLs or packaging changed
- [ ] ubus/UCI names confirmed on 25.12+ (device, schema or docs). Otherwise marked UNVERIFIED.
- [ ] ACL change verified with `scripts/acl-probe.sh <container>` (allow + deny).
- [ ] Integration on a throwaway target (QEMU/x86 VM/rootfs container), never first on a production router.
- [ ] Relevant HIL matrix rows added or re-run (`flux-testing`). If no harness exists, say UNVERIFIED.
- [ ] Lockout-capable change: still reachable after apply, and rollback restores access when not confirmed.
- [ ] Packaging: clean apk install/upgrade/uninstall, LuCI left untouched, uci-defaults idempotent.

## Final report
List VERIFIED vs UNVERIFIED, the existing flows re-tested, residual risks, and docs/changelog
updates (minimum OpenWrt release 25.12, known limitations). Never "should work".
