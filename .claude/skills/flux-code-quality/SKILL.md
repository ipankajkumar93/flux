---
name: flux-code-quality
description: >-
  Mandatory code-quality standard for ALL Flux code — new code and any existing code you touch
  (TypeScript in src/lib, Svelte screens/components, plugin JS in public/plugins, rpcd shell/ucode
  in openwrt/, tests). Use on every task that edits code, before writing it and again before finishing.
---

# Flux Code Quality (mandatory)

Quality applies to the code you write **and** to existing code you touch: leave every file you
edit cleaner than you found it (within the task's scope — report larger cleanups instead of
silently doing them, AGENTS.md §9.4).

## 1. One source of truth
- A value, rule or label exists in **one** place. No copied literals: name it (`FLEET_FAST_POLL_MS`,
  `AUTO_UPDATE_INTERVAL_MS`, `WAN_SAMPLE_MS`) and import it where a timer and its UI badge both need it.
- Shared state lives in a store/lib, not in per-screen copies (e.g. router names → `lib/nodeNames.ts`;
  every screen renders `$nodeNameOf(ip, fallback)`).
- Repeated expressions become a helper or a lookup table (`SECRET_UI[kind]`, not five copies of
  `kind === 'a' ? … : kind === 'b' ? … : …`). Repeated markup becomes a component (`PortRack`).
- UI rules that also protect the router are enforced in the lib/backend too (UI can be bypassed):
  e.g. `saveWan` refuses VLAN on a Wi-Fi uplink, `runServiceAction` refuses lifeline stops.

## 2. Correct by construction
- Pure functions for logic (inputs → output, no hidden reads); test them directly.
- Svelte reactivity: a `$:` statement / template expression only re-runs for names written in it.
  Pass every input explicitly (`nodeStatuses(n, ctx)` with `ctx` built in one `$:`), never rely on a
  function silently reading other component state or stores.
- Model states explicitly (`'loading' | 'locked' | 'ok' | 'error'`, `'sync_key' | 'pin' | 'unknown'`)
  and render every state; no boolean soup.
- Treat every ubus/rpcd reply as untrusted and verify behaviour on the real target before relying
  on it (e.g. rpcd returns NOT_FOUND for deleting a missing option; mocks must do the same).
- Shell (rpcd helpers): quote everything, validate inputs with `case` patterns before use, no
  `${var:-\{\}}`-style defaults (ash keeps the backslashes), prefer `jsonfilter`/ucode over
  `json_load` when the current JSON object must survive. Run `sh -n` after every edit.

## 3. Readable
- Names say what a thing is (`liveSelfLabel`, `findOrphanPorts`), not how it is built.
- Comments explain **why** (the constraint, the hardware finding, the rejected alternative) — never
  restate the code. Reference the verification when behaviour was verified on a router.
- Imports first, then constants, then state, then functions; module constants in the module script.
- Small functions with one job; no dead parameters, unused imports, or commented-out code.

## 4. Safe UX in code
- Destructive or connection-affecting actions: confirmation stating the consequence, rollback where
  AGENTS.md §4 requires it, honest success only after re-reading state.
- Never claim a safety property the code cannot guarantee in UI text (e.g. "your port is locked").
- Accessibility: icon-only buttons get specific `aria-label`s; live text that ticks is `aria-hidden`
  with the meaning in a stable label.

## 5. Tests are part of the change
- Every new helper/rule gets a unit test; every bug fixed gets a regression test that fails on the
  old code (name the hardware finding in the test).
- Tests assert behaviour, not incidental markup; when a source-level guard is needed, match the
  minimal stable pattern and avoid matching comments.
- Keep mocks faithful to the real router (same error codes, same shapes).

## 6. Finish line (with `openwrt-verification-dod`)
- `npm run check` (0 errors, 0 warnings), `npm test` (all pass), `npm run build:gz`, `npm run build:demo`.
- `sh -n` / `node --check` for every edited shell or plugin file.
- Re-read your diff once purely for quality: duplication, naming, stale comments, unused code.
