// Administration changes that could shut the owner out: ADM-03 SSH without a key, ports in use | ADM-04 SSH keys |
// ADM-05 the HTTPS redirect without a certificate, without TLS, with an expired certificate, not confirmed. The router
// puts its own files back after 25 minutes should this computer be gone.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'node:tls';
import { expect, test, type Page } from '@playwright/test';
import { ON_AP, expectColumn } from './lib/dut';
import { addForward } from './lib/forwards';
import { run } from './lib/laptop';
import { freeLanIp } from './lib/outside';
import { proof } from './lib/proof';
import { expectRefused } from './lib/refused';
import {
  GW,
  changedConfigs,
  configSnapshot,
  restoreConfigs,
  sh,
  trySh,
  uciChanges,
  uciGet,
  waitFor
} from './lib/router';
import { armWayBack, callOffWayBack } from './lib/timedRestore';
import { openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway rows');
const main = (page: Page) => page.locator('.main');
const KEYS = '/etc/dropbear/authorized_keys';
const TLS_LIB = '/lib/libustream-ssl.so';
const FILES = ['/etc/config/dropbear', KEYS, '/etc/config/uhttpd', '/etc/uhttpd.crt', '/etc/uhttpd.key', TLS_LIB];
const sums = () => sh(GW, `ls -l ${FILES.join(' ')} | awk '{print $1, $5, $9}'; md5sum ${FILES.join(' ')}`);
const dir = mkdtempSync(join(tmpdir(), 'hil-adm-'));
let before: Record<string, string> = {};
let files = '';

test.beforeAll(expectColumn);
test.afterAll(() => rmSync(dir, { recursive: true, force: true }));
test.beforeEach(() => {
  expect(uciChanges(GW), 'start clean').toBe('');
  before = configSnapshot(GW);
  files = sums();
  sh(GW, `rm -rf /tmp/hil-adm; mkdir -p /tmp/hil-adm; for f in ${FILES.join(' ')}; do cp -p $f /tmp/hil-adm/; done`);
  armWayBack(GW, FILES, 1500);
});
test.afterEach(async () => {
  sh(
    GW,
    `umount /usr/sbin/px5g 2>/dev/null; for f in ${FILES.join(' ')}; do b=/tmp/hil-adm/\${f##*/}; [ -s $b ] || continue; cmp -s $b $f && continue; cp -p $b $f; echo $f >> /tmp/hil-adm.did; done
if [ -e /tmp/hil-adm.did ]; then grep -q dropbear /tmp/hil-adm.did && /etc/init.d/dropbear restart; grep -qE 'uhttpd|libustream' /tmp/hil-adm.did && /etc/init.d/uhttpd restart; fi; rm -f /tmp/hil-adm.did; true`,
    40_000
  );
  expect(await waitFor(() => trySh(GW, 'echo y') === 'y', 60_000), 'SSH answers').toBe(true);
  restoreConfigs(GW, before);
  expect(callOffWayBack(GW), 'the way back was not needed').toBe(true);
  expect(sums(), 'files as before').toBe(files);
  expect(changedConfigs(before, configSnapshot(GW))).toEqual([]);
  expect(uciChanges(GW)).toBe('');
  sh(GW, 'rm -rf /tmp/hil-adm');
  expect(await waitFor(() => web('https') === '200', 30_000), 'the page answers over HTTPS').toBe(true);
});

/** The answer code of the page itself, without following a redirect. */
const web = (proto: 'http' | 'https'): string =>
  run('curl', ['-sk', '-m', '6', '-o', '/dev/null', '-w', '%{http_code}', `${proto}://${GW}/flux/`]);
/** Does SSH answer on a port, with nothing but this key (none = the lab's own)? */
function ssh(port = 22, key = `${process.env.HOME}/.ssh/flux_hil_ed25519`): boolean {
  try {
    return (
      execFileSync(
        'ssh',
        [
          '-i',
          key,
          '-p',
          String(port),
          ...'-F /dev/null -o IdentitiesOnly=yes -o IdentityAgent=none -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=6'.split(
            ' '
          ),
          `root@${GW}`,
          'echo hil-in'
        ],
        { encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] }
      ).trim() === 'hil-in'
    );
  } catch {
    return false;
  }
}
const box = (page: Page) => main(page).getByRole('textbox', { name: 'Authorized SSH Keys' });
const save = (page: Page) => main(page).getByRole('button', { name: 'Save SSH' });
async function openAdmin(page: Page): Promise<void> {
  await openRoute(page, 'administration');
  await expect(save(page)).toBeVisible({ timeout: 60_000 });
}
async function saveSsh(page: Page): Promise<void> {
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
  await save(page).click();
  await expect(page.locator('.toast').filter({ hasText: 'SSH settings saved' }).first()).toBeVisible({
    timeout: 150_000
  });
  expect(await waitFor(() => ssh(), 60_000), 'SSH answers after the change').toBe(true);
}

test('@mutate @risky @admlock ADM-03 No password login without a key; ports that are in use', async ({ page }) => {
  test.setTimeout(900_000);
  await signIn(page, GW);
  await addForward(page, { name: 'hil-fw-ssh', ip: freeLanIp(), port: '18022', proto: 'tcp' });
  const now = configSnapshot(GW);
  await openAdmin(page);
  const keys = await box(page).inputValue();
  for (const which of ['Password authentication', 'Allow root password login']) {
    const toggle = main(page).getByRole('checkbox', { name: which });
    await box(page).fill('');
    await toggle.uncheck({ force: true });
    await expect(save(page), `${which} off without a key`).toBeDisabled();
    await expect(main(page)).toContainText('Add at least one SSH public key before turning off password login');
    await box(page).fill('# only a comment');
    await expect(save(page)).toBeDisabled();
    await toggle.check({ force: true });
    await box(page).fill(keys);
  }
  expect(sh(GW, `cat ${KEYS}`)).toBe(keys.trim());
  expect(ssh()).toBe(true);
  proof('ADM-03', 'password login off without a key is refused with the reason');

  const port = main(page).getByRole('textbox', { name: 'SSH Port' });
  const tried: boolean[] = [];
  const act = async (p: string) => {
    await port.fill(p);
    await save(page).click();
  };
  const after = async () => {
    tried.push(ssh());
    await port.fill('22');
  };
  await expectRefused(page, now, ['80', '443'], act, after, /web page|port (80|443)/i);
  expect(tried).toEqual([true, true]);
  proof('ADM-03', 'SSH port 80 or 443 is refused by name or never leaves SSH dead');
  await expectRefused(page, now, ['18022'], act, after, /hil-fw-ssh/);
  proof('ADM-03', 'a port a forward uses is named');
  await expectRefused(page, now, ['53', '0', '65536', 'ssh'], act, after);
  expect(tried).toHaveLength(7);
  expect(tried, 'SSH after each try').not.toContain(false);
  expect([web('https'), uciGet(GW, 'dropbear.main.Port')]).toEqual(['200', '22']);
  proof('ADM-03', 'SSH answers after each try');
});

test('@mutate @risky @admlock ADM-04 SSH keys: three kinds, options, a broken line, twenty at once', async ({
  page
}) => {
  test.setTimeout(900_000);
  const key = (name: string, type: string) => {
    run('ssh-keygen', ['-q', '-t', type, '-N', '', '-C', `hil-${name}`, '-f', join(dir, name)], 60_000);
    return readFileSync(join(dir, `${name}.pub`), 'utf8').trim();
  };
  const stranger = join(dir, 'stranger');
  key('stranger', 'ed25519');
  await signIn(page, GW);
  await openAdmin(page);
  const lab = (await box(page).inputValue()).trimEnd();
  const kinds = ['ed25519', 'rsa', 'ecdsa'];
  await box(page).fill([lab, ...kinds.map((k) => key(k, k))].join('\n'));
  await saveSsh(page);
  for (const k of kinds) expect(ssh(22, join(dir, k)), `the ${k} key signs in`).toBe(true);
  expect(ssh(22, stranger), 'a key that is not in the list').toBe(false);
  proof('ADM-04', 'ed25519, rsa and ecdsa keys each sign in');
  expect(sh(GW, `ls -ln ${KEYS}`)).toMatch(/^-rw------- +\d+ +0 +0 /);
  proof('ADM-04', 'the file is readable by root only');

  const line = `no-port-forwarding,no-X11-forwarding ${key('options', 'ed25519')}`;
  await box(page).fill(`${lab}\n${line}`);
  await saveSsh(page);
  await page.reload();
  await expect(box(page)).toHaveValue(new RegExp(line.slice(0, 60).replace(/[+/.]/g, '\\$&')), { timeout: 60_000 });
  expect(sh(GW, `tail -1 ${KEYS}`)).toBe(line);
  expect(ssh(22, join(dir, 'options'))).toBe(true);
  proof('ADM-04', 'a key with options keeps them and signs in');

  const many = Array.from({ length: 20 }, (_, i) => key(`many${i}`, 'ed25519'));
  await box(page).fill([lab, ...many].join('\n'));
  await saveSsh(page);
  expect(sh(GW, `grep -c hil-many ${KEYS}`)).toBe('20');
  for (const i of [0, 9, 19]) expect(ssh(22, join(dir, `many${i}`)), `key ${i + 1}`).toBe(true);
  proof('ADM-04', '20 keys are all stored');

  const now = configSnapshot(GW);
  const stored = sh(GW, `md5sum ${KEYS}`);
  const good = many[0]!;
  await expectRefused(
    page,
    now,
    [`ssh-ed25519 AAAAbroken hil-broken`, `${good.slice(0, 40)} hil-broken`, 'hil-broken no key at all'],
    async (v) => {
      await box(page).fill(`${lab}\n${v}`);
      await save(page).click();
    },
    undefined,
    /hil-broken|line \d+/i
  );
  expect(sh(GW, `md5sum ${KEYS}`), 'the file of keys').toBe(stored);
  proof('ADM-04', 'a broken line is named and nothing is written');
});

test('@mutate @risky @admlock ADM-05 The HTTPS redirect without a certificate or TLS, expired, not confirmed', async ({
  page
}) => {
  test.setTimeout(1_200_000);
  const toggle = main(page).getByRole('checkbox', { name: 'Redirect HTTP to HTTPS' });
  const ask = page.locator('[role="dialog"][aria-labelledby="ca-title"]');
  const reach: string[] = [];
  const reached = async (when: string) => {
    expect(
      await waitFor(() => web('http') === '200' || web('https') === '200', 60_000),
      `the page answers: ${when}`
    ).toBe(true);
    reach.push(when);
  };
  sh(GW, "uci set uhttpd.main.redirect_https='0'; uci commit uhttpd; /etc/init.d/uhttpd restart");
  expect(await waitFor(() => web('http') === '200', 30_000), 'plain HTTP shows the page').toBe(true);
  await signIn(page, GW);
  const turnOn = () => toggle.check({ force: true });

  sh(GW, `mv ${TLS_LIB} /tmp/hil-adm/away.so`);
  await openAdmin(page);
  await expectRefused(page, configSnapshot(GW), ['no TLS'], turnOn, undefined, /TLS/);
  await expect(toggle).not.toBeChecked();
  await reached('no TLS');
  sh(GW, `cp -p /tmp/hil-adm/libustream-ssl.so ${TLS_LIB}`);
  proof('ADM-05', 'no TLS in the web server: the redirect is refused');

  // The web server makes a certificate when it has none, so its tool for that is out of the way too (runtime only).
  sh(
    GW,
    'mount -o bind /dev/null /usr/sbin/px5g; rm -f /etc/uhttpd.crt /etc/uhttpd.key; /etc/init.d/uhttpd restart; sleep 2'
  );
  expect([web('http'), web('https')], 'only plain HTTP is left').toEqual(['200', '000']);
  await page.goto('about:blank');
  await page.goto(`http://${GW}/flux/#administration`);
  const user = page.locator('input[autocomplete="username"]');
  await expect(user.or(page.locator('.main h1')).first()).toBeVisible({ timeout: 30_000 });
  if (await user.isVisible()) {
    await user.fill('root');
    await page.locator('button.auth-submit').click();
  }
  await expect(main(page).getByRole('button', { name: 'Save NTP' })).toBeVisible({ timeout: 60_000 });
  await expectRefused(page, configSnapshot(GW), ['no certificate'], turnOn, undefined, /certificate/i);
  await reached('no certificate');
  proof('ADM-05', 'no certificate: the redirect is refused with the reason');

  // A certificate that ended yesterday.
  const day = (n: number) =>
    `${new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 19).replace(/[-:T]/g, '')}Z`;
  run(
    'openssl',
    `req -x509 -newkey rsa:2048 -nodes -subj /CN=hil-expired -not_before ${day(-30)} -not_after ${day(-1)} -keyout ${dir}/old.key -out ${dir}/old.crt`.split(
      ' '
    ),
    60_000
  );
  for (const e of ['crt', 'key'])
    execFileSync(
      'ssh',
      [
        '-i',
        `${process.env.HOME}/.ssh/flux_hil_ed25519`,
        '-o',
        'BatchMode=yes',
        `root@${GW}`,
        `cat > /etc/uhttpd.${e}`
      ],
      { input: readFileSync(`${dir}/old.${e}`) }
    );
  sh(GW, 'umount /usr/sbin/px5g; /etc/init.d/uhttpd restart');
  expect(await waitFor(() => web('https') === '200', 30_000)).toBe(true);
  const ends = await new Promise<string>((done, fail) => {
    const s = connect({ host: GW, port: 443, rejectUnauthorized: false }, () => {
      done(s.getPeerCertificate().valid_to);
      s.end();
    }).on('error', fail);
  });
  expect(Date.parse(ends), `the certificate ended on ${ends}`).toBeLessThan(Date.now());
  await page.goto('about:blank');
  await page.goto(`http://${GW}/flux/`);
  await signIn(page, GW);
  await openAdmin(page);
  await turnOn();
  await expect(ask, 'the countdown').toBeVisible({ timeout: 60_000 });
  expect(await waitFor(() => web('http').startsWith('30'), 30_000), 'the redirect is on').toBe(true);
  // Not confirmed: this page goes away.
  await page.goto('about:blank');
  expect(
    await waitFor(() => uciGet(GW, 'uhttpd.main.redirect_https') === '0' && web('http') === '200', 200_000, 5000),
    'the router takes it back'
  ).toBe(true);
  expect(uciChanges(GW)).toBe('');
  await reached('not confirmed');
  proof('ADM-05', 'not confirmed: the router takes the redirect back');

  sh(GW, "uci set uhttpd.main.redirect_https='1'; uci commit uhttpd; /etc/init.d/uhttpd restart");
  expect(await waitFor(() => web('http').startsWith('30'), 30_000)).toBe(true);
  await page.goto(`http://${GW}/flux/`); // this browser accepts the certificate, as a person does once
  expect(page.url()).toMatch(/^https:/);
  await signIn(page, GW);
  await openAdmin(page);
  await expect(toggle).toBeChecked();
  await reached('expired certificate');
  proof('ADM-05', 'an expired certificate: the page still opens after accepting it');
  expect(reach).toEqual(['no TLS', 'no certificate', 'not confirmed', 'expired certificate']);
  proof('ADM-05', 'the page answers over http or https after each');
});
