// BHL-08 Firmware upgrade (settings kept) of the access point R2 while only its wireless link connects it.
// Risky: R2 is flashed with the image named in HIL_FW_IMG (lib/firmware.ts: the lab's own build of the running release,
// so that no package is lost). Nothing is flashed unless the router accepts the image and the feeds are reachable.
// If the link does not come back, a timer on R1 plugs the cable in again after 40 minutes.
import { execFileSync } from 'node:child_process';
import { test, expect } from '@playwright/test';
import { ON_AP, apBssidOf } from './lib/dut';
import { firmwareImage } from './lib/firmware';
import { fluxVersion } from './lib/fluxPackages';
import { needMode, takeLab, type Lab } from './lib/manage';
import { proofBoth } from './lib/proof';
import { AP, GW, SSH_OPTS, reachable, sh, trySh, uciGet, waitFor } from './lib/router';
import { station } from './lib/station';
import { cableCarrier, endLink, linkedWithoutCable, pullCable, withLink } from './lib/wirelessLink';

test.skip(ON_AP, 'driven from the Gateway');
const IMG = '/tmp/hil-fw.bin';
let lab: Lab | undefined;
test.beforeAll(() => {
  needMode('adopt');
  lab = takeLab();
});
test.afterAll(async () => {
  test.setTimeout(900_000);
  if (lab) await endLink(lab);
});
const packages = () =>
  new Set(sh(AP, "apk query --fields name --installed '*' 2>/dev/null | sed -n 's/^Name: //p'").split('\n'));
const links = () => sh(AP, "uci show wireless | grep '^wireless\\.flux_bh_' | sort | md5sum");

test('@mutate @risky @bhupgrade BHL-08 firmware upgrade of an access point without a cable', async ({ page }) => {
  test.setTimeout(4_200_000);
  const { path, bytes, sha } = firmwareImage();
  console.log(`BHL-08 image ${path} sha256 ${sha}`);
  const release = () => sh(AP, '. /etc/openwrt_release; echo "$DISTRIB_RELEASE"');
  const before = { release: release(), flux: fluxVersion(AP), packages: packages() };
  expect(before.flux, 'the Flux version of the access point').not.toBe('');
  expect(before.packages.size, 'packages listed').toBeGreaterThan(50);

  await withLink(page, lab!);
  const nets = links();
  await pullCable(2400);
  expect(trySh(AP, 'apk update >/dev/null 2>&1 && echo ok', 180_000), 'the feeds answer over the link').toBe('ok');
  const free = Number(sh(AP, "awk '/MemAvailable/{print $2}' /proc/meminfo")) * 1024;
  expect(free, 'free memory for the image').toBeGreaterThan(bytes.length * 2 + 32 * 1024 * 1024);
  const boot = sh(AP, 'cat /proc/sys/kernel/random/boot_id');
  try {
    execFileSync('ssh', [...SSH_OPTS, `root@${AP}`, `cat > ${IMG}`], { input: bytes, timeout: 600_000 });
    expect(sh(AP, `sha256sum ${IMG} | cut -d' ' -f1`), 'the exact image').toBe(sha);
    expect(sh(AP, `sysupgrade -T ${IMG} >/dev/null 2>&1 && echo yes || echo no`, 120_000), 'accepted').toBe('yes');
    expect(sh(AP, 'sysupgrade -l', 120_000).split('\n')).toEqual(
      expect.arrayContaining(['/etc/config/wireless', '/etc/config/network', '/etc/config/flux'])
    );
  } catch (e) {
    trySh(AP, `rm -f ${IMG}`); // nothing was flashed
    throw e;
  }
  trySh(AP, `sysupgrade -v ${IMG} 2>&1`, 120_000); // the connection ends with the old system
  const t0 = Date.now();
  const restarted = () => (trySh(AP, 'cat /proc/sys/kernel/random/boot_id', 8000) ?? boot) !== boot;
  expect(await waitFor(restarted, 900_000, 5000), 'back over Wi-Fi within 15 minutes').toBe(true);
  console.log(`BHL-08 back after ${Math.round((Date.now() - t0) / 1000)} s`);
  expect(await linkedWithoutCable(300_000), 'linked, the cable is still out').toBe(true);
  expect(reachable(AP) && cableCarrier() === '0').toBe(true);
  expect(release()).toBe(before.release);
  proofBoth('BHL-08', 'after the upgrade the access point is back without a cable');

  expect(links(), 'the hidden networks as before').toBe(nets);
  expect(sh(AP, '/etc/init.d/flux-backhaul enabled && echo yes || echo no'), 'the service starts with the router').toBe(
    'yes'
  );
  expect(sh(AP, "pgrep -f 'flux/[b]ackhaul.uc' >/dev/null && echo yes || echo no"), 'and runs').toBe('yes');
  proofBoth('BHL-08', 'the service and the backhaul networks are there again');

  // Flux puts its packages back from the feeds by itself.
  const healed = () =>
    /"status":\s*"ok"/.test(trySh(AP, 'cat /etc/flux/heal-report.json 2>/dev/null') ?? '') &&
    trySh(AP, '[ -e /etc/flux/heal-manifest.json ] && echo there || echo gone') === 'gone';
  expect(await waitFor(healed, 900_000, 15_000), 'the packages of Flux are back').toBe(true);
  const now = packages();
  console.log(`BHL-08 packages not back: ${[...before.packages].filter((p) => !now.has(p)).join(' ') || 'none'}`);
  expect(fluxVersion(AP)).toBe(before.flux);
  proofBoth('BHL-08', 'Flux is the same version');

  expect(await linkedWithoutCable(180_000), 'still linked after the packages came back').toBe(true);
  const ssid = uciGet(AP, 'wireless.default_radio0.ssid');
  const client = await station({
    on: GW,
    ssid,
    key: uciGet(AP, 'wireless.default_radio0.key'),
    bssid: apBssidOf(AP, ssid),
    leaseFrom: GW,
    gateway: GW,
    behind: true
  });
  try {
    expect(client.online(), `the client ${client.ip} is online`).toBe(true);
    expect(cableCarrier()).toBe('0');
  } finally {
    await client.leave();
  }
  proofBoth('BHL-08', 'its clients are online');
});
