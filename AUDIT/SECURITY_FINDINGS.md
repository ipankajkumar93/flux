# Security findings (Phase 2, 2026-12-14)

Threat IDs from AUDIT/THREAT_MODEL.md. Critical/High are fixed in Phase 2 (each with a test) and
marked FIXED here; Medium/Low stay open with a one-line fix. Already fixed earlier: R1 session ID in
URL query (U-R1/U-R1B), R8 default third-party probe (U-R8).

| ID | Sev | Threat | Where | Finding | Fix | Status |
|---|---|---|---|---|---|---|
| S-01 | Medium | T6 | .github/workflows/release.yml:23-24 | `permissions: contents: write` is workflow-wide, so the `build` job (runs `npm ci` + npm scripts) also gets a write token | Default `contents: read`; grant `contents: write` only to the `release` job | open |
| S-02 | Low | T6 | .github/workflows/*.yml | Actions pinned to tags, not commit SHAs (incl. third-party `softprops/action-gh-release@v2`). Mitigated: it runs in its own job without the APK signing key; `APK_KEY` is step-scoped | Pin actions to full SHAs (comment the tag) | open |
| S-03 | Medium | T1/T4 | vite.config.ts:41 | Dev server on 0.0.0.0 with `allowedHosts: true` proxies /ubus to a real router (dev machines only) | Default to localhost; LAN only via explicit flag | open (from TECH_DEBT) |
| S-04 | Low | T2 | src/lib/tailscale.ts:110 → src/screens/Tailscale.svelte:113 | `href={authUrl}` from `tailscale status` AuthURL is not scheme-checked (the `tailscale up` path is pinned to `https://login.tailscale.com/`). Source is tailscaled/control plane, not a LAN client | Apply the same `^https://login\.tailscale\.com/` check at :110 | open |
| S-05 | Low | T2 | src/lib/fleet.ts:854-857 | Devices CSV export: attacker-set DHCP hostnames starting with `= + - @` become spreadsheet formulas; monitor.ts:241 already neutralises this (duplicated, diverged logic) | One shared `csvCell` (with `'` prefix) in src/lib, used by both, with a test | open |
| S-06 | Low | T2 | public/plugins/mesh/mesh.js:3-5 | `esc()` escapes `& < > "` but not `'` (not exploitable today: all attributes double-quoted) | Add `"'": '&#39;'` | open |
| S-07 | Low | T2 | tests/plugins-mesh.test.ts | No test renders hostile node name/ip through the mesh plugin view | Add markup-in-name/ip test asserting escaped output | open |
| S-08 | Low | T2 | src/components/ApDetailPage.svelte:241-243, ManagedByGateway.svelte:7 | Links built from `beacon.ip` / `gateway_ip` without an IP check (fixed scheme, so no `javascript:`; at most a misleading link) | Validate with `isIpv4`/IPv6 before building the URL | open |
| S-09 | Info | T2/T6 | src/lib/pluginApi.ts:54-71 | Plugins run same-origin with raw ubus/UCI incl. non-rollback `uciApply`: root-equivalent by design; safe only while plugin source is trusted (verified: same-origin, no ACL path writes under /www) | Document "plugins = root-equivalent"; drop `uciApply` from the API in favour of `applyVerified` | open |
