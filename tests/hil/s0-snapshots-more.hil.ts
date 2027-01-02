// Firmware & Backup > Snapshots, the rest: the download window (FIRM-01), files that are broken, foreign or older
// (FIRM-02), a full storage (FIRM-04), the schedule and the copies on a drive and on access points (FIRM-05). The
// owner's snapshots are packed first and put back.
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { DUT, ON_AP, COLUMN, PEER, expectColumn } from './lib/dut';
import { emptyFlash, fillFlash, freeKb } from './lib/flashFull';
import { proof } from './lib/proof';
import {
  AP,
  changedConfigs,
  configSnapshot,
  restoreConfigs,
  sh,
  trySh,
  ubus,
  uciChanges,
  uciGet,
  waitFor
} from './lib/router';
import {
  DRIVE,
  keepSnapshots,
  pickFile,
  plugDrive,
  pullDrive,
  putSnapshots,
  readSnapshot,
  snapshotIds,
  snapshotPanel,
  type Snapshot
} from './lib/snapshots';
import { clickIfShown, keepChanges, openRoute, signIn, useGatewayPassword } from './lib/ui';

const PASS = 'hil-Snapshot#41';
const main = (page: Page) => page.locator('.main');
const said = (page: Page, text: string | RegExp) => page.locator('.toast').filter({ hasText: text }).first();
let configs: Record<string, string>;
let cron = '';
const cronNow = () => sh(DUT, 'cat /etc/crontabs/root 2>/dev/null; true');

test.beforeAll(() => expectColumn());
test.beforeEach(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  configs = configSnapshot(DUT);
  cron = cronNow();
  keepSnapshots(DUT);
});
test.afterEach(() => {
  emptyFlash(DUT);
  pullDrive(DUT);
  sh(DUT, 'rm -rf /var/run/rpcd/uci-*; true'); // staged by the test's own page, nothing else was there
  restoreConfigs(DUT, configs);
  if (cronNow() !== cron) sh(DUT, "sed -i '/# flux-snapshot/d' /etc/crontabs/root; /etc/init.d/cron restart");
  putSnapshots(DUT);
  expect(cronNow(), 'crontab as before').toBe(cron);
  expect(changedConfigs(configs, configSnapshot(DUT))).toEqual([]);
});

async function open(page: Page): Promise<void> {
  await signIn(page, DUT);
  await openRoute(page, 'firmware-backup');
  await expect(snapshotPanel(page).getByRole('button', { name: 'Take snapshot', exact: true })).toBeEnabled({
    timeout: 30_000
  });
}
/** A setting that means nothing, so the next snapshot is a new one. */
const touch = (n: number | string) => sh(DUT, `uci set system.@system[0].notes='hil ${n}'; uci commit system`);
const create = () =>
  ubus<{ ok: boolean; id?: string; dedup?: boolean; error?: string; usb?: string }>(DUT, 'flux.snapshot', 'create', {});

test('@mutate @snapmore FIRM-01 the download window: passphrase, none, Cancel', async ({ page }) => {
  test.setTimeout(420_000);
  await open(page);
  const files: string[] = [];
  page.on('download', (d) => files.push(d.suggestedFilename()));
  const panel = snapshotPanel(page);
  const ask = page.getByRole('dialog', { name: 'Download snapshot' });
  const had = snapshotIds(DUT);
  await panel.getByRole('button', { name: 'Take snapshot + download' }).click();
  await expect(ask).toBeVisible({ timeout: 60_000 });
  const ids = snapshotIds(DUT);
  const id = ids.find((x) => !had.includes(x)) ?? ids.at(-1)!;
  expect(id, 'the new snapshot').toBeTruthy();
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toHaveCount(0);
  await page.waitForTimeout(3000);
  expect(files).toEqual([]);
  expect(snapshotIds(DUT)).toContain(id);
  const row = panel.locator('.snp-list li').nth(ids.indexOf(id));
  await expect(row).toContainText('Before upgrade');
  proof('FIRM-01', 'Cancel keeps the snapshot on the router and saves no file');
  expect(
    sh(
      DUT,
      `ls -ld /etc/flux/snapshots | cut -c1-10; ls -l /etc/flux/snapshots/${id}.json | cut -c1-10; ls -l /etc/flux/snapshots/${id}.json | awk '{print $3}'`
    ).split('\n')
  ).toEqual(['drwx------', '-rw-------', 'root']);
  proof('FIRM-01', 'the snapshot on the router is readable by root only');

  await row.getByRole('button', { name: 'Download' }).click();
  const go = ask.getByRole('button', { name: 'Download encrypted' });
  await ask.getByLabel('Passphrase', { exact: true }).fill(PASS);
  await ask.getByLabel('Repeat passphrase').fill(`${PASS}x`);
  await expect(ask.getByRole('alert')).toHaveText('The two passphrases do not match.');
  await expect(go).toBeDisabled();
  proof('FIRM-01', 'different repeated passphrases: the button stays off and the page says so');

  await ask.getByLabel('Repeat passphrase').fill(PASS);
  let load = page.waitForEvent('download');
  await go.click();
  const sealed = readFileSync(await (await load).path(), 'utf8');
  // Everything that would tell something: names, passwords and keys of the router itself.
  const secrets = [
    ...new Set(
      sh(DUT, 'uci show wireless; uci show system; uci show network; uci show flux')
        .split('\n')
        .filter((l) => /\.(ssid|key|hostname|private_key|preshared_key|password|ipaddr)=/.test(l))
        .map((l) => l.slice(l.indexOf('=') + 1).replace(/^'|'$/g, ''))
        .filter((v) => v.length > 3)
    )
  ];
  expect(secrets.length, 'something to look for').toBeGreaterThan(3);
  expect(secrets.filter((v) => sealed.includes(v)).length, 'readable values in the encrypted file').toBe(0);
  expect(sealed).not.toMatch(/config |option /);
  proof('FIRM-01', 'with a passphrase the file holds no readable name, password or key');

  await pickFile(page, sealed);
  const open2 = page.getByRole('dialog', { name: 'Encrypted snapshot' });
  await open2.getByLabel('Passphrase').fill('something-else');
  await open2.getByRole('button', { name: 'Unlock' }).click();
  await expect(open2.getByRole('alert')).toHaveText('Wrong passphrase, or the file is damaged.', { timeout: 30_000 });
  await open2.getByLabel('Passphrase').fill(PASS);
  await open2.getByRole('button', { name: 'Unlock' }).click();
  const back = page.getByRole('dialog', { name: 'Restore this snapshot?' });
  await expect(back).toContainText('No files differ from this snapshot.', { timeout: 30_000 });
  await back.getByRole('button', { name: 'Cancel' }).click();
  proof('FIRM-01', 'the encrypted file opens with its passphrase only');

  await row.getByRole('button', { name: 'Download' }).click();
  await ask.getByRole('checkbox', { name: /Download without a passphrase/ }).check();
  await expect(ask).toContainText('Anyone who gets the file can read these secrets.');
  load = page.waitForEvent('download');
  await ask.getByRole('button', { name: 'Download anyway' }).click();
  const plain = JSON.parse(readFileSync(await (await load).path(), 'utf8')) as Snapshot;
  expect(
    (plain.files['/etc/config/wireless'] ?? '').trimEnd() === sh(DUT, 'cat /etc/config/wireless'),
    'readable, as on the router'
  ).toBe(true);
  proof('FIRM-01', 'without a passphrase the page warns and the file is readable');
});

const stageNothing = () => expect(uciChanges(DUT), 'nothing staged').toBe('');
const preview = (page: Page) => page.getByRole('dialog', { name: 'Restore this snapshot?' });
function ownFile(): Snapshot {
  const made = create();
  expect(made.ok).toBe(true);
  return readSnapshot(DUT, made.id!);
}

test('@mutate @snapmore FIRM-02 broken and older files, and what the preview names', async ({ page }) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(420_000);
  const snap = ownFile();
  await open(page);
  const whole = JSON.stringify(snap);
  const wrong = [
    whole.slice(0, whole.length >> 1),
    '{"schema":1,"id":"1-0"}',
    'plain words',
    JSON.stringify({ ...snap, files: { '/etc/shadow': 'x' } })
  ];
  for (const text of wrong) {
    await pickFile(page, text);
    await expect(said(page, 'This is not a Flux snapshot file, or it is damaged.')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.reload();
    await expect(snapshotPanel(page)).toBeVisible({ timeout: 30_000 });
  }
  stageNothing();
  proof('FIRM-02', 'a cut file and a file that is no snapshot are refused with the reason, nothing is staged');

  const host = uciGet(DUT, 'system.@system[0].hostname');
  const edited = structuredClone(snap);
  const change = (file: string, from: RegExp, to: string) => {
    const text = edited.files[file]!;
    expect(text, `${file} has ${from}`).toMatch(from);
    edited.files[file] = text.replace(from, to);
  };
  change('/etc/config/system', new RegExp(`option hostname '?${host}'?`), "option hostname 'FluxHIL-old'");
  change('/etc/config/dhcp', /option leasetime '?\w+'?/, "option leasetime '7h'");
  change('/etc/config/firewall', /(config defaults[^\n]*\n)/, "$1\toption hil_old '1'\n");
  await pickFile(page, JSON.stringify(edited));
  await expect(preview(page)).toBeVisible({ timeout: 30_000 });
  const named = /changes: ([^.]+)\./.exec(await preview(page).innerText())?.[1] ?? '';
  expect(named.split(', ').sort()).toEqual(['dhcp', 'firewall', 'system']);
  stageNothing();
  proof('FIRM-02', 'the preview names every setting that differs before anything is staged');
  await preview(page).getByRole('button', { name: 'Cancel' }).click();

  // The first versions packed fewer files; those are restored, the rest stays.
  const older: Snapshot = {
    ...snap,
    files: {
      '/etc/config/system': edited.files['/etc/config/system']!,
      '/etc/config/network': snap.files['/etc/config/network']!
    }
  };
  await pickFile(page, JSON.stringify(older));
  await expect(preview(page)).toContainText('changes: system.', { timeout: 30_000 });
  await preview(page).getByRole('button', { name: 'Stage changes' }).click();
  await expect(said(page, /Staged \d+ change/)).toBeVisible({ timeout: 30_000 });
  await page
    .getByRole('region', { name: 'Unsaved router changes' })
    .getByRole('button', { name: /^Apply/ })
    .click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /^Apply/ }), 5000);
  const count = page.locator('[role="dialog"][aria-labelledby="ca-title"]');
  if (
    await count.waitFor({ timeout: 10_000 }).then(
      () => true,
      () => false
    )
  )
    await keepChanges(page, 120_000);
  expect(
    await waitFor(() => uciGet(DUT, 'system.@system[0].hostname') === 'FluxHIL-old' && uciChanges(DUT) === '', 60_000)
  ).toBe(true);
  expect(changedConfigs(configs, configSnapshot(DUT)), 'only its own files').toEqual(['system']);
  proof('FIRM-02', 'a snapshot of an older Flux without the newer sections restores its own ones');
});

test('@mutate @snapmore FIRM-02 a snapshot of another model', async ({ page }) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(300_000);
  const snap = ownFile();
  const host = uciGet(DUT, 'system.@system[0].hostname');
  snap.manifest.model = 'other,router-9000';
  const files = snap.files;
  files['/etc/config/system'] = files['/etc/config/system']!.replace(
    new RegExp(`option hostname '?${host}'?`),
    "option hostname 'FluxHIL-other'"
  );
  files['/etc/config/network'] = files['/etc/config/network']!.replace(/list ports '?lan\d'?/, "list ports 'eth7'");
  files['/etc/config/wireless'] = files['/etc/config/wireless']!.replace(
    /option path '?[^'\n]+'?/,
    "option path 'platform/hil/other'"
  );
  expect(files['/etc/config/network']).toContain('eth7');
  expect(files['/etc/config/wireless']).toContain('platform/hil/other');
  await open(page);
  await pickFile(page, JSON.stringify(snap));
  const go = preview(page).getByRole('button', { name: 'Stage changes' });
  await expect(preview(page)).toContainText('Taken on other,router-9000', { timeout: 30_000 });
  await expect(preview(page)).toContainText('may not fit');
  await expect(go).toBeDisabled();
  stageNothing();
  await preview(page).getByRole('checkbox', { name: 'Restore onto this router anyway' }).check();
  await expect(go).toBeEnabled();
  proof('FIRM-02', 'a snapshot of another model warns and needs a tick before it can be staged');
  await go.click();
  await expect(said(page, /Staged \d+ change/)).toBeVisible({ timeout: 30_000 });
  const staged = uciChanges(DUT);
  expect(staged, 'the settings that fit').toContain('FluxHIL-other');
  expect(staged, 'a port this router does not have').not.toContain('eth7');
  expect(staged, 'a radio this router does not have').not.toContain('platform/hil/other');
  proof('FIRM-02', 'network ports and radios of another model are not taken over');
});

test('@snapmore FIRM-03 an access point and a snapshot from before it joined', async ({ page }) => {
  test.skip(!ON_AP, 'on an access point; the rest of the row is x-snapshot-address.draft.ts');
  test.setTimeout(240_000);
  const snap = ownFile();
  snap.files['/etc/config/flux'] = snap.files['/etc/config/flux']!.replace(
    /option role '?agent'?/,
    "option role 'standalone'"
  ).replace(/\toption (mode|gateway_ip|join_id) [^\n]+\n/g, '');
  await open(page);
  await pickFile(page, JSON.stringify(snap));
  await expect(preview(page)).toContainText('changes: flux.', { timeout: 30_000 });
  expect(await preview(page).innerText(), 'says what the restore does to the mesh role').toMatch(
    /mesh|Gateway|access point/i
  );
  proof(
    'FIRM-03',
    'a snapshot from before the join on an access point: the page says what happens to the mesh role',
    'Gateway'
  );
});

test('@mutate @snapmore FIRM-04 five are kept, and a full storage', async ({ page }) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(600_000);
  await open(page);
  const take = snapshotPanel(page).getByRole('button', { name: 'Take snapshot', exact: true });
  const made: string[] = [];
  for (let n = 1; n <= 6; n++) {
    touch(n);
    await expect(take).toBeEnabled({ timeout: 30_000 });
    const had = snapshotIds(DUT);
    await take.click();
    expect(await waitFor(() => snapshotIds(DUT).some((i) => !had.includes(i)), 60_000), `snapshot ${n}`).toBe(true);
    made.push(snapshotIds(DUT).find((i) => !had.includes(i))!);
    expect(snapshotIds(DUT).length).toBeLessThanOrEqual(5);
  }
  expect([...snapshotIds(DUT)].sort(), 'the newest five').toEqual(made.slice(1).sort());
  expect(sh(DUT, "ls /etc/flux/snapshots | grep -c '^[0-9].*json$'")).toBe('5');
  await expect(snapshotPanel(page).locator('.snp-list li')).toHaveCount(5, { timeout: 30_000 });
  proof('FIRM-04', 'the sixth snapshot removes the oldest; never more than 5');

  const before = sh(DUT, 'cd /etc/flux/snapshots && md5sum *.json');
  touch('full');
  const filledFree = fillFlash(DUT);
  console.log(`FIRM-04 after fillFlash: ${filledFree} KB free`);
  await expect(take).toBeEnabled({ timeout: 30_000 });
  await take.click();
  const no = page
    .locator('.toast-error, .toast.error, .toast')
    .filter({ hasText: /refused|space|full|Could not/i })
    .first();
  if (!(await no.waitFor({ state: 'visible', timeout: 60_000 }).then(() => true, () => false))) {
    const seen = await page.locator('.toast').allInnerTexts().catch(() => []);
    console.log(`FIRM-04 no matching toast; toasts=${JSON.stringify(seen)}, free=${freeKb(DUT)} KB, snaps=${snapshotIds(DUT).length}`);
  }
  await expect(no).toBeVisible({ timeout: 1_000 });
  const text = await no.innerText();
  const free = freeKb(DUT);
  const names = sh(DUT, 'ls -A /etc/flux/snapshots')
    .split('\n')
    .filter((n) => n !== 'peers');
  expect(
    names.filter((n) => !/^(\d+-\d+|index)\.json$/.test(n)),
    'no half file'
  ).toEqual([]);
  expect(sh(DUT, 'cd /etc/flux/snapshots && md5sum *.json')).toBe(before);
  for (const id of snapshotIds(DUT))
    expect(readSnapshot(DUT, id).files['/etc/config/network'], id).toContain('config interface');
  proof('FIRM-04', 'no partial file is left, the older snapshots are still readable');

  emptyFlash(DUT);
  await expect(take).toBeEnabled({ timeout: 30_000 });
  const had = snapshotIds(DUT);
  await take.click();
  expect(await waitFor(() => snapshotIds(DUT).some((i) => !had.includes(i)), 60_000)).toBe(true);
  proof('FIRM-04', 'space back: the next snapshot works');

  // Last, so that a toast without the number does not hide the rest.
  console.log(`FIRM-04 the page said: ${text} (${free} KB free)`);
  expect(text, 'names the free space').toMatch(/\d+ ?(KB|MB|B)/);
  proof('FIRM-04', 'with too little space the snapshot is refused and the free space is named');
});

test('@mutate @snapmore FIRM-05 schedule, drive and access points', async ({ page }) => {
  test.setTimeout(900_000);
  await open(page);
  const panel = snapshotPanel(page);
  const when = {
    'Daily (03:00)': '0 3 * * *',
    'Weekly (Sunday 03:00)': '0 3 * * 0',
    'Monthly (1st 03:00)': '0 3 1 * *'
  };
  const lines = () =>
    cronNow()
      .split('\n')
      .filter((l) => l.includes('# flux-snapshot'));
  const others = () =>
    cronNow()
      .split('\n')
      .filter((l) => !l.includes('# flux-snapshot'))
      .join('\n');
  let line = '';
  for (const [label, at] of Object.entries(when)) {
    await panel.getByRole('combobox', { name: 'Automatic schedule' }).selectOption({ label });
    expect(
      await waitFor(() => lines().length === 1 && lines()[0]!.startsWith(`${at} `), 30_000),
      `${label}: ${lines().join(' | ')}`
    ).toBe(true);
    expect(others(), 'the other jobs').toBe(cron);
    line = lines()[0]!;
    await expect(panel.getByRole('combobox', { name: 'Automatic schedule' })).toBeEnabled({ timeout: 30_000 });
  }
  proof('FIRM-05', 'Daily, Weekly and Monthly each write their one line to the crontab; other lines stay');

  // What cron runs at 03:00, run now, exactly as it stands in the line.
  const command = line
    .split(/\s+/)
    .slice(5)
    .join(' ')
    .replace(/\s*#.*$/, '');
  touch('cron');
  const had = snapshotIds(DUT);
  sh(DUT, `${command}; true`);
  const fresh = snapshotIds(DUT).filter((i) => !had.includes(i));
  expect(fresh.length, 'one new snapshot').toBe(1);
  expect(readSnapshot(DUT, fresh[0]!).label).toBe('Scheduled snapshot');
  const same = snapshotIds(DUT);
  sh(DUT, `${command}; true`);
  expect(snapshotIds(DUT), 'nothing changed, no second one').toEqual(same);
  proof('FIRM-05', 'the scheduled command makes a snapshot, and none when nothing changed');

  plugDrive(DUT);
  await page.reload();
  const usb = main(page).locator('details.sc-sec').filter({ hasText: 'USB drive' });
  await expect(usb).toContainText(`${DRIVE} (ext4), no copies yet`, { timeout: 60_000 });
  await usb.locator('summary').click();
  await usb.getByRole('button', { name: 'Copy latest snapshot to USB' }).click();
  await expect(said(page, 'Latest snapshot copied to the USB drive.')).toBeVisible({ timeout: 30_000 });
  const onDrive = () =>
    sh(DUT, `ls ${DRIVE}/flux-snapshots 2>/dev/null; true`)
      .split('\n')
      .filter((n) => /^\d+-\d+\.json$/.test(n));
  expect(onDrive()).toEqual([`${fresh[0]}.json`]);
  expect(
    sh(DUT, `cmp ${DRIVE}/flux-snapshots/${fresh[0]}.json /etc/flux/snapshots/${fresh[0]}.json && echo same`)
  ).toBe('same');
  await usb.getByRole('checkbox', { name: 'Copy every new snapshot to USB' }).check();
  await expect(said(page, 'Every new snapshot is now also copied to the USB drive.')).toBeVisible({ timeout: 30_000 });
  for (let n = 1; n <= 6; n++) {
    touch(`usb ${n}`);
    const r = create();
    expect(r.usb).toBe('copied');
    expect(onDrive()).toContain(`${r.id}.json`);
    expect(onDrive().length).toBeLessThanOrEqual(5);
  }
  expect(onDrive().length).toBe(5);
  proof('FIRM-05', 'Copy to USB: the drive holds the snapshot and never more than 5');

  pullDrive(DUT);
  touch('no drive');
  const now = snapshotIds(DUT);
  await page.reload();
  await panel.getByRole('button', { name: 'Take snapshot', exact: true }).click();
  await expect(said(page, 'Snapshot saved')).toBeVisible({ timeout: 60_000 });
  expect(snapshotIds(DUT).some((i) => !now.includes(i))).toBe(true);
  await expect(usb).toContainText('No drive found', { timeout: 30_000 });
  expect(sh(DUT, `[ -e ${DRIVE} ] && echo there || echo none`), 'nothing written beside the drive').toBe('none');
  proof('FIRM-05', 'USB wanted but no drive: the snapshot is still made and the page says that no drive was found');

  if (COLUMN === 'gw' && uciGet(AP, 'flux.mesh.mode') === 'adopt') {
    const peers = () => sh(PEER, 'ubus call flux.snapshot list_peer');
    const peers0 = peers();
    const own = sh(DUT, 'ubus call flux.snapshot list_peer');
    const store = trySh(PEER, '[ -d /etc/flux/snapshots ] && echo y') === 'y';
    try {
      const sec = main(page).locator('details.sc-sec').filter({ hasText: 'Copies on other routers' });
      if ((await sec.getAttribute('open')) === null) await sec.locator('summary').click();
      const exchange = sec.getByRole('button', { name: 'Exchange with access points now' });
      const name = uciGet(AP, 'system.@system[0].hostname');
      await exchange.click();
      const line2 = sec.locator('.peer-rows li').filter({ hasText: name });
      await expect(sec.locator('.ap-note')).toContainText(`Not signed in to ${name}.`, { timeout: 60_000 });
      await expect(line2, 'only the note names it').toHaveCount(0);
      expect(peers(), 'nothing was sent').toBe(peers0);
      await sec
        .getByRole('button', { name: /Sign in/ })
        .first()
        .click();
      await useGatewayPassword(page, 30_000);
      if (!(await line2.getByText('Exchanged').isVisible())) await expect(exchange).toBeEnabled({ timeout: 30_000 });
      await expect(async () => {
        if (!(await line2.getByText('Exchanged').isVisible())) await exchange.click();
        await expect(line2).toContainText('Exchanged', { timeout: 20_000 });
      }).toPass({ timeout: 120_000 });
      expect(peers()).toContain(snapshotIds(DUT).sort().at(-1)!);
      proof(
        'FIRM-11',
        'a snapshot goes to every signed-in access point; one that is not signed in is named',
        'Gateway'
      );
      proof(
        'FIRM-11',
        'a snapshot goes to every signed-in access point; one that is not signed in is named',
        'Adopted AP'
      );
    } finally {
      for (const [ip, was] of [
        [PEER, peers0],
        [DUT, own]
      ] as const)
        for (const p of ubus<{ peers?: { from: string }[] }>(ip, 'flux.snapshot', 'list_peer').peers ?? [])
          if (!was.includes(`"${p.from}"`)) ubus(ip, 'flux.snapshot', 'delete_peer', { from: p.from });
      if (!store)
        trySh(
          PEER,
          'rmdir /etc/flux/snapshots/peers /etc/flux/snapshots 2>/dev/null; rm -f /etc/flux/snapshots/index.json; true'
        );
    }
  }
});
