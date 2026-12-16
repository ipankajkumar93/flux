# AUDIT STATE
- **Phase:** 4 (Refactor) DONE 2026-12-16 (plan approved 2026-12-15; plan table below). Next: Phase 5 (UI redesign) per plan, awaiting the user.
- **Current unit:** none. Phase 4 closed 2026-12-16 after U-R7a (C-66). Close-out run: full `npm test` 652/652, check 0/0, `eslint src` 0 errors / 55 warnings (all no-explicit-any, left on purpose), build:gz 513.9 KB, build:demo pass; scratch helpers deleted.
- **Exact next step:** start Phase 5 when the user asks. C-58 (shared Overview snapshot, slower beacon cadence) deferred to Phase 7 HIL (TECH_DEBT). Possible TECH_DEBT: duplicate CSV/download helpers, firewall defaults applied without rollback. Tour tools: /tmp/claude-1000/s/312869954953/scratchpad.
- **Open questions:** add HIL rows for LAN-IP hand-off (U-R1) and fresh/upgrade install probe default (U-R8) when a lab router exists.
- **Decisions:** characterization tests not duplicated (all 7 critical paths already have behaviour tests; mapping in INVENTORY §5). Inventory script saved at AUDIT/tools/inventory.mjs. R1 → fragment hand-off, HTTP hand-off kept. R7 → keep swconfig (baseline updated). R8 → probe opt-in for new installs. P1–P4 applied. Phase 1 (2026-12-14): Svelte legacy syntax migrates when touched (no repo-wide migrator); strict TS flags enabled now and all 210 errors fixed in per-folder units; ESLint/Prettier config added, enforced only on files a unit changes (no repo-wide reformat). S-11/S-12 deferred to a dedicated mesh unit after Phase 3 (2026-12-15). Phase 4 (2026-12-15): valibot; lenient schemas (require only what code uses, wrong overall shape = UbusError MALFORMED); split all 27 components >300 lines, largest first; migrate each split file to runes in the same unit. Phase 4 close (2026-12-16, user): the 19 components still slightly over 300 lines (Software 552 … LanIpTab 301) are ACCEPTED as is. Dev note 2026-12-16: a `vite` dev server left running across dependency changes (valibot added in U-R1) serves a mixed pre-bundle cache and shows a blank page after login with no error; fix is restarting it with `npx vite --force`.
- **Done, not committed:** U-R3b…U-R3g, U-R4a…U-R4c, U-R5a, U-UI-speedlabel, U-R5b…U-R5ac, U-R6a, U-R6b1, U-R6b2, U-R6b3, U-R6b4, U-R6b5, U-R7a (see CHANGELOG_AUDIT.md).
- **Risky in progress:** none.
- **Backups:** AUDIT/.backup/{skills-retired,U-R1,U-R2a,U-R2b,U-R3a,U-R3b,U-R3c,U-R3d,U-R3e,U-R3f,U-R3g,U-R4a,U-R4b,U-R4c,U-R5a,U-UI-speedlabel,U-R5b,U-R5c,U-R5d,U-R5e,U-R5f,U-R5g,U-R5h,U-R5i,U-R5j,U-R5k,U-R5l,U-R5m,U-R5n,U-R5o,U-R5p,U-R5q,U-R5r,U-R5s,U-R5t,U-R5u,U-R5v,U-R5w,U-R5x,U-R5y,U-R5z,U-R5aa,U-R5ab,U-R5ac,U-R6a,U-R6b1,U-R6b2,U-R6b3,U-R6b4,U-R6b5,U-R7a}.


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
