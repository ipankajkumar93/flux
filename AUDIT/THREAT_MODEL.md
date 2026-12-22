# Flux threat model (Phase 2, 2026-12-14)

**Asset:** control of the router (and, via Beacons, every adopted access point): its config, the
admin session, Wi-Fi/VPN/PPPoE secrets, and the owner's ability to reach it at all.

**Trust boundary:** the browser running Flux ⇄ `POST /ubus` on uhttpd ⇄ rpcd (session + ACL) ⇄ UCI,
ubus objects and Flux's rpcd helpers (`flux.clients`, `flux.monitor`, `flux.mesh`, `flux.ap`, run as root).
Every value from the router is untrusted. Every value from the browser is untrusted on the router.

| # | Attacker | Can do | Wants | Main defences to verify |
|---|---|---|---|---|
| T1 | **LAN client** (guest, compromised IoT, visitor) | Reach uhttpd/rpcd, send any ubus call with the null session, sniff plain-HTTP LAN traffic | Admin session, config change, secrets | rpcd auth + ACLs (null session only `session.login` + the documented public mesh method); unauthenticated rpcd surface; HTTPS available; no secrets in URLs/logs; brute-force cost of `session.login` |
| T2 | **Malicious Wi-Fi/LAN client naming itself** | Set its hostname, DHCP client ID, mDNS/LLDP name, broadcast an SSID nearby | Stored XSS in the admin's browser → full admin | Svelte text interpolation only; no `{@html}`/`innerHTML` with router data; plugin `esc()` coverage; safe `href`/`src`/style attributes |
| T3 | **Rogue mesh node / fake Beacon** | Run OpenWrt with Flux mesh on the LAN, answer mDNS `_flux._tcp`, call public mesh methods | Adopt itself, receive or push config, learn Wi-Fi keys | Authenticated pairing (rotating encrypted join code + PIN), key confirmation, replay/expiry, revocation, `flux.ap` proxy limits (SSRF), what `flux.mesh identity` exposes |
| T4 | **Malicious website** in the admin's browser | Cross-site requests to `http://192.168.1.1/ubus`, DNS rebinding to the router IP, framing the UI | Make the admin's browser change config | `ubus_rpc_session` is a body token (not a cookie) → CSRF needs the token; Host/Origin handling on uhttpd for rebinding; `frame-ancestors`/X-Frame-Options; CSP |
| T5 | **Input reaching the router** (a user, or T2 data echoed back) | Put newlines, quotes, `;`, `$()`, backticks, `../` into fields | Shell/UCI/path injection as root | Validation in `src/lib/validate.ts` before staging; rpcd helpers quote and `case`-validate; exec ACLs pinned to fixed args; no shell strings built from input |
| T6 | **Supply chain** | Compromised npm package, install script, CI | Code in the shipped bundle or the dev machine | 0 runtime deps; dev deps pinned in lockfile; install scripts reviewed; CI and packaging steps |
| T7 | **The admin's own mistake** (not malicious) | Change LAN IP / VLAN / zone / own Wi-Fi / password / HTTPS | — (lockout) | apply-with-rollback + confirm, management-path guard, diff before apply, zero-access states refused |

Out of scope: physical access (failsafe/serial), a compromised OpenWrt itself, the upstream ISP.

Severity: **Critical** = remote unauthenticated takeover or secret disclosure; **High** = takeover needing
one admin click/visit, auth bypass on the LAN, or a silent lockout path; **Medium** = defence-in-depth
gap with a plausible chain; **Low/Info** = hardening.
