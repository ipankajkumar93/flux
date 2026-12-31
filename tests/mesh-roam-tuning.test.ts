// U-MESH-ROAM (approved plan AUDIT/PLAN-MESH-ROAMING.md): Mesh Wi-Fi roaming tuning. Each knob has 3 presets + a
// Custom value: move-to-stronger-router margin (signal_diff_threshold, parent Seamless roaming), 5 GHz steering level
// (band_steering_min_snr + band_steering_interval, parent Band Steering), Roaming assistant level, and how firmly
// devices are moved (aggressiveness). The Gateway's values travel to Adopted APs with the Wi-Fi profile; older setups
// keep their exact profile revision.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { computeProfileRev, steeringFromUsteer, type JoinV3Ssid } from '../src/lib/meshCrypto';
import { KNOBS, parseKnob, tuningFromUsteer, usteerValues } from '../public/plugins/mesh/mesh.js';

const MESH = readFileSync('openwrt/files-mesh/usr/libexec/rpcd/flux.mesh', 'utf8');

test('presets and defaults are the approved ones', () => {
  assert.deepEqual(KNOBS.diff.presets, [5, 8, 12]);
  assert.equal(KNOBS.diff.def, 8);
  assert.deepEqual(KNOBS.band.presets, [-70, -65, -60]);
  assert.equal(KNOBS.band.def, -65);
  assert.deepEqual(KNOBS.assist.presets, [-80, -75, -70]);
  assert.equal(KNOBS.assist.def, -75);
  assert.deepEqual(KNOBS.aggr.presets, [1, 2, 3]);
  assert.equal(KNOBS.aggr.def, 1);
});

test('Custom values: whole numbers inside the range only', () => {
  assert.equal(parseKnob('diff', '15'), 15);
  assert.equal(parseKnob('diff', '3'), 3);
  assert.equal(parseKnob('diff', '2'), null);
  assert.equal(parseKnob('diff', '31'), null);
  assert.equal(parseKnob('diff', '7.5'), null);
  assert.equal(parseKnob('diff', ''), null);
  assert.equal(parseKnob('diff', '8; reboot'), null);
  assert.equal(parseKnob('band', '-85'), -85);
  assert.equal(parseKnob('band', '-86'), null);
  assert.equal(parseKnob('band', '-39'), null);
  assert.equal(parseKnob('assist', '-72'), -72);
  assert.equal(parseKnob('assist', '-91'), null);
  assert.equal(parseKnob('aggr', '0'), 0);
  assert.equal(parseKnob('aggr', '4'), 4);
  assert.equal(parseKnob('aggr', '5'), null);
});

test('page state -> usteer: each parent off removes its effect; values are exact', () => {
  const on: Record<string, string> = usteerValues({ roamingOn: true, bandSteering: true, roamAssist: '-72', tune: { diff: 15, band: -62, aggr: 2 } });
  assert.equal(on.signal_diff_threshold, '15');
  assert.equal(on.band_steering_min_snr, '-62');
  assert.equal(on.band_steering_interval, undefined, 'on = usteer default 30 s: not written (removed by the save)');
  assert.equal(on.assoc_steering, '0', 'HW-156: nobody is refused at the door');
  assert.equal(on.aggressiveness, '2');
  assert.deepEqual([on.min_snr, on.roam_trigger_snr, on.roam_scan_snr, on.min_snr_kick_delay], ['0', '-67', '-62', '0'], 'HW-163: asked to move, never thrown out');

  const off: Record<string, string> = usteerValues({ roamingOn: false, bandSteering: false, roamAssist: 'off', tune: { diff: 15, band: -62, aggr: 1 } });
  assert.equal(off.signal_diff_threshold, '0', 'Seamless roaming off: no signal-based move');
  assert.equal(off.band_steering_interval, '0', 'Band Steering off: usteer band steering really off');
  assert.equal(off.band_steering_min_snr, '-62', 'the 5 GHz level is kept for next time');
  assert.deepEqual([off.min_snr, off.roam_trigger_snr, off.roam_scan_snr, off.min_snr_kick_delay], ['0', '0', '0', '0']);
  assert.equal(off.aggressiveness, '1');

  const junk = usteerValues({ roamingOn: true, bandSteering: true, roamAssist: '-75', tune: { diff: 99, band: 5, aggr: 9 } });
  assert.deepEqual([junk.signal_diff_threshold, junk.band_steering_min_snr, junk.aggressiveness], ['8', '-65', '1'], 'invalid -> defaults');
});

test('usteer -> page: exact saved values; unset firmness shows usteer\'s own default (Firm)', () => {
  assert.deepEqual(tuningFromUsteer({}), { diff: 8, band: -65, aggr: 3 });
  assert.deepEqual(tuningFromUsteer({ signal_diff_threshold: '15', band_steering_min_snr: '-62', aggressiveness: '1' }), { diff: 15, band: -62, aggr: 1 });
  assert.deepEqual(tuningFromUsteer({ signal_diff_threshold: '0', aggressiveness: '0' }), { diff: 8, band: -65, aggr: 0 });
});

const SSIDS: JoinV3Ssid[] = [{ ssid: 'Home', enc: 'sae-mixed', key: 'k', band: '2g', hidden: false, isolate: false, roaming: true }];
const LEGACY = { load_balancing_threshold: '1', band_steering_threshold: '5', min_snr: '-75', signal_diff_threshold: '8' };

test('profile: older setups keep their revision; tuning changes mark APs Out of sync', () => {
  const legacy = steeringFromUsteer(LEGACY);
  assert.deepEqual(legacy, { band_steering: true, roam_assist: '-75' }, 'no aggressiveness yet: the pre-tuning shape');
  assert.equal(computeProfileRev('IN', SSIDS, legacy), computeProfileRev('IN', SSIDS, { band_steering: true, roam_assist: '-75' }));

  const tuned = steeringFromUsteer({ ...LEGACY, min_snr: '-72', aggressiveness: '1', band_steering_min_snr: '-62', band_steering_interval: '30000' });
  assert.deepEqual(tuned, { band_steering: true, roam_assist: '-72', tune: { diff: 8, band_min: -62, aggr: 1 } }, 'exact, never rounded');
  const r1 = computeProfileRev('IN', SSIDS, tuned);
  assert.notEqual(r1, computeProfileRev('IN', SSIDS, legacy));
  assert.notEqual(r1, computeProfileRev('IN', SSIDS, { ...tuned, tune: { diff: 12, band_min: -62, aggr: 1 } }));
  assert.notEqual(r1, computeProfileRev('IN', SSIDS, { ...tuned, tune: { diff: 8, band_min: -62, aggr: 2 } }));
  assert.equal(steeringFromUsteer({ ...LEGACY, aggressiveness: '1', band_steering_interval: '0' }).band_steering, false, 'interval 0 = off');
});

const IMAGE = 'ghcr.io/openwrt/rootfs:x86_64-25.12.7';
const podman = spawnSync('podman', ['image', 'exists', IMAGE]).status === 0;
const SKIP = { skip: !podman && 'podman + OpenWrt rootfs image not available' };

/** Runs a script in the 25.12.7 rootfs (real ucode + uci). */
function inRootfs(files: Record<string, string>, script: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-roam-'));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  writeFileSync(join(dir, 'run.sh'), script);
  return execFileSync('podman', ['run', '--rm', '-v', `${dir}:/w:Z`, IMAGE, 'sh', '/w/run.sh'], { encoding: 'utf8', timeout: 120_000 });
}
const usteerCfg = (opts: Record<string, string>) =>
  `config usteer 's1'\n${Object.entries(opts).map(([k, v]) => `\toption ${k} '${v}'`).join('\n')}\n`;

test('backend parity: flux.mesh builds the same steering object, in the same key order, as meshCrypto.ts', SKIP, () => {
  const block = MESH.slice(MESH.indexOf('\t\tlet steering = null;'), MESH.indexOf('\t\tlet norm = map(ssids'));
  assert.ok(block.includes('tune: {'), 'the tuning is in the profile');
  const cases: Record<string, string>[] = [
    LEGACY,
    { ...LEGACY, min_snr: '-72', aggressiveness: '1', band_steering_min_snr: '-62', band_steering_interval: '30000' },
    { load_balancing_threshold: '0', band_steering_threshold: '0', min_snr: '0', signal_diff_threshold: '0', aggressiveness: '2', band_steering_interval: '0' },
    { ...LEGACY, min_snr: '0', roam_trigger_snr: '-70' },
    { ...LEGACY, min_snr: '0', roam_trigger_snr: '-67', aggressiveness: '1' },
    { ...LEGACY, min_snr: '-72', roam_trigger_snr: '-67', aggressiveness: '1' }
  ];
  const files: Record<string, string> = { 'steer.uc': `import { cursor } from "uci";\nlet c = cursor();\n${block}\nprint(sprintf("%J", { steering: steering }), "\\n");\n` };
  let script = 'set -e\n';
  cases.forEach((c, i) => {
    files[`u${i}`] = usteerCfg(c);
    script += `cp /w/u${i} /etc/config/usteer; ucode /w/steer.uc\n`;
  });
  const lines = inRootfs(files, script).trim().split('\n');
  assert.equal(lines.length, cases.length);
  cases.forEach((c, i) => {
    const ts = steeringFromUsteer(c);
    assert.deepEqual(JSON.parse(lines[i]!).steering, ts, `case ${i}`);
    // Same key order (ucode's %J only adds spaces; profile_rev comes from flux.mesh, see TECH_DEBT U-MESH-ROAM).
    assert.deepEqual(Object.keys(JSON.parse(lines[i]!).steering), Object.keys(ts), `case ${i}: key order`);
  });
});

function applyOnAp(payload: unknown, start: Record<string, string>): Record<string, string> {
  const fn = /^_apply_payload_steering\(\) \{[\s\S]*?^\}/m.exec(MESH)?.[0];
  assert.ok(fn);
  const out = inRootfs(
    { usteer: usteerCfg(start), 'p.json': JSON.stringify(payload), 'fn.sh': fn.replace('[ -x /etc/init.d/usteer ] || return 0', ':') },
    `set -e
cp /w/usteer /etc/config/usteer
_usteer_section() { echo s1; }
_apply_default_steering() { :; }
. /w/fn.sh
_apply_payload_steering "$(cat /w/p.json)"
uci -q show usteer.s1 | sed -n "s/^usteer\\.s1\\.\\([a-z_]*\\)='\\(.*\\)'$/\\1=\\2/p"
`
  );
  return Object.fromEntries(out.trim().split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
}

test('Adopted AP applies the Gateway tuning exactly (real ucode + uci)', SKIP, () => {
  const a = applyOnAp({ steering: { band_steering: true, roam_assist: '-72', tune: { diff: 15, band_min: -62, aggr: 2 } } }, { min_snr: '-75' });
  assert.deepEqual(
    [a.signal_diff_threshold, a.band_steering_min_snr, a.aggressiveness, a.band_steering_interval, a.min_snr, a.roam_trigger_snr, a.roam_scan_snr, a.assoc_steering],
    ['15', '-62', '2', undefined, '0', '-67', '-62', '0']
  );
  const back = applyOnAp({ steering: { band_steering: true, roam_assist: '-75', tune: { diff: 8, band_min: -65, aggr: 1 } } }, { band_steering_interval: '0' });
  assert.equal(back.band_steering_interval, undefined, 'Band Steering on again: the 0 is removed (usteer default)');
  const off = applyOnAp({ steering: { band_steering: false, roam_assist: 'off', tune: { diff: 0, band_min: -65, aggr: 1 } } }, { min_snr: '-75' });
  assert.deepEqual([off.signal_diff_threshold, off.band_steering_interval, off.min_snr, off.assoc_steering, off.aggressiveness], ['0', '0', '0', '0', '1']);
  const legacy = applyOnAp({ steering: { band_steering: true, roam_assist: '-75' } }, {});
  assert.deepEqual([legacy.signal_diff_threshold, legacy.band_steering_min_snr, legacy.roam_trigger_snr, legacy.min_snr, legacy.aggressiveness], ['8', '-65', '-70', '0', undefined], 'older Gateway: as before');
});

test('HW-156: no way of Flux lets usteer refuse a device at the door, and an update corrects it', () => {
  assert.doesNotMatch(MESH, /assoc_steering='1'/);
  for (const bandSteering of [true, false])
    assert.equal((usteerValues({ roamingOn: true, bandSteering, roamAssist: '-75', tune: {} }) as Record<string, string>).assoc_steering, '0');
  const update = readFileSync('openwrt/files-mesh/etc/uci-defaults/92-flux-mesh', 'utf8');
  const [fix, start] = [update.indexOf("assoc_steering='0'"), update.indexOf('/etc/init.d/usteer restart')];
  assert.ok(fix > 0 && fix < start, 'before the service starts again');
});

test('HW-163: an update stops throwing out weak devices and keeps the level; the owner\'s own limit stays', SKIP, () => {
  const update = readFileSync('openwrt/files-mesh/etc/uci-defaults/92-flux-mesh', 'utf8');
  const [from, to] = [update.indexOf('\tweak="$('), update.indexOf('\tif [ -x /etc/init.d/dawn ]')];
  assert.ok(from > 0 && from < to && to < update.indexOf('/etc/init.d/usteer restart'), 'before the service starts again');
  const starts: Record<string, string>[] = [
    { min_snr: '-75', roam_trigger_snr: '-70', roam_scan_snr: '-65', min_snr_kick_delay: '5000' },
    { min_snr: '-85', roam_trigger_snr: '-70', min_snr_kick_delay: '3000' }, // set in LuCI
    { min_snr: '0', roam_trigger_snr: '0' },
    { roam_trigger_snr: '-70' }
  ];
  const files: Record<string, string> = { 'fix.sh': update.slice(from, to) };
  let script = '';
  starts.forEach((s, i) => {
    files[`u${i}`] = usteerCfg(s);
    script += `cp /w/u${i} /etc/config/usteer; . /w/fix.sh; . /w/fix.sh; echo $(uci -q get usteer.s1.min_snr) $(uci -q get usteer.s1.roam_trigger_snr) $(uci -q get usteer.s1.min_snr_kick_delay)\n`;
  });
  assert.deepEqual(inRootfs(files, script).trim().split('\n'), ['0 -70 0', '-85 -70 3000', '0 0', '-70']);
  assert.equal(steeringFromUsteer({ ...starts[0], min_snr: '0' }).roam_assist, steeringFromUsteer(starts[0]!).roam_assist, 'access points stay in sync');
  assert.doesNotMatch(MESH, /[^_]min_snr='-|\.min_snr="/);
  for (const roamAssist of ['-90', '-75', '-55', 'off'])
    assert.equal((usteerValues({ roamingOn: true, bandSteering: true, roamAssist, tune: {} }) as Record<string, string>).min_snr, '0');
});

test('Adopted AP refuses invalid steering and leaves usteer untouched', SKIP, () => {
  const start = { min_snr: '-75', aggressiveness: '1' };
  for (const steering of [
    { band_steering: true, roam_assist: '-60; reboot' },
    { band_steering: true, roam_assist: '-75', tune: { diff: 8, band_min: -65, aggr: 9 } },
    { band_steering: true, roam_assist: '-75', tune: { diff: '8; reboot', band_min: -65, aggr: 1 } },
    { band_steering: true, roam_assist: '-75', tune: { diff: 31, band_min: -65, aggr: 1 } },
    { band_steering: true, roam_assist: '-30' }
  ]) {
    assert.deepEqual(applyOnAp({ steering }, start), start, JSON.stringify(steering));
  }
});

test('a new Gateway starts at "Ask only"; 5 GHz steering runs on usteer\'s own 30 s check (option not written)', () => {
  const fn = /^_apply_default_steering\(\) \{[\s\S]*?^\}/m.exec(MESH)?.[0] ?? '';
  assert.match(fn, /aggressiveness='1'/);
  assert.doesNotMatch(fn, /band_steering_interval/);
});

test('"How firmly to move devices" is a normal row right below Roaming assistant; no Advanced section (user 2026-12-24)', () => {
  const src = readFileSync('public/plugins/mesh/mesh.js', 'utf8');
  assert.doesNotMatch(src, /mx-adv|<summary>Advanced<\/summary>/);
  const assist = src.indexOf('<div class="lbl">Roaming assistant');
  const firm = src.indexOf('<div class="lbl">How firmly to move devices');
  assert.ok(assist > 0 && firm > assist, 'below Roaming assistant');
  assert.match(src, /mx-ctl mx-ctl-notoggle/);
});


test('5 GHz steering caption names where devices go (user 2026-12-24)', () => {
  const src = readFileSync('public/plugins/mesh/mesh.js', 'utf8');
  assert.match(src, /caption: 'Steer to 5 GHz when the 2\.4 GHz signal is at least'/);
  assert.doesNotMatch(src, /caption: 'Steer when the 2\.4 GHz/);
});

test('Roaming assistant: a few-words caption like the other knobs; the description does not repeat it (user 2026-12-24)', () => {
  const src = readFileSync('public/plugins/mesh/mesh.js', 'utf8');
  assert.match(src, /knobHtml\('assist'[^)]*caption: 'Ask devices to move when their signal drops below'/);
  assert.doesNotMatch(src, /caption: 'Signal level'/);
  assert.doesNotMatch(src, /Ask devices whose signal drops below selected value/);
});
