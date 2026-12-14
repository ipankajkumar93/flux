# AUDIT STATE
- **Phase:** 0 (Baseline & inventory) DONE, at CHECKPOINT. Waiting for the user to commit, then Phase 1 (toolchain upgrade).
- **Current unit:** none (U-R1B DONE).
- **Exact next step:** user commits (U-SA1 … U-R1B); user pastes 25.12.6 release notes; then Phase 1 (toolchain upgrade).
- **Open questions:** add HIL rows for LAN-IP hand-off (U-R1) and fresh/upgrade install probe default (U-R8) when a lab router exists.
- **Decisions:** characterization tests not duplicated (all 7 critical paths already have behaviour tests; mapping in INVENTORY §5). Inventory script saved at AUDIT/tools/inventory.mjs. R1 → fragment hand-off, HTTP hand-off kept. R7 → keep swconfig (baseline updated). R8 → probe opt-in for new installs. P1–P4 applied.
- **Done, not committed:** U-SA1, U-SA2, U-SITE1 (+follow-up), U-BUG1, U-P0, U-HOOKS, U-R1, U-R1B, U-R8 (see CHANGELOG_AUDIT.md).
- **Risky in progress:** none.
- **Backups:** AUDIT/.backup/{skills-alignment,skills-retired,U-SITE1,U-BUG1,U-HOOKS,U-R1,U-R1B,U-R8}.
