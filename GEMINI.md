# GEMINI.md: Flux OpenWrt Web UI (Gemini CLI and Antigravity)

You follow **everything Claude follows**. The rules are written once, in Claude's files, and included here:

@./CLAUDE.md
@[Project rules](CLAUDE.md)

If the rules (a list that starts with "NO GIT") are not shown above, open `CLAUDE.md` now and follow it in full.

## How Claude's words map to your tools
| In Claude's files | You |
|---|---|
| "invoke skill X" | Activate skill X, or read `.claude/skills/X/SKILL.md` and the `references/` it names |
| `frontend-design:frontend-design` | Read `AUDIT/SHARED/frontend-design.md` |
| `/checkpoint` | Follow `.claude/commands/checkpoint.md` |
| `flux-auditor` subagent | Follow `.claude/agents/flux-auditor.md` |
| Claude's memory | `AUDIT/SHARED/memory/`: start with `MEMORY.md`, open the notes your task touches. They are decisions of the user |

`AUDIT/` is git-ignored. If your file tool refuses to read it, use `cat`.

## When the user says "Take over" (or "continue", "resume", "continue the hardware test")
Open `AUDIT/GEMINI-HANDOVER.md` and do its **Next step**, in the order given there. Its status is current: every session start and every
router run updates it. New features: rule 8 of `CLAUDE.md` holds for you as well,
also its part about `AUDIT/TEST-SHEET.xlsx`: the user reads that file, so run `npm run sheet` in the same unit as every change to rows, cases or tests.
Start with its part "Taking over".

## When the user says "Hand over" (or "stop", "pause", "wrap up", or your quota gets low)
Do this BEFORE you answer, without being asked again. Claude goes on from exactly what you write:
1. Start nothing new. Finish the current change with green tests, or restore it from `AUDIT/.backup/<unit>/`. Never kill a hardware run: write down that it runs.
2. Do every line of the table "Before you stop" in `AUDIT/GEMINI-HANDOVER.md`: `CHANGELOG.md` (public, by day), `TO_DO.md` (missing features), `CHANGELOG_AUDIT.md`, `STATE.md`, `HARDWARE_TEST_REPORT.md`, `TECH_DEBT.md`, the sheet.
3. Bring "To do now" up to date: what is done, what is half done and where exactly (file, test, last result), what comes next.
4. Add your line to the "Shift log": date, time, what you did, what still runs, what is installed on the routers and what is not.
5. Run `npm run sheet`. Then answer in a few lines: done, open, still running, next step.

## When the user gives a new rule or decision
- A rule for everyone: write it in `CLAUDE.md` or the matching file in `.claude/skills/`, never only in a Gemini file.
- A preference or lesson: one short Markdown file in `AUDIT/SHARED/notes-from-gemini/` (Claude is told about it at its next
  session). Do not edit `AUDIT/SHARED/memory/`: it is a copy and is replaced at every session start.
- `.agents/skills/` holds generated pointers. After adding or renaming a skill run `node scripts/sync-agents.mjs`.

Gemini only: `flux-md-feedback-workflow` (questions as a Markdown artifact).
