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
  assert.match(read('src/screens/Leds.svelte'), /minmax\(min\(300px, 100%\), 1fr\)/);

  const sidebarSrc = read('src/components/Sidebar.svelte');
  const navSrc = read('src/lib/nav.ts');
  assert.match(sidebarSrc, /nav-ic tone-/);
  assert.match(navSrc, /tone:\s*'good'/);
  assert.match(navSrc, /tone:\s*'violet'/);
  assert.match(navSrc, /tone:\s*'warn'/);
  assert.match(css, /\.nav-ic\.tone-cyan/);
});
