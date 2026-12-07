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
