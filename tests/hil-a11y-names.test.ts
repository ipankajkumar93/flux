// HIL (Phase 7 crawl + browser accessible names): three fields were named only by their placeholder,
// which disappears once typed into (WCAG 2.2 1.3.1 / 3.3.2). Each now carries a real name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = (p: string) => readFileSync(p, 'utf8');

test('Ports & Routes: target, mask and gateway fields have names', () => {
  const s = src('src/components/lan/LanPortsRoutesTab.svelte');
  assert.match(s, /bind:value=\{draft\.target\}\s+aria-label=\{tr\('lanPortsRoutesTab\.targetNetwork', 'Target network'\)\}/);
  assert.match(s, /bind:value=\{draft\.mask\}\s+aria-label=\{tr\('common\.subnetMask', 'Subnet mask'\)\}/);
  assert.match(s, /bind:value=\{draft\.gateway\}\s+aria-label=\{tr\('common\.gateway', 'Gateway'\)\}/);
});

test('VPN client config text area and Diagnostics target field have names', () => {
  assert.match(src('src/components/vpn/VpnClients.svelte'), /<textarea bind:value=\{cConfig\} rows="5" aria-label=\{tr\('vpnClients\.config', 'Config'\)\}/);
  assert.match(src('src/screens/Diagnostics.svelte'), /bind:value=\{target\} aria-label=\{meta\.label\}/);
});

test('DMZ: device picker and IP field have names', () => {
  const s = src('src/screens/Dmz.svelte');
  assert.match(s, /<select bind:value=\{host\} aria-label=\{tr\('dmz\.exposedDevice', 'Exposed device'\)\}>/);
  assert.match(s, /bind:value=\{host\} aria-label=\{tr\('dmz\.exposedIp', 'Exposed IP'\)\}/);
});

test('Parental schedule: each day button says whether it is on (not colour only)', () => {
  const s = src('src/components/parental/ParentalSchedule.svelte');
  assert.match(s, /type="button"\s+class="day"\s+class:on=\{draft\.days\.includes\(d\)\}\s+aria-pressed=\{draft\.days\.includes\(d\)\}/);
});

test('Snapshots: the repeat-passphrase field has a real label (not only a placeholder)', () => {
  const s = src('src/components/firmware/SnapshotsPanel.svelte');
  assert.match(s, /<label class="sr-only" for="\{uid\}-pass2">\{tr\('firmware\.snapPassAgain', 'Repeat passphrase'\)\}<\/label>\s*<PasswordInput\s+id="\{uid\}-pass2"/);
});

test('Devices: the rename box names its text field (not only a placeholder)', () => {
  const s = src('src/components/devices/DeviceNameCell.svelte');
  assert.match(s, /bind:value=\{draftName\}\s+aria-label=\{tr\('common\.deviceName', 'Device name'\)\}/);
});

test('Firewall: the forwarding remove button and the mobile NAT toggle have names', () => {
  const fwd = src('src/components/firewall/FwForwarding.svelte');
  assert.match(fwd, /class="chip-x"\s+type="button"\s+aria-label=\{tr\('fwForwarding\.removeForwarding', 'Remove forwarding \{src\} → \{dest\}'/);
  const zones = src('src/components/firewall/FwZones.svelte');
  assert.match(zones, /type="checkbox"\s+aria-label=\{tr\('fwZones\.natMasqueradingFor'/);
  assert.doesNotMatch(zones, /<label class="toggle" aria-label=/, 'the name is on the input, not on its label');
  const en = JSON.parse(src('src/locales/en.json')) as Record<string, string>;
  assert.equal(en['fwForwarding.removeForwarding'], 'Remove forwarding {src} → {dest}');
});

// HIL crawl: Chrome does not name a checkbox from an aria-label on its wrapping <label>, so 12 toggles
// (radio on/off, guest/IoT master, parental schedule, speed monitor, drawer limits, ...) had no name.
// The name now sits on the input; no component may wrap a nameless input in an aria-labelled label.
test('toggles: no <label aria-label> wrapping an input that has no name of its own', async () => {
  const { readdirSync, statSync } = await import('node:fs');
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((n) => {
      const p = `${d}/${n}`;
      return statSync(p).isDirectory() ? walk(p) : p.endsWith('.svelte') ? [p] : [];
    });
  const bad: string[] = [];
  for (const f of walk('src')) {
    const s = src(f);
    for (const m of s.matchAll(/<label\b[^>]*\baria-label=[^>]*>\s*(<input\b[^>]*?\/?>)/gs)) {
      if (!/\baria-label(ledby)?=/.test(m[1]!)) bad.push(`${f}:${s.slice(0, m.index).split('\n').length}`);
    }
  }
  assert.deepEqual(bad, []);
});

// HW-24 (approved 2026-12-23): "Sign in to all beacons" accepts an empty password (a router that has
// none); before, Connect returned silently.
test('Devices: Sign in to all beacons does not refuse an empty password', () => {
  const s = src('src/components/devices/DevicesUnlockModal.svelte');
  const fn = s.slice(s.indexOf('async function doUnlockAll'), s.indexOf('unlockingBeacons = true'));
  assert.doesNotMatch(fn, /!unlockPass/);
  assert.match(fn, /if \(!unlockUser\.trim\(\) \|\| unlockingBeacons\) return;/);
});

// HIL W8 crawl: the two IoT policy switches had no name (text sat in a sibling .lbl div).
test('IoT policy switches are named', () => {
  const s = src('src/components/iot/IotPolicyPanel.svelte');
  assert.match(s, /aria-label=\{tr\('iotPolicyPanel\.allowMainLanIotOne'[^}]*\}\s+bind:checked=\{policy\.allowLanToIot\}/);
  assert.match(s, /aria-label=\{tr\('iotPolicyPanel\.internetAccess'[^}]*\}\s+bind:checked=\{policy\.allowWan\}/);
});

// HIL N2 crawl: the IPv6 screen's switch, mode select and DNS field had no accessible name.
test('IPv6 controls are named', () => {
  const s = src('src/screens/Ipv6.svelte');
  assert.match(s, /aria-label=\{tr\('ipv6\.ipv6OnTheInternetConnection'[^}]*\} bind:checked=\{cfg\.wanEnabled\}/);
  assert.match(s, /<select aria-label=\{tr\('ipv6\.handOutIpv6ToDevices'/);
  assert.match(s, /aria-label=\{tr\('ipv6\.ipv6DnsServers'[^}]*\} placeholder="2606:4700:4700::1111"/);
});

// HW-24 (approved): every "sign in to all" path accepts an empty password (Config Health, its modal,
// Software updates), like Devices' dialog. The router itself refuses it when it has a password.
test('HW-24 no sign-in-all form refuses an empty password by itself', () => {
  assert.doesNotMatch(src('src/screens/ConfigHealth.svelte'), /!signInUser\.trim\(\) \|\| !signInPass/);
  assert.doesNotMatch(src('src/screens/Software.svelte'), /!signInUser\.trim\(\) \|\| !signInPass/);
  assert.doesNotMatch(src('src/components/health/HealthSignInModal.svelte'), /!user\.trim\(\) \|\| !pass/);
  assert.doesNotMatch(src('src/components/devices/DevicesUnlockModal.svelte'), /!unlockPass/);
});

// HIL A9: Config Health said "password differs from Gateway" for every failed automatic sign-in, also
// when the real reason was that the router is not yet confirmed for the Gateway password.
test('Config Health router card shows the real sign-in reason', () => {
  const s = src('src/components/health/HealthRouterCard.svelte');
  assert.doesNotMatch(s, /password differs from Gateway/);
  assert.match(s, /\{authFailMsg\}/);
});
