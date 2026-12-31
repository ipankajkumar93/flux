<script lang="ts">
  import { tr } from '../lib/i18n';
  import { DEFAULT_NETMASK } from '../lib/defaults';
  import { pageMeta } from '../lib/stores';
  import { onDestroy } from 'svelte';
  import Modal from '../components/Modal.svelte';
  import QrCode from '../components/QrCode.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import NetIpv6Card from '../components/NetIpv6Card.svelte';
  import NetShareCard from '../components/NetShareCard.svelte';
  import IotSetup from '../components/iot/IotSetup.svelte';
  import IotMasterCard from '../components/iot/IotMasterCard.svelte';
  import IotWifiCard from '../components/iot/IotWifiCard.svelte';
  import IotPolicyPanel from '../components/iot/IotPolicyPanel.svelte';
  import { loadIot, type IotNet, type IotPolicy } from '../lib/iot';
  import { iotLuciRows, iotNetDirty, iotPolicyDirty } from '../lib/iotView';
  import {
    addIot5g,
    applyIotPolicy,
    applyIotWifi,
    moveIotSubnet,
    removeIot,
    setupIot,
    toggleIotMaster
  } from '../lib/iotRun';
  import { maskToPrefix } from '../lib/validate';
  import { wifiQrPayload } from '../lib/qr';
  import { session } from '../lib/stores';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let nets = $state<IotNet[]>([]);
  let origNets = $state<IotNet[]>([]);
  const EMPTY_POLICY: IotPolicy = {
    zoneId: 'iot',
    zoneName: 'iot',
    subnetIp: '',
    netmask: DEFAULT_NETMASK,
    dhcpStart: '100',
    dhcpLimit: '150',
    dhcpDisabled: false,
    subnetClash: '',
    suggestedFreeIp: '',
    allowWan: true,
    allowLanToIot: true
  };
  let policy = $state<IotPolicy>({ ...EMPTY_POLICY });
  let origPolicy = $state<IotPolicy>({ ...EMPTY_POLICY });
  let hasMissing5gRadio = $state(false);
  let missing5gDeviceId = $state('');

  let setupAllowLan = $state(true);
  let setupAllowWan = $state(true);
  let setupSubnetIp = $state('');

  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);
  let removeOpen = $state(false);
  let removeAll = $state(false);
  let qrNet = $state<IotNet | null>(null);

  async function load() {
    loading = true;
    try {
      const snap = await loadIot();
      nets = snap.nets;
      origNets = snap.nets.map((n) => ({ ...n }));
      policy = { ...snap.policy };
      origPolicy = { ...snap.policy };
      if (!snap.nets.length && !setupSubnetIp) setupSubnetIp = snap.policy.subnetIp;
      hasMissing5gRadio = snap.hasMissing5gRadio;
      missing5gDeviceId = snap.missing5gDeviceId;
      error = '';
    } catch {
      error = tr('iotNetwork.couldNotReadTheIot', 'Could not read the IoT Wi-Fi configuration.');
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    void load();
  });

  const policyDirty = $derived(iotPolicyDirty(nets.length > 0, policy, origPolicy));

  /** Runs one change with the page busy; false when it was refused or failed. */
  async function run(fn: () => Promise<boolean | void>): Promise<boolean> {
    busy = true;
    try {
      return (await fn()) !== false;
    } finally {
      busy = false;
    }
  }

  async function applyWifi(i: number): Promise<boolean> {
    const n = $state.snapshot(nets[i]!); // i comes from the {#each nets} rows or the bounded save loop
    const ok = await run(() => applyIotWifi(n, origNets[i], load));
    if (ok) origNets[i] = { ...n };
    return ok;
  }

  async function applyPolicy(): Promise<boolean> {
    if (busy) return false;
    const p = $state.snapshot(policy);
    const ok = await run(() => applyIotPolicy(p, load));
    if (ok) origPolicy = { ...p };
    return ok;
  }

  onDestroy(
    registerUnsavedGuard({
      label: 'IoT Wi-Fi settings',
      isDirty: () => !$session.readOnly && (nets.some((n, i) => iotNetDirty(n, origNets[i])) || policyDirty),
      save: async () => {
        for (let i = 0; i < nets.length; i++) {
          if (iotNetDirty(nets[i]!, origNets[i]) && !(await applyWifi(i))) return false;
        }
        if (policyDirty && !(await applyPolicy())) return false;
        return true;
      },
      discard: () => {
        nets = origNets.map((o) => ({ ...o }));
        policy = { ...origPolicy };
      }
    })
  );

  function toggleMaster(enabled: boolean) {
    if (!nets.length || busy) return;
    const list = $state.snapshot(nets);
    void run(() => toggleIotMaster(list, enabled, load));
  }

  function setup() {
    void run(() => setupIot({ subnetIp: setupSubnetIp, allowLanToIot: setupAllowLan, allowWan: setupAllowWan }, load));
  }

  function enableMissing5g() {
    if (!nets.length || !missing5gDeviceId || busy) return;
    const ref = $state.snapshot(nets[0]!); // length checked
    void run(() => addIot5g(ref, missing5gDeviceId, load));
  }

  function fixSubnetClash() {
    if (!policy.suggestedFreeIp || busy) return;
    const target = policy.suggestedFreeIp;
    void run(() => moveIotSubnet(target, load));
  }

  async function doRemove() {
    if (await run(() => removeIot(removeAll, load))) removeOpen = false;
  }
</script>

<div class="page-head">
  <div>
    <h1>{$pageMeta.title}</h1>
    <p>
      {tr('iotNetwork.dedicated24GhzNetwork', 'Dedicated 2.4 GHz network for smart plugs, cameras, and sensors — isolated from your router admin and personal devices.')}
    </p>
  </div>
</div>

{#if loading}
  <div class="panel">
    <div class="panel-b u-grid u-gap-12"><div class="skel u-h-140"></div></div>
  </div>
{:else if error}
  <div class="panel">
    <div class="panel-b u-text-center u-p-40">
      <p class="u-c-crit-text u-m-0-0-14">{error}</p>
      <button class="btn primary" onclick={load}>{tr('common.retry', 'Retry')}</button>
    </div>
  </div>
{:else if !nets.length}
  <IotSetup
    autoSubnetIp={policy.subnetIp}
    bind:allowLan={setupAllowLan}
    bind:allowWan={setupAllowWan}
    bind:subnetIp={setupSubnetIp}
    {busy}
    onSetup={setup}
  />
{:else}
  <IotMasterCard
    {nets}
    {origNets}
    {policy}
    {busy}
    onMoveSubnet={fixSubnetClash}
    onToggle={toggleMaster}
    onDelete={() => {
      removeAll = false;
      removeOpen = true;
    }}
  />

  <div class="cardgrid">
    {#each nets as n, i (i)}
      <IotWifiCard
        bind:net={nets[i]!}
        orig={origNets[i]}
        {busy}
        onQr={() => (qrNet = n)}
        onApply={() => void applyWifi(i)}
      />
    {/each}
  </div>

  {#if hasMissing5gRadio && !$session.readOnly}
    <div class="u-max-w-720 u-mt-12">
      <button class="btn sm" type="button" disabled={busy} onclick={enableMissing5g}>
        {tr('iotNetwork.addOptional5GhzIot', '+ Add optional 5 GHz IoT radio')}
      </button>
    </div>
  {/if}

  <div class="u-mt-18">
    <NetShareCard id="iot" network={tr('iotNetwork.name', 'IoT Wi-Fi')} bind:busy onChanged={load} />
    <NetIpv6Card id="iot" network={tr('iotNetwork.name', 'IoT Wi-Fi')} bind:busy />
  </div>
  <IotPolicyPanel bind:policy dirty={policyDirty} {busy} onApply={() => void applyPolicy()} />

  <LuciMap maxWidth="720px" rows={iotLuciRows(policy.subnetIp)} />
{/if}

<Modal
  open={!!qrNet}
  title={tr('iotNetwork.iotWiFiQrCode', 'IoT Wi-Fi QR Code')}
  confirmLabel={tr('common.done', 'Done')}
  onConfirm={() => {
    qrNet = null;
  }}
  onCancel={() => {
    qrNet = null;
  }}
>
  {#if qrNet}
    <div class="u-grid u-justify-items-center u-gap-12 u-p-6-0-10">
      <QrCode
        value={wifiQrPayload(qrNet.ssid, qrNet.key, qrNet.encryption)}
        label={`IoT Wi-Fi QR code for ${qrNet.ssid}`}
      />
      <div class="mono u-fs-13 u-fw-700">{qrNet.ssid}</div>
      <div class="hint">{tr('iotNetwork.scanToConnectAPhone', 'Scan to connect a phone or setup app to your {bandLabel} IoT Wi-Fi.', { bandLabel: qrNet.bandLabel })}</div>
    </div>
  {/if}
</Modal>

<Modal
  open={removeOpen}
  title={tr('iotNetwork.deleteIotWiFi', 'Delete IoT Wi-Fi?')}
  confirmLabel={removeAll ? tr('iotNetwork.deleteIotNetwork', 'Delete IoT network') : tr('common.deleteSsid', 'Delete SSID')}
  danger={true}
  {busy}
  onConfirm={doRemove}
  onCancel={() => {
    removeOpen = false;
  }}
>
  <p class="u-m-0-0-10">
    {tr('iotNetwork.smartDevicesOnTheIot', 'Smart devices on the IoT Wi-Fi are disconnected and the IoT Wi-Fi names stop broadcasting.')}
  </p>
  <label class="u-flex u-gap-8 u-items-flex-start u-fs-13">
    <input type="checkbox" bind:checked={removeAll} class="u-mt-2" />
    <span>
      {tr('iotNetwork.alsoDeleteTheIotIp', 'Also delete the IoT IP range, DHCP and firewall rules ({v}/{v2}). Leave this off to keep them for later.', { v: policy.subnetIp || 'iot', v2: maskToPrefix(policy.netmask) })}
    </span>
  </label>
</Modal>
