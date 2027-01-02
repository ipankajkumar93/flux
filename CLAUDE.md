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
   **Loading is the same everywhere, in every screen that exists or is added (user, 2027-01-02):** page, tab, sub tab, card, dialog, side window, menu: whatever
   waits shows "Loading…" with `src/components/Loading.svelte`, in the size of what comes next. Never an empty card, never an own spinner. Design language §11.
8. **Hardware test sheet, always and without being asked.** Every new or changed feature gets, in the same unit: its rows (`tests/hil/matrix.yaml`), what each
   must prove (`tests/hil/cases.json`), a test per case (`proof()`), `retest` on rows it touches, `npm run sheet:ui` for new controls, `npm run sheet`. `npm test` enforces it.
   **`AUDIT/TEST-SHEET.xlsx` is the user's view and must always match these files:** `npm run sheet` in the same unit as every change to rows, cases or
   tests (new feature, fix, renamed control), before you report. Never edit it by hand; Claude and Gemini alike.
   Status, order and next step for Claude and Gemini: `AUDIT/GEMINI-HANDOVER.md`. Its status updates itself; keep its other parts true at the end of every unit.
   **Hardware testing goes in rounds (user, 2027-01-02; Claude and Gemini alike). Never fix, build and deploy one thing at a time:**
   (1) Find: run everything that is due, in one go, and only write the bugs down. (2) Fix all of them locally; per fix only its own tests. (3) One full gate
   (`npm test`, `check`, `build:gz`, e2e), then one deploy. (4) Test every failed case and what is related to it or could conflict with the fixes.
   (5) Collect what is still broken or new. Repeat 2 to 5 until nothing fails. Details: "Rounds" in `AUDIT/GEMINI-HANDOVER.md`.
   Tests for every fix/feature. Full `npm test` + `npm run check` (0 warnings) pass before done. No regressions.
9. Never run destructive router commands (reboot, firstboot, sysupgrade, shared `uci revert`) or edit LuCI files unless the user asks.
10. Work in units with backups + `AUDIT/STATE.md` + `AUDIT/CHANGELOG_AUDIT.md` (suggested commit msg). Short reports, no narration.
    **`CHANGELOG.md` (committed, public):** every bug fixed and every feature added or changed, under today's date (`### YYYY-MM-DD`, newest on top; Added, Changed,
    Fixed, Security), in the same unit, in plain words for users. No unit names, HW-numbers, file paths or private details. Test-only work does not go in.
    **`TO_DO.md` (local):** a feature you notice is missing goes there as the next F-number, checked in the code first, with all parts its header asks for.
    **Two commands of the user, the same for Claude and Gemini** (details: `AUDIT/GEMINI-HANDOVER.md`):
    - **"Take over"** (also "continue", "resume"): do its part "Taking over", then its "To do now" from the top, without asking what to do.
    - **"Hand over"** (also "stop", "pause", "wrap up", or quota low): start nothing new, finish or restore the current change, then do every line of
      its part "Before you stop" (logs, STATE, sheet, "To do now", shift log) BEFORE answering. The other agent goes on from exactly there.
    - **Every task gets its own entry with proof in `AUDIT/WORK-RECORD.md`** the moment it ends (form at its top), Claude and Gemini alike. No entry = not done.
11. New rules go in this file or `.claude/skills/`, never only in one agent's files: Gemini reads the same ones (`GEMINI.md`). After adding/renaming a skill: `node scripts/sync-agents.mjs`.
Commands: `npm run dev` (mock) · `ROUTER=<ip> npm run dev` · `npm test` · `npm run check` · `npm run build:gz` · `npm run build:demo`
