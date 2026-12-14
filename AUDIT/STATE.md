# AUDIT STATE
- **Phase:** 1 (Toolchain upgrade) PLANNED, not started. Waiting for "committed up to U-R1B" (backups cleared then).
- **Current unit:** none (U-R1B DONE).
- **Exact next step:** on commit confirmation → clear committed backups → start U-T1. 25.12.6 release notes: user to paste the text (fetching via mirrors was refused as circumventing the site's bot block).
- **Open questions:** add HIL rows for LAN-IP hand-off (U-R1) and fresh/upgrade install probe default (U-R8) when a lab router exists.
- **Decisions:** characterization tests not duplicated (all 7 critical paths already have behaviour tests; mapping in INVENTORY §5). Inventory script saved at AUDIT/tools/inventory.mjs. R1 → fragment hand-off, HTTP hand-off kept. R7 → keep swconfig (baseline updated). R8 → probe opt-in for new installs. P1–P4 applied. Phase 1 (2026-12-14): Svelte legacy syntax migrates when touched (no repo-wide migrator); strict TS flags enabled now and all 210 errors fixed in per-folder units; ESLint/Prettier config added, enforced only on files a unit changes (no repo-wide reformat).
- **Done, not committed:** U-SA1, U-SA2, U-SITE1 (+follow-up), U-BUG1, U-P0, U-HOOKS, U-R1, U-R1B, U-R8 (see CHANGELOG_AUDIT.md).
- **Risky in progress:** none.
- **Backups:** AUDIT/.backup/{skills-alignment,skills-retired,U-SITE1,U-BUG1,U-HOOKS,U-R1,U-R1B,U-R8}.


## Phase 1 plan (toolchain), one logical change per unit
| Unit | Change | Key risks / checks |
|---|---|---|
| U-T1 | vite 5.4.21 → 8.4.3, @sveltejs/vite-plugin-svelte 4.0.4 → 7.3.3, **esbuild ^0.28 as a direct devDependency** (tests import it; vite 8 uses rolldown and no longer brings esbuild), svelte 5.57.3 → 5.61.0, svelte-check 4.7.7 → 4.8.0, @types/node to match Node runtime | vite.config options renamed for rolldown; chunk/bundle-size delta vs 491.9 KB gz; no inline script added (CSP); `base` still `/flux/`; demo build; `npm audit` clean; dev server + mock in headless Chrome |
| U-T2 | typescript 5.9.3 → **6.0.3** (not 7.x: svelte-check needs ≥7.1, typescript-eslint <6.1) | new TS 6 errors/deprecations; svelte-check still 0/0 |
| U-T3a…n | enable `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`; fix the 210 errors per folder (src/lib by module group, then components, then screens, then tests) | no behaviour change: full suite after each unit; no `any`/`!` without justification |
| U-T4 | ESLint 10 flat config (typescript-eslint, eslint-plugin-svelte) + Prettier 3 (+ svelte plugin) configs and `lint`/`format:check` scripts that take a file list; record the legacy warning count in INVENTORY | no repo-wide reformat; zero warnings enforced on changed files only |
Out of scope for Phase 1: runes migration (when touched), component splits (Phase 4).
