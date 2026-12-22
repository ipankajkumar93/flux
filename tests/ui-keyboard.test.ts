import test from 'node:test';
import assert from 'node:assert/strict';
import { readSource } from './helpers/source';

function read(rel: string): string {
  return readSource(rel);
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
  assert.match(drawerSrc, /id="dr-name"[^<]*?on:?keydown=/);
  assert.match(drawerSrc, /id="dr-ip"[^<]*?on:?keydown=/);
});

test('Responsive mobile layout, status chips, and QoL polish across app.css and screens', () => {
  const css = read('src/app.css');
  assert.match(css, /\.topbar \.pill\{display:none\}/);
  assert.match(css, /\.seg:not\(\.seg-inline\)\{justify-content:flex-start;flex-wrap:nowrap;overflow-x:auto/);
  assert.match(css, /\.unsaved-bar\{[^}]*max-width:calc\(100vw - 24px\)/);
  assert.match(css, /minmax\(min\(280px,100%\),1fr\)/);
  assert.match(css, /\.nav-ic\{[^}]*#fcfbf8[^}]*color:#1f56c9/);
  assert.match(css, /\.hcard-ic\.tone-good[^}]*#fcfbf8[^}]*color:#1f9d55/);
  assert.match(css, /\.devicon\{[^}]*background:#efeae0/);
  assert.match(css, /\.cname \.mi\{[^}]*background:#efeae0/);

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
  const wizSrc = read('src/screens/SetupWizard.svelte');
  assert.match(wizSrc, /ro-box/);
  assert.match(wizSrc, /loadCountryList/);
  assert.match(wizSrc, /<option value="">Driver default<\/option>/);
  assert.match(wizSrc, /stagePrimarySsidAcrossRadios\([\s\S]*country,\s*(c\.)?radios\)/);
  assert.match(read('src/screens/Devices.svelte'), /@media \(max-width: 760px\)/);
  assert.match(read('src/screens/ParentalControls.svelte'), /pc-devlist/);
  assert.match(read('src/screens/Ddns.svelte'), /devrow2/);
  assert.match(read('src/screens/TrafficMonitor.svelte'), /on:?pointermove/);
  assert.match(readSource('src/screens/Leds.svelte'), /minmax\(min\(260px, 100%\), 1fr\)/);
  assert.match(readSource('src/screens/Leds.svelte'), /statechip/);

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
  assert.match(readSource('src/screens/AccessPoint.svelte'), /hcard-ic tone-good/);
  assert.match(readSource('src/screens/GuestNetwork.svelte'), /master-toggle-card/);
  assert.match(readSource('src/screens/GuestNetwork.svelte'), /hcard-ic tone-good/);
  assert.match(readSource('src/screens/IotNetwork.svelte'), /master-toggle-card/);
  assert.match(readSource('src/screens/IotNetwork.svelte'), /hcard-ic tone-warn/);
  assert.doesNotMatch(readSource('src/screens/GuestNetwork.svelte'), /<div class="panel-h">\s*<div[^>]*>\s*<span class="hcard-ic tone-good"/);
  assert.doesNotMatch(readSource('src/screens/IotNetwork.svelte'), /<div class="panel-h">\s*<div[^>]*>\s*<span class="hcard-ic tone-warn"/);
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
  assert.match(read('src/screens/Beacons.svelte'), /Beacons in network/);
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
  // (redesigned 2026-12-14, U-SITE1): comparison table scrolls horizontally, a phone breakpoint
  // exists, grid tracks can shrink below content width, and no personal name leaks.
  assert.match(siteSrc, /class="table-scroll"/);
  assert.match(siteSrc, /\.table-scroll\{overflow-x:auto/);
  assert.match(siteSrc, /@media \(max-width:760px\)/);
  assert.match(siteSrc, /minmax\(0,1fr\)/);
  assert.doesNotMatch(siteSrc, /Krish Paul/i);

  // Overview device clicks preserve "This Router" panel and open drawer only; ports carry speed tier color + Connected
  const mapSrc = read('src/screens/NetworkMap.svelte');
  assert.doesNotMatch(mapSrc, /selected\s*=\s*c\.id/);
  const rackSrc = read('src/components/PortRack.svelte');
  assert.match(rackSrc, /port-tier \$\{spTier\.cls\}/);
  assert.match(rackSrc, /`\$\{spSpd\} · Connected`/);
  assert.match(mapSrc, /tone-indigo/);
  assert.match(mapSrc, /tone-teal/);
  assert.match(mapSrc, /tone-slate/);
  assert.match(mapSrc, /Active sessions/);
  assert.match(mapSrc, /Active firewall and NAT network sessions/);
  assert.match(mapSrc, /WAN IP: \{wan\.ipv4\}/);
  assert.match(read('src/screens/Wan.svelte'), /<span class="ro-tag">Public IP<\/span>/);
  assert.match(read('src/lib/mockUbus.ts'), /'192\.168\.0\.210'/);
  assert.match(read('src/components/Help.svelte'), /use:portal/);

  // Mobile Operation Mode stacking & LAN scrollable tab bar
  assert.match(readSource('src/screens/AccessPoint.svelte'), /@media \(max-width: 720px\)[\s\S]*grid-template-columns:\s*1fr/);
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

  // UI Consistency & Multi-AP UX Polish contracts
  const toneMatches = [...navSrc.matchAll(/\{\s*id:\s*'[^']+',\s*label:[^}]*tone:\s*'([^']+)'/g)].map((m) => m[1]);
  assert.equal(toneMatches.length, 13, 'Expected 13 top-level sidebar items');
  assert.equal(new Set(toneMatches).size, 13, 'Every top-level sidebar menu item must have a unique tone color');
  assert.match(css, /:root\[data-theme="dark"\] \.logo\{/);
  assert.match(css, /\.btn\.warn\{/);
  assert.match(css, /\.cnt-pill\{/);
  assert.match(css, /\.topo text\.beacon-cnt\{fill:#f8fafc/);

  const devSrc = read('src/screens/Devices.svelte');
  assert.match(devSrc, /apFilters\.includes/);
  assert.match(devSrc, /connFilters\.includes/);
  assert.match(devSrc, /!loading && apFilters\.length/);
  assert.match(devSrc, /name="i-refresh"[^>]*\/>[\s\S]*Refresh/);
  assert.match(devSrc, /nodeKindOf\(/);

  const drawerSrc = read('src/components/DeviceDrawer.svelte');
  assert.match(drawerSrc, /collectFleetSnapshot/);
  // Kick goes to the AP hosting the device, from the drawer and from the Devices table.
  assert.match(drawerSrc, /kickClient\(row\.ifname, row\.mac, clientForAp\(row\.apIp, gatewayIp\)\)/);
  assert.match(devSrc, /kickClient\(r\.ifname, r\.mac, clientForAp\(r\.apIp, gatewayIp\)\)/);
  assert.match(drawerSrc, /AP \/ Node/);
  assert.match(drawerSrc, /getDeviceStatusBadges/);
  assert.match(drawerSrc, /apRoleClass/);

  const pcSrc = read('src/screens/ParentalControls.svelte');
  assert.match(pcSrc, /collectFleetSnapshot/);
  assert.match(pcSrc, /apByMac\[macKey\]/);
  assert.match(pcSrc, /apRoleClass/);

  const tmSrc = read('src/screens/TrafficMonitor.svelte');
  assert.match(tmSrc, /rgba\(22,163,74,\.44\)/); // download fill (green)
  assert.match(tmSrc, /rgba\(37,99,235,\.42\)/); // upload fill (blue)

  const beaconsSrc = read('src/screens/Beacons.svelte');
  assert.match(beaconsSrc, /beacons-master/);
  assert.match(beaconsSrc, /beacon-side/);
  assert.match(beaconsSrc, /showAddRouter/);
  assert.match(beaconsSrc, /beacon-join-pin[\s\S]*i-eye/);
  assert.match(beaconsSrc, /class="btn sm primary"[\s\S]*?Sync now[\s\S]*?>\s*Manage\s*</);

  const detailSrc = read('src/components/ApDetailPage.svelte');
  assert.match(detailSrc, /class="btn sm warn"[\s\S]*?>\s*Reboot\s*</);
  assert.match(detailSrc, /class="btn sm danger"[\s\S]*?>\s*Remove\s*</);
  assert.match(detailSrc, /tab === 'admin'/);
  assert.match(detailSrc, /Sync password with Gateway/);
  assert.match(detailSrc, /\.ap-tabs\s*\{[\s\S]*flex-wrap:\s*nowrap/);
  assert.match(detailSrc, /\.ap-tabs\s*\{[\s\S]*width:\s*100%/);
  assert.match(detailSrc, /Check and Update/);
  assert.match(detailSrc, /Router Features (?:&amp;|&) Apps/);

  const chSrc = readSource('src/screens/ConfigHealth.svelte');
  assert.match(chSrc, /Fix All/);
  assert.match(chSrc, /Sign In All/);
  assert.match(chSrc, /Sign in failed/);
  assert.match(chSrc, /← Back to \{originBeaconName\}/);

  // Dark-mode subtle icon square backgrounds, fixed notif popover footer, smooth Traffic graph, and hub-cnt fill
  assert.match(css, /:root\[data-theme="dark"\] \.hcard-ic,:root\[data-theme="dark"\] \.nav-ic/);
  assert.match(css, /color-mix\(in srgb,currentColor 14%,#141821\)/);
  const topSrc = read('src/components/Topbar.svelte');
  assert.match(topSrc, /notif-scroll/);
  assert.match(topSrc, /notif-foot/);
  assert.match(tmSrc, /quadraticCurveTo/);
  assert.match(tmSrc, /rgba\(22,163,74,\.44\)/); // download fill (green)
  assert.match(mapSrc, /class="hub-cnt"[\s\S]*style="fill:\{h\.color\}"/);
  assert.match(mapSrc, /lg lg-dash[^>]*><\/i> Wireless/);
  assert.match(mapSrc, /const selBeacon = \$derived\(/);
  assert.doesNotMatch(mapSrc, /selectedBeacon\(\)/);
  assert.match(mapSrc, /async function refreshLight[\s\S]*?apply\(d\)/);
  assert.match(mapSrc, /function apply\(d: OverviewData\)[\s\S]*?applyFleetSnap\(d\.fleet\)/);
  assert.match(mapSrc, /apRoleCls/);

  // Fleet Flux updates (Topbar dynamic Bell footer, Sidebar badge, Hub tab badge, Beacons chips, Software Fleet table) + TrafficMonitor stability
  assert.match(topSrc, /pendingUpdateSummary/);
  assert.match(topSrc, /Open Software Updates/);
  assert.match(topSrc, /Open Config Health/);
  assert.match(topSrc, /Fleet Updates/);
  // U-PKG-UPDATES: the badge also counts add-on package updates waiting on this router.
  assert.match(sidebarSrc, /item\.id === 'hub-system' && \$pendingUpdateSummary\.totalCount \+ \$pkgUpdateState\.addons > 0/);
  assert.match(read('src/screens/Hub.svelte'), /hubId === 'hub-system' && t\.id === 'software' && \$pendingUpdateSummary\.totalCount \+ \$pkgUpdateState\.addons > 0/);
  assert.match(beaconsSrc, /Update Beacons \(/);
  // Update chips come from the per-router update map, passed explicitly into the Status column.
  assert.match(beaconsSrc, /updates: updateByIp/);
  assert.match(beaconsSrc, /ctx\.updates\.get\(n\.ip\)/);
  const swPageSrc = read('src/screens/Software.svelte');
  assert.match(swPageSrc, /Fleet Flux updates/);
  assert.match(swPageSrc, /Update All Selected/);
  assert.match(swPageSrc, /class="btn primary"[\s\S]*?>\s*Update Gateway only\s*</);
  assert.match(swPageSrc, /toggleAllPending/);
  assert.match(swPageSrc, /Uncheck all/);
  assert.match(swPageSrc, /Check all/);
  assert.match(swPageSrc, /Update Gateway only/);
  assert.match(swPageSrc, /Skip unsigned-in (?:&amp;|&) Update Reachable/);
  assert.match(tmSrc, /dt < 0\.35/);
  assert.match(tmSrc, /hasDrawnInitial = hasData/);

  // One router-kind badge across Devices, drawer, Parental, Overview, Software, Health, Beacons & Mesh plugin
  assert.match(css, /\.node-badge\{/);
  assert.match(css, /--node-gw:var\(--accent\);--node-adopt:#1f9d55;--node-mon:#c77414/);
  assert.match(devSrc, /\.conn-pill\[class\*='node-'\]/);
  assert.match(mapSrc, /apRoleClass\(/);
  assert.match(swPageSrc, /nodeBadge\(nodeKindOf\(r\.role, r\.role\)\)/);
  assert.match(chSrc, /nodeBadge\(nodeKindOf\(r\.role, r\.role\)\)/);
  assert.match(beaconsSrc, /nodeBadge\(nodeKindOf\(node\.role, node\.mode\)\)/);
  assert.match(read('public/plugins/mesh/mesh.js'), /class="node-badge node-\$\{kind\}"/);

  // Entire device rows in Devices and Overview Connected Devices open DeviceDrawer unless clicking controls
  assert.match(devSrc, /handleDeviceRowClick/);
  assert.doesNotMatch(devSrc, /<td[^>]*dev-td-(ap|conn|ip|block|act)[^>]*stopPropagation/);
  assert.match(mapSrc, /<tr class:sel=\{\$inspectedDeviceMac\?\.toUpperCase\(\) === macKey\} onclick=\{\(\) => inspectedDeviceMac\.set\(c\.mac\)\}>/);

  // Beacons documentation in README & marketing landing page
  const readmeSrc = read('README.md');
  assert.match(readmeSrc, /## Beacons & Multi-AP Fleet/);
  assert.match(readmeSrc, /Adopted AP/);
  assert.match(readmeSrc, /Monitored AP/);
  assert.match(siteSrc, /id="beacons"/);
  assert.match(siteSrc, /Adopted<\/b> access points/);
  assert.match(siteSrc, /Monitored<\/b> routers/);
  assert.match(siteSrc, /Config Health/);

  // Beacons Add another router ordering (Join code above PIN, both readonly) & Join an existing mesh side-by-side Paste buttons + agent/offline/password sync
  const addCodeIdx = beaconsSrc.indexOf('id="beacon-join-code"');
  const addPinIdx = beaconsSrc.indexOf('id="beacon-pair-pin"');
  assert.ok(addCodeIdx > 0 && addPinIdx > addCodeIdx, 'Join code should be above Pairing PIN in Add another router');
  assert.doesNotMatch(beaconsSrc, /paste-box/);
  assert.match(beaconsSrc, /id="beacon-join-input"[\s\S]*?pasteFromClipboard\('code'\)/);
  assert.match(beaconsSrc, /id="beacon-join-pin"[\s\S]*?pasteFromClipboard\('pin'\)/);
  assert.match(beaconsSrc, /let isAgent = \$derived\(meshStatus\?\.role === 'agent'\)/);
  assert.match(beaconsSrc, /node\.online === false[\s\S]*?>Offline</);
  assert.match(beaconsSrc, /30_000/);
  assert.match(beaconsSrc, /load\(true,\s*true\)/);
  assert.match(beaconsSrc, /enrichLivePeerHostnames/);
  assert.match(beaconsSrc, /didInitialDeepScan/);
  assert.match(mapSrc, /const refreshNodes = kind === 'manual' \|\| fullNodeScan;/);
  assert.match(mapSrc, /collectFleetSnapshot\(\{ refreshNodes \}\)/);
  assert.match(beaconsSrc, /Sync router login password with Gateway/);
  assert.match(beaconsSrc, /removeRestoreSnapshot = false/);

  // Login Beacons copy + ConfigHealth Svelte 5 safe PasswordInput prop + beaconSession crisp auth error
  assert.match(read('src/components/Login.svelte'), /Beacons:<\/b>\s*Entire AP fleet control from your Gateway/);
  assert.doesNotMatch(chSrc, /bind:value=\{(passphraseById\[|passphrase\})/);
  assert.match(chSrc, /value=\{passphrase \?\? ''\}/);
  assert.match(read('src/lib/beaconSession.ts'), /Invalid username or password\./);

  // Bugfix & isolation behavior contracts
  const apDetailSrc = read('src/components/ApDetailPage.svelte');
  assert.doesNotMatch(apDetailSrc, /setRadioChannel\(/, 'ApDetailPage must not stack setRadioChannel() before saveWireless()');
  assert.match(apDetailSrc, /radioOnly:\s*true/);
  assert.match(apDetailSrc, /Managed by Gateway/);
  assert.match(apDetailSrc, /Guest Wi-Fi/);
  assert.match(apDetailSrc, /IoT Wi-Fi/);
  assert.match(apDetailSrc, /flux\.mesh', 'set_mode'/);

  const wlSrc = read('src/screens/Wireless.svelte');
  assert.match(wlSrc, /managedByGateway/);
  assert.match(wlSrc, /Managed by Gateway/);

  const apScreenSrc = readSource('src/screens/AccessPoint.svelte');
  assert.doesNotMatch(apScreenSrc, /Match Gateway Wi-Fi/, 'Wired Access Point screen should not expose Wi-Fi details card');

  assert.match(chSrc, /routers\.length > 1 \? 'Rescan Fleet' : 'Rescan'/);
  assert.doesNotMatch(devSrc, /Refreshing…/);
  assert.match(devSrc, /class:spinning=\{refreshing\}/);

  // Additional bugfix & 25.12.6 PR port contracts
  assert.match(apDetailSrc, /fetchIsolatedBeaconClients/);
  assert.match(apDetailSrc, /All Bands/);
  assert.match(apDetailSrc, /addSharedSsidAcrossRadios/);
  assert.match(apDetailSrc, /Checking package feed for Flux updates/);
  assert.match(apDetailSrc, /applyWiredAp\([\s\S]*startRollbackConfirm/);
  // Parental Controls lists the fleet's devices (every AP) whenever the fleet snapshot is available.
  assert.match(read('src/screens/ParentalControls.svelte'), /const \[cList, devs\] = snap\s*\?\s*\[snap\.devices\.filter/);
  assert.match(beaconsSrc, /wrapJoinCodeFm4/);
  assert.doesNotMatch(beaconsSrc, /wrapJoinCodeWithGatewayPw\(/);
  assert.match(beaconsSrc, /unwrapJoinCodeEnvelope/);
  assert.match(read('src/screens/Lan.svelte'), /Review LAN changes/);
  assert.match(read('src/screens/PortForwarding.svelte'), /Review port forward changes/);
  assert.match(read('src/screens/PortForwarding.svelte'), /Delete port forward\?/);
  assert.match(read('src/screens/Administration.svelte'), /\/www\/cgi-bin\/luci/);
  assert.match(read('src/screens/Services.svelte'), /s\.noBackgroundTask \? 'Applied'/);
  assert.match(mapSrc, /fw-ellipsis/);

  // 30s Beacons poll & unified AutoRefreshBadge indicator across all auto-refreshing views
  assert.match(css, /\.ar-pill/);
  assert.match(css, /\.ar-dot/);
  assert.match(read('src/components/AutoRefreshBadge.svelte'), /-refreshes every/);
  for (const rel of ['src/screens/Beacons.svelte', 'src/screens/NetworkMap.svelte', 'src/screens/Devices.svelte', 'src/screens/TrafficMonitor.svelte', 'src/screens/SystemLog.svelte']) {
    assert.match(read(rel), /AutoRefreshBadge/, `${rel} must render unified AutoRefreshBadge indicator`);
  }
  assert.match(read('src/components/Topbar.svelte'), /auto-refreshes every 5s/);
});
