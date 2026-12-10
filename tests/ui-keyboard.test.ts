import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), 'utf8');
}

test('Login.svelte supports Enter on mount/focus, preserves focus on eye toggle, and keeps readOnly from login()', () => {
  const loginSrc = read('src/components/Login.svelte');
  assert.match(loginSrc, /on:submit\|preventDefault=\{submit\}/);
  assert.match(loginSrc, /pwEl\?\.focus/);
  assert.match(loginSrc, /onGlobalKey/);
  assert.doesNotMatch(
    loginSrc,
    /session\.set\(\{\s*username:/,
    'Login.svelte must not overwrite session.readOnly set inside ubus.login()'
  );
});

test('PasswordInput, ReloginModal, Modal, ChangesBar, and DeviceDrawer support Enter/Escape & focus recovery', () => {
  const pwSrc = read('src/components/PasswordInput.svelte');
  assert.match(pwSrc, /export function focus\(/);
  assert.match(pwSrc, /inputEl\?\.focus/);

  const rlSrc = read('src/components/ReloginModal.svelte');
  assert.match(rlSrc, /pwComp\?\.focus\(\)/);
  assert.match(rlSrc, /on:submit\|preventDefault=\{submit\}/);

  const modalSrc = read('src/components/Modal.svelte');
  assert.match(modalSrc, /e\.key === 'Enter'/);
  assert.match(modalSrc, /e\.key === 'Escape'/);
  assert.match(modalSrc, /target\?\.focus/);

  const changesSrc = read('src/components/ChangesBar.svelte');
  assert.match(changesSrc, /e\.key === 'Escape'/);

  const drawerSrc = read('src/components/DeviceDrawer.svelte');
  assert.match(drawerSrc, /id="dr-name"[^>]*on:keydown/);
  assert.match(drawerSrc, /id="dr-ip"[^>]*on:keydown/);
});

test('Responsive mobile layout, status chips, and QoL polish across app.css and screens', () => {
  const css = read('src/app.css');
  assert.match(css, /\.topbar \.pill\{display:none\}/);
  assert.match(css, /\.seg:not\(\.seg-inline\)\{justify-content:flex-start;flex-wrap:nowrap;overflow-x:auto/);
  assert.match(css, /\.unsaved-bar\{[^}]*max-width:calc\(100vw - 24px\)/);
  assert.match(css, /minmax\(min\(280px,100%\),1fr\)/);

  const tsSrc = read('src/screens/Tailscale.svelte');
  assert.match(tsSrc, /running:\s*'st-ok'/);
  assert.match(tsSrc, /stopped:\s*'st-paused'/);
  assert.match(tsSrc, /ro-box/);

  const dmzSrc = read('src/screens/Dmz.svelte');
  assert.match(dmzSrc, /statechip/);
  assert.match(dmzSrc, /ro-box/);
  assert.doesNotMatch(dmzSrc, /class="pill"/);

  const docSrc = read('src/screens/Doctor.svelte');
  assert.match(docSrc, /chipClass/);
  assert.match(docSrc, /doc-row/);

  assert.match(read('src/screens/Firmware.svelte'), /ro-box/);
  assert.match(read('src/screens/SetupWizard.svelte'), /ro-box/);
  assert.match(read('src/screens/Devices.svelte'), /@media \(max-width: 760px\)/);
  assert.match(read('src/screens/ParentalControls.svelte'), /pc-devlist/);
  assert.match(read('src/screens/Ddns.svelte'), /devrow2/);
  assert.match(read('src/screens/TrafficMonitor.svelte'), /on:pointermove/);
  assert.match(read('src/screens/Leds.svelte'), /minmax\(min\(260px, 100%\), 1fr\)/);
  assert.match(read('src/screens/Leds.svelte'), /statechip/);

  assert.match(css, /\.mcard-list\{display:none\}/);
  assert.match(css, /\.tbl-desktop\{display:none !important\}/);

  const swSrc = read('src/components/SegmentWizard.svelte');
  assert.match(swSrc, /PRESET_VISUAL/);
  assert.match(swSrc, /ro-box/);
  assert.match(swSrc, /@media \(max-width: 560px\)/);

  assert.match(read('src/components/SegmentPortMap.svelte'), /background: var\(--accent\)/);
  assert.match(read('src/components/SegmentMigrationModal.svelte'), /ro-box/);
  assert.match(read('src/screens/Segments.svelte'), /seg-preset-lbl/);

  for (const mdl of ['src/components/Modal.svelte', 'src/components/ConfirmApply.svelte', 'src/components/UnsavedModal.svelte', 'src/components/ChangesBar.svelte', 'src/components/ReloginModal.svelte']) {
    const src = read(mdl);
    assert.match(src, /@media \(max-width: 520px\)/, `${mdl} should support narrow mobile layout`);
  }
  assert.match(read('src/components/DeviceDrawer.svelte'), /@media \(max-width: 400px\)/);

  for (const scr of ['src/screens/Lan.svelte', 'src/screens/Firewall.svelte', 'src/screens/Upnp.svelte', 'src/screens/Services.svelte', 'src/screens/Software.svelte', 'src/screens/TrafficMonitor.svelte', 'src/screens/UsageHistory.svelte', 'src/screens/ChannelScanner.svelte']) {
    const src = read(scr);
    assert.match(src, /tbl-desktop/, `${scr} should hide desktop table on mobile`);
    assert.match(src, /mcard-list/, `${scr} should provide mobile card list`);
  }

  assert.match(read('src/screens/DualWan.svelte'), /ro-box/);
  assert.match(read('src/screens/Ipv6.svelte'), /devrow2/);
  assert.match(read('src/screens/PortForwarding.svelte'), /statechip/);
  assert.match(read('src/screens/UsbApps.svelte'), /statechip st-ok">Mounted/);
  assert.match(read('src/screens/AccessPoint.svelte'), /hcard-ic tone-good/);
  assert.match(read('src/screens/GuestNetwork.svelte'), /master-toggle-card/);
  assert.match(read('src/screens/GuestNetwork.svelte'), /hcard-ic tone-good/);
  assert.match(read('src/screens/IotNetwork.svelte'), /master-toggle-card/);
  assert.match(read('src/screens/IotNetwork.svelte'), /hcard-ic tone-warn/);
  assert.doesNotMatch(read('src/screens/GuestNetwork.svelte'), /<div class="panel-h">\s*<div[^>]*>\s*<span class="hcard-ic tone-good"/);
  assert.doesNotMatch(read('src/screens/IotNetwork.svelte'), /<div class="panel-h">\s*<div[^>]*>\s*<span class="hcard-ic tone-warn"/);
  assert.match(read('src/screens/Administration.svelte'), /ro-box/);

  const sidebarSrc = read('src/components/Sidebar.svelte');
  const cmdSrc = read('src/components/CommandPalette.svelte');
  const navSrc = read('src/lib/nav.ts');
  assert.match(sidebarSrc, /nav-ic tone-/);
  assert.match(cmdSrc, /ci tone-/);
  assert.match(cmdSrc, /navToneFor/);
  assert.match(navSrc, /tone:\s*'good'/);
  assert.match(navSrc, /tone:\s*'violet'/);
  assert.match(navSrc, /tone:\s*'warn'/);
  assert.match(navSrc, /tone:\s*'indigo'/);
  assert.match(navSrc, /tone:\s*'teal'/);
  assert.match(navSrc, /tone:\s*'slate'/);
  assert.match(navSrc, /id:\s*'lan'[^}]*icon:\s*'i-lan'/);
  assert.match(navSrc, /id:\s*'segments'[^}]*icon:\s*'i-switch'/);
  assert.match(navSrc, /id:\s*'beacons'[^}]*icon:\s*'i-beacon'/);
  assert.match(read('src/screens/Beacons.svelte'), /Access Point Fleet Control/);
  assert.match(css, /\.sidebar\{[^}]*padding:8px 0 14px/);
  assert.match(css, /\.cmd-in input\{[^}]*min-height:44px/);
  assert.match(read('src/components/Login.svelte'), /auth-mobile-brand/);
  assert.match(css, /\.auth-point-ic/);
  assert.match(css, /\.nav-ic\.tone-cyan/);
  assert.match(css, /\.cmd-item \.ci\.tone-cyan/);
  assert.match(css, /\.page-ic/);
  assert.match(css, /\.statechip\.port-tier\.t-25g/);
  assert.match(css, /\.statechip\.port-tier\.t-10g/);
  assert.match(read('src/lib/uiMotion.ts'), /attachPageHeadIcons/);
  assert.match(read('src/components/Shell.svelte'), /data-page-id=\{activePageId\}/);

  // Landing page mobile responsiveness & credit cleanup
  const siteSrc = read('site/index.html');
  assert.match(siteSrc, /class="table-wrap"/);
  assert.match(siteSrc, /@media \(max-width:600px\)/);
  assert.match(siteSrc, /min-width:0/);
  assert.match(siteSrc, /ic tone-cyan/);
  assert.match(siteSrc, /pkg-grid/);
  assert.doesNotMatch(siteSrc, /Krish Paul/i);

  // Overview device clicks preserve "This Router" panel and open drawer only; ports carry speed tier color + Connected
  const mapSrc = read('src/screens/NetworkMap.svelte');
  assert.doesNotMatch(mapSrc, /selected\s*=\s*c\.id/);
  assert.match(mapSrc, /port-tier \$\{spTier\.cls\}/);
  assert.match(mapSrc, /`\$\{spSpd\} · Connected`/);
  // Console-style gateway summary replaced the six tinted cards; the same facts and links must remain.
  assert.match(mapSrc, /class="gw-panel"/);
  for (const dest of ['wan', 'wireless', 'devices', 'firewall', 'admin', 'speedlog', 'doctor']) {
    assert.match(mapSrc, new RegExp(`go\\('${dest}'\\)`));
  }
  assert.match(mapSrc, /Sessions/);
  assert.match(mapSrc, /Active firewall and NAT network sessions/);
  assert.match(mapSrc, /<dt>WAN IP<\/dt>/);
  assert.match(read('src/screens/Wan.svelte'), /<span class="ro-tag">Public IP<\/span>/);
  assert.match(read('src/lib/mockUbus.ts'), /'192\.168\.0\.210'/);
  assert.match(read('src/components/Help.svelte'), /use:portal/);

  // Mobile Operation Mode stacking & LAN scrollable tab bar
  assert.match(read('src/screens/AccessPoint.svelte'), /@media \(max-width: 720px\)[\s\S]*grid-template-columns:\s*1fr/);
  assert.doesNotMatch(read('src/screens/Lan.svelte'), /class="seg"[^>]*flex-wrap:wrap/);

  // Unified 12-character password placeholder + non-permanent focused floating hint
  const pwSrc2 = read('src/components/PasswordInput.svelte');
  assert.match(pwSrc2, /placeholder\s*=\s*'Minimum 12 characters'/);
  assert.match(pwSrc2, /onfocus=/);
  assert.match(pwSrc2, /onblur=/);
  assert.match(pwSrc2, /position:\s*absolute/);
  assert.doesNotMatch(read('src/screens/Wireless.svelte'), /At least 8 characters/);
  assert.doesNotMatch(read('src/screens/SetupWizard.svelte'), /At least 8 characters/);
  assert.doesNotMatch(read('src/components/SegmentWizard.svelte'), /8\+ characters/);
});
