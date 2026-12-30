Checkpoint now. Do NOT use git. Stop starting new work. Finish the current unit (related tests + full
`npm test` passing) or restore it from `AUDIT/.backup/<unit>/`. Update `AUDIT/STATE.md` (phase, current
unit + status, exact next step, open questions, decisions, risky items, uncommitted units). Make sure
`AUDIT/CHANGELOG_AUDIT.md` has an entry per DONE unit and that out-of-scope findings are in
`AUDIT/TECH_DEBT.md`. Run `npm run sheet` and correct the hand-written parts of `AUDIT/GEMINI-HANDOVER.md`
("To do now", "Before you stop", a line in its "Shift log"). Reply with a 5-line summary plus each uncommitted unit's suggested commit message.
Nothing else. (Workflow: `.claude/skills/openwrt-ui-quality/references/workflow.md`.)
