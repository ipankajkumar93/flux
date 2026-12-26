// Shared by the leave rows (S3, S3-AP, J3): R2 back to exactly its pre-adoption state.
import { expect } from '@playwright/test';
import { GW, AP, sh, uciGet, uciChanges, waitFor } from './router';
import { homedir } from 'node:os';

/** What R2 must look like after it left. HIL_PRE_ADOPT: another export, when R2 was adopted from a newer state. */
export const PRE_ADOPT =
  process.env.HIL_PRE_ADOPT || `${homedir()}/flux-hil-backups/2026-12-22-pre-adopt/192.168.1.2.wiredap.uci`;
const RESTORED = ['network', 'dhcp', 'firewall', 'wireless', 'system'];

/** `uci export` text split by package. */
export function packages(exportText: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of exportText.split(/^package /m).slice(1)) {
    const nl = part.indexOf('\n');
    out[part.slice(0, nl).trim()] = part.slice(nl + 1).trim();
  }
  return out;
}

/** R2 standalone again, its restored configs byte-exact as before adoption, R1 no longer lists it. */
export async function expectLeftAndRestored(want: Record<string, string>) {
  expect(await waitFor(() => uciGet(AP, 'flux.mesh.role') === 'standalone', 120_000, 3000), 'R2 left').toBe(true);
  await new Promise((r) => setTimeout(r, 20_000));
  expect(uciChanges(AP)).toBe('');
  expect(uciChanges(GW)).toBe('');
  const have = packages(sh(AP, `for c in ${RESTORED.join(' ')}; do echo "package $c"; uci export $c | sed 1d; done`));
  for (const c of RESTORED) expect(have[c], `${c} restored byte-exact`).toBe(want[c]);
  for (const k of ['mode', 'gateway_ip', 'pin', 'join_id', 'profile_rev']) expect(uciGet(AP, `flux.mesh.${k}`), `flux.mesh.${k} cleared`).toBe('');
  expect(sh(AP, 'ls /etc/flux/pre-adopt 2>/dev/null | wc -l').trim(), 'snapshot consumed').toBe('0');
  expect(await waitFor(() => {
    const nodes = JSON.parse(sh(GW, 'ubus call flux.mesh nodes \'{"refresh":true}\'')).nodes as { ip: string; role: string }[];
    return !nodes.some((n) => n.ip === AP && n.role === 'agent');
  }, 60_000, 5000), 'R1 no longer lists R2 as a Beacon').toBe(true);
  // R2 still works as the Wired AP it was before adoption.
  expect(sh(AP, 'ip route show default')).toContain(`via ${GW}`);
  expect(sh(AP, 'ping -c2 -W3 1.0.0.1 >/dev/null && echo ok || echo no')).toBe('ok');
}
