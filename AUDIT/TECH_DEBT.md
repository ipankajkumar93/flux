# TECH_DEBT (out-of-scope findings; file:line | severity | problem | fix | found during)
| tsconfig.json:7 | Medium | Only `strict`; baseline also needs noUncheckedIndexedAccess, exactOptionalPropertyTypes, noImplicitOverride, noFallthroughCasesInSwitch | Phase 1 unit | U-SA1 |
| package.json:11 | Medium | No ESLint config/script | Phase 1: add flat-config ESLint + svelte/ts plugins | U-SA1 |
| package.json:11 | Medium | No E2E (Playwright), component tests or coverage gate | Phase 6 | U-SA1 |
| scripts/gzip-dist.mjs | Medium | No enforced gzip bundle budget | Add size check failing over budget | U-SA1 |
| tests/hil/ | Medium | HIL matrix + harness absent | Phase 7 | U-SA1 |
| openwrt/files-mesh/usr/libexec/rpcd/flux.mesh:424, etc/uci-defaults/92-flux-mesh:46 | Low | opkg fallback branches (pre-25.12). swconfig paths are intentional (R7 decision) | Remove opkg branches | U-SA1, classified U-P0 |
| .agents/skills/flux-md-feedback-workflow/SKILL.md:21 | Low | Cites old AGENTS.md §9.1/§1.6 numbering | Point to openwrt-release-check Plan First | U-SA1 |
| openwrt/files/usr/libexec/rpcd/flux.clients:34 | Medium | Neighbor probe is AF_INET only, so **wired** IPv6-only devices are still hidden when the kernel probe is active (`clients.ts` liveProbeOk filter) | Also dump AF_INET6 neighbors (skip fe80 for display), add HIL row | U-BUG1 |
| src/lib/clients.ts:resolveClients | Low | An associated Wi-Fi station with no address from any source (no hint, no lease) is still not listed; LuCI lists it by MAC | Allow assoc-only rows with `ip: ''` once consumers handle an empty IP | U-BUG1 |
