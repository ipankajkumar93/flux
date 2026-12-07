# GEMINI.md — Flux OpenWrt Web UI Instructions

All rules in `@AGENTS.md` apply unconditionally to every session and every task in this repository.

## Mandatory Task-Start Protocol (Follow Before Coding)
Every time a task is started:
1. **Re-read `AGENTS.md`** sections 0–9 and follow them strictly as a lead OpenWrt + front-end engineer.
2. **Activate `openwrt-task-bootstrap`** immediately before writing code or modifying config:
   - Determine target OpenWrt release (`ubus call system board` or ask the user; do not assume).
   - Check latest and previous stable release notes/known issues on `openwrt.org` (or report lack of web access and ask the user).
   - Check for concurrent staged UCI changes (`uci changes`) before staging edits.
   - Output the **Plan First** block (goal, files to change, ubus calls & UCI sections touched, compatibility note, failure modes, rollback plan, test plan) and wait for user approval on risky tasks (network, wireless, firewall, auth, packaging).
3. **Activate phase-specific skills** in `.agents/skills/`:
   - `openwrt-device-agnostic` to target standard OpenWrt + LuCI APIs dynamically (never device/vendor-specific logic).
   - `openwrt-ubus-safety` for any backend, UCI/ubus, rollback, validation, or ACL work.
   - `flux-frontend-standards` for any UI (`src/screens/`, `src/components/`, CSS) changes.
   - `openwrt-verification-dod` before wrapping up to complete all Definition of Done checks and mark every item `VERIFIED` or `UNVERIFIED` accurately.
