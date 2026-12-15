# AUDIT STATE
- **Phase:** 4 (Refactor) IN PROGRESS (plan approved 2026-12-15; plan table below).
- **Current unit:** none (U-R3a done 2026-12-15). Next: U-R3b.
- **Exact next step:** U-R3b: typed reads in the next lib by `call<any>` count (wireless, then wan, system, fleet, firewall, lan, iot, monitor, guest, apMode), one lib per unit, same pattern as net.ts (schemas.ts helpers, tests that fail on the backup). Then U-R4, U-R5 (27 component splits + runes), U-R6, U-R7.
- **Open questions:** add HIL rows for LAN-IP hand-off (U-R1) and fresh/upgrade install probe default (U-R8) when a lab router exists.
- **Decisions:** characterization tests not duplicated (all 7 critical paths already have behaviour tests; mapping in INVENTORY §5). Inventory script saved at AUDIT/tools/inventory.mjs. R1 → fragment hand-off, HTTP hand-off kept. R7 → keep swconfig (baseline updated). R8 → probe opt-in for new installs. P1–P4 applied. Phase 1 (2026-12-14): Svelte legacy syntax migrates when touched (no repo-wide migrator); strict TS flags enabled now and all 210 errors fixed in per-folder units; ESLint/Prettier config added, enforced only on files a unit changes (no repo-wide reformat). S-11/S-12 deferred to a dedicated mesh unit after Phase 3 (2026-12-15). Phase 4 (2026-12-15): valibot; lenient schemas (require only what code uses, wrong overall shape = UbusError MALFORMED); split all 27 components >300 lines, largest first; migrate each split file to runes in the same unit.
- **Done, not committed:** U-R1, U-R2a, U-R2b, U-R3a (see CHANGELOG_AUDIT.md).
- **Risky in progress:** none.
- **Backups:** AUDIT/.backup/{skills-retired,U-R1,U-R2a,U-R2b,U-R3a}.


## Phase 4 plan (refactor), behaviour-preserving, one revertible unit each
Baseline 2026-12-15: 27 .svelte files >300 lines (largest ApDetailPage 2560, Beacons 1762, NetworkMap 1110); 150 `call<any>`; 178 raw `.values` reads; 37 `file.exec` sites in 21 files with 5+ wrappers and different success rules; 30 hardcoded IPs, 32 hex colours in components; lint 293 errors / 749 warnings in 110 files (729 no-explicit-any, 220 require-each-key, 39 infinite-reactive-loop).
| Unit | Change | Checks |
|---|---|---|
| U-R1 | valibot 1.6.0 (MIT) as the only runtime dependency; `src/lib/schemas.ts` (UCI section/values, interface dump, board, iwinfo, exec reply) + `callChecked(schema)` in ubus.ts mapping a bad shape to `UbusError` (new code `MALFORMED`) | bundle delta (tree-shaken), unit tests incl. malformed payloads |
| U-R2 | one `execFile()` in ubus.ts (code===0 is success; timeouts/no-answer distinct); migrate the 37 sites area by area (U-R2a…) | existing tests per area, ACL paths unchanged |
| U-R3a…n | typed reads per lib area (network, wireless, segments, firewall/VPN, fleet/mesh, system): `uciGet` → schema-checked; removes most `any` | full suite + tour per area |
| U-R4 | hardcoded values: one `defaults.ts` (timeouts, ports, fallbacks), runtime resolution of LAN/WAN/radio names where TECH_DEBT lists them, hex colours → tokens | grep counts to 0 (mocks/tests excepted) |
| U-R5a…n | split components >300 lines, largest first: logic into src/lib (tested), markup into subcomponents; Svelte runes migration of each file touched | tour + screenshots before/after per file |
| U-R6 | lint to zero: each-keys, unused, reactive-loop review; dead code (unused exports) removed | `eslint src` 0/0, check 0/0 |
| U-R7 | TECH_DEBT residuals from Phase 3 that the refactor makes cheap (C-58 shared snapshot, C-66 lib reservation rule, C-79 done by U-R2) | regression tests |
Out of scope: UI redesign (Phase 5), Vitest/Playwright/coverage tooling (Phase 6). mockUbus.ts stays large (test fixture).

## Phase 1 plan (toolchain), one logical change per unit
| Unit | Change | Key risks / checks |
|---|---|---|
| U-T1 | vite 5.4.21 → 8.4.3, @sveltejs/vite-plugin-svelte 4.0.4 → 7.3.3, **esbuild ^0.28 as a direct devDependency** (tests import it; vite 8 uses rolldown and no longer brings esbuild), svelte 5.57.3 → 5.61.0, svelte-check 4.7.7 → 4.8.0, @types/node to match Node runtime | vite.config options renamed for rolldown; chunk/bundle-size delta vs 491.9 KB gz; no inline script added (CSP); `base` still `/flux/`; demo build; `npm audit` clean; dev server + mock in headless Chrome |
| U-T2 | typescript 5.9.3 → **6.0.3** (not 7.x: svelte-check needs ≥7.1, typescript-eslint <6.1) | new TS 6 errors/deprecations; svelte-check still 0/0 |
| U-T3a…n | enable `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`; fix the 210 errors per folder (src/lib by module group, then components, then screens, then tests) | no behaviour change: full suite after each unit; no `any`/`!` without justification |
| U-T4 | ESLint 10 flat config (typescript-eslint, eslint-plugin-svelte) + Prettier 3 (+ svelte plugin) configs and `lint`/`format:check` scripts that take a file list; record the legacy warning count in INVENTORY | no repo-wide reformat; zero warnings enforced on changed files only |
Out of scope for Phase 1: runes migration (when touched), component splits (Phase 4).
