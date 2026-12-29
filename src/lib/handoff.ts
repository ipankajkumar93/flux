// Session hand-off to a new origin after a LAN IP or http/https change (R1, 2026-12-14).
//
// rpcd only accepts `uci confirm` from the session that called `uci apply`, and sessionStorage is
// per-origin, so the page at the new address must reuse the same session ID. It travels in the URL
// fragment, which browsers never put in the HTTP request line, server/proxy logs or Referer headers,
// and the new page removes it before anything else reads the URL. It is the live session, not a
// one-time token: on plain http:// every ubus call carries it in clear anyway.
//
// Fragment format: `#<route>;flux_sid=<32 hex>` (or `#flux_sid=<32 hex>` with no route). Routes are
// `screen` or `screen/tab` and never contain `;`.

export const HANDOFF_KEY = 'flux_sid';

const SID_RE = /^[0-9a-f]{32}$/;
const HANDOFF_PART_RE = new RegExp(`(?:^|;)${HANDOFF_KEY}=([^;]*)`);

/** A real rpcd session ID (32 lowercase hex, not the all-zero null session). */
export function isHandoffSid(sid: string): boolean {
  return SID_RE.test(sid) && !/^0+$/.test(sid);
}

/** Append a hand-off to a fragment (`''`, `#`, `#local-network` or `#local-network/active-leases`). Invalid IDs are not added. */
export function withHandoff(hash: string, sid: string): string {
  const route = hash.replace(/^#/, '');
  if (!isHandoffSid(sid)) return route ? `#${route}` : '';
  return `#${route ? `${route};` : ''}${HANDOFF_KEY}=${sid}`;
}

/**
 * Split a fragment into the route part and the hand-off session. `sid` is null when no valid
 * hand-off is present; any hand-off part (valid or not) is always removed from `hash`.
 */
export function splitHandoff(hash: string): { hash: string; sid: string | null } {
  const raw = hash.replace(/^#/, '');
  const m = HANDOFF_PART_RE.exec(raw);
  if (!m) return { hash: raw ? `#${raw}` : '', sid: null };
  const route = raw.replace(HANDOFF_PART_RE, '').replace(/^;+|;+$/g, '');
  const sid = m[1] ?? '';
  return { hash: route ? `#${route}` : '', sid: isHandoffSid(sid) ? sid : null };
}
