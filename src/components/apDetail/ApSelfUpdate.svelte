<script lang="ts">
  import { tr } from '../../lib/i18n';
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
          problem: errorText(e, tr('apSelfUpdate.couldNotReachThePackage', 'Could not reach the package feed.'))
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
      if (fresh.feed === false) throw new Error(tr('apSelfUpdate.theFluxPackageFeedIs2', 'The Flux package feed is not configured on this router yet.'));
      if (!fresh.items.length) {
        toast(tr('apSelfUpdate.isAlreadyUpToDate', '{beaconLabel} is already up to date.', { beaconLabel }), 'info');
        return;
      }
      await applyUpdate(
        fresh,
        (s) => {
          updStepMsg = s;
        },
        client()
      );
      toast(tr('apSelfUpdate.updatedFluxOn', 'Updated Flux on {beaconLabel}', { beaconLabel }), 'success');
      await onUpdated();
      void doBeaconCheckUpdate();
    } catch (e) {
      toast(errorText(e, tr('apSelfUpdate.beaconUpdateFailed', 'Beacon update failed')), 'error');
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
    <h2>{tr('apSelfUpdate.fluxUpdates', 'Flux updates')}</h2>
    {#if swHasUpdate}
      <span class="statechip st-sched update-avail-chip">
        <span class="udot" aria-hidden="true"></span>{tr('apSelfUpdate.updateAvailable', 'Update available')}
      </span>
      <Help
        text={`Version ${swTarget?.to.replace(/-r?\d+$/, '') ?? ''} is available. Clicking Check and Update checks the feed first and updates Flux on this beacon.`}
      />
    {/if}
    <span class="sub">{tr('apSelfUpdate.installed', 'installed {swInstalledVer}', { swInstalledVer })}</span>
  </div>
  <div class="panel-b">
    {#if updApplying}
      <p style="margin:0;font-weight:600">{updStepMsg || tr('common.updating', 'Updating…')}</p>
      <p class="hint" style="margin:6px 0 0">{tr('apSelfUpdate.keepThisPageOpenWhile', 'Keep this page open while this beacon finishes updating.')}</p>
    {:else if updChecking && !updCheck}
      <div style="display:flex;align-items:center;gap:10px">
        <span class="spin" style="border-color:var(--line);border-top-color:var(--accent)"></span>
        <span class="hint">{tr('apSelfUpdate.checkingPackageFeedForFlux', 'Checking package feed for Flux updates…')}</span>
      </div>
    {:else if updCheck?.problem}
      <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
        <div class="caution" style="margin:0;flex:1;min-width:220px">
          <Icon name="i-pkg" size={20} />
          <div>
            <div>{updCheck.problem}</div>
            {#if isMonitored}
              <div class="hint" style="margin-top:4px">
                {tr('apSelfUpdate.onAMonitoredApVerify', 'On a Monitored AP, verify its WAN port has Internet access or set LAN Gateway & DNS to your Gateway address ({OPENWRT_LAN_IP}) under', { OPENWRT_LAN_IP: gatewayIp || OPENWRT_LAN_IP })} <b>{tr('apSelfUpdate.lanWan', 'LAN & WAN')}</b>.
              </div>
            {/if}
          </div>
        </div>
        <button class="btn primary" type="button" onclick={doBeaconCheckUpdate} disabled={updChecking}>
          {updChecking ? tr('common.checking', 'Checking…') : tr('common.checkForUpdates', 'Check for updates')}
        </button>
      </div>
    {:else if updCheck?.feed === false}
      <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
        <div class="caution" style="margin:0;flex:1;min-width:220px">
          <Icon name="i-pkg" size={20} /><span>{tr('apSelfUpdate.theFluxPackageFeedIs', 'The Flux package feed is not configured on this beacon yet.')}</span>
        </div>
        <button class="btn" type="button" onclick={doBeaconCheckUpdate} disabled={updChecking}>
          {updChecking ? tr('common.checking', 'Checking…') : tr('common.checkForUpdates', 'Check for updates')}
        </button>
      </div>
    {:else if swHasUpdate && swTarget}
      <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
        <div style="flex:1;min-width:220px">
          <div style="font-weight:700">{tr('apSelfUpdate.versionIsAvailable', 'Version {v} is available', { v: swTarget.to.replace(/-r?\d+$/, '') })}</div>
          <div class="hint mono">{updCheck?.items.map((i) => `${i.name} ${i.from} → ${i.to}`).join(' · ')}</div>
          <div class="hint" style="margin-top:3px">
            {updCheckedAt ? tr('apSelfUpdate.checkedJustNowAutoChecks', 'Checked just now · auto-checks every 12h') : tr('apSelfUpdate.readyToUpdate', 'Ready to update')}
          </div>
        </div>
        <button
          class="btn good"
          type="button"
          onclick={() => (confirmSelfUpdateModal = true)}
          disabled={$session.readOnly || updChecking}
        >
          {updChecking ? tr('common.checking', 'Checking…') : tr('common.checkAndUpdate', 'Check and Update')}
        </button>
      </div>
    {:else}
      <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
        <div style="flex:1;min-width:220px">
          <div style="font-weight:600;color:var(--good-text)">
            {updCheck ? tr('apSelfUpdate.fluxIsUpToDate', 'Flux is up to date.') : tr('apSelfUpdate.checkThePackageFeedFor', 'Check the package feed for a newer version of Flux.')}
          </div>
          <div class="hint" style="margin-top:2px">
            {updCheckedAt ? tr('apSelfUpdate.checkedJustNow', 'Checked just now') : tr('apSelfUpdate.tapToCheckPackageFeed', 'Tap to check package feed')}
          </div>
        </div>
        <button class="btn primary" type="button" onclick={doBeaconCheckUpdate} disabled={updChecking}>
          {updChecking ? tr('common.checking', 'Checking…') : tr('common.checkForUpdates', 'Check for updates')}
        </button>
      </div>
    {/if}
  </div>
</div>
<Modal
  open={confirmSelfUpdateModal}
  title={`Check and update Flux on ${beaconLabel}?`}
  message={tr('apSelfUpdate.fluxWillCheckTheFeed', 'Flux will check the feed for the latest release and install it on this beacon. Your router settings stay untouched.')}
  confirmLabel={tr('common.checkAndUpdate', 'Check and Update')}
  busy={updApplying}
  onCancel={() => (confirmSelfUpdateModal = false)}
  onConfirm={doBeaconSelfUpdate}
/>
