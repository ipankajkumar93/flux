# CHANGELOG_AUDIT
## U-SA1: Align agent instructions with Engineering Baseline v1
- **Files:** CLAUDE.md, AGENTS.md, GEMINI.md, .claude/commands/checkpoint.md; new .claude/skills/{openwrt-ui-quality(+references/*),openwrt-release-check,flux-testing,flux-add-feature}, .claude/agents/flux-auditor.md, .claude/skills/flux-frontend-standards/references/design-language.md; updated .claude/skills/{openwrt-ubus-safety,openwrt-device-agnostic,flux-frontend-standards}; .agents/skills/* → pointers; retired (moved to AUDIT/.backup/skills-retired/) openwrt-task-bootstrap, openwrt-verification-dod, flux-code-quality, .claude/rules/*, .agents/skills/{openwrt-task-bootstrap,openwrt-verification-dod}.
- **What/why:** one source of truth for the baseline; CLAUDE.md ≤15 lines without @AGENTS.md import; removed opkg/swconfig/24.10; added no-git, forward-not-backward, units/backups, DoD.
- **Verified:** stale-reference scan (rg) clean outside hooks; proposed pre-tool hook 16/16 decision cases; trigger review (SKILLS_REPORT §6). No app code touched; npm checks not needed.
- **Suggested commit:** `chore(agents): align skills and agent instructions with engineering baseline v1`

## U-SA2: Auto-approve Bash in this project (user request)
- **Files:** .claude/settings.json (`permissions.allow: ["Bash"]`; deny `Bash(git *)` and the PreToolUse safety hook unchanged)
- **Why:** user asked to stop approving Bash commands one by one.
- **Verified:** `jq -e` parses the settings; the existing hook still returns `ask` for `ssh root@r reboot`.
- **Suggested commit:** `chore(claude): auto-approve Bash commands in project settings`
