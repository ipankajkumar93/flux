<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacons (Gateway) → Add another router: the Join code and the Pairing PIN or sync key to type on the new router.
  import { copyText as copyToClipboard } from '../../lib/clipboard';
  import Icon from '../Icon.svelte';
  import { session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { call } from '../../lib/ubus';
  import { newSyncKey, type MeshStatus } from '../../lib/beaconsView';

  interface Props {
    meshStatus: MeshStatus | null;
    codeCountdown: number;
    syncKey: string;
    pairMode: '' | 'auto' | 'pin';
    /** Show the sync key (FM4P code) instead of the Pairing PIN. */
    useFm4: boolean;
    displayedJoinCode: string;
  }

  let {
    meshStatus = $bindable(),
    codeCountdown = $bindable(),
    syncKey = $bindable(),
    pairMode,
    useFm4,
    displayedJoinCode
  }: Props = $props();

  let rotatingPin = $state(false);
  let joinCodeEl = $state<HTMLInputElement | null>(null);
  let showGatewayPin = $state(false);
  let showSyncKey = $state(false);

  async function copyText(val: string, label: string) {
    const clean = val.trim();
    if (!clean) {
      toast(tr('beaconsPairingCodes.noAvailable', 'No {v} available', { v: label.toLowerCase() }), 'info');
      return;
    }
    if (await copyToClipboard(clean)) {
      toast(tr('beaconsPairingCodes.copied', '{label} copied', { label }), 'success');
      return;
    }
    if (label === 'Join code' && joinCodeEl) {
      joinCodeEl.focus();
      joinCodeEl.select();
    }
    toast(tr('beaconsPairingCodes.selectAndCopyThe', 'Select and copy the {v}', { v: label.toLowerCase() }), 'info');
  }

  async function rotatePinAndCode() {
    if ($session.readOnly || rotatingPin) return;
    rotatingPin = true;
    try {
      const r = await call<{ ok?: boolean; pin?: string; join_code?: string; join_code_iat?: number }>(
        'flux.mesh',
        'rotate_pin',
        {},
        { retries: 0 }
      );
      if (r?.ok) {
        meshStatus = {
          ...meshStatus,
          pin: r.pin,
          join_code: r.join_code,
          join_code_iat: r.join_code_iat,
          pin_missing: false
        };
        codeCountdown = 30;
        syncKey = newSyncKey();
        toast(tr('beaconsPairingCodes.newPairingPinSyncKey', 'New pairing PIN, sync key and Join code generated'), 'success');
      }
    } catch (err) {
      toast(errorText(err, tr('beaconsPairingCodes.couldNotRotatePairingPin', 'Could not rotate pairing PIN')), 'error');
    } finally {
      rotatingPin = false;
    }
  }
</script>

<div class="form-row">
  <label class="lbl" for="beacon-join-code">{tr('common.joinCode', 'Join code')}<small>{tr('beaconsPairingCodes.encryptedRotatesEvery30s', 'encrypted · rotates every 30s')}</small></label>
  <div class="ctl" style="flex-wrap:nowrap;gap:8px;width:100%">
    <input
      id="beacon-join-code"
      bind:this={joinCodeEl}
      type="text"
      class="mono"
      readonly
      value={displayedJoinCode}
      style="flex:1 1 0;min-width:0"
    />
    <button
      class="btn icon-only"
      type="button"
      title={tr('beaconsPairingCodes.generateFreshJoinCodePairing', 'Generate fresh Join code & Pairing PIN')}
      aria-label={tr('beaconsPairingCodes.generateFreshJoinCodeAnd', 'Generate fresh Join code and Pairing PIN')}
      disabled={rotatingPin || $session.readOnly}
      onclick={rotatePinAndCode}
    >
      <Icon name="i-refresh" size={15} />
    </button>
    <button
      class="btn"
      type="button"
      style="min-width:86px;justify-content:center;flex:0 0 auto"
      onclick={() => copyText(displayedJoinCode, 'Join code')}
    >
      {tr('common.copy', 'Copy')}
    </button>
  </div>
</div>

{#if meshStatus?.pin_missing}
  <div class="caution" style="margin-top:12px">
    <span>
      <b>{tr('beaconsPairingCodes.noPairingPinYet', 'No pairing PIN yet.')}</b> {tr('common.press', 'Press')} <b>{tr('beaconsPairingCodes.generate', 'Generate')}</b> {tr('beaconsPairingCodes.theRefreshButtonToCreate', '(the refresh button) to create a PIN and join code.')}
    </span>
  </div>
{/if}

{#if useFm4}
  <div class="form-row" style="border:0;padding-bottom:0">
    <label class="lbl" for="beacon-sync-key">
      {tr('beaconsPairingCodes.syncKey', 'Sync key')}<small>{tr('beaconsPairingCodes.enterThisInsteadOfThe', 'enter this instead of the PIN · stays in this tab only')}</small>
    </label>
    <div class="ctl" style="flex-wrap:nowrap;gap:8px;width:100%">
      <div style="position:relative;flex:1 1 0;min-width:0;display:flex;align-items:center">
        <input
          id="beacon-sync-key"
          type={showSyncKey ? 'text' : 'password'}
          class="mono"
          readonly
          value={syncKey}
          style="width:100%;padding-right:38px"
        />
        <button
          type="button"
          class="field-btn"
          aria-label={showSyncKey ? tr('beaconsPairingCodes.hideSyncKey', 'Hide sync key') : tr('beaconsPairingCodes.showSyncKey', 'Show sync key')}
          title={showSyncKey ? tr('common.hide', 'Hide') : tr('beaconsPairingCodes.show', 'Show')}
          onclick={() => (showSyncKey = !showSyncKey)}
        >
          <Icon name={showSyncKey ? 'i-eye-off' : 'i-eye'} size={16} />
        </button>
      </div>
      <button
        class="btn icon-only"
        type="button"
        title={tr('beaconsPairingCodes.generateFreshSyncKeyPairing2', 'Generate fresh sync key, Pairing PIN & Join code')}
        aria-label={tr('beaconsPairingCodes.generateFreshSyncKeyPairing', 'Generate fresh sync key, Pairing PIN and Join code')}
        disabled={rotatingPin || $session.readOnly}
        onclick={rotatePinAndCode}
      >
        <Icon name="i-refresh" size={15} />
      </button>
      <button
        class="btn"
        type="button"
        style="min-width:86px;justify-content:center;flex:0 0 auto"
        onclick={() => copyText(syncKey, 'Sync key')}
      >
        {tr('common.copy', 'Copy')}
      </button>
    </div>
  </div>
{:else}
  <div class="form-row" style="border:0;padding-bottom:0">
    <label class="lbl" for="beacon-pair-pin">
      {tr('beaconsPairingCodes.8DigitPairingPin', '8-digit Pairing PIN')}<small>{tr('beaconsPairingCodes.requiredToDecryptJoinCodes', 'required to decrypt join codes')}</small>
    </label>
    <div class="ctl" style="flex-wrap:nowrap;gap:8px;width:100%">
      <div style="position:relative;flex:1 1 0;min-width:0;display:flex;align-items:center">
        <input
          id="beacon-pair-pin"
          type={showGatewayPin ? 'text' : 'password'}
          class="mono"
          readonly
          value={meshStatus?.pin || '••••••••'}
          style="width:100%;padding-right:38px"
        />
        <button
          type="button"
          class="field-btn"
          aria-label={showGatewayPin ? tr('beaconsPairingCodes.hidePairingPin', 'Hide Pairing PIN') : tr('beaconsPairingCodes.showPairingPin', 'Show Pairing PIN')}
          title={showGatewayPin ? tr('common.hide', 'Hide') : tr('beaconsPairingCodes.show', 'Show')}
          onclick={() => (showGatewayPin = !showGatewayPin)}
        >
          <Icon name={showGatewayPin ? 'i-eye-off' : 'i-eye'} size={16} />
        </button>
      </div>
      <button
        class="btn icon-only"
        type="button"
        title={tr('beaconsPairingCodes.generateFreshPairingPinJoin', 'Generate fresh Pairing PIN & Join code')}
        aria-label={tr('beaconsPairingCodes.generateFreshPairingPinAnd', 'Generate fresh Pairing PIN and Join code')}
        disabled={rotatingPin || $session.readOnly}
        onclick={rotatePinAndCode}
      >
        <Icon name="i-refresh" size={15} />
      </button>
      <button
        class="btn"
        type="button"
        style="min-width:86px;justify-content:center;flex:0 0 auto"
        onclick={() => copyText(meshStatus?.pin || '', 'Pairing PIN')}
      >
        {tr('common.copy', 'Copy')}
      </button>
    </div>
  </div>
{/if}

{#if pairMode === 'auto'}
  <p class="hint" style="margin:10px 0 0">
    {tr('beaconsPairingCodes.shareTheCodeAndThe', 'Share the code and the sync key separately where you can: the code alone reveals nothing.')}
  </p>
{/if}
