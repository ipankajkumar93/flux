# CLAUDE.md — Flux OpenWrt Web UI Instructions

This repository builds **Flux**, a lightweight Svelte 5 / Vite OpenWrt web UI communicating with `rpcd`/`ubus` over `POST /ubus` alongside LuCI.

@AGENTS.md

## Mandatory Task-Start & Skill Workflow
Every time a session or task starts:
1. **Activate `openwrt-task-bootstrap`** (`.claude/skills/openwrt-task-bootstrap/SKILL.md`) before touching files or running backend commands:
   - Verify target OpenWrt release (`ubus call system board` or ask user), check openwrt.org release notes (or report no web access and ask), write the **Compatibility note**, and check `uci changes`.
   - Present the **Plan First** summary and pause for approval on risky tasks (network, wireless, firewall, auth, packaging).
2. **Load task skills dynamically** from `.claude/skills/`:
   - `openwrt-device-agnostic`: Target standard OpenWrt + LuCI backend APIs via runtime discovery; never hardcode device/vendor assumptions.
   - `openwrt-ubus-safety`: Backend `ubus`/UCI (`src/lib/*`), rollback (`confirm.ts`), validation (`validate.ts`), ACL (`openwrt/files/usr/share/rpcd/acl.d/flux.json`).
   - `flux-frontend-standards`: Svelte UI (`src/screens/*`, `src/components/*`), accessibility, CSP/offline safety, LuCI coexistence & `<LuciMap>`.
   - `openwrt-verification-dod`: Verification commands, packaging (`apk`/`opkg`), 7-item Definition of Done, and honest `VERIFIED` / `UNVERIFIED` reporting.
   - `flux-code-quality`: Code quality is top priority for new AND touched existing code (single source of truth, explicit reactivity, pure tested helpers, no duplication); apply before writing and before finishing.
3. Also observe modular guardrails in `.claude/rules/`.

## Common Commands & Key Files
- Check & build: `npm run check && npm run build:gz` (plain `dist/*` used in `openwrt/files/www/flux`)
- Dev with the built-in mock router: `npm run dev`; against a real router: `ROUTER=192.168.1.1 npm run dev` (setting ROUTER turns the mock off)
- ACL probe (container): `scripts/acl-probe.sh <container>`
- Key paths: `src/lib/ubus.ts`, `src/lib/confirm.ts`, `openwrt/files/usr/share/rpcd/acl.d/flux.json`
