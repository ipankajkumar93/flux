// The wireless link of the access point R2 to the Gateway R1 (Mesh Wi-Fi > Wireless Backhaul): set up in the page, run
// without the cable, and put back. "Pulling the cable" switches the port of R1 off, so R2 loses its carrier as with a
// pulled plug; a timer on R1 brings the port back whatever happens.
import { expect, type Locator, type Page } from '@playwright/test';
import { signInToAp } from './apSignIn';
import { main, putLab, type Lab } from './manage';
import { AP, GW, reachable, sh, trySh, ubus, uciChanges, waitFor } from './router';
import { openRoute, signIn } from './ui';

export interface LinkStatus {
  cable: boolean;
  children: number;
  hop: number;
  link: { phase: string; band: '5' | '24'; connected: boolean; signal: number | null; since: number } | null;
  log: { at: number; what: string }[];
}
export const linkStatus = (ip: string): LinkStatus => ubus<LinkStatus>(ip, 'flux.backhaul', 'status');
/** The same, or null while the router is out of reach or the service is not there. */
export const linkNow = (ip = AP): LinkStatus | null =>
  JSON.parse(trySh(ip, 'ubus call flux.backhaul status', 6000) || 'null') as LinkStatus | null;
const linked = (s: LinkStatus | null): boolean => s?.link?.phase === 'linked' && s.link.connected;

/** The device name of one of the hidden networks (flux_bh_ap, flux_bh_ap2, flux_bh_sta, flux_bh_sta2); '' = off. */
export function linkDevice(ip: string, section: string): string {
  const st = ubus<Record<string, { interfaces: { section: string; ifname?: string }[] }>>(
    ip,
    'network.wireless',
    'status'
  );
  return (
    Object.values(st)
      .flatMap((r) => r.interfaces)
      .find((i) => i.section === section)?.ifname ?? ''
  );
}

let port = '';
/** The port of the Gateway that the access point's cable is in. */
export function cablePort(): string {
  if (!port)
    port =
      ubus<{ nodes: { ip: string; port?: string }[] }>(GW, 'flux.mesh', 'nodes').nodes.find((n) => n.ip === AP)?.port ??
      '';
  expect(port, "the Gateway's port with the cable to the access point").toMatch(/^lan\d$/);
  return port;
}
export const cableCarrier = (): string => sh(GW, `cat /sys/class/net/${cablePort()}/carrier 2>/dev/null || echo 0`);

export const row = (page: Page): Locator => main(page).locator('.bh-row').first();
export const panel = (page: Page): Locator => main(page).locator('.bh-panel');
export async function openLinks(page: Page): Promise<void> {
  await openRoute(page, 'mesh-wi-fi');
  await expect(row(page)).toBeVisible({ timeout: 60_000 });
  await panel(page).getByRole('button', { name: 'Refresh' }).click();
  await expect(panel(page)).toHaveAttribute('aria-busy', 'false', { timeout: 60_000 });
}

/** Signed in to both routers, with the link there and the cable in. */
export async function withLink(page: Page, lab: Lab): Promise<void> {
  cablePort();
  if (!linked(linkNow()) || !linkNow()?.cable) {
    await backOnCable();
    putLab(lab);
  }
  await signIn(page, GW);
  await signInToAp(page);
  await openLinks(page);
  if (!linked(linkNow())) {
    await row(page).getByRole('button', { name: 'Set up' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Set up' }).click();
  }
  await expect(row(page)).toContainText('is ready', { timeout: 260_000 });
  expect(await waitFor(() => linked(linkNow()) && linkNow()!.cable, 60_000), 'linked, with the cable in').toBe(true);
  for (const ip of [GW, AP]) expect(uciChanges(ip), `nothing staged on ${ip}`).toBe('');
}

/** Pulls the cable; resolves with the seconds until the access point answers over the link. */
export async function pullCable(forSeconds: number, limitMs = 120_000): Promise<number> {
  const t0 = Date.now();
  // The timer of an earlier pull must not end this one: each has its own mark.
  const mark = String(t0);
  sh(
    GW,
    `echo ${mark} > /tmp/hil-cable; ip link set ${cablePort()} down; (sleep ${forSeconds}; [ "$(cat /tmp/hil-cable 2>/dev/null)" != ${mark} ] || { ip link set ${port} up; rm -f /tmp/hil-cable; }) >/dev/null 2>&1 </dev/null & true`
  );
  expect(cableCarrier(), 'the cable is out').toBe('0');
  const there = () => reachable(AP) && linkNow()?.cable === false;
  expect(await waitFor(there, limitMs, 1000), 'the access point answers without its cable').toBe(true);
  return (Date.now() - t0) / 1000;
}
/** Linked over Wi-Fi, with the cable still out. */
export async function linkedWithoutCable(limitMs: number, band?: '5' | '24'): Promise<boolean> {
  const ok = () => {
    const s = linkNow();
    return linked(s) && s!.cable === false && (!band || s!.link!.band === band);
  };
  return (await waitFor(ok, limitMs, 3000)) && cableCarrier() === '0';
}
export async function backOnCable(): Promise<void> {
  sh(GW, `rm -f /tmp/hil-cable; ip link set ${cablePort()} up`);
  expect(await waitFor(() => reachable(AP), 120_000, 3000), 'the access point answers over its cable').toBe(true);
}
/** Cable in, no link, both routers as before. */
export async function endLink(lab: Lab): Promise<void> {
  await backOnCable();
  putLab(lab);
  for (const ip of [AP, GW])
    expect(
      await waitFor(() => trySh(ip, "pgrep -f 'flux/[b]ackhaul.uc'; true") === '', 30_000),
      `the link service of ${ip} has stopped`
    ).toBe(true);
}
