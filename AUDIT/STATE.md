# AUDIT STATE
- **Phase:** 2 (Security) IN PROGRESS.
- **Current unit:** none (U-S2 DONE; build:demo + 47-route tour not yet re-run for it).
- **Exact next step:** run build:demo + browser tour for U-S2; then U-S3 (plain uciApply must refuse when network/wireless/firewall/dhcp changes are staged), U-S4 (block apk del of rpcd/uhttpd/dropbear/apk-tools/base-files/flux), U-S5 (verify netifd `network.wireless status` exposes `key`; if so drop it + luci-rpc getWirelessDevices from flux-readonly). Then record all remaining audit findings (injection #1-11, mesh #4-15, session #2-13, lockout #3-16, ACL #3-13) in SECURITY_FINDINGS.md; mesh TLS pinning + cryptographic membership need a design decision from the user.
- **Open questions:** add HIL rows for LAN-IP hand-off (U-R1) and fresh/upgrade install probe default (U-R8) when a lab router exists.
- **Decisions:** characterization tests not duplicated (all 7 critical paths already have behaviour tests; mapping in INVENTORY §5). Inventory script saved at AUDIT/tools/inventory.mjs. R1 → fragment hand-off, HTTP hand-off kept. R7 → keep swconfig (baseline updated). R8 → probe opt-in for new installs. P1–P4 applied. Phase 1 (2026-12-14): Svelte legacy syntax migrates when touched (no repo-wide migrator); strict TS flags enabled now and all 210 errors fixed in per-folder units; ESLint/Prettier config added, enforced only on files a unit changes (no repo-wide reformat).
- **Done, not committed:** U-S0 (THREAT_MODEL, SECURITY_FINDINGS), U-S1, U-S2 (see CHANGELOG_AUDIT.md).
- **Risky in progress:** none.
- **Backups:** AUDIT/.backup/{skills-retired,U-S1,U-S2}.


## Phase 1 plan (toolchain), one logical change per unit
| Unit | Change | Key risks / checks |
|---|---|---|
| U-T1 | vite 5.4.21 → 8.4.3, @sveltejs/vite-plugin-svelte 4.0.4 → 7.3.3, **esbuild ^0.28 as a direct devDependency** (tests import it; vite 8 uses rolldown and no longer brings esbuild), svelte 5.57.3 → 5.61.0, svelte-check 4.7.7 → 4.8.0, @types/node to match Node runtime | vite.config options renamed for rolldown; chunk/bundle-size delta vs 491.9 KB gz; no inline script added (CSP); `base` still `/flux/`; demo build; `npm audit` clean; dev server + mock in headless Chrome |
| U-T2 | typescript 5.9.3 → **6.0.3** (not 7.x: svelte-check needs ≥7.1, typescript-eslint <6.1) | new TS 6 errors/deprecations; svelte-check still 0/0 |
| U-T3a…n | enable `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`; fix the 210 errors per folder (src/lib by module group, then components, then screens, then tests) | no behaviour change: full suite after each unit; no `any`/`!` without justification |
| U-T4 | ESLint 10 flat config (typescript-eslint, eslint-plugin-svelte) + Prettier 3 (+ svelte plugin) configs and `lint`/`format:check` scripts that take a file list; record the legacy warning count in INVENTORY | no repo-wide reformat; zero warnings enforced on changed files only |
Out of scope for Phase 1: runes migration (when touched), component splits (Phase 4).
