# Skills & Agent-Instruction Alignment Report

Source standard: `docs/ENGINEERING_BASELINE.md`. Date: 2026-12-14. Status: **Steps 1–6 done. Hook/settings proposals P1–P4 await approval**.

> Note: `AUDIT/` did not exist before this report (no STATE.md, OPENWRT_NOTES.md, CHANGELOG_AUDIT.md).
> The baseline is taken from `docs/ENGINEERING_BASELINE.md` alone.

## Step 1 — Inventory (25 files, ~1000 lines of instructions)

Legend for conflicts: **G** = git, **O** = opkg/pre-25.12, **B** = broad-rewrite encouragement,
**M** = missing rule (security/testing/units/no-git), **D** = drift/duplicate, **P** = wrong path.

### Always-loaded (cost paid every session)
| Path | Lines | Purpose | Overlaps | Conflicts with baseline |
|---|---|---|---|---|
| `CLAUDE.md` | 24 | Entry point; `@AGENTS.md` import; lists 6 skills | AGENTS §10, session hook, GEMINI.md | Imports AGENTS.md → ~180 lines loaded every time (target ≤15). **M**: no no-git, units/backup, STATE.md, forward-not-backward |
| `AGENTS.md` | 155 | Master rules §0–10 (cross-tool) | Everything; restated by all 6 skills + rules + hooks | **O**: §2.5 24.10 "older series if owner runs it", §2.6 opkg + swconfig detection, §7 "opkg if supported". **M**: no git, no units/backup/CHANGELOG_AUDIT, no TECH_DEBT, no component size, no HIL, no token rules |
| `.claude/rules/task-start-and-planning.md` | 14 | Bootstrap + plan-first | AGENTS §2/§9, bootstrap skill, both hooks | **D**: 4th copy of same rule |
| `.claude/rules/openwrt-safety-and-dod.md` | 7 | Safety + DoD summary | AGENTS §1/§4/§6, ubus-safety, dod skill | **D**; DoD omits `npm test` |
| SessionStart hook (`session-start.mjs`) | 42 | Injects bootstrap reminder | Duplicates CLAUDE.md skill list | **M**: no STATE.md summary, no OPENWRT_NOTES compare, no no-git reminder |
| UserPromptSubmit hook | 17 | Injects "skills gate" on **every** prompt | Same text again | Over-triggers: forces router/`uci changes` bootstrap even for doc/instruction tasks (wasted tokens) |

### Claude skills (`.claude/skills/`, loaded on trigger)
| Skill | Trigger (description) | Says | Conflicts |
|---|---|---|---|
| `openwrt-task-bootstrap` | "EVERY task… start of every session" | Release check, `uci changes`, Plan-First 7 items | **O**: detect apk vs opkg, swconfig. Release check on web each task, not vs `AUDIT/OPENWRT_NOTES.md`. Over-triggers (every task) |
| `openwrt-ubus-safety` | src/lib/*, ubus, UCI, ACL | Sessions, validation, rollback, ACLs | **D** with AGENTS §3–5. Missing mock-parity rule that `.agents` copy has |
| `flux-frontend-standards` | screens/components/CSS | Async states, CSP, a11y, LuCI parity, `<LuciMap>` | **M**: no WCAG 2.2/320px/44px, no component ≤300 lines, no design-token rule. Missing mock-parity section (`.agents` copy has it) |
| `openwrt-device-agnostic` | screens, hw discovery, UCI/ubus | No board branching, dynamic discovery | **O**: "`apk`/`opkg` probe". Otherwise fine |
| `openwrt-verification-dod` | "before completing ANY task" | check/build, packaging, 7-point DoD | **O**: opkg 23.05/24.10. **P**: `/home/pankaj/Downloads/flux`. Omits `npm test`/`build:demo`. **M**: no CHANGELOG_AUDIT, units, HIL rows, bundle budget. **G**-adjacent: "changelog" ambiguous |
| `flux-code-quality` | "every task that edits code" | SSOT, pure helpers, explicit reactivity, tests | **B**: "leave every file you edit cleaner than you found it" (conflicts with forward-not-backward, touched lines only). Svelte 4 `$:` guidance; correct for current code but should cover runes for new code |

### Commands / agents / settings
| Path | Purpose | Conflicts |
|---|---|---|
| `.claude/commands/checkpoint.md` | /checkpoint | Aligned. Missing CHANGELOG_AUDIT + TECH_DEBT mention |
| `.claude/agents/` | — | **Does not exist** (no subagent definitions) |
| `.claude/settings.json` | `deny: Bash(git *)`; 3 hooks | Good start. **M**: no block on hook installers (`husky`, `simple-git-hooks`, `lefthook install`, `core.hooksPath`), `.git/` writes via Edit/Write not denied |
| `.claude/hooks/pre-tool-safety.mjs` | `ask` on firstboot/sysupgrade/reboot/uci revert/rm /etc/config | **M**: no git (relies on deny rule, misses `cd x && git …` edge cases, UNVERIFIED), no hook installers, no `uci commit`/`apply` on real router |

### Other tools (Gemini / Antigravity)
| Path | Lines | Purpose | Conflicts |
|---|---|---|---|
| `GEMINI.md` | 17 | Gemini entry, `@AGENTS.md` | **D** of CLAUDE.md; same gaps; omits flux-code-quality |
| `.agents/skills/*` (5 copies) | 219 | Forked copies of Claude skills | **D**: drifted (`.agents` versions are *newer* in places: mock parity, apk-only, `npm test` in DoD). Two sources of truth |
| `.agents/skills/flux-md-feedback-workflow` | 22 | Antigravity-only: ask questions via .md artifact | Tool-specific; no conflict |
| `.agents/skills/flux-ui-design-consistency` | 39 | Button variants, Refresh buttons, count pills, nav tones, device badges | **Not in `.claude/`**: Claude never sees these design rules |
| `.agents/hooks.json`, `.agents/scripts/agy-hook.mjs` | 95 | Gemini session + safety hooks (safety gate `enabled:false`) | **M**: no git block; safety gate disabled |

### Baseline items the repo cannot yet satisfy (instructions must not pretend)
No ESLint config, no Playwright, no `tests/hil/`, no coverage gate, no `AUDIT/STATE.md` / `OPENWRT_NOTES.md`.
Instructions will say "when present", and log the gaps to `AUDIT/TECH_DEBT.md`.

## Step 2 — Plan

### Target structure
```
CLAUDE.md                                 ≤15 lines, non-negotiables, NO @AGENTS.md import
AGENTS.md                                 ~40 lines: cross-tool entry (Codex/Gemini/etc.) → points to main skill
GEMINI.md                                 ~8 lines: pointer to AGENTS.md + main skill
.claude/skills/openwrt-ui-quality/        MAIN baseline skill (new), "Baseline v1, 2026-12-14"
  SKILL.md                                ~90 lines: all rules, one line each
  references/definition-of-done.md        full DoD checklist
  references/workflow.md                  units, backups, STATE.md, CHANGELOG_AUDIT, TECH_DEBT, checkpoint
  references/security.md                  XSS/injection/session/ACL/rollback/mesh checklist
  references/architecture.md              the shared layers with real file paths
  references/code-quality.md              concrete SSOT/reactivity examples (from flux-code-quality)
.claude/skills/openwrt-release-check/     (renamed from openwrt-task-bootstrap) release check vs OPENWRT_NOTES + Plan-First
.claude/skills/openwrt-ubus-safety/       UCI/ubus/ACL/rollback specifics only
.claude/skills/openwrt-device-agnostic/   hardware discovery only (opkg removed)
.claude/skills/flux-frontend-standards/   UI components/screens + references/design-language.md (merged from .agents)
.claude/skills/flux-add-feature/          (new, short) new page/feature recipe: LuCI parity, LuciMap, nav, i18n, mock, tests
.claude/skills/flux-testing/              (renamed from openwrt-verification-dod) writing tests, mocks, HIL rows, packaging checks
.claude/agents/flux-auditor.md            (new, optional) read-only subagent: no git, scope, short-report format
.claude/commands/checkpoint.md            minor update
```

### Classification
| File | Action | Reason |
|---|---|---|
| `CLAUDE.md` | UPDATE | Shrink to ≤15 lines; drop `@AGENTS.md` (saves ~155 lines/session); add no-git + forward-not-backward |
| `AGENTS.md` | UPDATE (shrink) | Keep as cross-tool entry; move rule bodies into main skill + references; remove opkg/swconfig/24.10 |
| `GEMINI.md` | UPDATE | Pointer only; fix to point at main skill |
| `.claude/rules/task-start-and-planning.md` | MERGE → `openwrt-release-check`; RETIRE | 4th duplicate of the same rule, loaded every session |
| `.claude/rules/openwrt-safety-and-dod.md` | MERGE → main skill; RETIRE | Duplicate |
| `openwrt-task-bootstrap` | UPDATE + rename → `openwrt-release-check`; old dir RETIRE | Narrow trigger; release check vs OPENWRT_NOTES; drop opkg/swconfig detection |
| `openwrt-ubus-safety` | UPDATE | De-duplicate vs main skill; add mock-parity from `.agents` copy |
| `openwrt-device-agnostic` | UPDATE (small) | Remove opkg probe; point to main skill |
| `flux-frontend-standards` | UPDATE | Add WCAG 2.2/320px/44px/tokens/≤300 lines; absorb design-consistency as reference |
| `openwrt-verification-dod` | MERGE (DoD → main skill) + rename → `flux-testing`; old dir RETIRE | DoD is baseline-wide; test/HIL/packaging specifics stay specialized |
| `flux-code-quality` | MERGE → `openwrt-ui-quality` (+ `references/code-quality.md`); RETIRE | Fully overlaps main skill; remove "leave file cleaner" broad-rewrite rule |
| `.claude/commands/checkpoint.md` | UPDATE | Add CHANGELOG_AUDIT/TECH_DEBT |
| `.agents/skills/{5 copies}` | UPDATE → 3-line pointers to `.claude/skills/<name>` | Ends drift; one source of truth |
| `.agents/skills/flux-ui-design-consistency` | MERGE → `flux-frontend-standards/references/design-language.md`; leave pointer | Claude needs these rules |
| `.agents/skills/flux-md-feedback-workflow` | KEEP | Antigravity-specific, no conflict |
| hooks, `settings.json`, `.agents/hooks.json`, `agy-hook.mjs` | PROPOSE ONLY (Step 5) | Enforcement: needs your approval |

"RETIRE" = move to `AUDIT/.backup/skills-retired/` **only after you approve**. Renames count as retire-old plus create-new.

### Decisions needed
1. **AGENTS.md shrink**: OK to cut it to a ~40-line cross-tool pointer, with the rules living in the main skill? (Alternative: keep AGENTS.md as the full rule text and make the main skill point to it. That costs more tokens, because Claude would load both.)
2. **Renames** (`openwrt-task-bootstrap` → `openwrt-release-check`, `openwrt-verification-dod` → `flux-testing`): OK, or keep the old names?
3. **`.agents/` copies → pointers**: OK? Gemini/Antigravity would then read `.claude/skills/*` files.
4. **New subagent `flux-auditor`**: create it, or skip it (no agents exist today)?
5. **Plan-First approval gate** for risky tasks (network/wireless/firewall/auth/packaging) stays as is. Confirm.
6. **Lint requirement**: ESLint isn't installed. Should the DoD use "zero `svelte-check` warnings; ESLint when configured", with the gap logged to TECH_DEBT?

**Plan approved 2026-12-14:** all four recommendations (AGENTS.md pointer, renames, `.agents` pointers, `flux-auditor`). Defaults kept for decisions 5 (approval gate unchanged) and 6 (svelte-check, ESLint when present).

## Steps 3–5: What changed
| File | Change |
|---|---|
| `CLAUDE.md` | 24 → 13 lines. Removed `@AGENTS.md` import. 10 non-negotiables incl. no git + forward-not-backward |
| `AGENTS.md` | 155 → 45 lines. Cross-tool pointer + 7-line summary + skill table. opkg/swconfig/24.10 removed |
| `GEMINI.md` | Pointer. Explains `.agents` pointers |
| `.claude/skills/openwrt-ui-quality/` | **New** main skill (Baseline v1, 2026-12-14) + `references/` {definition-of-done, workflow, security, architecture, code-quality} |
| `.claude/skills/openwrt-release-check/` | **New** (replaces openwrt-task-bootstrap). Release check vs `AUDIT/OPENWRT_NOTES.md`, Plan First, approval gate |
| `.claude/skills/flux-testing/` | **New** (replaces openwrt-verification-dod). Node test runner (not Vitest), mocks, ACL probe, HIL rows, apk packaging |
| `.claude/skills/flux-add-feature/` | **New** 9-step recipe for a page/feature |
| `openwrt-ubus-safety` | Rewritten to backend mechanics only, names real `uciTx`/`mgmtGuard` APIs, mock parity added |
| `openwrt-device-agnostic` | opkg probe removed, trigger narrowed to hardware discovery |
| `flux-frontend-standards` | Added 320px/44px/WCAG 2.2/tokens/≤300 lines/reduced motion; `references/design-language.md` (moved from `.agents`) |
| `.claude/agents/flux-auditor.md` | **New** read-only subagent: no git, scope, ≤40-line table report |
| `.claude/commands/checkpoint.md` | Adds CHANGELOG_AUDIT + TECH_DEBT checks |
| `.agents/skills/*` | Pointer stubs (description kept for triggering). `flux-md-feedback-workflow` kept |
| `AUDIT/STATE.md`, `TECH_DEBT.md`, `CHANGELOG_AUDIT.md` | **New** |

**Retired** (moved to `AUDIT/.backup/skills-retired/`): `.claude/skills/{openwrt-task-bootstrap, openwrt-verification-dod, flux-code-quality}`,
`.claude/rules/{task-start-and-planning, openwrt-safety-and-dod}.md`, `.agents/skills/{openwrt-task-bootstrap, openwrt-verification-dod}`.
Originals of every edited file: `AUDIT/.backup/skills-alignment/`.

Instruction size: always-loaded drops from ~200 lines (CLAUDE + AGENTS + rules) to **13**. Skills total ~620 lines, loaded on demand.

## Step 5: Hook / settings proposals (NOT applied, awaiting approval)
| # | Proposal | Why |
|---|---|---|
| P1 | Replace `.claude/hooks/pre-tool-safety.mjs` with `AUDIT/proposals/.claude/hooks/pre-tool-safety.mjs`, and change the `settings.json` PreToolUse matcher `"Bash"` → `"Bash\|Edit\|Write\|NotebookEdit"` | Denies git anywhere in compound commands (`cd x && git …`, `$(git …)`), hook installers (husky, simple-git-hooks, lefthook, `core.hooksPath`), and Edit/Write in `.git/`. Keeps the `ask` on destructive router commands. **Tested: 16/16 decision cases** (incl. no false positives on `rg "git"`, `.gitignore`, `digit`) |
| P2 | Replace `.claude/hooks/session-start.mjs` with `AUDIT/proposals/.claude/hooks/session-start.mjs` | Current one names 3 retired skills. New one: no-git reminder, last OPENWRT_NOTES entry, STATE.md top 25 lines, WIP-unit reminder. Tested output |
| P3 | **Remove** the UserPromptSubmit hook (`user-prompt-submit.mjs` + its settings entry) | It injects ~90 tokens on every prompt, names 3 retired skills, and forces the router bootstrap even for doc-only tasks. CLAUDE.md + skill descriptions now cover it. (Alternative: a one-line "No git; baseline = openwrt-ui-quality") |
| P4 | `.agents/scripts/agy-hook.mjs`: update skill names to match P2, add the git/hook-installer checks from P1. `.agents/hooks.json`: set `openwrt-safety-gate.enabled: true` | Gemini currently has no git block, and its safety gate is disabled |

Keep `settings.json` `deny: ["Bash(git *)"]` as defense in depth.

## Step 6: Verification
### Trigger check (8 realistic tasks)
| Task | Loads | OK? |
|---|---|---|
| Add a WireGuard page | CLAUDE.md · flux-add-feature · openwrt-ui-quality · openwrt-release-check (firewall/network → approval gate) · openwrt-ubus-safety · flux-frontend-standards · flux-testing | ✅ |
| Fix DHCP lease sorting bug | CLAUDE.md · openwrt-ui-quality (regression test, touched lines only) · flux-testing · flux-frontend-standards (if in screen) | ✅ |
| Change button color | CLAUDE.md · flux-frontend-standards (+design-language: tokens, `.btn` variants) · openwrt-ui-quality (DoD) | ✅ |
| Update Svelte | CLAUDE.md #2 (no unrequested upgrades → ask) · openwrt-ui-quality §3 (needs approval) | ✅ |
| Add VLAN to a LAN port | CLAUDE.md #5 approval · openwrt-release-check · openwrt-device-agnostic (VLAN/ports) · openwrt-ubus-safety (rollback, mgmtGuard) · flux-frontend-standards · flux-testing (HIL rows) | ✅ |
| Tighten flux-readonly ACL | openwrt-ubus-safety (ACLs) · flux-testing (acl-probe) · openwrt-release-check (auth → approval) | ✅ |
| Bump apk package / edit uci-defaults | flux-testing (packaging) · openwrt-release-check (packaging → approval) · openwrt-ui-quality | ✅ |
| "How does mesh adoption work?" (Q&A) | CLAUDE.md only; openwrt-ui-quality says "not needed for pure Q&A" | ✅ no over-trigger |

Fixes made while checking: openwrt-device-agnostic narrowed (it used to trigger on *every* UI screen edit). openwrt-release-check limited to "once per session" + risky planning (it used to fire on every task).

### Contradictions
`rg` for opkg/swconfig/24.10/23.05/retired skill names/old §-numbers/wrong path across CLAUDE.md, AGENTS.md, GEMINI.md, `.claude/`, `.agents/`:
**clean except the hooks covered by P1–P4**, plus one stale §-reference in `flux-md-feedback-workflow` (logged in TECH_DEBT, since that skill was KEEP).

### Files changed: suggested commit
All in one unit, U-SA1: `chore(agents): align skills and agent instructions with engineering baseline v1`
(If you prefer two commits: `docs(agents): shrink CLAUDE/AGENTS/GEMINI to baseline pointers` + `chore(skills): add openwrt-ui-quality baseline skill and refocus specialized skills`.)
After you commit, tell me "committed up to U-SA1" and I'll delete `AUDIT/.backup/skills-alignment/`. Retired skills stay in `skills-retired/`.
