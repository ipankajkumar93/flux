// Firewall rows (FZ1, FZ1m, F1, F2, F4, F5) on the AP columns. Firewall, Port Forwarding and DMZ are
// Gateway-only pages on an Adopted AP (src/lib/nav.ts GATEWAY_ONLY_PAGES: Managed by Gateway, S2-P checks
// the panel), so those rows skip there. On a Monitored AP they are normal pages: R2's own fw4 must be
// running, and R2 must stay reachable (SSH + Flux over its lan) after every firewall change.
import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { trySh, reachable, shIn, waitFor } from './router';
import { COLUMN, DUT, ON_AP } from './dut';
import { base, keepChanges } from './ui';

/** Call first in the file: the Adopted column shows Managed by Gateway for these pages. */
export function skipAdopted(): void {
  test.skip(COLUMN === 'adopted', 'Managed by Gateway on an Adopted AP (GATEWAY_ONLY_PAGES; covered by S2-P)');
}

/** Flux answers over HTTPS on the router (self-signed lab certificate accepted). */
export const fluxAlive = (ip: string): boolean =>
  execFileSync('sh', ['-c', `curl -sk -o /dev/null -m 8 -w '%{http_code}' ${base(ip)} || true`], { encoding: 'utf8' }).trim() === '200';

/** AP columns: the DUT still answers SSH and Flux on its lan (the management path). No-op on the Gateway. */
export function expectDutReachable(what: string): void {
  if (!ON_AP) return;
  expect(reachable(DUT), `${what}: R2 still answers SSH`).toBe(true);
  expect(fluxAlive(DUT), `${what}: R2 still serves Flux`).toBe(true);
}

/** AP columns: R2's fw4 has a loaded ruleset (these rows never start it). No-op on the Gateway. */
export function expectFw4Loaded(): void {
  if (!ON_AP) return;
  expect(trySh(DUT, 'nft list table inet fw4 >/dev/null && echo ok'), 'R2 fw4 ruleset loaded (firewall running)').toBe('ok');
}

/** Put `firewall` back to an `uci export` snapshot over SSH and reload fw4. */
export function restoreFirewall(ip: string, snapshot: string): void {
  shIn(ip, 'uci import firewall && uci commit firewall && fw4 reload', snapshot);
}

/**
 * Keep a firewall change that is under Flux's rollback timer. On an AP, R2 must still answer SSH and Flux
 * BEFORE Keep is pressed: if the change cut the management path, this throws, Keep is never pressed and
 * rpcd rolls the change back by itself. Gateway: exactly keepChanges().
 */
export async function keepIfReachable(page: Page, timeoutMs: number): Promise<string> {
  if (ON_AP) {
    await expect(page.locator('[role="dialog"][aria-labelledby="ca-title"]')).toBeVisible({ timeout: timeoutMs });
    expectDutReachable('before Keep');
  }
  return keepChanges(page, timeoutMs);
}

/** AP afterAll: if a row failed before Keep, give rpcd's rollback time to bring R2 back first. */
export async function awaitDutBack(): Promise<void> {
  if (!ON_AP) return;
  test.setTimeout(360_000); // hook timeout: rollback window + reboot-free recovery
  if (!reachable(DUT)) await waitFor(() => reachable(DUT), 240_000, 5000);
}
