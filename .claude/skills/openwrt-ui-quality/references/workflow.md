# Unit / backup / STATE.md workflow (interruption-safe, no git)

Assume you can be cut off at any moment.

## Session start
1. Release check (`openwrt-release-check`).
2. Read `AUDIT/STATE.md` (create it from the template below if it is missing).
3. If a unit is `WIP`: `diff -u AUDIT/.backup/U-xxx/<path> <path>` for each listed file, then either
   finish and test it, or restore it from the backup. Never build on unverified changes.
4. Continue. Don't re-read the codebase or re-explain the plan.

## Each unit (one logical change, ~15 min: one fix, one test file, or one feature audit)
1. **Before editing**: add `WIP: U-xxx` to STATE.md with the files you'll touch (mark new files "new").
   Copy each existing file to `AUDIT/.backup/U-xxx/<same relative path>` before its first edit.
2. Make the change and its tests.
3. Run the related tests, then the full suite (`npm test`), plus `npm run check`.
   Hardware rounds (`CLAUDE.md` rule 8): only the related tests per fix; the full suite once for all fixes, before the one deploy.
4. Mark it `DONE` in STATE.md. Append to `AUDIT/CHANGELOG_AUDIT.md`:
   `U-xxx | files | what/why | how verified | suggested commit: "<type>(<scope>): <summary>"`.
5. Don't start the next unit while one is WIP.
6. Keep backups until the user says "committed up to U-xxx". Then delete those backup folders.

To compare files, use `diff -u` against the backups. Never use git.

## STATE.md must always contain
Current phase · current unit + status · exact next step · open questions · decisions made ·
units DONE but not yet committed (with suggested commit messages) · anything risky in progress.

## Checkpoint (`/checkpoint`)
Stop starting new work. Finish the current unit or restore it from its backup. Update STATE.md.
Reply with a 5-line summary plus the uncommitted units and their suggested commit messages. Nothing else.

## Hardware (HIL) work
Write the row being tested to STATE.md **before** running it. On resume, re-verify both routers'
state over SSH (`uci`/`ubus`) before continuing. Never start a destructive row (firmware, reset,
LAN IP, VLAN) unless the user has confirmed there's enough usage left to finish it.

## AUDIT/TECH_DEBT.md row format
`| file:line | Critical/High/Medium/Low | one-line problem | one-line fix | found during U-xxx |`
