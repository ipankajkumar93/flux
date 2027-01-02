// UI loading & polish: lazy Shell, screen cache + prefetch, deferred startup work,
// session snapshots, Speed card colour convention (download green / upload blue), phone notification sheet.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readSource, untr } from './helpers/source';
import { cachedScreen, loadScreen, prefetchRoute, registerScreens, _resetScreenCache, type ScreenComponent } from '../src/lib/screenCache';

const read = (p: string) => untr(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));

test('screen cache: one load per screen, synchronous hits afterwards, hub ids prefetch their first tab', async () => {
  _resetScreenCache();
  let loads = 0;
  // Stand-ins: the cache only stores and returns the module's default export.
  const A = { name: 'A' } as unknown as ScreenComponent;
  const W = { name: 'Wireless' } as unknown as ScreenComponent;
  registerScreens({
    devices: async () => { loads++; return { default: A }; },
    'main-wi-fi': async () => { loads++; return { default: W }; }
  });
  assert.equal(cachedScreen('devices'), null);
  const [x, y] = await Promise.all([loadScreen('devices'), loadScreen('devices')]);
  assert.equal(x, A);
  assert.equal(y, A);
  assert.equal(loads, 1, 'concurrent loads are de-duplicated');
  assert.equal(cachedScreen('devices'), A, 'revisit renders synchronously');
  prefetchRoute('wi-fi-mesh'); // first tab of the Wi-Fi hub is "main-wi-fi"
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(cachedScreen('main-wi-fi'), W);
  prefetchRoute('nope');
  await assert.rejects(() => loadScreen('missing'));
  // A failed load is not cached, so Retry can succeed later.
  let fail = true;
  registerScreens({ flaky: async () => { if (fail) throw new Error('offline'); return { default: A }; } });
  await assert.rejects(() => loadScreen('flaky'));
  fail = false;
  assert.equal(await loadScreen('flaky'), A);
});

test('login only needs the small entry; Shell is lazy and prefetched while the form is shown', () => {
  const app = read('src/App.svelte');
  assert.doesNotMatch(app, /import Shell from/);
  assert.match(app, /import\('\.\/components\/Shell\.svelte'\)/);
  assert.match(app, /else prefetchShell\(\);/);
  assert.match(app, /\{:catch\}[\s\S]*could not load/i, 'chunk failure shows a recoverable message');
});

test('Shell defers background work and uses LazyScreen; nav + hub tabs prefetch on intent', () => {
  const shell = read('src/components/Shell.svelte');
  assert.match(shell, /deferredStart = whenSettled\(\(\) => \{[\s\S]*startAutoUpdateLoop\(\)[\s\S]*startFleetAudit\(\)/);
  assert.match(shell, /deferredStart\?\.\(\);/, 'cancelled on destroy');
  assert.match(shell, /<LazyScreen id=\{\$route\} loader=\{screenLoader\} \/>/);
  // Hub tab changes close it too, and the Device Inspector closes with it.
  assert.match(shell, /const \[r, tab\] = \[\$route, \[\$routeTab, \$subPath\]\];\s*untrack\(\(\) => closeDrawerOn\(r, tab\)\);/);
  assert.match(
    shell,
    /function closeDrawerOn\(_route: unknown, _tab: unknown\) \{\s*sidebarOpen = false;\s*inspectedDeviceMac\.set\(null\);/,
    'drawer + device inspector close on navigation and tab change'
  );
  assert.match(shell, /alerts: \(\) => import\('\.\.\/screens\/Alerts\.svelte'\)/, 'Alerts has its own tab');
  assert.match(read('src/screens/Hub.svelte'), /<LazyScreen id=\{activeTab\} \{loader\} \/>/);
  for (const f of ['src/components/Sidebar.svelte', 'src/screens/Hub.svelte']) {
    const s = read(f);
    assert.match(s, /onpointerenter=\{\(\) => prefetchRoute\(/, f);
    assert.match(s, /ontouchstart=\{\(\) => prefetchRoute\(/, f);
  }
  const lazy = read('src/components/LazyScreen.svelte');
  assert.match(lazy, /<h1>\{\$pageMeta\.title\}<\/h1>[\s\S]*<Loading at="\{placeNow\(\)\}:page" \/>/, 'the title and the size of the page while its code comes');
  assert.match(read('src/app.css'), /animation:loading-in var\(--move\) ease-out \.1s backwards/, 'a quick answer never shows it');
  assert.match(lazy, /failure === 'updated' \? 'Reload' : 'Retry'/);
  assert.match(lazy, /guardNavigation\(\(\) => location\.reload\(\)\)/, 'Retry after a failed module reloads (unsaved edits guarded)');
});

test('Overview renders its last session snapshot instantly, cleared on logout', () => {
  // Devices: tests/devices-page.test.ts.
  for (const f of ['src/screens/NetworkMap.svelte']) {
    const s = readSource(f);
    assert.match(s, /<script lang="ts" (context="module"|module)>/, f);
    assert.match(s, /_registerLogoutHook\(\(\) => \{\s*\w+Snapshot = null;\s*\}\)/, f);
    assert.match(s, /SNAPSHOT_MAX_AGE_MS = 5 \* 60_000/, f);
  }
  assert.match(read('src/screens/Devices.svelte'), /loading = false;\s*void load\(true\);/, 'silent background refresh');
});

test('Speed card: download green / upload blue everywhere, arrow readings, larger series drawn behind', () => {
  const css = read('src/app.css');
  assert.match(css, /--rate-down:var\(--good\); --rate-up:var\(--accent\);/, 'one shared colour convention');
  // U-X1: download figures use the AA text variant of the same green.
  assert.match(css, /--rate-down-text:var\(--good-text\);/);
  assert.match(css, /\.hcard-stat\.down \.sv\{color:var\(--rate-down-text\)\}/);
  assert.match(css, /\.rate\.down\{--rc:var\(--rate-down\)\}/);
  assert.match(css, /\.rate\.up\{--rc:var\(--rate-up\)\}/);
  assert.match(css, /\.sr-only\{/);
  const nm = readSource('src/screens/NetworkMap.svelte');
  assert.match(nm, /<span class="rate-ic" aria-hidden="true">↓<\/span>\s*<span class="sr-only">Download<\/span>/, 'arrow + screen-reader label');
  assert.match(nm, /<span class="rate-ic" aria-hidden="true">↑<\/span>\s*<span class="sr-only">Upload<\/span>/);
  assert.doesNotMatch(nm, /class="hcard-split"/, 'word-label stat boxes replaced on Overview');
  assert.match(nm, /<span class="lt-tag">Last test<\/span>/);
  assert.match(nm, /function speedTestAgo\(ts: number[,)]/);
  const g = readSource('src/components/WanSpeedGraph.svelte');
  assert.match(g, /down: cs\.getPropertyValue\('--rate-down'\)/);
  assert.match(g, /up: cs\.getPropertyValue\('--rate-up'\)/);
  assert.match(g, /const H = 92;/, 'graph got the reclaimed height');
  assert.match(g, /height: 92px;/, 'CSS box matches canvas height');
  assert.match(g, /if \(sumU > sumD\) \{\s*ul\(\);\s*dl\(\);\s*\} else \{\s*dl\(\);\s*ul\(\);\s*\}/);
  const tm = readSource('src/screens/TrafficMonitor.svelte');
  assert.match(tm, /series\(dispDown, css\('--rate-down'\)/, 'Live Monitor download green');
  assert.match(tm, /series\(dispUp, css\('--rate-up'\)/, 'Live Monitor upload blue');
  assert.match(tm, /<span class="ar-badge down" aria-hidden="true">↓<\/span> \{isWan \? 'Download'/, 'Live Monitor green down arrow');
  assert.match(tm, /<span class="ar-badge up" aria-hidden="true">↑<\/span> \{isWan \? 'Upload'/, 'Live Monitor blue up arrow');
  assert.match(tm, /<span class="ar down" aria-hidden="true">↓<\/span><span class="sr-only">Received<\/span>/);
  assert.match(css, /\.ar-badge\.down\{background:var\(--rate-down\)\}/);
  assert.match(css, /\.ar-badge\.up\{background:var\(--rate-up\)\}/);
  const su = readSource('src/components/RateBars.svelte');
  assert.match(su, /\.rb-bars i\.dn \{\s*background: var\(--rate-down\);\s*\}/);
  assert.match(su, /\.rb-bars i\.up \{\s*background: var\(--rate-up\);\s*\}/);
});

test('phone: notification panel is a full-width sheet; top-bar icon buttons cannot shrink', () => {
  const tb = readSource('src/components/Topbar.svelte');
  assert.match(tb, /@media \(max-width: 640px\) \{\s*\.notif-pop \{\s*position: fixed;[\s\S]*?left: 10px;\s*right: 10px;/);
  assert.match(tb, /class="tbtn tb-logout"[^>]*aria-label="Logout"/);
  const css = read('src/app.css');
  assert.match(css, /\.icbtn\{width:36px;padding:0;justify-content:center;flex:0 0 36px\}/);
  assert.match(css, /\.topbar \.tb-logout \.tb-label\{display:none\}/);
});
