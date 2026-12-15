<script lang="ts">
  // Beacon Software tab → Flux updates: check the beacon's feed and update Flux on it.
  import { OPENWRT_LAN_IP } from '../../lib/defaults';
  import Help from '../Help.svelte';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import { checkForUpdate, applyUpdate, type UpdateCheck } from '../../lib/update';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { session } from '../../lib/stores';
  import type { UbusClient } from '../../lib/ubus';

  interface Props {
    client: () => UbusClient;
    beaconLabel: string;
    onUpdated: () => Promise<void>;
    isMonitored: boolean;
    gatewayIp: string;
  }

  let { client, beaconLabel, onUpdated, isMonitored, gatewayIp }: Props = $props();

  let updCheck = $state<UpdateCheck | null>(null);
  let updCheckedAt = $state<number | null>(null);
  let updChecking = $state(false);
  let updApplying = $state(false);
  let updStepMsg = $state('');
  let confirmSelfUpdateModal = $state(false);

  export async function doBeaconCheckUpdate() {
    if (updChecking) return;
    updChecking = true;
    try {
      updCheck = await checkForUpdate(client());
      updCheckedAt = Date.now();
    } catch (e) {
      if (!updCheck)
        updCheck = {
          pm: null,
          feed: true,
          installed: [],
          items: [],
          problem: errorText(e, 'Could not reach the package feed.')
        };
    } finally {
      updChecking = false;
    }
  }

  async function doBeaconSelfUpdate() {
    if ($session.readOnly || updApplying) return;
    confirmSelfUpdateModal = false;
    updApplying = true;
    updStepMsg = 'Checking for latest update…';
    try {
      const fresh = await checkForUpdate(client());
      updCheck = fresh;
      updCheckedAt = Date.now();
      if (fresh.problem) throw new Error(fresh.problem);
      if (fresh.feed === false) throw new Error('The Flux package feed is not configured on this router yet.');
      if (!fresh.items.length) {
        toast(`${beaconLabel} is already up to date.`, 'info');
        return;
      }
      await applyUpdate(
        fresh,
        (s) => {
          updStepMsg = s;
        },
        client()
      );
      toast(`Updated Flux on ${beaconLabel}`, 'success');
      await onUpdated();
      void doBeaconCheckUpdate();
    } catch (e) {
      toast(errorText(e, 'Beacon update failed'), 'error');
    } finally {
      updApplying = false;
    }
  }

  let swTarget = $derived(updCheck?.items.find((i) => i.name === 'flux') ?? updCheck?.items[0] ?? null);

  let swHasUpdate = $derived(Boolean(updCheck && updCheck.items.length > 0 && swTarget));

  let swInstalledVer = $derived(updCheck?.installed?.[0]?.version?.replace(/-r?\d+$/, '') || __APP_VERSION__);
</script>

<!-- Flux Self-Update (matches Gateway Software UI) -->
<div class="panel" style="box-shadow:none;margin-bottom:16px">
  <div class="panel-h" style="flex-wrap:wrap">
    <h2>Flux updates</h2>
    {#if swHasUpdate}
      <span class="statechip st-sched update-avail-chip">
        <span class="udot" aria-hidden="true"></span>Update available
      </span>
      <Help
        text={`Version ${swTarget?.to.replace(/-r?\d+$/, '') ?? ''} is available. Clicking Check and Update checks the feed first and updates Flux on this beacon.`}
      />
    {/if}
    <span class="sub">installed {swInstalledVer}</span>
  </div>
  <div class="panel-b">
    {#if updApplying}
      <p style="margin:0;font-weight:600">{updStepMsg || 'Updating…'}</p>
      <p class="hint" style="margin:6px 0 0">Keep this page open while this beacon finishes updating.</p>
    {:else if updChecking && !updCheck}
      <div style="display:flex;align-items:center;gap:10px">
        <span class="spin" style="border-color:var(--line);border-top-color:var(--accent)"></span>
        <span class="hint">Checking package feed for Flux updates…</span>
      </div>
    {:else if updCheck?.problem}
      <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
        <div class="caution" style="margin:0;flex:1;min-width:220px">
          <Icon name="i-pkg" size={20} />
          <div>
            <div>{updCheck.problem}</div>
            {#if isMonitored}
              <div class="hint" style="margin-top:4px">
                On a Monitored AP, verify its WAN port has Internet access or set LAN Gateway &amp; DNS to your Gateway
                address ({gatewayIp || OPENWRT_LAN_IP}) under <b>LAN &amp; WAN</b>.
              </div>
            {/if}
          </div>
        </div>
        <button class="btn primary" type="button" onclick={doBeaconCheckUpdate} disabled={updChecking}>
          {updChecking ? 'Checking…' : 'Check for updates'}
        </button>
      </div>
    {:else if updCheck?.feed === false}
      <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
        <div class="caution" style="margin:0;flex:1;min-width:220px">
          <Icon name="i-pkg" size={20} /><span>The Flux package feed is not configured on this beacon yet.</span>
        </div>
        <button class="btn" type="button" onclick={doBeaconCheckUpdate} disabled={updChecking}>
          {updChecking ? 'Checking…' : 'Check for updates'}
        </button>
      </div>
    {:else if swHasUpdate && swTarget}
      <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
        <div style="flex:1;min-width:220px">
          <div style="font-weight:700">Version {swTarget.to.replace(/-r?\d+$/, '')} is available</div>
          <div class="hint mono">{updCheck?.items.map((i) => `${i.name} ${i.from} → ${i.to}`).join(' · ')}</div>
          <div class="hint" style="margin-top:3px">
            {updCheckedAt ? 'Checked just now · auto-checks every 12h' : 'Ready to update'}
          </div>
        </div>
        <button
          class="btn good"
          type="button"
          onclick={() => (confirmSelfUpdateModal = true)}
          disabled={$session.readOnly || updChecking}
        >
          {updChecking ? 'Checking…' : 'Check and Update'}
        </button>
      </div>
    {:else}
      <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
        <div style="flex:1;min-width:220px">
          <div style="font-weight:600;color:var(--good)">
            {updCheck ? 'Flux is up to date.' : 'Check the package feed for a newer version of Flux.'}
          </div>
          <div class="hint" style="margin-top:2px">
            {updCheckedAt ? 'Checked just now' : 'Tap to check package feed'}
          </div>
        </div>
        <button class="btn primary" type="button" onclick={doBeaconCheckUpdate} disabled={updChecking}>
          {updChecking ? 'Checking…' : 'Check for updates'}
        </button>
      </div>
    {/if}
  </div>
</div>
<Modal
  open={confirmSelfUpdateModal}
  title={`Check and update Flux on ${beaconLabel}?`}
  message="Flux will check the feed for the latest release and install it on this beacon. Your router settings stay untouched."
  confirmLabel="Check and Update"
  busy={updApplying}
  onCancel={() => (confirmSelfUpdateModal = false)}
  onConfirm={doBeaconSelfUpdate}
/>
