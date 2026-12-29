# Flux: OpenWrt web UI (Svelte 5 + TS + Vite, talks to rpcd/ubus via POST /ubus, coexists with LuCI)
Bugs here lock owners out of routers. Correctness and recoverability beat speed. Non-negotiables:
1. **NO GIT.** Never run any git command or touch `.git/`/hooks. The user does all version control.
2. **Forward, not backward:** new code fully meets the baseline. In existing code, fix only the lines you touch.
   Log out-of-scope issues to `AUDIT/TECH_DEBT.md`. Report Critical/High security issues immediately. No unrequested refactors/upgrades.
3. **Baseline skill `openwrt-ui-quality`** applies to every code/test/packaging change, including its Definition of Done.
   **Any UI change** (screens, components, CSS, UI text layout): invoke `flux-frontend-standards` and read its `references/design-language.md` BEFORE editing; new screens/redesigns also invoke `frontend-design:frontend-design` (within Flux tokens). Verify visually at 320/375/1024/1440, light + dark.
   **Site/README screenshots are always 1440 x 848 px** (CSS px, scale 1.5), only via `scripts/capture-screenshots.mjs`.
4. OpenWrt **25.12+ and apk only**. Session start: `openwrt-release-check` (vs `AUDIT/OPENWRT_NOTES.md`) and read `AUDIT/STATE.md`.
5. Never invent ubus/UCI APIs; verify or mark `UNVERIFIED`. Plan first; wait for approval on network/wireless/firewall/DHCP/auth/packaging.
6. Lockout-capable changes use apply-with-rollback + the management-path guard. Never render untrusted HTML. Validate everything reaching UCI/ubus.
7. Every tab and sub tab is in the URL (`goSub`/`$subPath`), named by its label. Reuse the shared layers (`src/lib/ubus.ts`, `uciTx.ts`, `validate.ts`, `i18n.ts`, `src/components/`, `src/app.css` tokens). No hardcoding.
8. Every new or changed feature gets its rows in the hardware test sheet (`tests/hil/matrix.yaml`, then `npm run sheet`), `retest` on rows it touches.
   Tests for every fix/feature. Full `npm test` + `npm run check` (0 warnings) pass before done. No regressions.
9. Never run destructive router commands (reboot, firstboot, sysupgrade, shared `uci revert`) or edit LuCI files unless the user asks.
10. Work in units with backups + `AUDIT/STATE.md` + `AUDIT/CHANGELOG_AUDIT.md` (suggested commit msg). Short reports, no narration.
11. New rules go in this file or `.claude/skills/`, never only in one agent's files: Gemini reads the same ones (`GEMINI.md`). After adding/renaming a skill: `node scripts/sync-agents.mjs`.
Commands: `npm run dev` (mock) · `ROUTER=<ip> npm run dev` · `npm test` · `npm run check` · `npm run build:gz` · `npm run build:demo`
