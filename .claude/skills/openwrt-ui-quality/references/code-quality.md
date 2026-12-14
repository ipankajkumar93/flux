# Code quality: concrete Flux patterns

(Merged from the retired `flux-code-quality` skill. Applies to new code and to lines you touch.)

## One source of truth
- Name repeated values once and import them (`FLEET_FAST_POLL_MS`, `AUTO_UPDATE_INTERVAL_MS`, `WAN_SAMPLE_MS`).
- Shared state lives in a store/lib, not per-screen copies (router names → `lib/nodeNames.ts`, `$nodeNameOf(ip, fallback)`).
- Repeated expressions → helper or lookup table (`SECRET_UI[kind]`). Repeated markup → component (`PortRack`).
- UI rules that protect the router are also enforced in lib/backend (`saveWan` refuses VLAN on a
  Wi-Fi uplink, `runServiceAction` refuses lifeline stops).

## Correct by construction
- Pure functions (inputs → output, no hidden reads), tested directly.
- Reactivity: runes (`$state`/`$derived`/`$effect`) for new components. In legacy `$:` code, pass
  every input explicitly (`nodeStatuses(n, ctx)`). Never rely on a function silently reading other state.
- Model states explicitly (`'loading' | 'locked' | 'ok' | 'error'`) and render every state. No boolean soup.
- ubus/rpcd replies are untrusted. Mocks must behave like the real target (e.g. rpcd returns
  NOT_FOUND when deleting a missing option).
- Shell (rpcd helpers): quote everything, validate inputs with `case`, no `${var:-\{\}}`-style
  defaults (ash keeps the backslashes), prefer `jsonfilter`/ucode over `json_load` when the current
  JSON object must survive. Run `sh -n` after every edit.

## Readable
- Names say what a thing is (`liveSelfLabel`, `findOrphanPorts`).
- Comments explain **why** (constraint, hardware finding, rejected alternative). Cite the verification.
- Order: imports, constants, state, functions. Small single-job functions.

## Honest UX in code
- Never claim a safety property in UI text that the code cannot guarantee.
- Icon-only buttons get a specific `aria-label`. Ticking live text is `aria-hidden`, with the meaning in a stable label.

## Tests
- Assert behavior, not incidental markup. Source-level guards match a minimal stable pattern, never comments.
- Name the hardware finding in a regression test when one motivated the fix.
