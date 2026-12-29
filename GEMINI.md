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

## When the user gives a new rule or decision
- A rule for everyone: write it in `CLAUDE.md` or the matching file in `.claude/skills/`, never only in a Gemini file.
- A preference or lesson: one short Markdown file in `AUDIT/SHARED/notes-from-gemini/` (Claude is told about it at its next
  session). Do not edit `AUDIT/SHARED/memory/`: it is a copy and is replaced at every session start.
- `.agents/skills/` holds generated pointers. After adding or renaming a skill run `node scripts/sync-agents.mjs`.

Gemini only: `flux-md-feedback-workflow` (questions as a Markdown artifact).
