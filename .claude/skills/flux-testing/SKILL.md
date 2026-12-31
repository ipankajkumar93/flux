---
name: flux-testing
description: >-
  How to write and run Flux tests: unit/regression tests in tests/*.test.ts, mock parity in
  src/lib/mockUbus.ts and tests/helpers/mockRouter.ts, ACL probes, hardware-in-the-loop (HIL)
  matrix rows, and apk packaging checks. Use when writing or fixing tests, changing mocks,
  editing openwrt/ packaging or ACL files, or verifying backend-affecting changes.
---

# Flux testing, HIL & packaging verification

Baseline and Definition of Done: `openwrt-ui-quality` (`references/definition-of-done.md`).

## Tooling (as it exists today)
- `npm test` → `scripts/run-tests.mjs`: esbuild + **Node's built-in test runner** (`node:test`).
  Not Vitest. Don't add a test framework without the user's approval.
- Tests: `tests/*.test.ts`. Mock router for tests: `tests/helpers/mockRouter.ts`. Dev/demo mock:
  `src/lib/mockUbus.ts` (stateful, gated by `VITE_MOCK`, tree-shaken from router builds).
- Lint: ESLint 10 flat config + Prettier 3 (`npm run lint:changed`, ratchet; see openwrt-ui-quality §6).
- Not set up yet (log needs in `AUDIT/TECH_DEBT.md`, don't silently add them): Playwright E2E,
  component tests, coverage gate, `tests/hil/` harness.

## Writing tests
- Regression test: reproduce the bug first (it must fail on the old code), then fix it.
- Cover the happy path, boundaries (empty/max configs, Unicode/emoji SSIDs, IPv6-only, 0 radios,
  many radios, DSA/VLAN-heavy setups), and failure paths: ubus error, timeout, `PERMISSION_DENIED`
  expiry mid-flow, malformed reply, rollback triggered, partial apply, concurrent LuCI edit.
- Security payloads in input fields: `\n`, `'`, `;`, `$()`, backticks, `../`, `<script>`.
- Assert behavior, not markup. Mocks return the same error codes and shapes as a real router.
- During work: run only the related test file(s). Before done: run the full `npm test` once.

## ACL & integration
- ACL change → `scripts/acl-probe.sh <container>` (allow + deny probes) on a 25.12+ rootfs.
- Integration first on a throwaway target (QEMU/x86 VM/rootfs container), never first on production.

## HIL matrix (backend-affecting changes)
- Rows live in `tests/hil/matrix.yaml` (feature → UI action → backend checks → real-world check).
  Add or re-run the rows your change affects. If the harness doesn't exist yet, report HIL as UNVERIFIED.
- Backend checks over SSH: `uci show`, `ubus call network.interface dump`, `ip`, `iwinfo`,
  `nft list ruleset`, `/tmp/dhcp.leases`, `batctl`, `logread`. Then check the UI shows the true state
  after reload, and that rollback fires when a lockout-capable change isn't confirmed.
- Follow the HIL rules in `openwrt-ui-quality/references/workflow.md` (row to STATE.md first;
  destructive rows only with the user's go-ahead).

## The hardware test sheet
- One source: `tests/hil/matrix.yaml` (fields explained in its header). `npm run sheet` makes `tests/hil/TEST-SHEET.md` and
  `AUDIT/TEST-SHEET.xlsx` (what the user reads: every row, its cases, their status); never edit those two.
- Order for anything new: row in `matrix.yaml` → its cases in `cases.json` (what must be proven, one sentence each) → a test with `proof()` per case →
  `npm run sheet:ui` for new controls → `npm run sheet`. `npm test` fails while a row has no cases, a case no test, or a page new controls.
  `tests/hil/unwritten.json` only shrinks; add to it only a case the lab cannot test, with the reason.
- `AUDIT/GEMINI-HANDOVER.md` tells either agent the status and the next step. The status part is generated; correct the rest at the end of a unit.
- After a router run (`AUDIT/hil-run/run.sh` does it by itself): `npm run sheet -- --record` writes status, day and Flux version of every row in that run and clears its `retest`.
- `npm run sheet -- --missing` lists UI controls without a row (links: `tests/hil/coverage-map.json`).

## Packaging (`openwrt/`)
- apk only (25.12+). Clean install/upgrade/uninstall. The uninstall leaves LuCI and a working router.
- Install only into Flux paths. `etc/uci-defaults/*` (`90-flux`, `91-flux-https`, `92-flux-mesh`) idempotent.
- `openwrt/files/www/flux/` ships plain `dist/*` (no `.gz` in packages). Run `sh -n` on every edited shell file.
