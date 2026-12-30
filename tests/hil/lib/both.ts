// A Wi-Fi change kept on the Gateway is copied to its Adopted AP. Rows that keep one put BOTH routers back.
import { expect } from '@playwright/test';
import { DUT, PEER } from './dut';
import { changedConfigs, configSnapshot, restoreConfigs, sh, uciChanges } from './router';

export type Both = Record<string, Record<string, string>>;

export const takeBoth = (): Both => ({ [DUT]: configSnapshot(DUT), [PEER]: configSnapshot(PEER) });

/**
 * A change that was rolled back while its page was out of contact stays staged in that page's session. Takes away what
 * a test left there: only sessions in which every staged line is about a test section (hil_…).
 */
export function dropOwnStaged(ip: string): void {
  sh(
    ip,
    `for d in /var/run/rpcd/uci-*; do [ -d "$d" ] || continue; a=$(cat "$d"/* 2>/dev/null); [ -n "$a" ] || continue; echo "$a" | grep -v '^$' | grep -qv '[.][a-z_]*hil_' || rm -rf "$d"; done; true`
  );
}

export function putBoth(before: Both): void {
  for (const ip of [DUT, PEER]) dropOwnStaged(ip);
  const kept = changedConfigs(before[DUT]!, configSnapshot(DUT)).length > 0;
  if (kept) sh(DUT, 'sleep 15'); // a copy to the access point may still be on its way
  for (const ip of [DUT, PEER]) {
    const left = restoreConfigs(ip, before[ip]!);
    if (left.length) console.log(`put back on ${ip}: ${left.join(', ')}`);
    // A 5 GHz network next to a Wi-Fi uplink can stay off the air after a reload (HW-30).
    if (left.includes('wireless'))
      sh(
        ip,
        '[ ! -x /usr/libexec/flux/ap-revive.uc ] || ucode /usr/libexec/flux/ap-revive.uc watch; sleep 12; true',
        90_000
      );
  }
  for (const ip of [DUT, PEER]) {
    expect(changedConfigs(before[ip]!, configSnapshot(ip)), `config files of ${ip} as before`).toEqual([]);
    expect(uciChanges(ip), `nothing staged on ${ip}`).toBe('');
  }
}
