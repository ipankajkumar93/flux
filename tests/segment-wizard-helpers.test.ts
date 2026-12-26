// Segment wizard logic split out in U-R5d: form defaults, SSID edits, step errors, review texts, and the
// lockout-capable stage/apply flow with every step recorded.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  connectedSummary,
  devLabel,
  hasNetworkSettingsError,
  interLabel,
  makeInitialSegment,
  movedDevices,
  newSsid,
  presetPatch,
  radiosForEdit,
  reviewRows,
  stepErrorsFor,
  toggleSsidRadio,
  validateWizard
} from '../src/lib/segmentWizard';
import { SEGMENT_ROLLBACK_SEC, applySegmentWizard, stagePreview, wizardDeps } from '../src/lib/segmentWizardRun';
import type { SegmentsSnapshot } from '../src/lib/segments';
import type { RadioInfo } from '../src/lib/segmentsModel';

const radios: RadioInfo[] = [
  { id: 'radio0', bandLabel: '2.4 GHz', band: '24', maxSsids: 4, existingOtherSsids: 1 },
  { id: 'radio1', bandLabel: '5 GHz', band: '5', maxSsids: 4, existingOtherSsids: 2 },
  { id: 'radio2', bandLabel: '6 GHz', band: '6', maxSsids: 4, existingOtherSsids: 0 }
];

function snapshot(over: Partial<SegmentsSnapshot> = {}): SegmentsSnapshot {
  return {
    uci: {
      network: {
        lan: {
          '.type': 'interface',
          proto: 'static',
          ipaddr: '192.168.1.1',
          netmask: '255.255.255.0',
          device: 'br-lan'
        }
      },
      dhcp: {},
      wireless: {},
      firewall: {}
    },
    inventory: { model: 'none', vlanRows: [], needsVlanMigration: false, vlanNetdev: 'br-lan' },
    radios,
    segments: [],
    portStates: {},
    mgmtIfaceName: 'lan',
    mgmtVlanId: null,
    mgmtUntaggedPorts: ['lan1', 'lan2'],
    mgmtIp: '192.168.1.1',
    devicesBySeg: {},
    portDevices: {},
    hasStagedVlanMigration: false,
    ifaceDump: { interface: [] },
    warnings: [],
    hasIwinfo: true,
    hasSwconfigRpc: false,
    hasHostapd: true,
    ...over
  } as unknown as SegmentsSnapshot;
}

test('initial form: preset defaults on a router without switch VLANs; editing gets a deep copy', () => {
  const s = snapshot();
  const iot = makeInitialSegment(s, null, 'iot');
  assert.equal(iot.vlanId, null, 'no switch VLANs: Wi-Fi only');
  assert.equal(iot.ssids.length, 1);
  assert.equal(iot.ssids[0]?.encryption, 'psk2', 'IoT gear often lacks WPA3');
  assert.deepEqual(iot.ssids[0]?.radios, ['radio0', 'radio1'], 'first two radios');
  assert.equal(iot.dhcpEnabled, true);
  assert.notEqual(iot.gatewayIp.split('.').slice(0, 3).join('.'), '192.168.1', 'never the Main LAN subnet');
  assert.equal(makeInitialSegment(s, null, 'guest').ssids[0]?.encryption, 'sae-mixed');
  assert.deepEqual(makeInitialSegment(s, null, 'cameras').ssids, [], 'cameras are wired-only by default');

  const ed = { ...iot, ports: { lan3: 'untagged' } as (typeof iot)['ports'] };
  const copy = makeInitialSegment(s, ed, 'guest');
  copy.ssids[0]!.radios.push('radio2');
  copy.ports.lan4 = 'tagged';
  assert.deepEqual(ed.ssids[0]?.radios, ['radio0', 'radio1'], 'edited segment untouched');
  assert.equal(ed.ports.lan4, undefined);
  assert.equal(copy.preset, 'iot', 'editing keeps its own preset');
});

test('preset pick keeps a typed internal ID; SSID add and band toggle', () => {
  const s = snapshot();
  const p = presetPatch(s, 'kids', false);
  assert.equal(p.name, 'Kids');
  assert.equal(p.slug, 'kids');
  assert.equal('slug' in presetPatch(s, 'kids', true), false);

  const form = makeInitialSegment(s, null, 'iot');
  const added = newSsid(form, radios);
  assert.equal(added.ssid, `${form.name}-2`);
  assert.deepEqual(added.radios, ['radio0']);
  assert.equal(added.encryption, 'sae-mixed');
  assert.equal(newSsid({ ...form, name: '' }, []).ssid, 'Network-2');
  assert.deepEqual(newSsid(form, []).radios, []);

  const on = toggleSsidRadio(form.ssids, 0, 'radio2');
  assert.deepEqual(on[0]?.radios, ['radio0', 'radio1', 'radio2']);
  assert.deepEqual(toggleSsidRadio(on, 0, 'radio0')[0]?.radios, ['radio1', 'radio2']);
  assert.equal(toggleSsidRadio(form.ssids, 5, 'radio0'), form.ssids, 'unknown index: unchanged');
  assert.deepEqual(form.ssids[0]?.radios, ['radio0', 'radio1'], 'input not mutated');
});

test("editing: the segment's own SSIDs do not count against a radio's limit", () => {
  const s = snapshot({
    uci: {
      network: {},
      dhcp: {},
      wireless: {
        a: { '.type': 'wifi-iface', device: 'radio1', network: 'seg_cams' },
        b: { '.type': 'wifi-iface', device: 'radio1', network: 'lan seg_cams' },
        c: { '.type': 'wifi-iface', device: 'radio0', network: 'seg_camsx' },
        d: { '.type': 'wifi-device' }
      },
      firewall: {}
    }
  });
  assert.equal(radiosForEdit(s, null), s.radios);
  const r = radiosForEdit(s, { slug: 'cams' });
  assert.deepEqual(
    r.map((x) => x.existingOtherSsids),
    [1, 0, 0],
    'exact network name only; never below 0'
  );
});

test('step errors, connected devices, moved devices and review rows', () => {
  const errs = [
    'Network name is required.',
    'Gateway IP is invalid',
    'Internal network ID taken',
    'DHCP range too small'
  ];
  assert.deepEqual(stepErrorsFor(0, errs), ['Network name is required.', 'Internal network ID taken']);
  assert.deepEqual(stepErrorsFor(1, errs), ['Gateway IP is invalid', 'DHCP range too small']);
  assert.deepEqual(stepErrorsFor(2, errs), errs);
  assert.equal(hasNetworkSettingsError(['Gateway IP is invalid']), true);
  assert.equal(hasNetworkSettingsError(['Wi-Fi password too short']), false);

  assert.equal(devLabel({ mac: 'm', ip: '10.0.0.2', name: 'tv' }), 'tv (10.0.0.2)');
  assert.equal(devLabel({ mac: 'm', ip: '', name: '' }), 'm');
  const devices = {
    lan1: [1, 2, 3, 4, 5].map((n) => ({ mac: `m${n}`, ip: `10.0.0.${n}`, name: '' })),
    lan2: [],
    lan3: [{ mac: 'x', ip: '', name: 'nas' }]
  };
  assert.deepEqual(connectedSummary(devices), ['LAN1: 10.0.0.1, 10.0.0.2, 10.0.0.3 +2', 'LAN3: nas']);
  assert.deepEqual(connectedSummary(undefined), []);
  const moved = movedDevices({ lan1: 'untagged', lan3: 'untagged', lan2: 'tagged' }, ['lan1', 'lan2'], devices);
  assert.equal(moved.length, 5, 'only Main LAN ports moved untagged; lan3 was not on the Main LAN');
  assert.deepEqual(moved[0], { port: 'lan1', label: '10.0.0.1' });

  const form = {
    ...makeInitialSegment(snapshot(), null, 'iot'),
    gatewayIp: '192.168.20.1',
    ports: { lan3: 'untagged' as const, lan4: 'off' as const }
  };
  const rows = Object.fromEntries(reviewRows(form).map((r) => [r.tag, r.value]));
  assert.equal(rows.Subnet, 'Wi-Fi only · 192.168.20.1/24');
  assert.equal(rows['DHCP Pool'], '.100–.249 (12h)');
  assert.equal(rows['Switch Ports'], 'lan3 (untagged)', "'off' ports are left out");
  assert.equal(rows.Isolation, interLabel(form.interSegment));
  assert.equal(
    Object.fromEntries(reviewRows({ ...form, dhcpEnabled: false, ssids: [], vlanId: 30 }).map((r) => [r.tag, r.value]))[
      'DHCP Pool'
    ],
    'Disabled'
  );
  assert.match(interLabel('full'), /two-way/);
  assert.match(interLabel('none'), /isolated/);
});

// ---- stage / apply flow ----
function fakeDeps(over: Partial<Record<keyof typeof wizardDeps, unknown>> = {}) {
  const steps: string[] = [];
  let rollback: { label: string; sec: number; opts: { onKeep?: () => void; onRevert?: () => void } } | null = null;
  const toasts: string[] = [];
  const deps = {
    ensureNoOtherStagedChanges: async () => void steps.push('ensure'),
    discardSegmentStagedChanges: async () => void steps.push('discard'),
    loadSegmentsSnapshot: async (slug?: string) => {
      steps.push(`load:${slug ?? ''}`);
      return snapshot();
    },
    stageUciOps: async (ops: unknown[]) => void steps.push(`stage:${ops.length}`),
    previewStagedChanges: async () => {
      steps.push('preview');
      return { raw: {}, lines: [{ summary: 'set network.seg_x=interface' }] };
    },
    applyWithRollback: async (label: string, sec: number, opts: { onKeep?: () => void; onRevert?: () => void }) => {
      steps.push('apply');
      rollback = { label, sec, opts };
    },
    toast: {
      info: (m: string) => void toasts.push(`info:${m}`),
      warn: (m: string) => void toasts.push(`warn:${m}`),
      error: (m: string) => void toasts.push(`error:${m}`)
    },
    ...over
  } as unknown as typeof wizardDeps;
  return { deps, steps, toasts, rollback: () => rollback };
}

const validForm = () => makeInitialSegment(snapshot(), null, 'cameras');

test('the test form is valid on the fixture', () => {
  assert.deepEqual(validateWizard(validForm(), snapshot(), radios, false).errors, []);
});

test('apply: checks for other staged edits, re-reads, stages, applies with a 60 s rollback, then refreshes', async () => {
  const f = fakeDeps();
  let saved = 0;
  const ok = await applySegmentWizard(
    { form: validForm(), editing: null, stagedPreview: false, radios, onSaved: () => saved++ },
    f.deps
  );
  assert.equal(ok, true);
  assert.equal(f.steps[0], 'ensure');
  assert.equal(f.steps[1], 'load:');
  assert.match(f.steps[2] ?? '', /^stage:\d+$/);
  assert.equal(f.steps[3], 'apply');
  assert.equal(f.steps.length, 4, 'nothing discarded');
  assert.equal(f.rollback()?.sec, SEGMENT_ROLLBACK_SEC);
  assert.equal(SEGMENT_ROLLBACK_SEC, 60);
  assert.equal(f.rollback()?.label, 'Create Cameras segment');
  assert.equal(saved, 1);
  f.rollback()?.opts.onRevert?.();
  assert.equal(saved, 2, 'list re-read after an automatic rollback (C-45)');
  assert.ok(f.toasts.some((t) => t.startsWith('warn:Cameras changes reverted')));
  f.rollback()?.opts.onKeep?.();
  assert.equal(saved, 3);

  const edit = fakeDeps();
  const form = validForm();
  await applySegmentWizard({ form, editing: form, stagedPreview: false, radios, onSaved: () => {} }, edit.deps);
  assert.equal(edit.steps[1], 'load:cameras', 'fresh read for the edited segment');
  assert.equal(edit.rollback()?.label, 'Update Cameras segment');
});

test('apply after Technical Details: our own stage is replaced, not checked as foreign', async () => {
  const f = fakeDeps();
  await applySegmentWizard(
    { form: validForm(), editing: null, stagedPreview: true, radios, onSaved: () => {} },
    f.deps
  );
  assert.deepEqual(f.steps.slice(0, 2), ['discard', 'load:']);
  assert.ok(!f.steps.includes('ensure'));
});

test('apply failures: a partial batch is always discarded; nothing of anyone else is touched', async () => {
  const boom = async () => {
    throw new Error('stage failed');
  };
  const stageFail = fakeDeps({ stageUciOps: boom });
  let saved = 0;
  const r = await applySegmentWizard(
    { form: validForm(), editing: null, stagedPreview: false, radios, onSaved: () => saved++ },
    stageFail.deps
  );
  assert.equal(r, false);
  assert.equal(stageFail.steps.at(-1), 'discard', 'partial batch discarded (C-43)');
  assert.ok(stageFail.toasts.includes('error:stage failed'));
  assert.equal(saved, 0);

  const applyFail = fakeDeps({ applyWithRollback: boom });
  await applySegmentWizard(
    { form: validForm(), editing: null, stagedPreview: false, radios, onSaved: () => {} },
    applyFail.deps
  );
  assert.equal(applyFail.steps.at(-1), 'discard');

  const foreign = fakeDeps({
    ensureNoOtherStagedChanges: async () => Promise.reject(new Error('LuCI has unsaved changes'))
  });
  await applySegmentWizard(
    { form: validForm(), editing: null, stagedPreview: false, radios, onSaved: () => {} },
    foreign.deps
  );
  assert.deepEqual(foreign.steps, [], 'never discards changes it did not stage (C-44)');
  assert.ok(foreign.toasts.includes('error:LuCI has unsaved changes'));

  // The router changed since the wizard opened: the fresh read wins and nothing is staged.
  const taken = { ...validForm(), gatewayIp: '192.168.1.1' };
  const stale = fakeDeps();
  await applySegmentWizard({ form: taken, editing: null, stagedPreview: false, radios, onSaved: () => {} }, stale.deps);
  assert.ok(!stale.steps.some((s) => s.startsWith('stage') || s === 'apply'));
  assert.ok(!stale.steps.includes('discard'), 'nothing staged, nothing to discard');
  assert.ok(stale.toasts.some((t) => t.startsWith('error:')));
});

test('Technical Details preview stages and returns the diff, after the foreign-edit check', async () => {
  const f = fakeDeps();
  const lines = await stagePreview(validForm(), snapshot(), f.deps);
  assert.deepEqual(lines, [{ summary: 'set network.seg_x=interface' }]);
  assert.equal(f.steps[0], 'ensure');
  assert.equal(f.steps.at(-1), 'preview');
  const blocked = fakeDeps({ ensureNoOtherStagedChanges: async () => Promise.reject(new Error('pending')) });
  await assert.rejects(stagePreview(validForm(), snapshot(), blocked.deps), /pending/);
  assert.deepEqual(blocked.steps, [], 'nothing staged over foreign edits');
});
