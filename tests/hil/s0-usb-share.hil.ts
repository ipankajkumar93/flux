// USB Storage with drives that are images (lib/testDrive.ts): USB-01 share and stream | USB-02 pulled out, full, two
// partitions | USB-03 who gets in | USB-04 folders | USB-05 changes from the network. This computer is the LAN device.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { putBoth, takeBoth, type Both } from './lib/both';
import { ON_AP, expectColumn } from './lib/dut';
import { createNet, internetSender, joinNet, passes, startSeeing, stopSeeing } from './lib/mapCheck';
import { tcpOpen, wanIp } from './lib/outside';
import { addPackage, dropPackages, packageState, type PackageState } from './lib/packages';
import { proof } from './lib/proof';
import { AP, GW, sh, shIn, uciChanges, waitFor } from './lib/router';
import { DRIVE_PACKAGES, dropDrives, putBytes, readShared, share, testDrive, type Drive } from './lib/testDrive';
import { openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway rows');
const SERVERS = ['ksmbd-server', 'minidlna'];
const main = (page: Page) => page.locator('.main');
const card = (page: Page, title: string) =>
  main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: title, exact: true }) });
const smb = (page: Page) => card(page, 'Network file sharing (SMB)');
const dlna = (page: Page) => card(page, 'Media server (DLNA)');
const drives = (page: Page) => card(page, 'Attached storage').locator('.devrow2');
let before: Both = {};
let packages: PackageState;

test.beforeAll(() => {
  test.setTimeout(900_000);
  expectColumn();
  for (const ip of [GW, AP]) expect(uciChanges(ip), `start clean ${ip}`).toBe('');
  packages = packageState(GW);
  for (const p of [...DRIVE_PACKAGES, ...SERVERS]) addPackage(GW, p);
  sh(GW, 'modprobe exfat 2>/dev/null; modprobe ntfs3 2>/dev/null; true');
  before = takeBoth();
});
test.afterEach(() => {
  dropDrives();
  putBoth(before);
});
test.afterAll(() => {
  test.setTimeout(600_000);
  dropDrives();
  dropPackages(packages, [...SERVERS, ...DRIVE_PACKAGES]);
});

async function open(page: Page): Promise<void> {
  if (page.url().includes('#usb-storage')) await page.reload();
  else await openRoute(page, 'usb-storage');
  await expect(card(page, 'Attached storage')).toBeVisible({ timeout: 10_000 });
}
/** Fills one card and presses Apply; returns what the page says. */
async function set(
  page: Page,
  c: ReturnType<typeof smb>,
  on: boolean,
  folder?: string,
  write?: boolean
): Promise<string> {
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
  await c.locator('input[type=checkbox]').first().setChecked(on, { force: true });
  if (folder !== undefined) await c.locator('input[type=text]').fill(folder);
  if (write !== undefined) await c.locator('input[type=checkbox]').nth(1).setChecked(write, { force: true });
  await c.getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('.toast').first()).toBeVisible({ timeout: 120_000 });
  return page.locator('.toast').first().innerText();
}
const put = (d: Drive, file: string, text: string) =>
  shIn(GW, `mkdir -p "${d.at}/${file}"; rmdir "${d.at}/${file}"; cat > "${d.at}/${file}"; sync`, text);
/** Tries to write a file from the network. */
function writeShared(name: string): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'hil-put-'));
  try {
    writeFileSync(join(dir, 'f'), 'from the network');
    return share(`put "${join(dir, 'f')}" "${name}"`).ok;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const appears = (path: string, text: string) => waitFor(() => readShared(path) === text, 40_000, 2000);

test('@mutate @usbshare USB-01 Share a drive: ext4, exFAT and NTFS', async ({ page }) => {
  test.setTimeout(900_000);
  await signIn(page, GW);
  const read: string[] = [];
  for (const fs of ['ext4', 'exfat', 'ntfs'] as const) {
    const d = testDrive(fs, fs);
    put(d, 'hello.txt', `hello from ${fs}`);
    await open(page);
    const row = drives(page).filter({ hasText: d.at });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(`${d.dev()} · ${fs}`);
    expect(await set(page, smb(page), true, d.at)).toBe('File sharing on');
    expect(await appears('hello.txt', `hello from ${fs}`), `${fs}: read over the network`).toBe(true);
    expect(writeShared('no.txt'), `${fs}: written from the network`).toBe(false);
    expect(share('del hello.txt').ok, `${fs}: deleted from the network`).toBe(false);
    expect(sh(GW, `cat ${d.at}/hello.txt; ls ${d.at} | grep -c no.txt; true`)).toBe(`hello from ${fs}0`);
    read.push(fs);
    await open(page);
    expect(await set(page, smb(page), false)).toBe('File sharing off');
    expect(await waitFor(() => !share('ls').ok, 40_000), 'off: the share is closed').toBe(true);
    dropDrives();
  }
  proof('USB-01', 'the drive is listed with its file system');
  proof('USB-01', 'a file on it is read over the network');
  proof('USB-01', 'read-only: writing is refused');
  expect(read).toEqual(['ext4', 'exfat', 'ntfs']);
  proof('USB-01', 'ext4, exFAT and NTFS');
});

test('@mutate @usbshare USB-01 The media server', async ({ page }) => {
  test.setTimeout(400_000);
  const d = testDrive('media', 'ext4');
  await signIn(page, GW);
  // A real picture, drawn by the browser.
  const jpeg = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 640;
    c.height = 480;
    const g = c.getContext('2d')!;
    g.fillStyle = '#28a';
    g.fillRect(0, 0, 640, 480);
    g.fillStyle = '#fc4';
    g.fillRect(200, 120, 240, 240);
    return c.toDataURL('image/jpeg').split(',')[1]!;
  });
  putBytes(`${d.at}/hil-picture.jpg`, Buffer.from(jpeg, 'base64'));
  expect(Number(sh(GW, `wc -c < ${d.at}/hil-picture.jpg`))).toBe(Buffer.from(jpeg, 'base64').length);
  await open(page);
  expect(await set(page, dlna(page), true, d.at)).toBe('Media server on');
  await expect(dlna(page).locator('.panel-h .statechip')).toHaveText('Active', { timeout: 30_000 });
  // What a TV asks: every picture the server has.
  const search = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:Search xmlns:u="urn:schemas-upnp-org:service:ContentDirectory:1"><ContainerID>0</ContainerID><SearchCriteria>upnp:class derivedfrom "object.item.imageItem"</SearchCriteria><Filter>*</Filter><StartingIndex>0</StartingIndex><RequestedCount>20</RequestedCount><SortCriteria></SortCriteria></u:Search></s:Body></s:Envelope>`;
  const ask = () => {
    try {
      return execFileSync(
        'curl',
        [
          '-s',
          '-m',
          '10',
          '-H',
          'Content-Type: text/xml; charset="utf-8"',
          '-H',
          'SOAPAction: "urn:schemas-upnp-org:service:ContentDirectory:1#Search"',
          '--data-binary',
          search,
          `http://${GW}:8200/ctl/ContentDir`
        ],
        { encoding: 'utf8' }
      );
    } catch {
      return '';
    }
  };
  expect(await waitFor(() => ask().includes('hil-picture'), 90_000, 3000), 'the picture is in the list').toBe(true);
  const url = new RegExp(`http://${GW.replace(/\./g, '\\.')}:8200/MediaItems/\\d+\\.jpg`).exec(ask())?.[0];
  expect(url, 'with its address').toBeTruthy();
  const got = execFileSync('curl', ['-s', '-m', '10', url!], { maxBuffer: 8 << 20 });
  expect(got.equals(Buffer.from(jpeg, 'base64')), 'and it can be loaded').toBe(true);
  proof('USB-01', 'the media server lists the file');
});

test('@mutate @usbshare USB-02 Two partitions, a drive pulled out and back', async ({ page }) => {
  test.setTimeout(400_000);
  const [a, b] = [testDrive('parta', 'ext4'), testDrive('partb', 'exfat')];
  put(a, 'a.txt', 'first');
  await signIn(page, GW);
  await open(page);
  await expect(drives(page)).toHaveCount(2);
  await expect(drives(page).filter({ hasText: a.at })).toContainText('ext4');
  await expect(drives(page).filter({ hasText: b.at })).toContainText('exfat');
  await expect(smb(page).getByRole('combobox', { name: 'Mounted drive for SMB' }).locator('option')).toHaveCount(3);
  proof('USB-02', 'two partitions are listed one by one');

  expect(await set(page, smb(page), true, a.at)).toBe('File sharing on');
  expect(await appears('a.txt', 'first')).toBe(true);
  a.pull();
  expect(readShared('a.txt'), 'control: it is gone').toBeNull();
  await open(page);
  await expect(drives(page).filter({ hasText: a.at })).toHaveCount(0);
  a.plug();
  expect(await appears('a.txt', 'first'), 'without a press').toBe(true);
  await open(page);
  await expect(drives(page).filter({ hasText: a.at })).toHaveCount(1);
  proof('USB-02', 'the share is back when it is plugged in');
  a.pull();
  await open(page);
  // The page answers at once, and the card of the share must not claim that all is well.
  await expect(smb(page)).toContainText(/not (attached|connected|mounted|there|plugged)|missing|unplugged/i, {
    timeout: 10_000
  });
  proof('USB-02', 'a drive pulled out: the page says so and does not hang');
});

test('@mutate @usbshare USB-02 A full drive', async ({ page }) => {
  test.setTimeout(300_000);
  const d = testDrive('full', 'ext4');
  sh(GW, `dd if=/dev/zero of=${d.at}/fill bs=64k 2>/dev/null; sync; true`);
  expect(Number(sh(GW, `df -P ${d.at} | awk 'END{print $4}'`)), 'control: nothing is free').toBe(0);
  await signIn(page, GW);
  await open(page);
  await expect(drives(page).filter({ hasText: d.at })).toContainText(/\bfull\b|100 ?%|0 (B|KB|MB) free/i);
  proof('USB-02', 'a full drive says so');
});

test('@mutate @usbshare USB-03 Who gets to the share', async ({ page }) => {
  test.setTimeout(1_200_000);
  const d = testDrive('who', 'ext4');
  put(d, 'who.txt', 'for the LAN');
  await signIn(page, GW);
  await open(page);
  expect(await set(page, smb(page), true, d.at)).toBe('File sharing on');
  await open(page);
  expect(await set(page, dlna(page), true, d.at)).toBe('Media server on');
  expect(await appears('who.txt', 'for the LAN')).toBe(true);
  proof('USB-03', 'a LAN device opens it');
  startSeeing();
  try {
    for (const port of [139, 445, 8200]) {
      expect(tcpOpen(port), `${port} from outside`).toBe(false);
      expect(await passes(internetSender, wanIp(), 'tcp', port), `${port} from outside`).toBe(false);
    }
    expect(await waitFor(() => readShared('who.txt') === 'for the LAN', 10_000), 'and it is still open here').toBe(
      true
    );
    proof('USB-03', 'it is closed from outside');
    for (const [n, net, text] of [
      [0, 'guest', 'a guest device cannot open the share'],
      [1, 'iot', 'a smart home device cannot open it']
    ] as const) {
      const info = await createNet(page, net);
      const device = await joinNet(n, net, info);
      expect(await passes(device, info.gw, 'udp', 53), `control: ${net} reaches the router`).toBe(true);
      for (const to of [info.gw, GW])
        for (const port of [139, 445, 8200])
          expect(await passes(device, to, 'tcp', port), `${net} to ${to}:${port}`).toBe(false);
      proof('USB-03', text);
    }
  } finally {
    stopSeeing();
  }
});

test('@mutate @usbshare USB-04 Folder names', async ({ page }) => {
  test.setTimeout(400_000);
  const d = testDrive('names', 'ext4');
  const folder = 'Fotos über Öl & Co';
  put(d, `${folder}/bild.txt`, 'inside');
  put(d, 'outside.txt', 'not for the share');
  await signIn(page, GW);
  await open(page);
  expect(await set(page, smb(page), true, `${d.at}/${folder}`)).toBe('File sharing on');
  expect(await appears('bild.txt', 'inside')).toBe(true);
  expect(readShared('outside.txt'), 'only this folder').toBeNull();
  await open(page);
  await expect(smb(page).locator('input[type=text]')).toHaveValue(`${d.at}/${folder}`);
  proof('USB-04', 'a folder with spaces and umlauts can be shared');
  sh(GW, 'mkdir -p /mnt/hil-nodrive');
  const stock = sh(GW, 'uci export ksmbd');
  const refused = async (path: string) => {
    const said = await set(page, smb(page), true, path);
    expect(said, path).not.toBe('File sharing on');
    expect(said, path).toMatch(/folder|drive|path/i);
    expect(uciChanges(GW), `${path}: nothing staged`).toBe('');
    expect(sh(GW, 'uci export ksmbd'), `${path}: nothing written`).toBe(stock);
  };
  for (const p of [`${d.at}/..`, `${d.at}/../../etc`, `${d.at}/${folder}/../..`]) await refused(p);
  proof('USB-04', '.. is refused');
  for (const p of ['/etc', '/etc/config', '/']) await refused(p);
  proof('USB-04', '/etc is refused');
  expect(await appears('bild.txt', 'inside'), 'the share as it was').toBe(true);
  proof('USB-04', 'nothing is written for a refused folder');
  await refused('/mnt/hil-nodrive');
  await refused(`${d.at}/there-is-no-such-folder`);
  proof('USB-04', 'a folder that is not on the drive is refused');
});

test('@mutate @usbshare USB-05 Changes from the network, off and on', async ({ page }) => {
  test.setTimeout(400_000);
  const d = testDrive('write', 'ext4');
  put(d, 'mine.txt', 'mine');
  const warn = 'Anyone on your network can change or delete these files, with no password.';
  await signIn(page, GW);
  await open(page);
  expect(await set(page, smb(page), true, d.at)).toBe('File sharing on');
  expect(await appears('mine.txt', 'mine')).toBe(true);
  await expect(smb(page)).not.toContainText(warn);
  expect(writeShared('new.txt')).toBe(false);
  expect(sh(GW, `[ -e ${d.at}/new.txt ] && echo there || echo no`)).toBe('no');
  proof('USB-05', 'changes not allowed: writing a file is refused');
  await open(page);
  await smb(page).locator('input[type=checkbox]').nth(1).check({ force: true });
  await expect(smb(page), 'before it is applied').toContainText(warn);
  proof('USB-05', 'the page warns that there is no password');
  expect(await set(page, smb(page), true, undefined, true)).toBe('File sharing on');
  expect(await appears('mine.txt', 'mine')).toBe(true);
  expect(writeShared('new.txt'), 'written from the network').toBe(true);
  expect(sh(GW, `cat ${d.at}/new.txt`)).toBe('from the network');
  proof('USB-05', 'changes allowed: a file is written and is on the drive');
  await open(page);
  expect(await set(page, smb(page), true, undefined, false)).toBe('File sharing on');
  expect(await appears('new.txt', 'from the network')).toBe(true);
  expect(writeShared('again.txt')).toBe(false);
  expect(share('del new.txt').ok).toBe(false);
  expect(sh(GW, `ls ${d.at} | grep txt`).split('\n').sort()).toEqual(['mine.txt', 'new.txt']);
  proof('USB-05', 'off again: refused again');
});
