# Shared layers: use these, do not re-implement

| Need | Use | Notes |
|---|---|---|
| ubus call / batch / session / errors | `src/lib/ubus.ts` (`call`, `callBatch`, `UbusError`, `login`, `logout`, `uciGet`) | Never `fetch('/ubus')` directly |
| Stage, diff, apply-with-rollback | `src/lib/uciTx.ts` (`fetchPendingDiffs`, `getExternalConflictWarning`, `applyPendingChanges`, `RISKY_CONFIGS`) | Diff before apply. Surface LuCI's pending changes |
| Confirm lifecycle | `src/lib/confirm.ts` (`confirmState`) + `ConfirmApply.svelte` | staged → pending-confirm → confirmed / rolled back / failed |
| Management-path guard | `src/lib/mgmtGuard.ts` (`assessLanRisk`, `assessWirelessRisk`) | Required for LAN/Wi-Fi/VLAN edits |
| Unsaved changes | `src/lib/unsaved.ts` + `UnsavedModal.svelte`, `ChangesBar.svelte` | |
| Validation | `src/lib/validate.ts` | Add new rules here, with tests |
| Capability / package detection | `src/lib/capabilities.ts` (`probeCapabilities`, `hasUbusMethod`) | Runtime detection, never version strings |
| Wait-until-router-ready | `src/lib/poll.ts` (`pollUntil`) | Bounded budget. Probe errors count as "not yet" |
| Strings | `src/lib/i18n.ts` | Keys like `area.thing` |
| Navigation | `src/lib/nav.ts` | Each top-level item has a unique `NavTone` |
| Toasts | `src/lib/toast.ts` + `Toasts.svelte` | |
| Mock router | `src/lib/mockUbus.ts` (dev/demo), `tests/helpers/mockRouter.ts` (tests) | Same error codes and shapes as a real router |
| Dialogs / help / secrets | `Modal.svelte`, `Help.svelte`, `PasswordInput.svelte`, `LuciMap.svelte`, `NotInstalled.svelte` | `<LuciMap>` at the bottom of every page |
| Design tokens | CSS custom properties in `src/app.css`; `.btn` variants | No raw hex colors or px sizes in components |

If a needed capability is missing, extend the module above (with tests) instead of creating a parallel one.
Before adding a helper, `rg` for an existing one.
