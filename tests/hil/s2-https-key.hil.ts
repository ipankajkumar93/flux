// The Gateway sends a sign-in only to the HTTPS key its access point proved (S-12), on R1 and R2. Keys are not printed.
// Someone in the middle is played in containers (scripts/test/pair-checks.sh); here the stored key is made wrong instead.
import { createHash, X509Certificate } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { GW, AP, sh, ubus, uciChanges } from './lib/router';
import { signIn, openRoute, useGatewayPassword } from './lib/ui';
import { proofAs } from './lib/proofAs';

const KEYS = '/etc/flux/mesh-keys.json';
const stored = (): string => {
  const all = JSON.parse(sh(GW, `cat ${KEYS}`)) as Record<
    string,
    { ip?: string; removed?: number; https_key?: string }
  >;
  return Object.values(all).find((e) => e.ip === AP && !e.removed)?.https_key ?? 'none';
};
const certKey = (): string => {
  const der = Buffer.from(sh(AP, 'hexdump -v -e \'1/1 "%02x"\' /etc/uhttpd.crt').trim(), 'hex');
  const spki = new X509Certificate(der).publicKey.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(spki).digest('base64');
};
const board = () =>
  ubus<{ ok: boolean; unproven?: boolean; scheme?: string }>(GW, 'flux.ap', 'call', {
    ip: AP,
    allow_http: true,
    body: { jsonrpc: '2.0', id: 1, method: 'list', params: ['0'.repeat(32), 'session'] }
  });
/** Another router's key in place of R2's; valid in form, right for nobody. */
const makeWrong = () => sh(GW, `sed -i 's|${stored()}|${'A'.repeat(43)}=|' ${KEYS}`);

test('@mutate @pn1 PN1 Sign-in goes to the proven HTTPS key only, and a changed key is learned from a new proof', async ({
  page
}) => {
  test.setTimeout(240_000);
  sh(GW, "ubus call flux.mesh nodes '{}' >/dev/null");
  expect(stored(), 'the key of the certificate R2 really uses').toBe(certKey());
  expect(board()).toMatchObject({ ok: true, scheme: 'https' });
  proofAs('PN1', 'the Gateway stores the key of the certificate the access point really uses', 'Gateway', 'Adopted AP');

  sh(GW, `cp -p ${KEYS} /tmp/hil-keys`);
  sh(AP, 'cp -p /etc/flux/mesh-key /tmp/hil-key');
  try {
    makeWrong();
    expect(board(), 'asked again, proved, went on').toMatchObject({ ok: true, scheme: 'https' });
    expect(stored()).toBe(certKey());
    proofAs('PN1', 'a wrong stored key is replaced only after a fresh proof', 'Gateway', 'Adopted AP');
    makeWrong();
    sh(AP, 'rm /etc/flux/mesh-key');
    expect(board(), 'another key and no proof: nothing is sent').toMatchObject({ ok: false, unproven: true });
    proofAs('PN1', 'without a proof no sign-in is sent', 'Gateway', 'Adopted AP');
  } finally {
    sh(AP, 'cp -p /tmp/hil-key /etc/flux/mesh-key; rm -f /tmp/hil-key');
    sh(GW, `cp -p /tmp/hil-keys ${KEYS}; rm -f /tmp/hil-keys`);
  }
  expect(board()).toMatchObject({ ok: true, scheme: 'https' });

  await signIn(page, GW);
  await openRoute(page, 'beacons');
  await page
    .locator('.main tr')
    .filter({ hasText: AP })
    .getByRole('button', { name: 'Manage' })
    .click({ timeout: 90_000 });
  expect(await useGatewayPassword(page), 'signed in from the page').toBe(true);
  await expect(page.locator('.main').getByRole('button', { name: 'Reboot' }).first()).toBeEnabled({ timeout: 30_000 });
  proofAs('PN1', 'sign-in from the page works', 'Gateway', 'Adopted AP');
  for (const ip of [GW, AP]) expect(uciChanges(ip)).toBe('');
});
