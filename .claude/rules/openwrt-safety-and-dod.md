# OpenWrt Safety, Verification & Definition of Done

1. **Zero invented interfaces**: never invent `ubus` objects, methods, parameters, UCI sections, or options. Write `UNVERIFIED` next to anything not directly run, read from router/repo schema, or verified in official release docs.
2. **No destructive router commands**: never run `reboot`, `firstboot`, `sysupgrade`, shared `uci revert`, or `/etc/config/*` deletion against a real router unless explicitly asked.
3. **Anti-lockout & rollback**: all network, wireless, firewall, DHCP, `uhttpd`, or `rpcd` writes must support `uci apply` (`rollback: true`) + `uci confirm`, management-path protection, and before/after diff preview (`openwrt-ubus-safety`).
4. **Full LuCI Feature & Backend Parity with Clean UX**: Implement every feature LuCI supports against the same OpenWrt `ubus`/`rpcd`/UCI backend behavior LuCI uses, while presenting controls neatly in plain language (`<Help>`, collapsed advanced disclosures, and `<LuciMap>` breadcrumbs) so any user can understand and use them safely.
5. **Honest Definition of Done (`openwrt-verification-dod`)**: never write `"should work"` for untested changes. Run `npm run check && npm run build:gz` after final UI/TS edits and explicitly state what was `VERIFIED` vs `UNVERIFIED`, plus residual risks.
