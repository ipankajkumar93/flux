# Task Start & Planning Protocol

Always follow `AGENTS.md` §2 and §9 before modifying any file or executing backend actions:

1. **Bootstrap first (`openwrt-task-bootstrap`)**:
   - Re-read `AGENTS.md`.
   - Identify target OpenWrt release (`ubus call system board` or ask user — never assume).
   - Check latest and previous stable OpenWrt release notes/known issues on `openwrt.org` (or report no web access and ask the user).
   - Inspect `uci changes` before staging any UCI modification.
2. **Plan first**:
   - Output goal, files to change, `ubus` calls and UCI sections touched, Compatibility note, failure modes, rollback/recovery plan, and test plan.
   - Wait for explicit user approval on risky changes (network, wireless, firewall, auth, packaging).
3. **Minimal scope**:
   - Make the smallest clean change that solves the task. If you notice an unrelated bug or risk, report it instead of silently editing outside scope.
