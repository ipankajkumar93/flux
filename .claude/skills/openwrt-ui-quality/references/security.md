# Security checklist (Flux)

Threat actors: LAN attacker, malicious Wi-Fi client, rogue mesh node, malicious website
(CSRF / DNS rebinding), supply chain.

## Untrusted data → output
- [ ] Router-derived strings (SSIDs, scanned SSIDs, hostnames, DHCP/mDNS/LLDP names, logs, plugin data)
      are rendered only via Svelte text interpolation. No `{@html}`/`innerHTML`.
- [ ] Dynamic URLs/attributes from router data are not `javascript:`/`data:` and are not used in `href` without a check.

## Input → backend
- [ ] Every value reaching UCI/ubus/file paths is validated in `src/lib/validate.ts` (reject newlines,
      quotes, `;`, `$()`, backticks, `../` where they are invalid for the field).
- [ ] Section names `[a-z0-9_]`. Ifnames ≤15 chars. VLAN 1–4094. SSID 1–32 bytes. PSK 8–63 ASCII or 64 hex.
- [ ] Rules that protect the router are enforced in `src/lib` too, not only in the UI.
- [ ] rpcd shell helpers: quote everything, validate with `case` before use, no shell strings from input.

## Sessions & auth
- [ ] `ubus_rpc_session` on every call. The null session is only for `session login`.
- [ ] Expiry (`UBUS_STATUS_PERMISSION_DENIED`) → re-auth (`ReloginModal`), not a blind retry.
- [ ] Logout destroys the ubus session. No tokens in URLs, logs, or persisted storage beyond what exists.

## Privilege
- [ ] ACL changes in `openwrt/files/usr/share/rpcd/acl.d/flux.json` are minimal and justified.
      `flux-readonly` never gets credential configs. No wildcards, no `exec`.

## Lockout
- [ ] Changes to network/wireless/firewall/dhcp/uhttpd/rpcd, the admin password or HTTPS use
      `uciTx.applyPendingChanges` (rollback) + `confirm.ts`, and show a diff first.
- [ ] `mgmtGuard.ts` blocks or extra-confirms changes to the management path (LAN IP, last LAN,
      management zone, admin's own radio/SSID, bridge/VLAN port in use). No zero-access state is allowed.

## Transport & page
- [ ] No external requests. CSP-safe (no inline script, no `eval`/`new Function`).
- [ ] Warn on plain HTTP. Self-signed HTTPS works.
- [ ] Secrets masked by default (`PasswordInput.svelte`) and never logged.

## Mesh
- [ ] Adoption needs authenticated pairing (`meshCrypto.ts`). Transport is encrypted. Revocation works.
      A rogue node cannot adopt itself or push config.

## Supply chain
- [ ] No new dependency without the user's approval. No packages with install scripts that touch git or hooks.

Severity: report Critical/High to the user immediately. Log Medium/Low in `AUDIT/TECH_DEBT.md`
(or `AUDIT/SECURITY_FINDINGS.md` during a security phase).
