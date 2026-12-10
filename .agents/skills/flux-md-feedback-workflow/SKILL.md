---
name: flux-md-feedback-workflow
description: >-
  Present every clarifying question, architectural trade-off, or multi-item
  discussion as a user-facing Markdown artifact so the user can comment on
  each section or option individually. Use whenever asking the user questions,
  requesting clarification, or proposing options before implementation.
---

# Markdown Review & Individual-Comment Workflow

Whenever you need to ask the user questions, clarify ambiguous requirements, resolve design conflicts, or discuss trade-offs before writing code, **always create a user-facing Markdown (`.md`) artifact** instead of only asking inline in chat.

## Mandatory Artifact Structure

1. **Create a `.md` artifact in the conversation artifact directory** (`UserFacing: true`, `RequestFeedback: false` unless executable proceed-only approval is appropriate).
2. **Break each question/decision into its own numbered heading** (`### Decision 1 — ...`, `### Decision 2 — ...`) with clear bulleted options (`Option A (Recommended)`, `Option B`, trade-offs, and concrete defaults) so the user can highlight and attach inline comments to each item independently.
3. **Keep explanations scannable**:
   - Group bug root causes / existing behavior verification in an initial section so the user can confirm findings individually.
   - Include a concise **Plan First** section (`AGENTS.md` §9.1) at the bottom covering files, backend touches, rollback safety, and test plan.
4. **Chat reply**: Point the user directly to the generated Markdown artifact link and invite them to add inline comments on each section before proceeding.
5. **Respect `AGENTS.md` §9.1 & §1.6**: Do not start code edits on risky or ambiguous choices until the user returns comments or explicitly confirms the options.
