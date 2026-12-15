# AUDIT STATE
- **Phase:** 3 (Correctness) IN PROGRESS: Medium/Low findings.
- **Current unit:** none (U-M5 DONE).
- **Exact next step:** user commits U-M1…U-M5. Continue Medium/Low in harm order: C-47 (segment edit loses LuCI options), C-08/C-09 (AP→Router loses IPv6/CIDR), C-11 (DNS upstream syntax), C-66 (bandwidth limit follows DHCP IP), C-77 + C-56 (beacon NTP/country overwritten), C-34 (Guest/IoT failed read), C-55 (Gateway updated after failed beacon), C-75 (apk name parsing), C-78 (SMB guest write default), then wrong-state/UX items and Lows.
- **Open questions:** add HIL rows for LAN-IP hand-off (U-R1) and fresh/upgrade install probe default (U-R8) when a lab router exists.
- **Decisions:** characterization tests not duplicated (all 7 critical paths already have behaviour tests; mapping in INVENTORY §5). Inventory script saved at AUDIT/tools/inventory.mjs. R1 → fragment hand-off, HTTP hand-off kept. R7 → keep swconfig (baseline updated). R8 → probe opt-in for new installs. P1–P4 applied. Phase 1 (2026-12-14): Svelte legacy syntax migrates when touched (no repo-wide migrator); strict TS flags enabled now and all 210 errors fixed in per-folder units; ESLint/Prettier config added, enforced only on files a unit changes (no repo-wide reformat). S-11/S-12 deferred to a dedicated mesh unit after Phase 3 (2026-12-15).
- **Done, not committed:** U-M1…U-M5 (see CHANGELOG_AUDIT.md).
- **Risky in progress:** none.
- **Backups:** AUDIT/.backup/{skills-retired,U-M1,U-M2,U-M3,U-M4,U-M5}.


## Phase 1 plan (toolchain), one logical change per unit
| Unit | Change | Key risks / checks |
|---|---|---|
| U-T1 | vite 5.4.21 → 8.4.3, @sveltejs/vite-plugin-svelte 4.0.4 → 7.3.3, **esbuild ^0.28 as a direct devDependency** (tests import it; vite 8 uses rolldown and no longer brings esbuild), svelte 5.57.3 → 5.61.0, svelte-check 4.7.7 → 4.8.0, @types/node to match Node runtime | vite.config options renamed for rolldown; chunk/bundle-size delta vs 491.9 KB gz; no inline script added (CSP); `base` still `/flux/`; demo build; `npm audit` clean; dev server + mock in headless Chrome |
| U-T2 | typescript 5.9.3 → **6.0.3** (not 7.x: svelte-check needs ≥7.1, typescript-eslint <6.1) | new TS 6 errors/deprecations; svelte-check still 0/0 |
| U-T3a…n | enable `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`; fix the 210 errors per folder (src/lib by module group, then components, then screens, then tests) | no behaviour change: full suite after each unit; no `any`/`!` without justification |
| U-T4 | ESLint 10 flat config (typescript-eslint, eslint-plugin-svelte) + Prettier 3 (+ svelte plugin) configs and `lint`/`format:check` scripts that take a file list; record the legacy warning count in INVENTORY | no repo-wide reformat; zero warnings enforced on changed files only |
Out of scope for Phase 1: runes migration (when touched), component splits (Phase 4).
