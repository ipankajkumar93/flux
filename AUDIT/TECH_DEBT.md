# TECH_DEBT (out-of-scope findings; file:line | severity | problem | fix | found during)
| tsconfig.json:7 | Medium | Only `strict`; baseline also needs noUncheckedIndexedAccess, exactOptionalPropertyTypes, noImplicitOverride, noFallthroughCasesInSwitch | Phase 1 unit | U-SA1 |
| package.json:11 | Medium | No ESLint config/script | Phase 1: add flat-config ESLint + svelte/ts plugins | U-SA1 |
| package.json:11 | Medium | No E2E (Playwright), component tests or coverage gate | Phase 6 | U-SA1 |
| scripts/gzip-dist.mjs | Medium | No enforced gzip bundle budget | Add size check failing over budget | U-SA1 |
| tests/hil/ | Medium | HIL matrix + harness absent | Phase 7 | U-SA1 |
| src/lib/vlanAdapters.ts, segments.ts, apMode.ts, screens/Lan.svelte, components/SegmentPortMap.svelte, ApDetailPage.svelte, openwrt/files-mesh/* | Low (UNVERIFIED) | Mention opkg/swconfig/switch_vlan; may be pre-25.12 paths | Classify in Phase 0 inventory | U-SA1 |
| .agents/skills/flux-md-feedback-workflow/SKILL.md:21 | Low | Cites old AGENTS.md §9.1/§1.6 numbering | Point to openwrt-release-check Plan First | U-SA1 |
