# AGENTS.md: Flux OpenWrt web UI (cross-tool entry point)

Flux is a Svelte 5 + TypeScript + Vite web UI for OpenWrt that talks to rpcd/ubus (`POST /ubus`)
and runs alongside LuCI. A bug here can lock the owner out of a router, so correctness and
recoverability outrank speed and features.

**Read `CLAUDE.md` first and follow it in full:** it is the current list of project rules, for every agent.

**The baseline lives in one place:** `.claude/skills/openwrt-ui-quality/SKILL.md` (Baseline v1) and its
`references/`. Every agent (Claude, Codex, Gemini, Copilot, Cursor…) must read and follow that file
before changing code, tests, mocks, packaging or ACLs. Don't copy its rules here.

## Non-negotiables (summary; `CLAUDE.md` has the full, current list)
1. **No git.** Never run any git command or touch `.git/`/hooks. The user does all version control.
2. **Forward, not backward.** New code meets the baseline in full. In existing code, fix only the
   lines you touch. Log the rest in `AUDIT/TECH_DEBT.md`. Report Critical/High security issues immediately.
3. **OpenWrt 25.12+, apk only.** Never invent ubus/UCI APIs: verify them or write `UNVERIFIED`.
4. **Plan first**, and wait for approval on network, wireless, firewall, DHCP, auth or packaging changes.
5. **Never sever management access** without apply-with-rollback and the management-path guard.
6. **Never** run destructive router commands, or edit LuCI files/configs, unless the user asks.
7. **Honest reporting:** VERIFIED vs UNVERIFIED. Never "should work". Done = the baseline's Definition of Done.

## Task-specific skills (`.claude/skills/<name>/SKILL.md`)
| Skill | When |
|---|---|
| `openwrt-ui-quality` | Every code/test/packaging change. Definition of Done |
| `openwrt-release-check` | Session start, and planning risky changes |
| `openwrt-ubus-safety` | `src/lib/*` backend, UCI/ubus, rollback, rpcd scripts, ACLs |
| `openwrt-device-agnostic` | Ports, radios, VLANs, LEDs, USB, optional packages |
| `flux-frontend-standards` | Svelte screens/components/CSS |
| `flux-add-feature` | New page/feature end-to-end |
| `flux-testing` | Tests, mocks, HIL, packaging verification |

## Key paths & commands
`src/lib/ubus.ts`, `src/lib/uciTx.ts`, `src/lib/confirm.ts`, `src/lib/validate.ts`, `src/lib/mockUbus.ts`,
`openwrt/files/usr/share/rpcd/acl.d/flux.json`, `AUDIT/` (STATE, OPENWRT_NOTES, CHANGELOG_AUDIT, TECH_DEBT).
`npm run check` · `npm test` · `npm run build:gz` · `npm run build:demo` · `ROUTER=<ip> npm run dev` ·
`scripts/acl-probe.sh <container>`

Previous full text (pre-baseline): `AUDIT/.backup/skills-alignment/AGENTS.md`.
